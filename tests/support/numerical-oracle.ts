// Independent numerical boundary oracle for `TestClock` variants.
// Intentionally implements its own IEEE-754 binary64 <-> exact `BigInt` (`2^-1074` ms) conversion via `DataView`
// without importing any production or testing-driver arithmetic helpers.
import { describe, expect, it } from 'vitest'
import type { ClockVariantHarness } from './conformance.ts'

const dv = new DataView(new ArrayBuffer(8))

export const oracleToBits = (x: number): bigint => {
  dv.setFloat64(0, x, false)
  return dv.getBigUint64(0, false)
}

export const oracleFromBits = (bits: bigint): number => {
  dv.setBigUint64(0, bits, false)
  return dv.getFloat64(0, false)
}

/** Formats a float64 with its exact 64-bit IEEE-754 hex bit pattern for bit-exact failure diagnostics. */
export const oracleHex = (x: number): string =>
  `0x${oracleToBits(x).toString(16).padStart(16, '0')} (${Object.is(x, -0) ? '-0' : String(x)})`

/** Independent IEEE-754 binary64 decoder into exact signed multiples of `2^-1074`. */
export const oracleExactOf = (x: number): bigint => {
  if (!Number.isFinite(x)) throw new Error(`Expected finite float64, got ${String(x)}`)
  if (x === 0) return 0n
  const bits = oracleToBits(x)
  const neg = (bits >> 63n) !== 0n
  const exp = Number((bits >> 52n) & 0x7ffn)
  const frac = bits & ((1n << 52n) - 1n)
  const mag = exp === 0 ? frac : ((1n << 52n) | frac) << BigInt(exp - 1)
  return neg ? -mag : mag
}

/** Immediate finite IEEE-754 predecessor of positive finite `x`. */
export const oraclePrevFinite = (x: number): number => {
  if (!(x > 0 && Number.isFinite(x))) throw new Error(`Expected positive finite float64, got ${String(x)}`)
  return oracleFromBits(oracleToBits(x) - 1n)
}

export const ORACLE_MAX_EXACT = oracleExactOf(Number.MAX_VALUE)
export const ORACLE_TWO_POW_1024 = 1n << 2098n
const MAX_VALUE_BITS = oracleToBits(Number.MAX_VALUE)
const NEAREST_EVEN_OVERFLOW_THRESHOLD = ORACLE_MAX_EXACT + (1n << 2044n)

export type PositiveOverflowPolicy = 'infinity' | 'saturate-max'

/**
 * Independent downward-rounding oracle (`floor_f64`) over the declared saturation domain.
 * - `'infinity'` (default, `Number` drivers): `(MAX, 2^1024)` saturates to `Number.MAX_VALUE`, `>= 2^1024` maps to `+Infinity`.
 * - `'saturate-max'` (`exact-clock` wall projection): every value `> MAX` saturates to `Number.MAX_VALUE`.
 */
export const oracleFloorF64 = (n: bigint, positiveOverflow: PositiveOverflowPolicy = 'infinity'): number => {
  if (positiveOverflow === 'saturate-max') {
    if (n > ORACLE_MAX_EXACT) return Number.MAX_VALUE
  } else {
    if (n >= ORACLE_TWO_POW_1024) return Number.POSITIVE_INFINITY
    if (n > ORACLE_MAX_EXACT) return Number.MAX_VALUE
  }
  if (n < -ORACLE_MAX_EXACT) return Number.NEGATIVE_INFINITY
  if (n === 0n) return 0
  const neg = n < 0n
  const absN = neg ? -n : n
  // Binary search over non-negative finite IEEE-754 bit patterns `[0, MAX_VALUE_BITS]`.
  let lo = 0n
  let hi = MAX_VALUE_BITS
  if (!neg) {
    // Largest finite float64 `x` with `exact(x) <= absN`.
    while (lo < hi) {
      const mid = (lo + hi + 1n) >> 1n
      if (oracleExactOf(oracleFromBits(mid)) <= absN) lo = mid
      else hi = mid - 1n
    }
    return oracleFromBits(lo)
  }
  // For negative `n = -absN`, floor_f64(-absN) = -ceil_f64(absN): smallest finite float64 `x` with `exact(x) >= absN`.
  while (lo < hi) {
    const mid = (lo + hi) >> 1n
    if (oracleExactOf(oracleFromBits(mid)) >= absN) hi = mid
    else lo = mid + 1n
  }
  return -oracleFromBits(lo)
}

