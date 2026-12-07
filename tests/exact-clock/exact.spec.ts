import { describe, expect, it } from 'vitest'
import { exactToFloat, exactToFloor, floatToExact, MAX_EXACT, MS_UNIT } from '../../src/exact-clock/exact.ts'

describe('exact binary64 millisecond arithmetic', () => {
  it('embeds known rationals and every finite power of two without changing their values', () => {
    expect(floatToExact(0.1)).toBe(3602879701896397n << 1019n)
    expect(floatToExact(0.3)).toBe(5404319552844595n << 1020n)
    expect(floatToExact(Number.MIN_VALUE)).toBe(1n)
    expect(floatToExact(Number.MAX_VALUE)).toBe(MAX_EXACT)
    for (let exponent = -1074; exponent <= 1023; exponent++) {
      const number = 2 ** exponent
      const integer = 1n << BigInt(exponent + 1074)
      for (const sign of [1, -1] as const) {
        expect(floatToExact(sign * number)).toBe(BigInt(sign) * integer)
        expect(exactToFloat(BigInt(sign) * integer)).toBe(sign * number)
        expect(exactToFloor(BigInt(sign) * integer)).toBe(sign * number)
      }
    }
  })

  it('uses even ties for observations and downward rounding for wall projections', () => {
    const ulp = 1n << 1022n
    const half = ulp >> 1n
    expect(exactToFloat(MS_UNIT + half - 1n)).toBe(1)
    expect(exactToFloat(MS_UNIT + half)).toBe(1)
    expect(exactToFloat(MS_UNIT + half + 1n)).toBe(1 + 2 ** -52)
    expect(exactToFloat(MS_UNIT + ulp + half)).toBe(1 + 2 ** -51)
    expect(exactToFloat(-MS_UNIT - half)).toBe(-1)
    expect(exactToFloor(MS_UNIT + half)).toBe(1)
    expect(exactToFloor(-MS_UNIT - half)).toBe(-1 - 2 ** -52)
    expect(exactToFloor(-MS_UNIT - 1n)).toBe(-1 - 2 ** -52)
    // Shift === 0 odd significand in [2^-1022, 2^-1021) must not round up.
    const smallestNormalOdd = 2 ** -1022 * (1 + Number.EPSILON)
    expect(exactToFloat(floatToExact(smallestNormalOdd))).toBe(smallestNormalOdd)
    // Significand carry across a power-of-two boundary (significand === 2^53 -> shift++, significand >>= 1).
    expect(exactToFloat(2n * MS_UNIT - 1n)).toBe(2)
    expect(exactToFloor(-(2n * MS_UNIT - 1n))).toBe(-2)
  })

  it('handles signed overflow at the actual nearest-even and downward boundaries', () => {
    const halfUlp = 1n << 2044n
    expect(exactToFloat(MAX_EXACT + halfUlp - 1n)).toBe(Number.MAX_VALUE)
    expect(exactToFloat(MAX_EXACT + halfUlp)).toBe(Number.POSITIVE_INFINITY)
    expect(exactToFloat(-MAX_EXACT - halfUlp + 1n)).toBe(-Number.MAX_VALUE)
    expect(exactToFloat(-MAX_EXACT - halfUlp)).toBe(Number.NEGATIVE_INFINITY)
    expect(exactToFloor(MAX_EXACT + 1n)).toBe(Number.MAX_VALUE)
    expect(exactToFloor(MAX_EXACT * 2n)).toBe(Number.MAX_VALUE)
    expect(exactToFloor(-MAX_EXACT - 1n)).toBe(Number.NEGATIVE_INFINITY)
    expect(exactToFloor(-MAX_EXACT * 2n)).toBe(Number.NEGATIVE_INFINITY)
  })

  it('canonicalizes signed zero and rejects values without a finite exact embedding', () => {
    expect(floatToExact(-0)).toBe(0n)
    expect(Object.is(exactToFloat(0n), 0)).toBe(true)
    expect(Object.is(exactToFloor(0n), 0)).toBe(true)
    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => floatToExact(invalid)).toThrow(/finite Number/)
    }
  })
})
