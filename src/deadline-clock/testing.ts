// Deterministic virtual-time driver for tests (`@apackdev/clock/deadline-clock/testing`).
//
// Wraps the real `ClockController` through `ClockSources` rather than reimplementing a second clock, so tests
// exercise production semantics (monotonic clamping, `AbortSignal`, `ClockClosedError`, one-callback-per-turn
// isolation, `suspend`/`resume`, and deadlines held to the time of day) with O(1) direct jumps to the exact first
// representable instant at which the next wait or deadline becomes eligible.
//
// Monotonic time (`floor_f64(nowT)`) and wall time (`min(floor_f64(wallBase + (nowT - wallAnchorT)), MAX)`) are
// downward-rounded projections of one exact `BigInt` progression coordinate `nowT` in `2^-1074` ms units (accumulating
// exact binary64 inputs without additional summation rounding; monotonic maps `[-MAX, MAX]` to exact `floor_f64`,
// `(MAX, 2^1024)` to `MAX`, `>= 2^1024` to `+Infinity`, and `< -MAX` to `-Infinity`; finite positive wall sums saturate
// at `MAX` so finite deadlines remain reachable, while explicit non-finite `setWall()` readings pass through). There is
// no coordinate rebasing during internal dispatch, `drain()`, `next()`, or `setWall()`, so side-effect-free work never
// perturbs future trajectories and `advance()`, `drain()`, and repeated `next()` follow the exact same timeline under
// controlled observations.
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

// Stryker disable next-line EqualityOperator: equal values return the same bigint on either branch.
const maxT = (a: bigint, b: bigint): bigint => (a > b ? a : b)
// Uses `a - b < 0n` rather than `a < b` so both arguments must be bigint (guards against `undefined` at runtime).
// Stryker disable next-line EqualityOperator: equal values return the same bigint on either branch.
const minT = (a: bigint, b: bigint): bigint => (a - b < 0n ? a : b)

/** Exact signed integer multiple of `2^-1074` represented by float64 `x` (`+Infinity` maps to `2^1024 = 1n << 2098n`). */
const floatToExact = (x: number): bigint => {
  const bits = floatToBits(x)
  const exp = Number((bits >> 52n) & 0x7ffn)
  const frac = bits & 0xfffffffffffffn
  const mag = exp === 0 ? frac : (0x10000000000000n | frac) << BigInt(exp - 1)
  return bits >> 63n ? -mag : mag
}

/**
 * Directed rounding of `n * 2^-1074` to float64: toward `+Infinity` when `up`, toward `-Infinity` otherwise.
 * For downward rounding (`up = false`): exact `floor_f64` on `[-Number.MAX_VALUE, Number.MAX_VALUE]`, `Number.MAX_VALUE`
 * on `(Number.MAX_VALUE, 2^1024)`, `+Infinity` on `>= 2^1024` (explicit overflow policy), and `-Infinity` below `-Number.MAX_VALUE`.
 */
const exactToFloat = (n: bigint, up: boolean): number => {
  if (n < 0n) return -exactToFloat(-n, !up)
  const bitLen = n.toString(2).length
  if (bitLen <= 52) return bitsToFloat(n)
  const shift = bitLen - 53
  let exp = shift + 1
  let sig = n >> BigInt(shift)
  if (up && (n & ((1n << BigInt(shift)) - 1n)) !== 0n) {
    sig += 1n
    if (sig === 0x20000000000000n) exp += 1
  }
  if (exp >= 2047) return Number.POSITIVE_INFINITY
  return bitsToFloat((BigInt(exp) << 52n) | (sig & 0xfffffffffffffn))
}

