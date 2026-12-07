// Deterministic virtual-time driver for tests (`@apackdev/clock/exact-clock/testing`).
//
// Wraps the real `ClockController` through `ClockSources` rather than reimplementing a second clock, so tests
// exercise production semantics (monotonic clamping, `AbortSignal`, `ClockClosedError`, one-callback-per-turn
// isolation, `suspend`/`resume`, and deadlines held to the time of day) with O(1) direct jumps to the exact first
// representable instant at which the next wait or deadline becomes eligible.
//
// Both the driver and the production scheduler use exact integer multiples of 2^-1074 ms internally. Public
// monotonic readings are nearest-even Number projections; they never feed back into duration construction. Wall
// readings are directed-down projections of a separate exact anchor, changed only by an explicit `setWall()`.
import { ClockController, clockInternals, type Clock } from './exact-clock.ts'
import { exactMonotonicSources, exactToFloat, exactToFloor, floatToExact, MAX_EXACT } from './exact.ts'

export interface TestClockOptions {
  /** Initial finite wall-clock reading in milliseconds since 1970, or a valid `Date` (default `0`). */
  readonly wall?: number | Date
  /** Maximum dispatched callbacks per `advance()` or `drain()` call before throwing `RangeError` (default `10_000`). */
  readonly maxSteps?: number
}

const DEFAULT_MAX_STEPS = 10_000

// Stryker disable next-line EqualityOperator: equal values return the same bigint on either branch.
const maxT = (a: bigint, b: bigint): bigint => (a > b ? a : b)
// Uses `a - b < 0n` rather than `a < b` so both arguments must be bigint (guards against `undefined` at runtime).
// Stryker disable next-line EqualityOperator: equal values return the same bigint on either branch.
const minT = (a: bigint, b: bigint): bigint => (a - b < 0n ? a : b)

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
  /** Nearest-even Number projection of exact virtual elapsed time, including suspended spans and independent of `setWall()`. */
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
   * The exact binary64 value of `ms` is added without rounding the accumulated coordinate. A new `after(ms)`
   * completes after `advance(ms)` while active, even if projected Number readings would form a different sum.
   * Throws `RangeError` if `ms` is invalid, the exact endpoint exceeds `Number.MAX_VALUE`, or `maxSteps` is exceeded.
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

    /** Authoritative virtual monotonic coordinate, never rebased or changed by scheduled work. */
    let nowT = 0n
    const initialWall = toWall(options.wall ?? 0)
    if (!Number.isFinite(initialWall)) {
      throw new RangeError(`TestClock expects wall to be finite, and was given ${String(initialWall)}`)
    }
    /** Exact finite wall anchor, or an explicit non-finite source reading supplied by setWall(). */
    let wallBase: bigint | number = floatToExact(initialWall)
    /** Exact monotonic coordinate of the most recent wall anchor. */
    let wallOrigin = 0n
    /** Exact endpoint for advance(), or unbounded during next()/drain(). */
    let stepLimit: bigint | undefined
    const wall = (): number => typeof wallBase === 'bigint'
      ? exactToFloor(wallBase + nowT - wallOrigin)
      : wallBase
    // Finite positive wall sums above Number.MAX_VALUE project downward to Number.MAX_VALUE. Unlike an explicit
    // non-finite setWall(), they still reach every finite wall target before (or at) that saturation boundary.
    const monotonic = (): number => exactToFloat(nowT)
    exactMonotonicSources.set(monotonic, () => nowT)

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
      monotonic,
      wall,
      timer: (_ms, run) => {
        armed = run
        return () => { armed = undefined }
      },
      turn: (run) => {
        pendingTurn = run
      },
    })
    const internal = clockInternals.get(controller)!

    /** First exact coordinate reaching the next duration due. */
    const waitAt = (): bigint | undefined => {
      const due = internal.nextDue()
      if (due === undefined) return undefined
      return internal.resumeAnchor() + due - internal.activeBase()
    }

    /** A downward projection reaches a finite Number target exactly when its unrounded coordinate reaches it. */
    const deadlineAt = (): bigint | undefined => {
      const due = internal.nextDeadline()
      if (due === undefined || typeof wallBase !== 'bigint') return undefined
      return maxT(wallOrigin + due - wallBase, nowT)
    }

    /** First exact coordinate at which either source makes pending work eligible. */
    const nextWake = (): bigint | undefined => {
      const wait = waitAt()
      const deadline = deadlineAt()
      if (wait === undefined) return deadline
      if (deadline === undefined) return wait
      return minT(wait, deadline)
    }

    const stepOne = (): boolean => {
      if (pendingTurn) {
        const run = pendingTurn
        pendingTurn = undefined
        run()
        return true
      }
      if (armed) {
        // Both source trajectories are affine in the exact coordinate, so their first crossings are closed form.
        const wakeAt = nextWake()
        if (wakeAt !== undefined && (stepLimit === undefined || wakeAt <= stepLimit)) {
          if (wakeAt > MAX_EXACT) {
            throw new RangeError('TestClock cannot advance to a deadline beyond Number.MAX_VALUE')
          }
          const run = armed
          armed = undefined
          nowT = wakeAt
          run()
          return true
        }
      }
      return false
    }

    const hasWorkUpTo = (): boolean => {
      if (internal.suspended()) return false
      const at = nextWake()
      return at !== undefined && (stepLimit === undefined || at <= stepLimit)
    }

    const guard = async <T>(work: () => Promise<T>): Promise<T> => {
      if (stepping) throw new Error('TestClock is already stepping; await the previous advance, next, or drain call first')
      stepping = true
      try {
        return await work()
      } finally {
        stepLimit = undefined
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
    this.elapsed = monotonic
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
      // Validate the same exact endpoint that is committed; neither dispatches nor projections can change it.
      const targetT = nowT + floatToExact(ms)
      if (targetT > MAX_EXACT) {
        throw new RangeError(`TestClock.advance(${String(ms)}) would overflow virtual monotonic time`)
      }
      stepLimit = targetT
      await runUntil(`advance(${ms})`)
      nowT = targetT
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
      const value = toWall(next)
      wallBase = Number.isFinite(value) ? floatToExact(value) : value
      wallOrigin = nowT
    }
  }
}
