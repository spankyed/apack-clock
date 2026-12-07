// Deterministic virtual-time driver for tests (`@apackdev/clock/testing`).
//
// Wraps the real `ClockController` through `ClockSources` rather than reimplementing a second clock, so tests
// exercise production semantics (monotonic clamping, `AbortSignal`, `ClockClosedError`, one-callback-per-turn
// isolation, `suspend`/`resume`, and deadlines held to the time of day) with O(1) direct jumps to the exact first
// representable instant at which the next wait or deadline becomes eligible.
//
// Monotonic time (`mono`) and wall time (`wallBase + wallSince`) are completely decoupled: `setWall()` resets only the
// wall anchor and never alters monotonic progression, and registering or dispatching work never alters virtual time.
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
const floatToBits = (x: number): bigint => { f64[0] = x; return u64[0]! }
const bitsToFloat = (bits: bigint): number => { u64[0] = bits; return f64[0]! }
const prevFloat = (x: number): number => {
  const bits = floatToBits(x)
  // Stryker disable next-line EqualityOperator: addDown never calls prevFloat(0) because a + b === 0 is exact by Sterbenz's lemma.
  return bitsToFloat(x > 0 ? bits - 1n : bits + 1n)
}

/**
 * Exact floor-to-float64 sum `floor_f64(a + b)` via Knuth's error-free TwoSum: never rounds up past the true real
 * sum, so virtual wall time behaves like a real truncating clock (never reporting an integer/dyadic target early due
 * to round-to-nearest-even plateaus). Non-finite `s` yields `err = NaN`, so `err < 0` is false and returns `s`.
 */
const addDown = (a: number, b: number): number => {
  const s = a + b
  const v = s - a
  const err = (a - (s - v)) + (b - v)
  return err < 0 ? prevFloat(s) : s
}

/**
 * Least representable non-negative float64 `x >= lo` satisfying monotone `predicate(x)`, or `+Infinity` if even
 * `Number.MAX_VALUE` does not satisfy it. Takes at most 63 evaluations and proves both `predicate(x)` and
 * `!predicate(prev(x))` for `x > lo`.
 */