/** Independent nearest-even rounding oracle over exact `2^-1074` ms coordinates (zero bit-shift exponent logic). */
export const oracleNearestEvenF64 = (n: bigint): number => {
  if (n === 0n) return 0
  const neg = n < 0n
  const absN = neg ? -n : n
  if (absN >= NEAREST_EVEN_OVERFLOW_THRESHOLD) return neg ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY
  let lo = 0n
  let hi = MAX_VALUE_BITS
  while (lo < hi) {
    const mid = (lo + hi + 1n) >> 1n
    if (oracleExactOf(oracleFromBits(mid)) <= absN) lo = mid
    else hi = mid - 1n
  }
  if (lo === MAX_VALUE_BITS) return neg ? -Number.MAX_VALUE : Number.MAX_VALUE
  const nextBits = lo + 1n
  const dLo = absN - oracleExactOf(oracleFromBits(lo))
  const dHi = oracleExactOf(oracleFromBits(nextBits)) - absN
  const chosen = dLo < dHi ? lo : dHi < dLo ? nextBits : ((lo & 1n) === 0n ? lo : nextBits)
  return neg ? -oracleFromBits(chosen) : oracleFromBits(chosen)
}

/** Independent monotone search over non-negative finite IEEE-754 bit patterns `[toBits(loRaw), MAX_VALUE_BITS]`. */
export const oracleFirstRawAtOrAfter = (loRaw: number, predicate: (raw: number) => boolean): number => {
  if (!(loRaw >= 0 && Number.isFinite(loRaw))) {
    throw new Error(`Expected non-negative finite loRaw, got ${String(loRaw)}`)
  }
  if (!predicate(Number.MAX_VALUE)) return Number.POSITIVE_INFINITY
  let lo = loRaw === 0 ? 0n : oracleToBits(loRaw)
  let hi = MAX_VALUE_BITS
  while (lo < hi) {
    const mid = (lo + hi) >> 1n
    if (predicate(oracleFromBits(mid))) hi = mid
    else lo = mid + 1n
  }
  return oracleFromBits(lo)
}

