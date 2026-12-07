// Deterministic virtual-time driver for tests (`@apackdev/clock/testing`).
//
// Wraps the real `ClockController` through `ClockSources` rather than reimplementing a second clock, so tests
// exercise production semantics (monotonic clamping, `AbortSignal`, `ClockClosedError`, one-callback-per-turn
// isolation, `suspend`/`resume`, and deadlines held to the time of day) with O(1) direct jumps to what is due next.
// The wall time is what it was last set to and what has passed on virtual monotonic time since, worked out afresh at
// each reading, so it does not drift from `elapsed()` however small the steps.
import { ClockController, clockInternals, type Clock } from './clock.ts'

export interface TestClockOptions {
  /** Initial finite wall-clock reading in milliseconds since 1970, or a valid `Date` (default `0`). */
  readonly wall?: number | Date
  /** Maximum dispatched callbacks per `advance()` or `drain()` call before throwing `RangeError` (default `10_000`). */
  readonly maxSteps?: number
}

const DEFAULT_MAX_STEPS = 10_000

const f64 = new Float64Array(1)
const u64 = new BigUint64Array(f64.buffer)
/** Smallest float64 strictly greater than positive finite `x` (maps `Number.MAX_VALUE` to `+Infinity`). */
const nextUpPositive = (x: number): number => {
  f64[0] = x
  u64[0] = u64[0]! + 1n
  return f64[0]!
}

const toWall = (value: number | Date): number => (typeof value === 'number' ? value : value.getTime())

/**
 * Deterministic test controller built on `ClockController` via `ClockSources`.
 *
 * Hand `testClock.clock` to code under test and drive virtual time with `await testClock.advance(ms)`,
 * `await testClock.next()`, `await testClock.drain()`, and `testClock.setWall(ms)`.
 */
export class TestClock {
  /** Frozen consumer `Clock` from the underlying `ClockController`. */
  readonly clock: Clock
  /** Total virtual monotonic ms elapsed (starts at `0`; includes suspended time, unlike `clock.monotonic()`). */
  readonly elapsed: () => number
  /** Count of entries currently waiting to run, waits and deadlines together. */
  readonly waiting: () => number
  /** Suspends counting: elapsed virtual time until `resume()` is not counted against a wait, and nothing runs. */
  readonly suspend: () => void
  /** Resumes counting from the current virtual monotonic timestamp; a deadline the virtual time of day has passed is due. */
  readonly resume: () => void
  /** Closes the underlying clock and releases the driver's microtask barrier channel. */
  readonly close: () => void
  /**
   * Advances both virtual monotonic and wall time by finite non-negative `ms`, jumping event-by-event across due
   * callbacks (including fractional and multi-decade waits, and deadlines the wall time reaches on the way) and
   * flushing microtasks after every callback. Once it resolves, no deadline the wall time has reached is left waiting,
   * and none for a time up to what the wall time read as it began and `ms` (`until(now() + ms)` has run).
   * Throws `RangeError` if `ms` is invalid, `elapsed() + ms` overflows, or `maxSteps` is exceeded.
   * If a callback throws, advancement stops at that callback's timestamp and the error rejects this promise.
   */
  readonly advance: (ms: number) => Promise<void>
  /**
   * Runs the next due callback (advancing virtual monotonic and wall time, skipping cancelled turns) and flushes
   * microtasks. Returns `false` when idle, suspended, or closed, or where all that waits is a deadline that is not
   * yet due and the wall time is not finite; rejects with `RangeError` past `Number.MAX_VALUE`.
   */
  readonly next: () => Promise<boolean>
  /**
   * Runs all due callbacks in order, flushing microtasks after each. A deadline that is not yet due is left waiting
   * where the wall time is not finite, since advancing reaches no time of day from there.
   * Rejects with `RangeError` if callbacks exceed `maxSteps` or a deadline exceeds `Number.MAX_VALUE`.
   */
  readonly drain: () => Promise<void>
  /**
   * Sets the virtual wall-clock reading (number or `Date`, forward, backward, or non-finite) without moving monotonic
   * time. A deadline it is set past runs on the next `advance`, `next`, or `drain`, with no time passing.
   */
  readonly setWall: (wall: number | Date) => void

