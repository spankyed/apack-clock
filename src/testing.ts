// Deterministic virtual-time driver for tests (`@apackdev/clock/testing`).
//
// Wraps the real `ClockController` through `ClockSources` rather than reimplementing a second clock, so tests
// exercise production semantics (monotonic clamping, `AbortSignal`, `ClockClosedError`, one-callback-per-turn
// isolation, `suspend`/`resume`, and deadlines held to the time of day) with zero drift and O(1) direct jumps to what
// is due next.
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
   * flushing microtasks after every callback.
   * Throws `RangeError` if `ms` is invalid, `elapsed() + ms` overflows, or `maxSteps` is exceeded.
   * If a callback throws, advancement stops at that callback's timestamp and the error rejects this promise.
   */
  readonly advance: (ms: number) => Promise<void>
  /**
   * Runs the next due callback (advancing virtual monotonic and wall time, skipping cancelled turns) and flushes
   * microtasks. Returns `false` when idle, suspended, or closed, or where all that waits is a deadline and the wall
   * time is not finite; rejects with `RangeError` past `Number.MAX_VALUE`.
   */
  readonly next: () => Promise<boolean>
  /**
   * Runs all due callbacks in order, flushing microtasks after each. A deadline is left waiting where the wall time
   * is not finite, since advancing reaches no time of day from there.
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
    let wall = toWall(options.wall ?? 0)
    if (!Number.isFinite(wall)) {
      throw new RangeError(`TestClock expects wall to be finite, and was given ${String(wall)}`)
    }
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
      wall: () => wall,
      timer: (_ms, run) => {
        armed = run
        return () => { armed = undefined }
      },
      turn: (run) => {
        pendingTurn = run
      },
    })
    const internal = clockInternals.get(controller)!

    /** The raw monotonic reading at which a wait due at `due` on the active timeline may run. */
    const rawDue = (due: number): number => {
      const base = internal.activeBase()
      const anchor = internal.resumeAnchor()
      let wakeAt = anchor + (due - base)
      while (base + (wakeAt - anchor) < due) wakeAt = nextUpPositive(wakeAt)
      return wakeAt
    }

    /**
     * The raw monotonic reading at which what waits next may run, and the deadline reached by then where it is one.
     * A deadline is reached when the wall time gets to it, which advancing does at the pace of monotonic time, and at
     * once where the wall time was set past it. Where the wall time is not finite no advancing reaches it, and where
     * no deadline waits there is none to reach: either way that is not a number, which is no later than any limit and
     * first of nothing.
     */
    const nextWake = (): { readonly at: number; readonly deadline?: number | undefined } => {
      const due = internal.nextDue()
      const deadline = internal.nextDeadline()
      const deadlineAt = Number.isFinite(wall) ? mono + Math.max(0, (deadline ?? Number.NaN) - wall) : Number.NaN
      if (due === undefined) return { at: deadlineAt, deadline }
      const waitAt = rawDue(due)
      return deadlineAt <= waitAt ? { at: deadlineAt, deadline } : { at: waitAt }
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
        const wake = nextWake()
        if (wake.at <= limit) {
          if (!Number.isFinite(wake.at)) {
            throw new RangeError('TestClock cannot advance to a deadline beyond Number.MAX_VALUE')
          }
          const run = armed
          armed = undefined
          wall += wake.at - mono
          // Exactly its time, whatever the sum rounded to: short of it, the deadline would not be due, and where the
          // step is too small to move the sum at all, no later step would get there either.
          if (wake.deadline !== undefined) wall = Math.max(wall, wake.deadline)
          mono = wake.at
          run()
          return true
        }
      }
      return false
    }

    const hasWorkUpTo = (limit: number): boolean => !internal.suspended() && nextWake().at <= limit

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
      await runUntil(target, `advance(${ms})`)
      const remaining = target - mono
      mono = target
      wall += remaining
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
    this.setWall = (next) => { wall = toWall(next) }
  }
}