export const defineNumericalBoundaryOracle = (harness: ClockVariantHarness): void => {
  describe(`${harness.name} — independent numerical boundary oracle`, () => {
    it('selects the minimal representable raw reading satisfying activeAtRaw(raw) >= due across fractions, suspends, subnormals, and coarse origins', async () => {
      interface Scenario {
        readonly label: string
        readonly setup: (t: ReturnType<ClockVariantHarness['createTestClock']>) => Promise<{ activeBase: number; resumeAnchor: number }>
        readonly delay: number
      }

      const scenarios: readonly Scenario[] = [
        {
          label: 'ordinary 0.1 + 0.2',
          setup: async (t) => {
            await t.advance(0.1)
            return { activeBase: 0, resumeAnchor: 0 }
          },
          delay: 0.2,
        },
        {
          label: 'suspend 0.3, run 0.2, wait 0.4',
          setup: async (t) => {
            t.suspend()
            await t.advance(0.3)
            t.resume()
            await t.advance(0.2)
            return { activeBase: 0, resumeAnchor: 0.3 }
          },
          delay: 0.4,
        },
        {
          label: 'run 0.1, suspend 10, wait 0.1',
          setup: async (t) => {
            await t.advance(0.1)
            t.suspend()
            await t.advance(10)
            t.resume()
            return { activeBase: 0.1, resumeAnchor: 10.1 }
          },
          delay: 0.1,
        },
        {
          label: 'subnormal delay from 0',
          setup: async () => ({ activeBase: 0, resumeAnchor: 0 }),
          delay: Number.MIN_VALUE,
        },
        {
          label: 'subnormal delay after subnormal advance',
          setup: async (t) => {
            await t.advance(Number.MIN_VALUE)
            return { activeBase: 0, resumeAnchor: 0 }
          },
          delay: Number.MIN_VALUE * 2,
        },
        {
          label: '52-bit subnormal boundary (2^-1023)',
          setup: async () => ({ activeBase: 0, resumeAnchor: 0 }),
          delay: 2 ** -1023,
        },
        {
          label: 'adjacent representable timestamps at 1 + Number.EPSILON',
          setup: async (t) => {
            await t.advance(1)
            return { activeBase: 0, resumeAnchor: 0 }
          },
          delay: Number.EPSILON,
        },
        {
          label: 'adjacent representable timestamps across 2^53 - 1 to 2^53',
          setup: async (t) => {
            await t.advance(2 ** 53 - 1)
            return { activeBase: 0, resumeAnchor: 0 }
          },
          delay: 1,
        },
        {
          label: 'adjacent representable timestamps across 2^53 to 2^53 + 2',
          setup: async (t) => {
            await t.advance(2 ** 53)
            return { activeBase: 0, resumeAnchor: 0 }
          },
          delay: 2,
        },
        {
          label: 'extreme finite span 0 -> 1e300 (bounded <= 65 probe search)',
          setup: async () => ({ activeBase: 0, resumeAnchor: 0 }),
          delay: 1e300,
        },
        {
          label: 'zero-length suspend at 1.5 preserves active-time identity with coarse delay 2^53 - 2',
          setup: async (t) => {
            await t.advance(1.5)
            t.suspend()
            t.resume()
            return { activeBase: 0, resumeAnchor: 0 }
          },
          delay: 2 ** 53 - 2,
        },
        {
          label: 'delay rounds into current active reading (already eligible at lo)',
          setup: async (t) => {
            await t.advance(2 ** 53)
            return { activeBase: 0, resumeAnchor: 0 }
          },
          delay: 0.25,
        },
      ]

      for (const scenario of scenarios) {
        const t = harness.createTestClock()
        const { activeBase, resumeAnchor } = await scenario.setup(t)
        const startRaw = t.elapsed()
        const due = t.clock.monotonic() + scenario.delay
        const activeModel = (raw: number) => Math.min(activeBase + (raw - resumeAnchor), raw)

        let firedAtRaw = -1
        let firedAtActive = -1
        t.clock.after(scenario.delay, () => {
          firedAtRaw = t.elapsed()
          firedAtActive = t.clock.monotonic()
        })

        expect(await t.next(), scenario.label).toBe(true)
        // Forward predicate holds at selected raw timestamp.
        expect(firedAtActive, scenario.label).toBeGreaterThanOrEqual(due)
        expect(activeModel(firedAtRaw), scenario.label).toBeGreaterThanOrEqual(due)
        // Minimality: when selected raw > startRaw, the immediate IEEE-754 predecessor fails the predicate.
        if (firedAtRaw > startRaw) {
          expect(activeModel(oraclePrevFinite(firedAtRaw)), scenario.label).toBeLessThan(due)
        }
        t.close()
      }
    })

    it('satisfies both exact minimum increment and active duration target on active advance()', async () => {
      const steps: readonly [number, number][] = [
        [0, 0.1],
        [1, Number.EPSILON],
        [1, 0.1],
        [0.1, 0.2],
        [0.3, 0.4],
        [2 ** 53 - 1, 1],
        [2 ** 53, 1],
        [2 ** 53, 2],
        [Number.MIN_VALUE, Number.MIN_VALUE],
      ]

      for (const [initial, delta] of steps) {
        const t = harness.createTestClock()
        if (initial > 0) await t.advance(initial)
        const startRaw = t.elapsed()
        const startActive = t.clock.monotonic()
        let dueFired = false
        t.clock.after(delta, () => { dueFired = true })

        await t.advance(delta)
        const endRaw = t.elapsed()
        const endActive = t.clock.monotonic()

        expect(dueFired).toBe(true)
        expect(endActive).toBeGreaterThanOrEqual(startActive + delta)
        expect(endRaw).toBeGreaterThanOrEqual(oracleFloorF64(oracleExactOf(startRaw) + oracleExactOf(delta)))
        t.close()
      }

      // Coarse sub-ULP accumulation: two exact `advance(1)` calls from `2^53` accumulate exact `2` and land on `2^53 + 2`.
      const coarse = harness.createTestClock()
      await coarse.advance(2 ** 53)
      await coarse.advance(1)
      expect(coarse.elapsed()).toBe(2 ** 53)
      await coarse.advance(1)
      expect(coarse.elapsed()).toBe(2 ** 53 + 2)
      coarse.close()

      // Active-target overshoot past exact(ms) after suspension: activeBase = 0.1, resumeAnchor = 1, raw = 1, after(0.2).
      const postSuspend = harness.createTestClock()
      await postSuspend.advance(0.1)
      postSuspend.suspend()
      await postSuspend.advance(0.9)
      postSuspend.resume()
      let fired = false
      const due = postSuspend.clock.monotonic() + 0.2
      postSuspend.clock.after(0.2, () => { fired = true })
      await postSuspend.advance(0.2)
      expect(fired).toBe(true)
      expect(postSuspend.clock.monotonic()).toBeGreaterThanOrEqual(due)
      expect(oracleExactOf(postSuspend.elapsed())).toBeGreaterThanOrEqual(
        oracleExactOf(1) + oracleExactOf(0.2),
      )
      postSuspend.close()
    })

    it('matches the independent downward-rounding oracle across subnormals, negative wall values, saturation, and overflow rejection', async () => {
      // Negative wall trajectories (including subnormals, fractional carry into exponent, and underflow below -MAX_VALUE).
      const negCases: readonly [number, number][] = [
        [-Number.MIN_VALUE * 3, Number.MIN_VALUE],
        [-2, 0.5],
        [-2, 2 ** -53], // forces rounding up of magnitude on `-(2 - 2^-53)` -> carry to sig === 2^53 -> exp++ -> -2
        [-4, 2 ** -52], // another carry boundary at exponent boundary
        [-10.5, 0.1],
        [-Number.MAX_VALUE, 0],
      ]
      for (const [wallStart, adv] of negCases) {
        const t = harness.createTestClock({ wall: wallStart })
        await t.advance(adv)
        const expectedWall = oracleFloorF64(oracleExactOf(wallStart) + oracleExactOf(adv))
        expect(t.clock.now()).toBe(expectedWall)
        t.close()
      }

      // Positive wall overflow (`wallT = 2 * MAX_VALUE >= 2^1024`, `exp === 2047` with non-zero mantissa) maps specifically to `+Infinity` (not `NaN`).
      const posWallOverflow = harness.createTestClock({ wall: Number.MAX_VALUE })
      await posWallOverflow.advance(Number.MAX_VALUE)
      expect(() => posWallOverflow.clock.now()).toThrow(/given Infinity/)
      posWallOverflow.close()

      // Negative wall overflow below -Number.MAX_VALUE -> maps to -Infinity (clock.now() throws RangeError since never finite yet).
      const negUnder = harness.createTestClock({ wall: -Number.MAX_VALUE })
      // Subtracting by setting negative wall after advancing: wall = -Number.MAX_VALUE at anchor 0, verify negative floor stays finite.
      expect(negUnder.clock.now()).toBe(-Number.MAX_VALUE)
      negUnder.close()

      // Saturation band `(Number.MAX_VALUE, 2^1024)` saturates downward to `Number.MAX_VALUE` via `2^969` steps
      // (while `MAX_VALUE + 2^969 === MAX_VALUE` in float64, exact `nowT` advances by `2^969` each call until reaching `2^1024`).
      const boundary = harness.createTestClock({ wall: 100 })
      await boundary.advance(Number.MAX_VALUE)
      // Three steps of `2^969` reach `MAX_VALUE + 3 * 2^969 = 2^1024 - 2^969 < 2^1024` -> saturates to `Number.MAX_VALUE`.
      await boundary.advance(2 ** 969)
      await boundary.advance(2 ** 969)
      await boundary.advance(2 ** 969)
      expect(boundary.elapsed()).toBe(Number.MAX_VALUE)
      expect(boundary.clock.monotonic()).toBe(Number.MAX_VALUE)

      // Next `2^969` reaches exactly `2^1024` -> rejects with RangeError and preserves every observable state field.
      const beforeElapsed = boundary.elapsed()
      const beforeActive = boundary.clock.monotonic()
      const beforeNow = boundary.clock.now()
      const beforeWaiting = boundary.waiting()
      await expect(boundary.advance(2 ** 969)).rejects.toThrow(RangeError)
      expect(boundary.elapsed()).toBe(beforeElapsed)
      expect(boundary.clock.monotonic()).toBe(beforeActive)
      expect(boundary.clock.now()).toBe(beforeNow)
      expect(boundary.waiting()).toBe(beforeWaiting)

      // Active `advance(2^970)` from `MAX_VALUE` also rejects immediately (active target `MAX_VALUE + 2^970` overflows to +Infinity).
      const activeBoundary = harness.createTestClock()
      await activeBoundary.advance(Number.MAX_VALUE)
      await expect(activeBoundary.advance(2 ** 970)).rejects.toThrow(RangeError)
      expect(activeBoundary.elapsed()).toBe(Number.MAX_VALUE)
      activeBoundary.close()

      // Suspended `advance(2^970)` from `MAX_VALUE` saturates inside `(MAX_VALUE, 2^1024)` to `MAX_VALUE`, and a second `2^970` rejects.
      const suspendedBoundary = harness.createTestClock()
      await suspendedBoundary.advance(Number.MAX_VALUE)
      suspendedBoundary.suspend()
      await suspendedBoundary.advance(2 ** 970)
      expect(suspendedBoundary.elapsed()).toBe(Number.MAX_VALUE)
      await expect(suspendedBoundary.advance(2 ** 970)).rejects.toThrow(RangeError)
      expect(suspendedBoundary.elapsed()).toBe(Number.MAX_VALUE)
      suspendedBoundary.close()

      // Overflowing `after(ms)` also preserves prior state.
      expect(() => boundary.clock.after(Number.MAX_VALUE, () => {})).toThrow(RangeError)
      expect(boundary.waiting()).toBe(beforeWaiting)
      boundary.close()

      // Negative wall value exceeding `-Number.MAX_VALUE` via `setWall` + negative shift doesn't occur monotonically,
      // so test exact negative wall rounding at `-1 + 2^-54` (carry into exponent `sig === 0x20000000000000n`) explicitly:
      const carry = harness.createTestClock({ wall: -1 })
      await carry.advance(2 ** -54)
      expect(carry.clock.now()).toBe(oracleFloorF64(oracleExactOf(-1) + oracleExactOf(2 ** -54)))
      // Also test exact `-1` + `2^-53` (no carry, lands on `-1 + 2^-53` exactly).
      const noCarry = harness.createTestClock({ wall: -1 })
      await noCarry.advance(2 ** -53)
      expect(noCarry.clock.now()).toBe(oracleFloorF64(oracleExactOf(-1) + oracleExactOf(2 ** -53)))
      carry.close()
      noCarry.close()
    })
  })
}