  constructor(options: TestClockOptions = {}) {
    const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) {
      throw new RangeError(`TestClock expects maxSteps to be a positive safe integer, and was given ${String(maxSteps)}`)
    }

    let mono = 0
    /** The wall time as it was last set, or as the deadline last stepped to left it. */
    let wallBase = toWall(options.wall ?? 0)
    if (!Number.isFinite(wallBase)) {
      throw new RangeError(`TestClock expects wall to be finite, and was given ${String(wallBase)}`)
    }
    /** The virtual monotonic time at which the wall time was `wallBase`. */
    let wallSetAt = 0
    /** The wall time once virtual monotonic time is `at`: what it was set to, and what has passed since. */
    const wallAt = (at: number): number => wallBase + (at - wallSetAt)
    /**
     * The wall time the `advance` under way was asked to reach: what the wall time read as it began, and how long it
     * was asked for, added as its caller adds them for `until(now() + ms)`. That sum may round to a little past what
     * the wall time reads once as long has passed. Not a number once the wall time is set meanwhile.
     */
    let asked = Number.NaN
    let armed: (() => void) | undefined
    let pendingTurn: (() => void) | undefined
    let stepping = false
    let closed = false

    let channel: InstanceType<typeof MessageChannel> | undefined
    let port1: { onmessage: (() => void) | null; ref?: () => void; unref?: () => void } | undefined
    let onFlush: (() => void) | undefined

    const closeChannel = (): void => {
      if (!channel) return
      port1!.onmessage = null
      channel.port1.close()
      channel.port2.close()
      channel = undefined
      port1 = undefined
    }

    /** Macrotask barrier: resolves only after every queued microtask has settled, without holding Node open when idle. */
    const flush = (): Promise<void> => new Promise((resolve) => {
      if (!channel) {
        channel = new MessageChannel()
        port1 = channel.port1 as unknown as { onmessage: (() => void) | null; ref?: () => void; unref?: () => void }
        port1.onmessage = () => {
          port1!.unref?.()
          const done = onFlush!
          onFlush = undefined
          done()
        }
      }
      onFlush = resolve
      port1!.ref?.()
      channel.port2.postMessage(0)
    })

    const controller = new ClockController({
      monotonic: () => mono,
      wall: () => wallAt(mono),
      timer: (_ms, run) => {
        armed = run
        return () => { armed = undefined }
      },
      turn: (run) => {
        pendingTurn = run
      },
    })
    const internal = clockInternals.get(controller)!

    /**
     * The raw monotonic reading at which a wait due at `due` on the active timeline may run. Not a number where
     * `due` is not one.
     */
    const rawDue = (due: number): number => {
      const base = internal.activeBase()
      const anchor = internal.resumeAnchor()
      let wakeAt = anchor + (due - base)
      while (base + (wakeAt - anchor) < due) wakeAt = nextUpPositive(wakeAt)
      return wakeAt
    }

    /**
     * The virtual moment at which the wall time reads `deadline` or later: now where it does already, and otherwise
     * as far on as the wall time has to go. Not a number where the wall time is not finite, since no advancing
     * reaches a time of day from there, nor where `deadline` is not one.
     */
    const reachAt = (deadline: number): number => {
      if (!Number.isFinite(wallAt(mono))) return Number.NaN
      let at = Math.max(mono, wallSetAt + (deadline - wallBase))
      while (wallAt(at) < deadline) at = nextUpPositive(at)
      return at
    }

