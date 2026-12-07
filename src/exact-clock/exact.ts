// Package-internal exact arithmetic for binary64 millisecond inputs. One unit is 2^-1074 ms, so every finite
// JavaScript Number embeds without loss. Public Number observations are projections, never scheduling authority.

const buffer = new DataView(new ArrayBuffer(8))
const FRACTION_BITS = 52n
const HIDDEN = 1n << FRACTION_BITS
const FRACTION_MASK = HIDDEN - 1n
const SIGN = 1n << 63n
const LENGTH_BLOCK = 1n << 2048n
const LENGTH_STEPS = [1024n, 512n, 256n, 128n, 64n, 32n].map(bits => [bits, 1n << bits] as const)

/** Exact positive-integer bit length without allocating its binary string representation. */
const bitLength = (magnitude: bigint): number => {
  let length = 0
  // Removing a low block preserves the highest set bit. After this loop the residual has at most 2048 bits;
  // each descending threshold halves that upper bound, ending with a positive residual strictly below 2^32.
  while (magnitude >= LENGTH_BLOCK) { magnitude >>= 2048n; length += 2048 }
  for (const [bits, threshold] of LENGTH_STEPS) {
    if (magnitude >= threshold) { magnitude >>= bits; length += Number(bits) }
  }
  return length + 32 - Math.clz32(Number(magnitude))
}

/** Exact units in one millisecond. This is a binary64 embedding, not a decimal or physical-resolution claim. */
export const MS_UNIT = 1n << 1074n

/** The largest accepted exact monotonic coordinate or duration deadline. */
export const MAX_EXACT = ((1n << 53n) - 1n) << 2045n

/**
 * An internal source adapter: the key is a public Number projection of the value supplied by its exact reader.
 * ClockController selects the reader once, then uses the same scheduling kernel for either kind of source.
 * Keeping this registry private to the package avoids introducing a public BigInt time API in this prototype.
 */
export const exactMonotonicSources = new WeakMap<() => number, () => bigint>()

/** Embed a finite Number exactly, canonicalizing both zero signs. Reject non-finite source values. */
export const floatToExact = (value: number): bigint => {
  buffer.setFloat64(0, value)
  const bits = buffer.getBigUint64(0)
  const exponent = Number((bits >> FRACTION_BITS) & 0x7ffn)
  if (exponent === 0x7ff) throw new RangeError('Exact clock arithmetic requires a finite Number')
  const fraction = bits & FRACTION_MASK
  const magnitude = exponent === 0 ? fraction : (HIDDEN | fraction) << BigInt(exponent - 1)
  return (bits & SIGN) === 0n ? magnitude : -magnitude
}

/** Project exact units to binary64; `floor` selects downward rounding instead of nearest, ties to even. */
const project = (value: bigint, floor: boolean): number => {
  const negative = value < 0n
  const magnitude = negative ? -value : value
  let bits: bigint
  // Stryker disable next-line EqualityOperator: magnitude === HIDDEN encodes to the identical bit pattern (exp=1, frac=0) on both branches.
  if (magnitude < HIDDEN) {
    // Every integral number of units below the first normal value is an exactly representable subnormal.
    bits = magnitude
  } else {
    let shift = bitLength(magnitude) - 53
    let significand = magnitude >> BigInt(shift)
    const remainder = magnitude - (significand << BigInt(shift))
    if (floor) {
      if (negative && remainder !== 0n) significand++
    } else if (shift > 0) {
      const half = 1n << BigInt(shift - 1)
      if (remainder > half || (remainder === half && (significand & 1n) !== 0n)) significand++
    }
    if (significand === HIDDEN << 1n) {
      significand >>= 1n
      shift++
    }
    if (shift >= 2046) {
      // True downward projection saturates finite positive overflow; negative overflow has no finite lower bound.
      return floor && !negative ? Number.MAX_VALUE : negative ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY
    }
    bits = (BigInt(shift + 1) << FRACTION_BITS) | (significand - HIDDEN)
  }
  buffer.setBigUint64(0, negative ? SIGN | bits : bits)
  return buffer.getFloat64(0)
}

/** Correctly rounded nearest-even Number observation of an exact coordinate. */
export const exactToFloat = (value: bigint): number => project(value, false)

/** Greatest binary64 value no greater than the exact coordinate, including the directed overflow cases. */
export const exactToFloor = (value: bigint): number => project(value, true)