/**
 * Least representable non-negative float64 `x >= lo` satisfying monotone `predicate(x)`, or `+Infinity` if even
 * `Number.MAX_VALUE` does not satisfy it. Takes at most 65 evaluations (2 endpoint checks plus up to 63 binary-search
 * probes) and proves both `predicate(x)` and `!predicate(prev(x))` for `x > lo`.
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
   * Advances virtual time by at least exact `ms` (finite non-negative) and, while active, to the first instant where
   * active monotonic time reaches `monotonic() + ms` (the same numeric target `after(ms)` uses), jumping event-by-event
   * across due callbacks and flushing microtasks after each. The endpoint is frozen before dispatch and is independent
   * of queued callbacks; a fresh `after(ms)` or `sleep(ms)` becomes due while the clock remains active, though numeric
   * resolution may require additional progress past exact `ms` (so splitting active `advance()` calls need not preserve
   * the combined endpoint).
   * Throws `RangeError` if `ms` is invalid, the endpoint reaches `>= 2^1024`, or `maxSteps` is exceeded.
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

    /** Exact virtual monotonic time elapsed since construction, in units of `2^-1074` ms. Never modified by `setWall()`. */
    let nowT = 0n
    /** Virtual wall reading at the most recent `setWall()` (or construction). */
    let wallBase = toWall(options.wall ?? 0)
    if (!Number.isFinite(wallBase)) {
      throw new RangeError(`TestClock expects wall to be finite, and was given ${String(wallBase)}`)
    }
    /** Exact `2^-1074` ms representation of `wallBase` when finite, or `undefined` while non-finite. */
    let wallBaseT: bigint | undefined = floatToExact(wallBase)
    /** Exact `nowT` at the most recent `setWall()` (or `0n` at construction). */
    let wallAnchorT = 0n
    /** Upper bound on `nowT` for the current `advance()` (`undefined` during `next()`/`drain()`). */
    let stepLimitT: bigint | undefined
    const monoAtT = (t: bigint): number => exactToFloat(t, false)
    const wallAtT = (t: bigint): number =>
      wallBaseT === undefined ? wallBase : Math.min(exactToFloat(wallBaseT + (t - wallAnchorT), false), Number.MAX_VALUE)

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
      monotonic: () => monoAtT(nowT),
      wall: () => wallAtT(nowT),
      timer: (_ms, run) => {
        armed = run
        return () => { armed = undefined }
      },
      turn: (run) => {
        pendingTurn = run
      },
    })
    const internal = clockInternals.get(controller)!

    const activeAtRaw = (raw: number): number => Math.min(internal.activeBase() + (raw - internal.resumeAnchor()), raw)

    /**
     * Least exact time `t >= nowT` where the active monotonic timeline reaches `due`, or `undefined` when none waits.
     * Searches ordered finite float64 raw readings (`<= 65` evaluations) and maps `raw` into `nowT` via
     * `floor_f64(t) >= raw` iff `t >= floatToExact(raw)`.
     */
    const waitT = (due: number | undefined): bigint | undefined => {
      if (due === undefined) return undefined
      const raw = firstFloatIn(monoAtT(nowT), (x) => activeAtRaw(x) >= due)
      return maxT(floatToExact(raw), nowT)
    }

    /**
     * Exact least time `t >= nowT` at which virtual wall time reaches `deadline`, or `undefined` when unreachable.
     * Exact closed form because `exactToFloat(n, false) >= d` iff `n >= floatToExact(d)` for every finite float64 `d`.
     */
    const reachT = (deadline: number | undefined): bigint | undefined => {
      if (deadline === undefined || wallBaseT === undefined) return undefined
      return maxT(wallAnchorT + (floatToExact(deadline) - wallBaseT), nowT)
    }

    /** Exact least time `t >= nowT` at which the next wait or deadline becomes eligible, or `undefined` when unreachable. */
    const nextWakeT = (): bigint | undefined => {
      const waitAt = waitT(internal.nextDue())
      const deadlineAt = reachT(internal.nextDeadline())
      if (waitAt === undefined) return deadlineAt
      if (deadlineAt === undefined) return waitAt
      return minT(waitAt, deadlineAt)
    }

    const withinLimit = (wakeT: bigint | undefined): wakeT is bigint =>
      wakeT !== undefined && (stepLimitT === undefined || wakeT <= stepLimitT)

    const stepOne = (): boolean => {
      if (pendingTurn) {
        const run = pendingTurn
        pendingTurn = undefined
        run()
        return true
      }
      if (armed) {
        const wakeT = nextWakeT()
        if (withinLimit(wakeT)) {
          if (!Number.isFinite(monoAtT(wakeT))) {
            throw new RangeError('TestClock cannot advance to a deadline beyond Number.MAX_VALUE')
          }
          const run = armed
          armed = undefined
          nowT = wakeT
          run()
          return true
        }
      }
      return false
    }

    const hasWorkUpTo = (): boolean => !internal.suspended() && withinLimit(nextWakeT())

    const guard = async <T>(work: () => Promise<T>): Promise<T> => {
      if (stepping) throw new Error('TestClock is already stepping; await the previous advance, next, or drain call first')
      stepping = true
      try {
        return await work()
      } finally {
        stepLimitT = undefined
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
    this.elapsed = () => monoAtT(nowT)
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
      // Advance by at least exact `ms` and, while active, to the first instant where active monotonic time reaches
      // `active + ms` (independent of queued callbacks); reject before mutating state if the endpoint reaches `>= 2^1024`.
      const exactT = nowT + floatToExact(ms)
      const targetT = internal.suspended() ? exactT : maxT(exactT, waitT(activeAtRaw(monoAtT(nowT)) + ms)!)
      if (!Number.isFinite(monoAtT(targetT))) {
        throw new RangeError(`TestClock.advance(${String(ms)}) would overflow virtual monotonic time`)
      }
      stepLimitT = targetT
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
      wallBase = toWall(next)
      wallBaseT = Number.isFinite(wallBase) ? floatToExact(wallBase) : undefined
      wallAnchorT = nowT
    }
  }
}