    /**
     * The virtual moment, no later than `limit` where it can be, at which what waits next may run, and the deadline
     * reached by then where it is one. Not a number where nothing waits that advancing reaches.
     *
     * Where no wait waits, or no deadline, its moment is not a number: every comparison with one is false, so it is
     * never the sooner of two and never within a limit.
     *
     * A deadline is due at once where the clock has said its time already, whatever the wall time reads now.
     * Otherwise it is reached when the wall time gets to it, and that is by `limit` wherever the wall time reads its
     * time by then, or was asked to: a sum of the wall time and what has passed may round up to it a little before
     * the moment worked out for it, and the sum an `advance` was asked to reach may round to a little past what the
     * wall time reads at its end.
     */
    const nextWake = (limit: number): { readonly at: number; readonly deadline?: number | undefined } => {
      const waitAt = rawDue(internal.nextDue() ?? Number.NaN)
      const deadline = internal.nextDeadline() ?? Number.NaN
      if (deadline <= internal.said()!) return { at: mono, deadline }
      const reached = reachAt(deadline)
      const byLimit = wallAt(limit) >= deadline || asked >= deadline
      const deadlineAt = byLimit ? Math.min(limit, reached) : reached
      return deadlineAt <= waitAt || Number.isNaN(waitAt) ? { at: deadlineAt, deadline } : { at: waitAt }
    }

    const stepOne = (limit: number): boolean => {
      if (pendingTurn) {
        const run = pendingTurn
        pendingTurn = undefined
        run()
        return true
      }
      if (armed) {
        // Jump straight to the exact moment in O(1): fractional waits fire at their exact deadline, and extreme
        // durations never stall or spin through intermediate `MAX_TIMER_MS` hops.
        const wake = nextWake(limit)
        if (wake.at <= limit) {
          if (!Number.isFinite(wake.at)) {
            throw new RangeError('TestClock cannot advance to a deadline beyond Number.MAX_VALUE')
          }
          const run = armed
          armed = undefined
          // Stepping to a deadline, the wall time is exactly its time from there on, whatever the sum rounds to: a
          // wait due at the same moment is then due as long, and the two run in the order they were asked. Where
          // the wall time was set past the deadline, it stays where it was set.
          if (wake.deadline !== undefined) {
            wallBase = Math.max(wallAt(mono), wake.deadline)
            wallSetAt = wake.at
          }
          mono = wake.at
          run()
          return true
        }
      }
      return false
    }

    const hasWorkUpTo = (limit: number): boolean => !internal.suspended() && nextWake(limit).at <= limit

    const guard = async <T>(work: () => Promise<T>): Promise<T> => {
      if (stepping) throw new Error('TestClock is already stepping; await the previous advance, next, or drain call first')
      stepping = true
      try {
        return await work()
      } finally {
        stepping = false
        if (closed) closeChannel()
      }
    }

    const runUntil = async (limit: number, label: string): Promise<void> => {
      await flush()
      let steps = 0
      while (true) {
        const before = internal.dispatched()
        if (!stepOne(limit)) break
        if (internal.dispatched() > before) {
          await flush()
          if (++steps >= maxSteps && hasWorkUpTo(limit)) {
            throw new RangeError(`TestClock exceeded maxSteps (${maxSteps}) during ${label}`)
          }
        }
      }
    }

    this.clock = controller.clock
    this.elapsed = () => mono
    this.waiting = controller.waiting
    this.suspend = controller.suspend
    this.resume = controller.resume
    this.close = () => {
      closed = true
      controller.close()
      pendingTurn = undefined
      if (!stepping) closeChannel()
    }
    this.advance = (ms) => guard(async () => {
      if (!Number.isFinite(ms) || ms < 0) {
        throw new RangeError(`TestClock.advance expects a finite non-negative duration, and was given ${String(ms)}`)
      }
      const target = mono + ms
      if (!Number.isFinite(target)) {
        throw new RangeError(`TestClock.advance(${String(ms)}) would overflow virtual monotonic time`)
      }
      asked = wallAt(mono) + ms
      await runUntil(target, `advance(${ms})`)
      mono = target
    })
    this.next = () => guard(async () => {
      await flush()
      const before = internal.dispatched()
      while (stepOne(Number.POSITIVE_INFINITY)) {
        if (internal.dispatched() > before) {
          await flush()
          return true
        }
      }
      return false
    })
    this.drain = () => guard(() => runUntil(Number.POSITIVE_INFINITY, 'drain()'))
    this.setWall = (next) => {
      wallBase = toWall(next)
      wallSetAt = mono
      asked = Number.NaN
    }
  }
}