const firstFloatIn = (lo: number, predicate: (x: number) => boolean): number => {
  if (predicate(lo)) return lo
  if (!predicate(Number.MAX_VALUE)) return Number.POSITIVE_INFINITY
  let low = floatToBits(lo)
  let high = floatToBits(Number.MAX_VALUE)
  while (low + 1n < high) {
    const mid = (low + high) >> 1n
    if (predicate(bitsToFloat(mid))) high = mid
    else low = mid
  }
  return bitsToFloat(high)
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
  /** Total virtual monotonic ms elapsed (starts at `0`, independent of `setWall()`; unlike `clock.monotonic()`, includes suspended time). */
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
   * flushing microtasks after every callback. Virtual time progression is independent of scheduled work: every wait
   * whose active monotonic `due` is reached and every deadline whose target is reached by the virtual wall time runs
   * at its exact first eligible instant, while a target beyond the resulting wall reading remains pending.
   * Throws `RangeError` if `ms` is invalid, `elapsed() + ms` overflows, or `maxSteps` is exceeded.
   * If a callback throws, advancement stops at that callback's timestamp and the error rejects this promise.
   */
  readonly advance: (ms: number) => Promise<void>
  /**
   * Runs the next due callback (advancing virtual monotonic and wall time to its exact first eligible instant,
   * skipping cancelled turns) and flushes microtasks. Returns `false` when idle, suspended, or closed, or where all
   * that waits is a deadline that is not yet due and the wall time is not finite; rejects with `RangeError` past
   * `Number.MAX_VALUE`.
   */
  readonly next: () => Promise<boolean>
  /**
   * Runs all due callbacks in order, flushing microtasks after each. A deadline that is not yet due is left waiting
   * where the wall time is not finite, since advancing reaches no time of day from there.
   * Rejects with `RangeError` if callbacks exceed `maxSteps` or a deadline exceeds `Number.MAX_VALUE`.
   */
  readonly drain: () => Promise<void>
  /**
   * Sets the virtual wall-clock reading (number or `Date`, forward, backward, or non-finite) without moving or
   * altering monotonic time. A deadline it is set past runs on the next `advance`, `next`, or `drain`, with no time
   * passing.
   */
  readonly setWall: (wall: number | Date) => void

  constructor(options: TestClockOptions = {}) {
    const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) {
      throw new RangeError(`TestClock expects maxSteps to be a positive safe integer, and was given ${String(maxSteps)}`)
    }

    /** Canonical virtual monotonic timestamp at the start of the active step (`stepPos === 0`). Never modified by `setWall()`. */
    let monoOrigin = 0
    /** Virtual wall reading at the most recent `setWall()` (or construction). */
    let wallBase = toWall(options.wall ?? 0)
    if (!Number.isFinite(wallBase)) {
      throw new RangeError(`TestClock expects wall to be finite, and was given ${String(wallBase)}`)
    }
    /** Virtual wall elapsed offset at `stepPos === 0` (or `-stepPos` after a mid-step `setWall()`). */
    let wallOrigin = 0
    /** Progress within the current `advance()` step (`0` at start of step, bounded by `stepLimit`). */
    let stepPos = 0
    /** Upper bound on `stepPos` for the current `advance()` (`+Infinity` during `next()`/`drain()`). */
    let stepLimit = Number.POSITIVE_INFINITY
    const monoAt = (delta: number): number => monoOrigin + delta
    const wallSinceAt = (delta: number): number => wallOrigin + delta
    const wallAt = (delta: number): number => addDown(wallBase, wallSinceAt(delta))
    const commitStep = (delta: number): void => {
      monoOrigin = monoAt(delta)
      wallOrigin = wallSinceAt(delta)
      stepPos = 0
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
      monotonic: () => monoAt(stepPos),
      wall: () => wallAt(stepPos),
      timer: (_ms, run) => {
        armed = run
        return () => { armed = undefined }
      },
      turn: (run) => {
        pendingTurn = run
      },
    })
    const internal = clockInternals.get(controller)!

    const activeAt = (delta: number): number => internal.activeBase() + (monoAt(delta) - internal.resumeAnchor())

    /** Least progress `delta >= stepPos` at which the active monotonic timeline reaches `due`, or `NaN` when none waits. */
    const waitDelta = (due: number): number => {
      if (Number.isNaN(due)) return Number.NaN
      return firstFloatIn(stepPos, (delta) => activeAt(delta) >= due)
    }

    /** Least progress `delta >= stepPos` at which virtual wall time reaches `deadline`, or `NaN` when unreachable. */
    const reachDelta = (deadline: number): number => {
      if (Number.isNaN(deadline) || !Number.isFinite(wallAt(stepPos))) return Number.NaN
      return firstFloatIn(stepPos, (delta) => wallAt(delta) >= deadline)
    }

    /**
     * Exact least progress `delta >= stepPos` at which the next wait or deadline becomes eligible under its
     * authoritative forward predicate, or `NaN` when nothing waits that advancing reaches.
     */
    const nextWake = (): number => {
      const waitAt = waitDelta(internal.nextDue() ?? Number.NaN)
      const deadlineAt = reachDelta(internal.nextDeadline() ?? Number.NaN)
      if (Number.isNaN(waitAt)) return deadlineAt
      if (Number.isNaN(deadlineAt)) return waitAt
      return Math.min(waitAt, deadlineAt)
    }

    const stepOne = (): boolean => {
      if (pendingTurn) {
        const run = pendingTurn
        pendingTurn = undefined
        run()
        return true
      }
      if (armed) {
        // Jump straight to the exact first eligible instant in O(1) (at most 63 float64 bit comparisons).
        const wakeAt = nextWake()
        if (wakeAt <= stepLimit) {
          if (!Number.isFinite(monoAt(wakeAt))) {
            throw new RangeError('TestClock cannot advance to a deadline beyond Number.MAX_VALUE')
          }
          const run = armed
          armed = undefined
          if (Number.isFinite(stepLimit)) stepPos = wakeAt
          else commitStep(wakeAt)
          run()
          return true
        }
      }
      return false
    }

    const hasWorkUpTo = (): boolean => !internal.suspended() && nextWake() <= stepLimit

    const guard = async <T>(work: () => Promise<T>): Promise<T> => {
      if (stepping) throw new Error('TestClock is already stepping; await the previous advance, next, or drain call first')
      stepping = true
      try {
        return await work()
      } finally {
        commitStep(stepPos)
        stepLimit = Number.POSITIVE_INFINITY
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
    this.elapsed = () => monoAt(stepPos)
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
      // Validate the exact committed monotonic endpoint (`monoAt(ms)`) so accepted advances always stay finite.
      if (!Number.isFinite(monoAt(ms))) {
        throw new RangeError(`TestClock.advance(${String(ms)}) would overflow virtual monotonic time`)
      }
      stepLimit = ms
      await runUntil(`advance(${ms})`)
      stepPos = stepLimit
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
      wallBase = toWall(next)
      // Anchor wall elapsed time at the current progress without touching `monoOrigin` or `stepLimit`.
      wallOrigin = 0 - stepPos
    }
  }
}
