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

    /** Virtual monotonic time at the most recent wall anchor (start, `setWall`, or a rounded `advance` deadline). */
    let monoBase = 0
    /** Virtual wall time at that anchor. */
    let wallBase = toWall(options.wall ?? 0)
    if (!Number.isFinite(wallBase)) {
      throw new RangeError(`TestClock expects wall to be finite, and was given ${String(wallBase)}`)
    }
    /** Virtual milliseconds elapsed since that anchor. */
    let since = 0
    const monoAt = (offset: number): number => monoBase + offset
    const wallAt = (offset: number): number => wallBase + offset
    /** Limit on `since` for the step under way (`+Infinity` outside `advance`). */
    let limit = Number.POSITIVE_INFINITY
    /**
     * The wall time the `advance` under way was asked to reach: what the wall time read as it began, and how long it
     * was asked for, added as its caller adds them for `until(now() + ms)`. That sum may round to a little past what
     * the wall time reads once as long has passed. Not a number outside `advance` or once the wall time is set.
     */
    let asked = Number.NaN
    let armed: (() => void) | undefined
    let pendingTurn: (() => void) | undefined
    let stepping = false
    let closed = false

    const reanchor = (newWall: number, atOffset: number): void => {
      monoBase = monoAt(atOffset)
      wallBase = newWall
      limit -= atOffset
      since = 0
    }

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
      monotonic: () => monoAt(since),
      wall: () => wallAt(since),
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
     * Offset since the anchor at which a wait due at `due` on the active timeline may run. Not a number where `due`
     * is not one. Steps on the raw monotonic axis first so sub-ULP waits after `suspend`/`resume` + `setWall` settle
     * in O(1) iterations rather than stepping a tiny offset across a coarse `monoBase` ULP.
     */
    const waitSince = (due: number): number => {
      const base = internal.activeBase()
      const anchor = internal.resumeAnchor()
      let wakeMono = anchor + (due - base)
      while (base + (wakeMono - anchor) < due) wakeMono = nextUpPositive(wakeMono)
      let offset = Math.max(since, wakeMono - monoBase)
      while (monoAt(offset) < wakeMono) offset = nextUpPositive(offset)
      return offset
    }

    /**
     * Offset since the anchor at which the wall time reads `deadline` or later: `since` where it does already, and
     * otherwise as far on as the wall time has to go. Not a number where the wall time is not finite, since no
     * advancing reaches a time of day from there, nor where `deadline` is not one.
     */
    const reachSince = (deadline: number): number => {
      if (!Number.isFinite(wallAt(since))) return Number.NaN
      let offset = Math.max(since, deadline - wallBase)
      while (wallAt(offset) < deadline) offset = nextUpPositive(offset)
      return offset
    }

    /**
     * Offset since the anchor, no later than `limit` where it can be, at which what waits next may run, and the
     * deadline reached by then where it is one. Not a number where nothing waits that advancing reaches.
     *
     * Where no wait waits, or no deadline, its offset is not a number: every comparison with one is false, so it is
     * never the sooner of two and never within a limit.
     *
     * A deadline is due at once where the clock has said its time already, whatever the wall time reads now.
     * Otherwise it is reached when the wall time gets to it, and that is by `limit` wherever the wall time reads its
     * time by then, or was asked to: a sum of the wall time and what has passed may round up to it a little before
     * the offset worked out for it, and the sum an `advance` was asked to reach may round to a little past what the
     * wall time reads at its end.
     */
    const nextWake = (): { readonly at: number; readonly deadline?: number | undefined } => {
      const waitAt = waitSince(internal.nextDue() ?? Number.NaN)
      const deadline = internal.nextDeadline() ?? Number.NaN
      if (deadline <= internal.said()!) return { at: since, deadline }
      const reached = reachSince(deadline)
      const byLimit = wallAt(limit) >= deadline || asked >= deadline
      const deadlineAt = byLimit ? Math.min(limit, reached) : reached
      return deadlineAt <= waitAt || Number.isNaN(waitAt) ? { at: deadlineAt, deadline } : { at: waitAt }
    }

    const stepOne = (): boolean => {
      if (pendingTurn) {
        const run = pendingTurn
        pendingTurn = undefined
        run()
        return true
      }
      if (armed) {
        // Jump straight to the exact moment in O(1): fractional waits fire at their exact deadline, and extreme
        // durations never stall or spin through intermediate `MAX_TIMER_MS` hops.
        const wake = nextWake()
        if (wake.at <= limit) {
          if (!Number.isFinite(monoAt(wake.at))) {
            throw new RangeError('TestClock cannot advance to a deadline beyond Number.MAX_VALUE')
          }
          const run = armed
          armed = undefined
          // Where advancing to a deadline rounds `wallAt(wake.at)` off `wake.deadline` (e.g. `asked` rounded a ULP
          // ahead of `wallAt(limit)`, or `nextUpPositive` stepped a ULP past `wake.deadline`), re-anchor wall time to
          // `wake.deadline` so the deadline runs at its exact time and subsequent wall time goes on from it.
          if (wake.deadline !== undefined) {
            const atWall = Math.max(wallAt(since), wake.deadline)
            if (wallAt(wake.at) !== atWall) {
              reanchor(atWall, wake.at)
              run()
              return true
            }
          }
          since = wake.at
          run()
          return true
        }
      }
      return false
    }

    const hasWorkUpTo = (): boolean => !internal.suspended() && nextWake().at <= limit

    const guard = async <T>(work: () => Promise<T>): Promise<T> => {
      if (stepping) throw new Error('TestClock is already stepping; await the previous advance, next, or drain call first')
      stepping = true
      try {
        return await work()
      } finally {
        limit = Number.POSITIVE_INFINITY
        asked = Number.NaN
        stepping = false
        if (closed) closeChannel()
      }
    }

    const runUntil = async (label: string): Promise<void> => {
      await flush()
      let steps = 0
      while (true) {
        const before = internal.dispatched()
        if (!stepOne()) break
        if (internal.dispatched() > before) {
          await flush()
          if (++steps >= maxSteps && hasWorkUpTo()) {
            throw new RangeError(`TestClock exceeded maxSteps (${maxSteps}) during ${label}`)
          }
        }
      }
    }

    this.clock = controller.clock
    this.elapsed = () => monoAt(since)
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
      if (!Number.isFinite(monoAt(since) + ms)) {
        throw new RangeError(`TestClock.advance(${String(ms)}) would overflow virtual monotonic time`)
      }
      limit = since + ms
      asked = wallAt(since) + ms
      await runUntil(`advance(${ms})`)
      since = limit
    })
    this.next = () => guard(async () => {
      await flush()
      const before = internal.dispatched()
      while (stepOne()) {
        if (internal.dispatched() > before) {
          await flush()
          return true
        }
      }
      return false
    })
    this.drain = () => guard(() => runUntil('drain()'))
    this.setWall = (next) => {
      reanchor(toWall(next), since)
      asked = Number.NaN
    }
  }
}
