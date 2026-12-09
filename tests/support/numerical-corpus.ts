// Compact, deterministic, independently rational-certified numerical corpus for `@apackdev/clock` profiles.
//
// Complements `numerical-oracle.ts` (basic single-crossing / projection / saturation checks) with:
//   1. Multiple suspension transitions within one numerical history (including zero-span suspends).
//   2. Continuation beyond crossings, verifying future trajectories remain bit-exact.
//   3. Competing duration and wall candidates: at every `next()`, independently computes every still-pending
//      candidate's first eligible coordinate and certifies none is strictly earlier.
//   4. All five numerical regimes: ordinary fractional, subnormal, exponent-transition, coarse-origin, and very large finite.
//   5. Explicit distinction between strict-future crossings (predecessor must be ineligible) and already-eligible
//      lower bounds (no time moves, predecessor check not applied), with equal-time ticket arbitration checked separately.
//
// Zero imports from production or driver arithmetic helpers; every expectation is derived from `numerical-oracle.ts`.
import { describe, expect, it } from 'vitest'
import type { ClockVariantHarness, VariantTestClock } from './conformance.ts'
import {
  oracleExactOf,
  oracleFirstRawAtOrAfter,
  oracleFloorF64,
  oracleFromBits,
  oracleHex,
  oracleNearestEvenF64,
  oraclePrevFinite,
  oracleToBits,
} from './numerical-oracle.ts'

export type CorpusProfile = 'number' | 'exact'

export type CorpusRegime =
  | 'ordinary-fractional'
  | 'subnormal'
  | 'exponent-transition'
  | 'coarse-origin'
  | 'very-large-finite'
  | 'mixed-seeded'

export type CorpusOp =
  | { readonly kind: 'advance'; readonly ms: number; readonly opId?: string }
  | { readonly kind: 'suspend'; readonly opId?: string }
  | { readonly kind: 'resume'; readonly opId?: string }
  | { readonly kind: 'setWall'; readonly wall: number; readonly opId?: string }
  | { readonly kind: 'observe'; readonly opId?: string }
  | { readonly kind: 'after'; readonly id: string; readonly ms: number; readonly opId?: string }
  | { readonly kind: 'until'; readonly id: string; readonly target: number; readonly opId?: string }
  | {
      readonly kind: 'next'
      readonly opId?: string
      readonly checkTieArbitration?: boolean
      readonly expectTiedIds?: readonly string[]
      readonly expectCrossingKind?: 'already-eligible' | 'strict-future'
      readonly expectWinner?: string
    }

export type HarnessScopeReason = 'invalid-history' | 'unsupported-observation-protocol'

/**
 * Thrown when a history violates the black-box harness's shape or observation protocol (a harness scope error,
 * never a clock contract failure). Committed positive corpus histories still visibly fail the test if thrown, while
 * the trace reducer never substitutes a scope error for a real contract failure.
 */
export class HarnessScopeError extends Error {
  readonly reason: HarnessScopeReason
  constructor(reason: HarnessScopeReason, message: string) {
    super(`[scope:${reason}] ${message}`)
    this.name = 'HarnessScopeError'
    this.reason = reason
  }
}

export type CorpusFailureInvariant =
  | 'post-after-dispatch-count'
  | 'post-after-elapsed'
  | 'post-after-monotonic'
  | 'post-after-waiting'
  | 'post-until-dispatch-count'
  | 'post-until-elapsed'
  | 'post-until-monotonic'
  | 'post-until-waiting'
  | 'observe-wall'
  | 'post-observe-dispatch-count'
  | 'post-observe-elapsed'
  | 'post-observe-monotonic'
  | 'post-observe-waiting'
  | 'post-suspend-dispatch-count'
  | 'post-suspend-elapsed'
  | 'post-suspend-monotonic'
  | 'post-suspend-waiting'
  | 'post-resume-dispatch-count'
  | 'post-resume-elapsed'
  | 'post-resume-monotonic'
  | 'post-resume-waiting'
  | 'post-setWall-dispatch-count'
  | 'post-setWall-elapsed'
  | 'post-setWall-monotonic'
  | 'post-setWall-waiting'
  | 'advance-sequence'
  | 'advance-callback-elapsed'
  | 'advance-callback-active'
  | 'advance-callback-wall'
  | 'post-advance-elapsed'
  | 'post-advance-monotonic'
  | 'post-advance-wall'
  | 'post-advance-waiting'
  | 'next-idle-return'
  | 'next-idle-dispatch-count'
  | 'next-idle-elapsed'
  | 'next-idle-monotonic'
  | 'next-idle-waiting'
  | 'next-dispatch-return'
  | 'next-dispatch-count'
  | 'next-unknown-id'
  | 'crossing-minimum'
  | 'crossing-elapsed'
  | 'crossing-active'
  | 'crossing-wall'
  | 'crossing-entry-unresolved'
  | 'crossing-entry-target'
  | 'crossing-kind'
  | 'crossing-strict-future-advance'
  | 'crossing-predecessor'
  | 'crossing-lower-bound-t'
  | 'crossing-lower-bound-elapsed'
  | 'tie-coverage'
  | 'arbitration-winner'
  | 'expected-winner'
  | 'post-next-elapsed'
  | 'post-next-monotonic'
  | 'post-next-wall'
  | 'post-next-waiting'

export interface CorpusFailureIdentity {
  readonly profile: CorpusProfile
  readonly invariant: CorpusFailureInvariant
  readonly opId: string
  readonly subjectIds: readonly string[]
}

export const sameFailureIdentity = (a: CorpusFailureIdentity, b: CorpusFailureIdentity): boolean =>
  a.profile === b.profile
  && a.invariant === b.invariant
  && a.opId === b.opId
  && a.subjectIds.length === b.subjectIds.length
  && a.subjectIds.every((id, i) => id === b.subjectIds[i])

export class CorpusFailureError extends Error {
  readonly identity: CorpusFailureIdentity
  readonly reducedHistory?: CorpusHistory
  readonly opIndex?: number
  constructor(
    identity: CorpusFailureIdentity,
    message: string,
    reducedHistory?: CorpusHistory,
    opIndex?: number,
  ) {
    super(message)
    this.name = 'CorpusFailureError'
    this.identity = identity
    if (reducedHistory !== undefined) this.reducedHistory = reducedHistory
    if (opIndex !== undefined) this.opIndex = opIndex
  }
}

const formatIdentity = (id: CorpusFailureIdentity): string =>
  `profile=${id.profile} invariant=${id.invariant} opId=${id.opId} subjects=${JSON.stringify(id.subjectIds)}`

const failCorpus = (identity: CorpusFailureIdentity, message: string): never => {
  throw new CorpusFailureError(identity, `[${formatIdentity(identity)}] ${message}`)
}

const assertCorpus = (identity: CorpusFailureIdentity, condition: boolean, message: string): void => {
  if (!condition) failCorpus(identity, message)
}

const assertCorpusEq = <T>(identity: CorpusFailureIdentity, actual: T, expected: T, message: string): void => {
  if (!Object.is(actual, expected)) failCorpus(identity, `${message} (expected ${String(expected)}, got ${String(actual)})`)
}

export interface CorpusHistory {
  readonly id: string
  readonly regime: CorpusRegime
  readonly seed?: number
  readonly initialWall?: number
  readonly ops: readonly CorpusOp[]
}

export interface DeadlineTestClock extends VariantTestClock {
  readonly clock: VariantTestClock['clock'] & {
    readonly until: (time: number, run: () => void) => () => void
  }
}

export interface CorpusHarness {
  readonly name: string
  readonly profile: CorpusProfile
  readonly supportsWall: boolean
  readonly createTestClock: (options?: { readonly wall?: number }) => VariantTestClock | DeadlineTestClock
}

interface FiredEvent {
  readonly id: string
  readonly elapsed: number
  readonly active: number
  readonly wall: number
}

type BaseCandidate =
  | { readonly kind: 'wait'; readonly id: string }
  | { readonly kind: 'deadline'; readonly id: string; readonly target: number }

interface Certificate<C extends BaseCandidate = BaseCandidate> {
  readonly candidate: C
  readonly firstT: bigint
  readonly crossingKind: 'already-eligible' | 'strict-future'
}

interface ProfileOracle {
  nowT: bigint
  isSuspended(): boolean
  hasDeadlines(): boolean
  hasUnresolvedDeadline(id: string): boolean
  hasPendingUncoupledOp(): string | undefined
  waitingCount(): number
  elapsedAt(t: bigint): number
  activeAt(t: bigint): number
  currentActive(): number
  effectiveSaidAt(t: bigint): number
  observeWallAt(t: bigint): number
  observeCheckpoint(): number
  after(id: string, ms: number, opId: string): void
  until(id: string, target: number): void
  suspend(): void
  resume(): void
  setWall(wall: number): void
  advanceEndpoint(ms: number): bigint
  allCertificates(): readonly Certificate[]
  assertStrictFuturePredecessor(
    cert: Certificate,
    minT: bigint,
    idFor: (invariant: CorpusFailureInvariant, subjects: readonly string[]) => CorpusFailureIdentity,
    ctx: (detail: string) => string,
  ): void
  pickArbitrationWinnerAt(minT: bigint): { readonly id: string }
  removeById(id: string): void
}

const encodeBitsHex = (x: number): string => `0x${oracleToBits(x).toString(16).padStart(16, '0')}`
const decodeBitsHex = (hex: string): number => {
  if (!/^0x[0-9a-f]{16}$/i.test(hex)) throw new Error(`Invalid IEEE-754 hex bit pattern: ${hex}`)
  return oracleFromBits(BigInt(hex))
}

const assignStableOpIds = (history: CorpusHistory): CorpusHistory => ({
  ...history,
  ops: history.ops.map((op, i) => (op.opId !== undefined ? op : { ...op, opId: `op#${i}` })),
})

/** Serializes a corpus history with bit-exact 64-bit IEEE-754 hex encodings for every numeric input (including initialWall). */
export const serializeHistory = (history: CorpusHistory): string => {
  const stable = assignStableOpIds(history)
  return JSON.stringify({
    id: stable.id,
    regime: stable.regime,
    ...(stable.seed !== undefined ? { seed: stable.seed } : {}),
    initialWallHex: encodeBitsHex(stable.initialWall ?? 0),
    ops: stable.ops.map((op) => {
      switch (op.kind) {
        case 'advance': return { kind: 'advance', opId: op.opId, msHex: encodeBitsHex(op.ms) }
        case 'setWall': return { kind: 'setWall', opId: op.opId, wallHex: encodeBitsHex(op.wall) }
        case 'after': return { kind: 'after', opId: op.opId, id: op.id, msHex: encodeBitsHex(op.ms) }
        case 'until': return { kind: 'until', opId: op.opId, id: op.id, targetHex: encodeBitsHex(op.target) }
        case 'next': return {
          kind: 'next',
          opId: op.opId,
          ...(op.checkTieArbitration ? { checkTieArbitration: true } : {}),
          ...(op.expectTiedIds ? { expectTiedIds: [...op.expectTiedIds] } : {}),
          ...(op.expectCrossingKind ? { expectCrossingKind: op.expectCrossingKind } : {}),
          ...(op.expectWinner !== undefined ? { expectWinner: op.expectWinner } : {}),
        }
        case 'observe': return { kind: 'observe', opId: op.opId }
        case 'suspend': return { kind: 'suspend', opId: op.opId }
        case 'resume': return { kind: 'resume', opId: op.opId }
      }
    }),
  }, null, 2)
}

/** Deserializes a bit-exact JSON replay artifact back into an executable `CorpusHistory`. */
export const deserializeHistory = (serialized: string): CorpusHistory => {
  const raw = JSON.parse(serialized) as {
    id: string
    regime: CorpusRegime
    seed?: number
    initialWallHex: string
    ops: Array<Record<string, unknown>>
  }
  const ops: CorpusOp[] = raw.ops.map((o) => {
    const opId = typeof o.opId === 'string' ? o.opId : undefined
    const opIdField = opId !== undefined ? { opId } : {}
    switch (o.kind) {
      case 'advance': return { kind: 'advance', ms: decodeBitsHex(String(o.msHex)), ...opIdField }
      case 'setWall': return { kind: 'setWall', wall: decodeBitsHex(String(o.wallHex)), ...opIdField }
      case 'after': return { kind: 'after', id: String(o.id), ms: decodeBitsHex(String(o.msHex)), ...opIdField }
      case 'until': return { kind: 'until', id: String(o.id), target: decodeBitsHex(String(o.targetHex)), ...opIdField }
      case 'next': return {
        kind: 'next',
        ...opIdField,
        ...(o.checkTieArbitration === true ? { checkTieArbitration: true } : {}),
        ...(Array.isArray(o.expectTiedIds) ? { expectTiedIds: o.expectTiedIds.map(String) } : {}),
        ...(o.expectCrossingKind === 'already-eligible' || o.expectCrossingKind === 'strict-future'
          ? { expectCrossingKind: o.expectCrossingKind } : {}),
        ...(typeof o.expectWinner === 'string' ? { expectWinner: o.expectWinner } : {}),
      }
      case 'observe': return { kind: 'observe', ...opIdField }
      case 'suspend': return { kind: 'suspend', ...opIdField }
      case 'resume': return { kind: 'resume', ...opIdField }
      default: throw new Error(`Unknown serialized op kind: ${String(o.kind)}`)
    }
  })
  return {
    id: raw.id,
    regime: raw.regime,
    ...(raw.seed !== undefined ? { seed: raw.seed } : {}),
    initialWall: decodeBitsHex(raw.initialWallHex),
    ops,
  }
}

const formatOp = (op: CorpusOp): string => {
  const tag = op.opId !== undefined ? `[${op.opId}] ` : ''
  switch (op.kind) {
    case 'advance': return `${tag}advance(${oracleHex(op.ms)})`
    case 'setWall': return `${tag}setWall(${oracleHex(op.wall)})`
    case 'observe': return `${tag}observe()`
    case 'after': return `${tag}after(${JSON.stringify(op.id)}, ${oracleHex(op.ms)})`
    case 'until': return `${tag}until(${JSON.stringify(op.id)}, ${oracleHex(op.target)})`
    case 'next': {
      const parts: string[] = []
      if (op.checkTieArbitration) parts.push('checkTie')
      if (op.expectTiedIds) parts.push(`tied=${JSON.stringify(op.expectTiedIds)}`)
      if (op.expectCrossingKind) parts.push(`kind=${op.expectCrossingKind}`)
      if (op.expectWinner) parts.push(`winner=${JSON.stringify(op.expectWinner)}`)
      return parts.length > 0 ? `${tag}next(${parts.join(', ')})` : `${tag}next()`
    }
    case 'suspend': return `${tag}suspend()`
    case 'resume': return `${tag}resume()`
  }
}

const formatTrace = (history: CorpusHistory, upToIndex: number): string =>
  history.ops.slice(0, upToIndex + 1).map((op, i) => `  #${i}: ${formatOp(op)}`).join('\n')

const failContext = (history: CorpusHistory, profile: CorpusProfile, opIndex: number, detail: string): string => {
  const seedPart = history.seed !== undefined ? ` seed=${history.seed}` : ''
  const wallPart = history.initialWall !== undefined ? ` initialWall=${oracleHex(history.initialWall)}` : ''
  return [
    `[corpus:${history.id} profile=${profile} regime=${history.regime}${seedPart}${wallPart}] op#${opIndex} ${formatOp(history.ops[opIndex]!)}`,
    `Reason: ${detail}`,
    `Replayable prefix (${opIndex + 1} ops):`,
    formatTrace(history, opIndex),
  ].join('\n')
}

const validateHistoryShape = (harness: CorpusHarness, history: CorpusHistory): string | undefined => {
  const initialWall = history.initialWall ?? 0
  if (!Number.isFinite(initialWall)) return `non-finite initialWall ${String(initialWall)}`
  const seenIds = new Set<string>()
  const seenOpIds = new Set<string>()
  for (let i = 0; i < history.ops.length; i++) {
    const op = history.ops[i]!
    if (op.opId !== undefined) {
      if (op.opId.length === 0) return `op#${i} opId must be a non-empty string`
      if (seenOpIds.has(op.opId)) return `op#${i} duplicate opId ${JSON.stringify(op.opId)}`
      seenOpIds.add(op.opId)
    }
    switch (op.kind) {
      case 'advance':
        if (!Number.isFinite(op.ms) || op.ms < 0) return `op#${i} invalid advance(${String(op.ms)})`
        break
      case 'setWall':
        if (!Number.isFinite(op.wall)) return `op#${i} invalid setWall(${String(op.wall)})`
        break
      case 'after':
        if (!Number.isFinite(op.ms)) return `op#${i} invalid after(${String(op.ms)})`
        if (seenIds.has(op.id)) return `op#${i} duplicate candidate id ${JSON.stringify(op.id)}`
        seenIds.add(op.id)
        break
      case 'until':
        if (!harness.supportsWall) return `op#${i} until() requires a deadline-capable harness`
        if (!Number.isFinite(op.target)) return `op#${i} invalid until(${String(op.target)})`
        if (seenIds.has(op.id)) return `op#${i} duplicate candidate id ${JSON.stringify(op.id)}`
        seenIds.add(op.id)
        break
      case 'next':
        if (op.expectCrossingKind !== undefined && op.expectWinner === undefined) {
          return `op#${i} expectCrossingKind must be bound to an explicit expectWinner entry id`
        }
        if (op.expectWinner !== undefined && !seenIds.has(op.expectWinner)) {
          return `op#${i} expectWinner ${JSON.stringify(op.expectWinner)} was never registered before next()`
        }
        if (op.expectTiedIds !== undefined) {
          if (op.expectTiedIds.length < 2) return `op#${i} expectTiedIds requires at least 2 candidate ids`
          const seenTied = new Set<string>()
          for (const id of op.expectTiedIds) {
            if (!seenIds.has(id)) return `op#${i} expectTiedIds entry ${JSON.stringify(id)} was never registered before next()`
            if (seenTied.has(id)) return `op#${i} duplicate expectTiedIds entry ${JSON.stringify(id)}`
            seenTied.add(id)
          }
        }
        break
      case 'suspend':
      case 'resume':
      case 'observe':
        break
    }
  }
  return undefined
}

const maxBig = (a: bigint, b: bigint): bigint => (a >= b ? a : b)

// ─── Independent Number-Profile Rational Oracle ───────────────────────────────────────────────────────────────────────

interface NumberWait {
  readonly kind: 'wait'
  readonly id: string
  readonly ticket: number
  readonly due: number
}

interface NumberDeadline {
  readonly kind: 'deadline'
  readonly id: string
  readonly ticket: number
  readonly target: number
  readonly targetT: bigint
}

type NumberCandidate = NumberWait | NumberDeadline

class NumberOracle implements ProfileOracle {
  nowT = 0n
  wallBaseT: bigint
  wallAnchorT = 0n
  said: number | undefined = undefined
  activeBase = 0
  resumeAnchor = 0
  suspendedRaw: number | undefined = undefined
  clear = 0
  /**
   * Set when `after()` runs while deadlines wait and an internal `arm() -> look()` is not guaranteed to run (or not a
   * provable no-op: `active !== clear` or `wall > said`). Cleared only by an immediate `observe()` at the exact same
   * `(nowT, wall)`.
   */
  pendingUncoupledOp: string | undefined = undefined
  nextTicket = 0
  readonly waits: NumberWait[] = []
  readonly deadlines: NumberDeadline[] = []
  readonly supportsWall: boolean

  constructor(initialWall: number, supportsWall: boolean) {
    this.wallBaseT = oracleExactOf(initialWall)
    this.supportsWall = supportsWall
  }

  isSuspended(): boolean { return this.suspendedRaw !== undefined }
  hasDeadlines(): boolean { return this.deadlines.length > 0 }
  hasUnresolvedDeadline(id: string): boolean { return this.deadlines.some((d) => d.id === id) }
  hasPendingUncoupledOp(): string | undefined { return this.pendingUncoupledOp }
  waitingCount(): number { return this.waits.length + this.deadlines.length }
  elapsedAt(t: bigint): number { return oracleFloorF64(t, 'infinity') }
  wallAtT(t: bigint): number { return oracleFloorF64(this.wallBaseT + (t - this.wallAnchorT), 'infinity') }
  activeAtRaw(raw: number): number { return Math.min(this.activeBase + (raw - this.resumeAnchor), raw) }
  activeAt(t: bigint): number { return this.activeAtRaw(this.elapsedAt(t)) }
  currentRaw(): number { return this.suspendedRaw ?? this.elapsedAt(this.nowT) }
  currentActive(): number { return this.activeAtRaw(this.currentRaw()) }

  effectiveSaidAt(t: bigint): number {
    const w = this.wallAtT(t)
    if (!Number.isFinite(w)) return this.said ?? w
    return this.said === undefined ? w : Math.max(this.said, w)
  }

  observeWallAt(t: bigint): number {
    const nextSaid = this.effectiveSaidAt(t)
    if (Number.isFinite(nextSaid)) this.said = nextSaid
    return this.said!
  }

  lookAt(t: bigint, raw: number): void {
    const wall = this.wallAtT(t)
    if (Number.isFinite(wall)) {
      this.said = this.said === undefined ? wall : Math.max(this.said, wall)
    }
    const at = this.activeAtRaw(raw)
    this.deadlines.sort((a, b) => (a.target !== b.target ? a.target - b.target : a.ticket - b.ticket))
    while (this.deadlines.length > 0 && this.said !== undefined && this.deadlines[0]!.target <= this.said) {
      const d = this.deadlines.shift()!
      const projected = at - (this.said - d.target)
      if (projected <= this.clear) {
        this.waits.push({ kind: 'wait', id: d.id, ticket: this.nextTicket++, due: this.clear })
      } else {
        this.waits.push({ kind: 'wait', id: d.id, ticket: d.ticket, due: projected })
      }
    }
    this.clear = at
  }

  observeCheckpoint(): number {
    this.pendingUncoupledOp = undefined
    if (this.supportsWall && this.deadlines.length > 0) {
      this.lookAt(this.nowT, this.currentRaw())
      return this.said!
    }
    return this.observeWallAt(this.nowT)
  }

  after(id: string, ms: number, opId: string): void {
    const at = this.currentActive()
    const due = at + Math.max(0, ms)
    this.waits.push({ kind: 'wait', id, ticket: this.nextTicket++, due })
    if (this.supportsWall && this.deadlines.length > 0 && !this.isSuspended()) {
      const w = this.wallAtT(this.nowT)
      const wallCouldAdvance = Number.isFinite(w) && (this.said === undefined || w > this.said)
      if (at !== this.clear || wallCouldAdvance) {
        this.pendingUncoupledOp = opId
      }
    }
  }

  until(id: string, target: number): void {
    this.lookAt(this.nowT, this.currentRaw())
    if (target <= this.said!) {
      this.waits.push({ kind: 'wait', id, ticket: this.nextTicket++, due: this.clear })
    } else {
      this.deadlines.push({ kind: 'deadline', id, ticket: this.nextTicket++, target, targetT: oracleExactOf(target) })
    }
  }

  suspend(): void {
    if (this.suspendedRaw !== undefined) return
    const raw = this.elapsedAt(this.nowT)
    this.suspendedRaw = raw
    if (this.supportsWall && this.deadlines.length > 0) this.lookAt(this.nowT, raw)
  }

  resume(): void {
    if (this.suspendedRaw === undefined) return
    const raw = this.elapsedAt(this.nowT)
    if (raw !== this.suspendedRaw) {
      this.activeBase = this.activeAtRaw(this.suspendedRaw)
      this.resumeAnchor = raw
    }
    this.suspendedRaw = undefined
    if (this.supportsWall && this.deadlines.length > 0) this.lookAt(this.nowT, raw)
  }

  setWall(wall: number): void {
    this.wallBaseT = oracleExactOf(wall)
    this.wallAnchorT = this.nowT
  }

  advanceEndpoint(ms: number): bigint {
    const exactEndT = this.nowT + oracleExactOf(ms)
    if (this.suspendedRaw !== undefined) return exactEndT
    const targetActive = this.currentActive() + ms
    const minRaw = oracleFirstRawAtOrAfter(this.elapsedAt(this.nowT), (r) => this.activeAtRaw(r) >= targetActive)
    return maxBig(exactEndT, oracleExactOf(minRaw))
  }

  private certify(c: NumberCandidate): Certificate<NumberCandidate> {
    const curRaw = this.elapsedAt(this.nowT)
    if (c.kind === 'wait') {
      if (this.activeAtRaw(curRaw) >= c.due) return { candidate: c, firstT: this.nowT, crossingKind: 'already-eligible' }
      const minRaw = oracleFirstRawAtOrAfter(curRaw, (r) => this.activeAtRaw(r) >= c.due)
      return { candidate: c, firstT: oracleExactOf(minRaw), crossingKind: 'strict-future' }
    }
    if (c.target <= this.effectiveSaidAt(this.nowT)) return { candidate: c, firstT: this.nowT, crossingKind: 'already-eligible' }
    return { candidate: c, firstT: this.wallAnchorT + (c.targetT - this.wallBaseT), crossingKind: 'strict-future' }
  }

  allCertificates(): Certificate<NumberCandidate>[] {
    return [...this.waits.map((w) => this.certify(w)), ...this.deadlines.map((d) => this.certify(d))]
  }

  assertStrictFuturePredecessor(
    cert: Certificate,
    minT: bigint,
    idFor: (invariant: CorpusFailureInvariant, subjects: readonly string[]) => CorpusFailureIdentity,
    ctx: (detail: string) => string,
  ): void {
    const c = cert.candidate as NumberCandidate
    if (c.kind === 'wait') {
      const expectedElapsed = this.elapsedAt(minT)
      const prevRaw = oraclePrevFinite(expectedElapsed)
      assertCorpus(
        idFor('crossing-predecessor', [c.id]),
        this.activeAtRaw(prevRaw) < c.due,
        ctx(`strict-future duration predecessor ${oracleHex(prevRaw)} must be ineligible (< due ${oracleHex(c.due)})`),
      )
      assertCorpus(
        idFor('crossing-predecessor', [c.id]),
        this.activeAtRaw(expectedElapsed) >= c.due,
        ctx('selected duration crossing must satisfy active >= due'),
      )
      return
    }
    const prevWall = this.wallAtT(minT - 1n)
    const atWall = this.wallAtT(minT)
    assertCorpus(
      idFor('crossing-predecessor', [c.id]),
      prevWall < c.target,
      ctx(`strict-future wall predecessor at minT-1 (${oracleHex(prevWall)}) must be < target ${oracleHex(c.target)}`),
    )
    assertCorpus(
      idFor('crossing-predecessor', [c.id]),
      atWall >= c.target,
      ctx(`selected wall crossing (${oracleHex(atWall)}) must be >= target ${oracleHex(c.target)}`),
    )
  }

  pickArbitrationWinnerAt(minT: bigint): NumberWait {
    const raw = this.elapsedAt(minT)
    if (this.supportsWall && this.deadlines.length > 0) this.lookAt(minT, raw)
    const at = this.activeAtRaw(raw)
    const eligible = this.waits.filter((w) => w.due <= at)
    eligible.sort((a, b) => (a.due !== b.due ? a.due - b.due : a.ticket - b.ticket))
    return eligible[0]!
  }

  removeById(id: string): void {
    const wi = this.waits.findIndex((w) => w.id === id)
    if (wi >= 0) { this.waits.splice(wi, 1); return }
    const di = this.deadlines.findIndex((d) => d.id === id)
    if (di >= 0) this.deadlines.splice(di, 1)
  }
}

// ─── Independent Exact-Profile Rational Oracle ────────────────────────────────────────────────────────────────────────

interface ExactWait {
  readonly kind: 'wait'
  readonly id: string
  readonly ticket: number
  readonly dueT: bigint
}

interface ExactDeadline {
  readonly kind: 'deadline'
  readonly id: string
  readonly ticket: number
  readonly target: number
  readonly targetT: bigint
}

type ExactCandidate = ExactWait | ExactDeadline

class ExactOracle implements ProfileOracle {
  nowT = 0n
  wallBaseT: bigint
  wallAnchorT = 0n
  said: number | undefined = undefined
  saidT: bigint | undefined = undefined
  activeBaseT = 0n
  resumeAnchorT = 0n
  suspendedT: bigint | undefined = undefined
  clearT = 0n
  /**
   * Set when `after()` runs while deadlines wait and an internal `arm() -> look()` is not guaranteed to run (or not a
   * provable no-op: `activeT !== clearT` or `wall > said`). Cleared only by an immediate `observe()` at the exact same
   * `(nowT, wall)`.
   */
  pendingUncoupledOp: string | undefined = undefined
  nextTicket = 0
  readonly waits: ExactWait[] = []
  readonly deadlines: ExactDeadline[] = []

  constructor(initialWall: number) {
    this.wallBaseT = oracleExactOf(initialWall)
  }

  isSuspended(): boolean { return this.suspendedT !== undefined }
  hasDeadlines(): boolean { return this.deadlines.length > 0 }
  hasUnresolvedDeadline(id: string): boolean { return this.deadlines.some((d) => d.id === id) }
  hasPendingUncoupledOp(): string | undefined { return this.pendingUncoupledOp }
  waitingCount(): number { return this.waits.length + this.deadlines.length }
  elapsedAt(t: bigint): number { return oracleNearestEvenF64(t) }
  // Exact profile deliberately saturates positive wall overflow to `Number.MAX_VALUE`.
  wallAtT(t: bigint): number { return oracleFloorF64(this.wallBaseT + (t - this.wallAnchorT), 'saturate-max') }
  activeAtT(t: bigint): bigint { return this.activeBaseT + (t - this.resumeAnchorT) }
  activeAt(t: bigint): number { return oracleNearestEvenF64(this.activeAtT(t)) }
  currentActiveT(): bigint { return this.activeAtT(this.suspendedT ?? this.nowT) }
  currentActive(): number { return oracleNearestEvenF64(this.currentActiveT()) }

  effectiveSaidAt(t: bigint): number {
    const w = this.wallAtT(t)
    if (!Number.isFinite(w)) return this.said ?? w
    return this.said === undefined ? w : Math.max(this.said, w)
  }

  observeWallAt(t: bigint): number {
    const nextSaid = this.effectiveSaidAt(t)
    if (Number.isFinite(nextSaid)) {
      this.said = nextSaid
      this.saidT = oracleExactOf(nextSaid)
    }
    return this.said!
  }

  lookAt(t: bigint, rawT: bigint): void {
    this.observeWallAt(t)
    const at = this.activeAtT(rawT)
    this.deadlines.sort((a, b) => (a.targetT !== b.targetT ? (a.targetT < b.targetT ? -1 : 1) : a.ticket - b.ticket))
    while (this.deadlines.length > 0 && this.saidT !== undefined && this.deadlines[0]!.targetT <= this.saidT) {
      const d = this.deadlines.shift()!
      const projected = at - (this.saidT - d.targetT)
      if (projected <= this.clearT) {
        this.waits.push({ kind: 'wait', id: d.id, ticket: this.nextTicket++, dueT: this.clearT })
      } else {
        this.waits.push({ kind: 'wait', id: d.id, ticket: d.ticket, dueT: projected })
      }
    }
    this.clearT = at
  }

  observeCheckpoint(): number {
    this.pendingUncoupledOp = undefined
    if (this.deadlines.length > 0) {
      this.lookAt(this.nowT, this.suspendedT ?? this.nowT)
      return this.said!
    }
    return this.observeWallAt(this.nowT)
  }

  after(id: string, ms: number, opId: string): void {
    const at = this.currentActiveT()
    const dueT = at + oracleExactOf(Math.max(0, ms))
    this.waits.push({ kind: 'wait', id, ticket: this.nextTicket++, dueT })
    if (this.deadlines.length > 0 && !this.isSuspended()) {
      const w = this.wallAtT(this.nowT)
      const wallCouldAdvance = Number.isFinite(w) && (this.said === undefined || w > this.said)
      if (at !== this.clearT || wallCouldAdvance) {
        this.pendingUncoupledOp = opId
      }
    }
  }

  until(id: string, target: number): void {
    this.lookAt(this.nowT, this.suspendedT ?? this.nowT)
    const targetT = oracleExactOf(target)
    if (targetT <= this.saidT!) {
      this.waits.push({ kind: 'wait', id, ticket: this.nextTicket++, dueT: this.clearT })
    } else {
      this.deadlines.push({ kind: 'deadline', id, ticket: this.nextTicket++, target, targetT })
    }
  }

  suspend(): void {
    if (this.suspendedT !== undefined) return
    this.suspendedT = this.nowT
    if (this.deadlines.length > 0) this.lookAt(this.nowT, this.nowT)
  }

  resume(): void {
    if (this.suspendedT === undefined) return
    this.activeBaseT = this.activeAtT(this.suspendedT)
    this.resumeAnchorT = this.nowT
    this.suspendedT = undefined
    if (this.deadlines.length > 0) this.lookAt(this.nowT, this.nowT)
  }

  setWall(wall: number): void {
    this.wallBaseT = oracleExactOf(wall)
    this.wallAnchorT = this.nowT
  }

  advanceEndpoint(ms: number): bigint {
    return this.nowT + oracleExactOf(ms)
  }

  private certify(c: ExactCandidate): Certificate<ExactCandidate> {
    if (c.kind === 'wait') {
      if (this.activeAtT(this.nowT) >= c.dueT) return { candidate: c, firstT: this.nowT, crossingKind: 'already-eligible' }
      return { candidate: c, firstT: this.resumeAnchorT + (c.dueT - this.activeBaseT), crossingKind: 'strict-future' }
    }
    if (c.target <= this.effectiveSaidAt(this.nowT)) return { candidate: c, firstT: this.nowT, crossingKind: 'already-eligible' }
    return { candidate: c, firstT: this.wallAnchorT + (c.targetT - this.wallBaseT), crossingKind: 'strict-future' }
  }

  allCertificates(): Certificate<ExactCandidate>[] {
    return [...this.waits.map((w) => this.certify(w)), ...this.deadlines.map((d) => this.certify(d))]
  }

  assertStrictFuturePredecessor(
    cert: Certificate,
    minT: bigint,
    idFor: (invariant: CorpusFailureInvariant, subjects: readonly string[]) => CorpusFailureIdentity,
    ctx: (detail: string) => string,
  ): void {
    const c = cert.candidate as ExactCandidate
    if (c.kind === 'wait') {
      assertCorpus(
        idFor('crossing-predecessor', [c.id]),
        this.activeAtT(minT - 1n) < c.dueT,
        ctx('strict-future exact duration predecessor at minT-1 must be < dueT'),
      )
      assertCorpus(
        idFor('crossing-predecessor', [c.id]),
        this.activeAtT(minT) >= c.dueT,
        ctx('selected exact duration crossing must satisfy activeAtT(minT) >= dueT'),
      )
      return
    }
    const prevWall = this.wallAtT(minT - 1n)
    const atWall = this.wallAtT(minT)
    assertCorpus(
      idFor('crossing-predecessor', [c.id]),
      prevWall < c.target,
      ctx(`strict-future wall predecessor at minT-1 (${oracleHex(prevWall)}) must be < target ${oracleHex(c.target)}`),
    )
    assertCorpus(
      idFor('crossing-predecessor', [c.id]),
      atWall >= c.target,
      ctx(`selected wall crossing (${oracleHex(atWall)}) must be >= target ${oracleHex(c.target)}`),
    )
  }

  pickArbitrationWinnerAt(minT: bigint): ExactWait {
    if (this.deadlines.length > 0) this.lookAt(minT, minT)
    const at = this.activeAtT(minT)
    const eligible = this.waits.filter((w) => w.dueT <= at)
    eligible.sort((a, b) => (a.dueT !== b.dueT ? (a.dueT < b.dueT ? -1 : 1) : a.ticket - b.ticket))
    return eligible[0]!
  }

  removeById(id: string): void {
    const wi = this.waits.findIndex((w) => w.id === id)
    if (wi >= 0) { this.waits.splice(wi, 1); return }
    const di = this.deadlines.findIndex((d) => d.id === id)
    if (di >= 0) this.deadlines.splice(di, 1)
  }
}

// ─── Unified History Executor & Independent Certificate Verifier ──────────────────────────────────────────────────────

export const runOnce = async (harness: CorpusHarness, rawHistory: CorpusHistory): Promise<void> => {
  const history = assignStableOpIds(rawHistory)
  const shapeError = validateHistoryShape(harness, history)
  if (shapeError !== undefined) {
    throw new HarnessScopeError('invalid-history', `[corpus:${history.id} profile=${harness.profile}] ${shapeError}`)
  }
  const initialWall = history.initialWall ?? 0
  const t = harness.createTestClock({ wall: initialWall })
  const oracle: ProfileOracle = harness.profile === 'exact'
    ? new ExactOracle(initialWall)
    : new NumberOracle(initialWall, harness.supportsWall)
  const fired: FiredEvent[] = []

  const recordFire = (id: string): void => {
    fired.push({
      id,
      elapsed: t.elapsed(),
      active: t.clock.monotonic(),
      wall: t.clock.now(),
    })
  }

  let currentOpIndex = -1
  try {
    for (let i = 0; i < history.ops.length; i++) {
      currentOpIndex = i
      const op = history.ops[i]!
      const opId = op.opId!
      const ctx = (detail: string): string => failContext(history, harness.profile, i, detail)
      const idFor = (invariant: CorpusFailureInvariant, subjectIds: readonly string[]): CorpusFailureIdentity => ({
        profile: harness.profile,
        invariant,
        opId,
        subjectIds,
      })

      // Supported black-box observation protocol: if an immediately preceding `after()` ran while deadlines waited
      // and internal `arm() -> look()` reconciliation was not guaranteed (or not a provable no-op), ONLY an immediate
      // `observe()` at the exact same `(nowT, wall)` may couple the controller and oracle. Any other op immediately
      // fails as a HarnessScopeError (a late `observe()` can never erase earlier divergence).
      const pendingUncoupledOp = oracle.hasPendingUncoupledOp()
      if (pendingUncoupledOp !== undefined && op.kind !== 'observe') {
        throw new HarnessScopeError(
          'unsupported-observation-protocol',
          ctx(
            `uncoupled observation protocol violation: ${pendingUncoupledOp} registered after() while deadlines waited and ` +
            `internal wall reconciliation was not guaranteed/no-op. Insert an immediate observe() checkpoint before ${formatOp(op)}, ` +
            `or test automatic source observations via the coupled ClockController layer.`,
          ),
        )
      }

      switch (op.kind) {
        case 'after': {
          const beforeLen = fired.length
          oracle.after(op.id, op.ms, opId)
          t.clock.after(op.ms, () => recordFire(op.id))
          assertCorpusEq(idFor('post-after-dispatch-count', [op.id]), fired.length, beforeLen, ctx('after() must not dispatch callbacks inline'))
          assertCorpusEq(idFor('post-after-elapsed', [op.id]), t.elapsed(), oracle.elapsedAt(oracle.nowT), ctx('post-after elapsed mismatch'))
          assertCorpusEq(idFor('post-after-monotonic', [op.id]), t.clock.monotonic(), oracle.currentActive(), ctx('post-after monotonic mismatch'))
          assertCorpusEq(idFor('post-after-waiting', [op.id]), t.waiting(), oracle.waitingCount(), ctx('post-after waiting() count mismatch'))
          break
        }
        case 'until': {
          const beforeLen = fired.length
          oracle.until(op.id, op.target)
          ;(t as DeadlineTestClock).clock.until(op.target, () => recordFire(op.id))
          assertCorpusEq(idFor('post-until-dispatch-count', [op.id]), fired.length, beforeLen, ctx('until() must not dispatch callbacks inline'))
          assertCorpusEq(idFor('post-until-elapsed', [op.id]), t.elapsed(), oracle.elapsedAt(oracle.nowT), ctx('post-until elapsed mismatch'))
          assertCorpusEq(idFor('post-until-monotonic', [op.id]), t.clock.monotonic(), oracle.currentActive(), ctx('post-until monotonic mismatch'))
          assertCorpusEq(idFor('post-until-waiting', [op.id]), t.waiting(), oracle.waitingCount(), ctx('post-until waiting() count mismatch'))
          break
        }
        case 'observe': {
          const beforeLen = fired.length
          const expectedWall = oracle.observeCheckpoint()
          const actualWall = t.clock.now()
          assertCorpusEq(
            idFor('observe-wall', []),
            actualWall,
            expectedWall,
            ctx(`observe() wall mismatch: expected ${oracleHex(expectedWall)}, got ${oracleHex(actualWall)}`),
          )
          assertCorpusEq(idFor('post-observe-dispatch-count', []), fired.length, beforeLen, ctx('observe() must not dispatch callbacks inline'))
          assertCorpusEq(idFor('post-observe-elapsed', []), t.elapsed(), oracle.elapsedAt(oracle.nowT), ctx('post-observe elapsed mismatch'))
          assertCorpusEq(idFor('post-observe-monotonic', []), t.clock.monotonic(), oracle.currentActive(), ctx('post-observe monotonic mismatch'))
          assertCorpusEq(idFor('post-observe-waiting', []), t.waiting(), oracle.waitingCount(), ctx('post-observe waiting() count mismatch'))
          break
        }
        case 'suspend': {
          const beforeLen = fired.length
          oracle.suspend()
          t.suspend()
          assertCorpusEq(idFor('post-suspend-dispatch-count', []), fired.length, beforeLen, ctx('suspend() must not dispatch callbacks inline'))
          assertCorpusEq(idFor('post-suspend-elapsed', []), t.elapsed(), oracle.elapsedAt(oracle.nowT), ctx('post-suspend elapsed mismatch'))
          assertCorpusEq(idFor('post-suspend-monotonic', []), t.clock.monotonic(), oracle.currentActive(), ctx('post-suspend monotonic mismatch'))
          assertCorpusEq(idFor('post-suspend-waiting', []), t.waiting(), oracle.waitingCount(), ctx('post-suspend waiting() count mismatch'))
          break
        }
        case 'resume': {
          const beforeLen = fired.length
          oracle.resume()
          t.resume()
          assertCorpusEq(idFor('post-resume-dispatch-count', []), fired.length, beforeLen, ctx('resume() must not dispatch callbacks inline'))
          assertCorpusEq(idFor('post-resume-elapsed', []), t.elapsed(), oracle.elapsedAt(oracle.nowT), ctx('post-resume elapsed mismatch'))
          assertCorpusEq(idFor('post-resume-monotonic', []), t.clock.monotonic(), oracle.currentActive(), ctx('post-resume monotonic mismatch'))
          assertCorpusEq(idFor('post-resume-waiting', []), t.waiting(), oracle.waitingCount(), ctx('post-resume waiting() count mismatch'))
          break
        }
        case 'setWall': {
          const beforeLen = fired.length
          oracle.setWall(op.wall)
          t.setWall(op.wall)
          assertCorpusEq(idFor('post-setWall-dispatch-count', []), fired.length, beforeLen, ctx('setWall() must not dispatch callbacks inline'))
          assertCorpusEq(idFor('post-setWall-elapsed', []), t.elapsed(), oracle.elapsedAt(oracle.nowT), ctx('post-setWall elapsed mismatch'))
          assertCorpusEq(idFor('post-setWall-monotonic', []), t.clock.monotonic(), oracle.currentActive(), ctx('post-setWall monotonic mismatch'))
          assertCorpusEq(idFor('post-setWall-waiting', []), t.waiting(), oracle.waitingCount(), ctx('post-setWall waiting() count mismatch'))
          break
        }
        case 'advance': {
          const beforeLen = fired.length
          const endT = oracle.advanceEndpoint(op.ms)
          const expectedEvents: Array<{ readonly id: string; readonly elapsed: number; readonly active: number; readonly wall: number }> = []
          if (!oracle.isSuspended()) {
            while (true) {
              const certs = oracle.allCertificates()
              if (certs.length === 0) break
              let minT = certs[0]!.firstT
              for (const c of certs) if (c.firstT < minT) minT = c.firstT
              if (minT > endT) break
              oracle.nowT = minT
              const winner = oracle.pickArbitrationWinnerAt(minT)
              const wall = oracle.observeWallAt(minT)
              expectedEvents.push({
                id: winner.id,
                elapsed: oracle.elapsedAt(minT),
                active: oracle.activeAt(minT),
                wall,
              })
              oracle.removeById(winner.id)
            }
          }
          oracle.nowT = endT
          await t.advance(op.ms)

          const actualEvents = fired.slice(beforeLen)
          const actualIds = JSON.stringify(actualEvents.map((e) => e.id))
          const expectedIds = JSON.stringify(expectedEvents.map((e) => e.id))
          assertCorpusEq(
            idFor('advance-sequence', expectedEvents.map((e) => e.id)),
            actualIds,
            expectedIds,
            ctx('advance() callback sequence mismatch'),
          )
          for (let j = 0; j < expectedEvents.length; j++) {
            const act = actualEvents[j]!
            const exp = expectedEvents[j]!
            assertCorpusEq(
              idFor('advance-callback-elapsed', [exp.id]),
              act.elapsed,
              exp.elapsed,
              ctx(`advance() callback #${j} (${exp.id}) elapsed mismatch: expected ${oracleHex(exp.elapsed)}, got ${oracleHex(act.elapsed)}`),
            )
            assertCorpusEq(
              idFor('advance-callback-active', [exp.id]),
              act.active,
              exp.active,
              ctx(`advance() callback #${j} (${exp.id}) active mismatch: expected ${oracleHex(exp.active)}, got ${oracleHex(act.active)}`),
            )
            assertCorpusEq(
              idFor('advance-callback-wall', [exp.id]),
              act.wall,
              exp.wall,
              ctx(`advance() callback #${j} (${exp.id}) wall mismatch: expected ${oracleHex(exp.wall)}, got ${oracleHex(act.wall)}`),
            )
          }
          const expectedPostElapsed = oracle.elapsedAt(oracle.nowT)
          assertCorpusEq(
            idFor('post-advance-elapsed', []),
            t.elapsed(),
            expectedPostElapsed,
            ctx(`post-advance elapsed mismatch (expected ${oracleHex(expectedPostElapsed)}, got ${oracleHex(t.elapsed())})`),
          )
          const expectedPostMono = oracle.currentActive()
          assertCorpusEq(
            idFor('post-advance-monotonic', []),
            t.clock.monotonic(),
            expectedPostMono,
            ctx(`post-advance monotonic mismatch (expected ${oracleHex(expectedPostMono)}, got ${oracleHex(t.clock.monotonic())})`),
          )
          if (!oracle.hasDeadlines()) {
            const expectedWall = oracle.observeWallAt(oracle.nowT)
            assertCorpusEq(
              idFor('post-advance-wall', []),
              t.clock.now(),
              expectedWall,
              ctx(`post-advance wall mismatch (expected ${oracleHex(expectedWall)}, got ${oracleHex(t.clock.now())})`),
            )
          }
          assertCorpusEq(idFor('post-advance-waiting', []), t.waiting(), oracle.waitingCount(), ctx('post-advance waiting() count mismatch'))
          break
        }
        case 'next': {
          const beforeNowT = oracle.nowT
          const beforeElapsed = oracle.elapsedAt(beforeNowT)
          const beforeLen = fired.length
          const certs = oracle.isSuspended() ? [] : oracle.allCertificates()

          if (certs.length === 0) {
            const stepped = await t.next()
            assertCorpusEq(idFor('next-idle-return', []), stepped, false, ctx('expected next() to return false with no eligible/pending work'))
            assertCorpusEq(idFor('next-idle-dispatch-count', []), fired.length, beforeLen, ctx('idle/suspended next() must not dispatch any callback'))
            assertCorpusEq(idFor('next-idle-elapsed', []), t.elapsed(), beforeElapsed, ctx('idle next() must not advance elapsed()'))
            assertCorpusEq(idFor('next-idle-monotonic', []), t.clock.monotonic(), oracle.currentActive(), ctx('idle/suspended next() must preserve monotonic()'))
            assertCorpusEq(idFor('next-idle-waiting', []), t.waiting(), oracle.waitingCount(), ctx('idle/suspended next() must preserve waiting()'))
            break
          }

          let minT = certs[0]!.firstT
          for (const c of certs) if (c.firstT < minT) minT = c.firstT

          // Pre-step entry-bound crossing and tie-coverage assertions (evaluated in latent coordinates before stepping).
          if (op.expectCrossingKind !== undefined && op.expectWinner !== undefined) {
            const intendedCert = certs.find((c) => c.candidate.id === op.expectWinner)
            assertCorpus(
              idFor('crossing-kind', [op.expectWinner]),
              intendedCert !== undefined,
              ctx(`intended entry ${JSON.stringify(op.expectWinner)} is not pending before next()`),
            )
            assertCorpusEq(
              idFor('crossing-kind', [op.expectWinner]),
              intendedCert!.crossingKind,
              op.expectCrossingKind,
              ctx(`intended entry ${JSON.stringify(op.expectWinner)} expected crossingKind=${op.expectCrossingKind}, got ${intendedCert!.crossingKind}`),
            )
            if (intendedCert!.candidate.kind === 'deadline' && op.expectCrossingKind === 'strict-future') {
              const target = intendedCert!.candidate.target
              assertCorpus(
                idFor('crossing-entry-unresolved', [op.expectWinner]),
                oracle.hasUnresolvedDeadline(op.expectWinner),
                ctx(`intended future wall entry ${JSON.stringify(op.expectWinner)} must still be unresolved in deadlines before next()`),
              )
              assertCorpus(
                idFor('crossing-entry-target', [op.expectWinner]),
                target > oracle.effectiveSaidAt(beforeNowT),
                ctx(`intended future wall target ${oracleHex(target)} must exceed retained wall ${oracleHex(oracle.effectiveSaidAt(beforeNowT))}`),
              )
              assertCorpus(
                idFor('crossing-strict-future-advance', [op.expectWinner]),
                intendedCert!.firstT > beforeNowT,
                ctx(`intended future wall entry ${JSON.stringify(op.expectWinner)} firstT=${intendedCert!.firstT} must exceed beforeNowT=${beforeNowT}`),
              )
            }
          }

          const tiedIds = certs.filter((c) => c.firstT === minT).map((c) => c.candidate.id)
          if (op.expectTiedIds !== undefined) {
            assertCorpus(
              idFor('tie-coverage', op.expectTiedIds),
              tiedIds.length >= 2 && op.expectTiedIds.every((id) => tiedIds.includes(id)),
              ctx(`expected genuine tie containing ${JSON.stringify(op.expectTiedIds)} at minT=${minT}, got tied=${JSON.stringify(tiedIds)}`),
            )
          }

          const stepped = await t.next()
          assertCorpusEq(idFor('next-dispatch-return', []), stepped, true, ctx('expected next() to dispatch a pending candidate'))
          assertCorpusEq(idFor('next-dispatch-count', []), fired.length, beforeLen + 1, ctx('expected exactly one callback during next()'))

          const ev = fired[beforeLen]!
          const selectedCert = certs.find((c) => c.candidate.id === ev.id)
          assertCorpus(idFor('next-unknown-id', [ev.id]), selectedCert !== undefined, ctx(`fired unknown/non-pending id ${JSON.stringify(ev.id)}`))

          // Certificate 1 (Minimum crossing): no still-pending candidate may have a strictly earlier eligible coordinate.
          assertCorpusEq(
            idFor('crossing-minimum', [ev.id]),
            selectedCert!.firstT,
            minT,
            ctx(`competing-candidate certificate failed: selected ${ev.id} at firstT=${selectedCert!.firstT}, minimum pending firstT=${minT}`),
          )

          const expectedElapsed = oracle.elapsedAt(minT)
          const expectedActive = oracle.activeAt(minT)
          assertCorpusEq(
            idFor('crossing-elapsed', [ev.id]),
            ev.elapsed,
            expectedElapsed,
            ctx(`elapsed at crossing mismatch: expected ${oracleHex(expectedElapsed)}, got ${oracleHex(ev.elapsed)}`),
          )
          assertCorpusEq(
            idFor('crossing-active', [ev.id]),
            ev.active,
            expectedActive,
            ctx(`active monotonic at crossing mismatch: expected ${oracleHex(expectedActive)}, got ${oracleHex(ev.active)}`),
          )

          // Certificate 2 (Strict-future vs lower-bound crossing distinction, in latent coordinates):
          if (selectedCert!.crossingKind === 'strict-future') {
            assertCorpus(idFor('crossing-strict-future-advance', [ev.id]), minT > beforeNowT, ctx('strict-future crossing must advance strictly past beforeNowT'))
            oracle.assertStrictFuturePredecessor(selectedCert!, minT, idFor, ctx)
          } else {
            assertCorpusEq(idFor('crossing-lower-bound-t', [ev.id]), minT, beforeNowT, ctx('already-eligible lower bound must stay at beforeNowT'))
            assertCorpusEq(idFor('crossing-lower-bound-elapsed', [ev.id]), ev.elapsed, beforeElapsed, ctx('already-eligible lower bound must keep elapsed unchanged'))
          }

          // Certificate 3 (Separate equal-time arbitration & wall observation):
          oracle.nowT = minT
          const arbitrationWinner = oracle.pickArbitrationWinnerAt(minT)
          const expectedWall = oracle.observeWallAt(minT)
          assertCorpusEq(
            idFor('crossing-wall', [ev.id]),
            ev.wall,
            expectedWall,
            ctx(`wall at crossing mismatch: expected ${oracleHex(expectedWall)}, got ${oracleHex(ev.wall)}`),
          )

          if (op.checkTieArbitration || op.expectTiedIds !== undefined || tiedIds.length > 1) {
            assertCorpusEq(
              idFor('arbitration-winner', tiedIds),
              ev.id,
              arbitrationWinner.id,
              ctx(`equal-time arbitration mismatch among ${tiedIds.length} candidates tied at minT=${minT}: expected ${arbitrationWinner.id}, got ${ev.id}`),
            )
          }
          if (op.expectWinner !== undefined) {
            assertCorpusEq(
              idFor('expected-winner', [op.expectWinner]),
              ev.id,
              op.expectWinner,
              ctx(`expected winner ${JSON.stringify(op.expectWinner)}, got ${JSON.stringify(ev.id)}`),
            )
          }
          oracle.removeById(ev.id)
          assertCorpusEq(
            idFor('post-next-elapsed', [ev.id]),
            t.elapsed(),
            expectedElapsed,
            ctx(`post-next elapsed mismatch (expected ${oracleHex(expectedElapsed)}, got ${oracleHex(t.elapsed())})`),
          )
          assertCorpusEq(
            idFor('post-next-monotonic', [ev.id]),
            t.clock.monotonic(),
            expectedActive,
            ctx(`post-next monotonic mismatch (expected ${oracleHex(expectedActive)}, got ${oracleHex(t.clock.monotonic())})`),
          )
          if (!oracle.hasDeadlines()) {
            assertCorpusEq(
              idFor('post-next-wall', [ev.id]),
              t.clock.now(),
              expectedWall,
              ctx(`post-next wall mismatch (expected ${oracleHex(expectedWall)}, got ${oracleHex(t.clock.now())})`),
            )
          }
          assertCorpusEq(idFor('post-next-waiting', [ev.id]), t.waiting(), oracle.waitingCount(), ctx('post-next waiting() count mismatch'))
          break
        }
      }
    }
  } catch (error) {
    if (error instanceof CorpusFailureError && error.opIndex === undefined && currentOpIndex >= 0) {
      throw new CorpusFailureError(error.identity, error.message, error.reducedHistory, currentOpIndex)
    }
    throw error
  } finally {
    t.close()
  }
}

const reproducesIdentity = async (
  harness: CorpusHarness,
  history: CorpusHistory,
  identity: CorpusFailureIdentity,
): Promise<boolean> => {
  if (validateHistoryShape(harness, history) !== undefined) return false
  try {
    await runOnce(harness, history)
    return false
  } catch (error) {
    // Never substitute a HarnessScopeError or an unrelated exception/failure identity during reduction.
    return error instanceof CorpusFailureError && sameFailureIdentity(error.identity, identity)
  }
}

/**
 * Greedily reduces a failing history via direct prefix truncation to the failing operation index (without binary-search
 * replays) followed by backward op-pruning, preserving both valid history shape under the supported observation protocol
 * and the exact `CorpusFailureIdentity` (`{ profile, invariant, opId, subjectIds }`). Produces a reduced failing trace
 * (not guaranteed globally minimal).
 */
const reduceFailingHistory = async (
  harness: CorpusHarness,
  history: CorpusHistory,
  identity: CorpusFailureIdentity,
  failOpIndex?: number,
): Promise<CorpusHistory> => {
  const failIdx = failOpIndex !== undefined && failOpIndex >= 0 && failOpIndex < history.ops.length
    ? failOpIndex
    : history.ops.findIndex((op) => op.opId === identity.opId)
  let ops = failIdx >= 0 ? history.ops.slice(0, failIdx + 1) : [...history.ops]
  for (let i = ops.length - 2; i >= 0; i--) {
    const candidate = [...ops.slice(0, i), ...ops.slice(i + 1)]
    if (await reproducesIdentity(harness, { ...history, ops: candidate }, identity)) {
      ops = candidate
    }
  }
  return { ...history, ops }
}

export const runCertifiedHistory = async (harness: CorpusHarness, rawHistory: CorpusHistory): Promise<void> => {
  const history = assignStableOpIds(rawHistory)
  try {
    await runOnce(harness, history)
  } catch (error) {
    if (error instanceof CorpusFailureError) {
      const reduced = await reduceFailingHistory(harness, history, error.identity, error.opIndex)
      throw new CorpusFailureError(
        error.identity,
        `${error.message}\nReduced replayable trace (${reduced.ops.length}/${history.ops.length} ops, ${formatIdentity(error.identity)}):\n${formatTrace(reduced, reduced.ops.length - 1)}`,
        reduced,
        error.opIndex,
      )
    }
    throw error
  }
}

// ─── Deterministic PRNG & Seeded History Generators ───────────────────────────────────────────────────────────────────

const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T>(rng: () => number, items: readonly T[]): T => items[Math.floor(rng() * items.length)]!

const generateSeededDurationHistory = (seed: number): CorpusHistory => {
  const rng = mulberry32(seed)
  const origins = [0, 0.1, 1 - Number.EPSILON, 2 ** 52, 2 ** 53]
  const deltas = [Number.MIN_VALUE, 2 ** -1023, Number.EPSILON, 0.1, 0.2, 0.3, 0.7, 1, 2]
  const ops: CorpusOp[] = []
  const origin = pick(rng, origins)
  if (origin > 0) ops.push({ kind: 'advance', ms: origin })

  let id = 0
  for (let round = 0; round < 3; round++) {
    ops.push({ kind: 'suspend' })
    const pause = round === 1 ? 0 : pick(rng, deltas)
    if (pause > 0) ops.push({ kind: 'advance', ms: pause })
    ops.push({ kind: 'resume' })
    ops.push({ kind: 'after', id: `w${++id}`, ms: pick(rng, deltas) })
    ops.push({ kind: 'after', id: `w${++id}`, ms: pick(rng, deltas) })
    ops.push({ kind: 'next' })
    ops.push({ kind: 'advance', ms: pick(rng, deltas) })
  }
  ops.push({ kind: 'next' })
  ops.push({ kind: 'next' })
  ops.push({ kind: 'next' })
  ops.push({ kind: 'advance', ms: 0.25 })
  return { id: `seeded-duration-${seed}`, regime: 'mixed-seeded', seed, initialWall: 1_000, ops }
}

const generateSeededCompetingHistory = (seed: number): CorpusHistory => {
  const rng = mulberry32(seed)
  // Exact dyadic starts ensure `initialWall = wallStart - start` aligns wall time to `wallStart` bit-for-bit after
  // `advance(start)`, avoiding any backward `setWall()` reset that would be masked by `now()`'s high-water mark.
  const starts = [0.25, 1, 2 ** 53]
  const deltas = [0.1, 0.2, 0.35, 0.5, 0.7, 1, 2]
  const start = pick(rng, starts)
  const wallStart = 1_000
  const ops: CorpusOp[] = [{ kind: 'advance', ms: start }]

  let curWallApprox = wallStart
  let id = 0
  for (let round = 0; round < 2; round++) {
    const pause = pick(rng, [0, 0.25, 0.3, 1])
    ops.push({ kind: 'suspend' })
    if (pause > 0) {
      ops.push({ kind: 'advance', ms: pause })
      curWallApprox += pause
    }
    ops.push({ kind: 'resume' })

    const dWait = pick(rng, deltas)
    const dWall = pick(rng, deltas)
    ops.push({ kind: 'after', id: `w${++id}`, ms: dWait })
    ops.push({ kind: 'until', id: `d${++id}`, target: curWallApprox + dWall })
    ops.push({ kind: 'next' })
    ops.push({ kind: 'next' })
    const cont = pick(rng, [0.1, 0.25, 1])
    ops.push({ kind: 'advance', ms: cont })
    curWallApprox += Math.max(dWait, dWall) + cont
  }
  return { id: `seeded-competing-${seed}`, regime: 'mixed-seeded', seed, initialWall: wallStart - start, ops }
}

// ─── Curated Compact Deterministic Corpus ─────────────────────────────────────────────────────────────────────────────

export const DURATION_CORPUS: readonly CorpusHistory[] = [
  {
    id: 'ordinary-multi-suspend-continuation',
    regime: 'ordinary-fractional',
    initialWall: 100,
    ops: [
      { kind: 'advance', ms: 0.1 },
      { kind: 'suspend' },
      { kind: 'advance', ms: 0.3 },
      { kind: 'next' }, // suspended next() -> false, must not move elapsed
      { kind: 'resume' },
      { kind: 'after', id: 'w1', ms: 0.2 },
      { kind: 'after', id: 'w2', ms: 0.5 },
      { kind: 'next' },
      { kind: 'advance', ms: 0.15 },
      { kind: 'suspend' },
      { kind: 'advance', ms: 0.7 },
      { kind: 'resume' },
      { kind: 'after', id: 'w3', ms: 0.1 },
      { kind: 'suspend' },
      { kind: 'resume' }, // zero-span suspend identity
      { kind: 'next' },
      { kind: 'next' },
      { kind: 'next' }, // idle next() -> false after all waits drain
      { kind: 'advance', ms: 0.2 },
    ],
  },
  {
    id: 'subnormal-multi-suspend-continuation',
    regime: 'subnormal',
    ops: [
      { kind: 'advance', ms: Number.MIN_VALUE },
      { kind: 'suspend' },
      { kind: 'advance', ms: Number.MIN_VALUE * 2 },
      { kind: 'resume' },
      { kind: 'after', id: 'sub1', ms: Number.MIN_VALUE },
      { kind: 'after', id: 'normBoundary', ms: 2 ** -1022 },
      { kind: 'next' },
      { kind: 'suspend' },
      { kind: 'advance', ms: 2 ** -1023 },
      { kind: 'resume' },
      { kind: 'next' },
      { kind: 'advance', ms: 2 ** -1022 },
    ],
  },
  {
    id: 'exponent-transition-multi-suspend',
    regime: 'exponent-transition',
    ops: [
      { kind: 'advance', ms: 1 - Number.EPSILON / 2 },
      { kind: 'suspend' },
      { kind: 'advance', ms: Number.EPSILON },
      { kind: 'resume' },
      { kind: 'after', id: 'e1', ms: Number.EPSILON },
      { kind: 'after', id: 'e2', ms: 2 * Number.EPSILON },
      { kind: 'next' },
      { kind: 'advance', ms: 2 ** 53 - 2 },
      { kind: 'suspend' },
      { kind: 'advance', ms: 1 },
      { kind: 'resume' },
      { kind: 'after', id: 'e3', ms: 1 },
      { kind: 'after', id: 'e4', ms: 3 },
      { kind: 'next' },
      { kind: 'next' },
      { kind: 'advance', ms: 2 },
    ],
  },
  {
    id: 'coarse-origin-sub-ulp-and-continuation',
    regime: 'coarse-origin',
    ops: [
      { kind: 'advance', ms: 2 ** 53 },
      // On Number profiles `2^53 + 0.25 === 2^53` (already-eligible lower bound); on Exact profile strict future.
      { kind: 'after', id: 'subUlp', ms: 0.25 },
      { kind: 'after', id: 'twoMs', ms: 2 },
      { kind: 'next' },
      { kind: 'suspend' },
      { kind: 'advance', ms: 4 },
      { kind: 'resume' },
      { kind: 'suspend' },
      { kind: 'advance', ms: 1 },
      { kind: 'resume' },
      { kind: 'next' },
      { kind: 'advance', ms: 1 },
      { kind: 'advance', ms: 1 },
    ],
  },
  {
    id: 'very-large-finite-multi-suspend',
    regime: 'very-large-finite',
    ops: [
      { kind: 'advance', ms: 1e300 },
      { kind: 'suspend' },
      { kind: 'advance', ms: 1e299 },
      { kind: 'resume' },
      { kind: 'after', id: 'big1', ms: 1e298 },
      { kind: 'after', id: 'big2', ms: 2e299 },
      { kind: 'next' },
      { kind: 'suspend' },
      { kind: 'advance', ms: 5e298 },
      { kind: 'resume' },
      { kind: 'next' },
      { kind: 'advance', ms: 1e299 },
    ],
  },
  generateSeededDurationHistory(101),
  generateSeededDurationHistory(202),
  generateSeededDurationHistory(303),
]

export const COMPETING_WALL_DURATION_CORPUS: readonly CorpusHistory[] = [
  {
    id: 'competing-wall-beats-duration-fractional',
    regime: 'ordinary-fractional',
    initialWall: 1_000,
    ops: [
      { kind: 'suspend' },
      { kind: 'advance', ms: 0.3 },
      { kind: 'resume' },
      { kind: 'advance', ms: 0.2 },
      { kind: 'after', id: 'wLate', ms: 0.6 },
      { kind: 'after', id: 'wMid', ms: 0.4 },
      { kind: 'until', id: 'dFirst', target: 1_000.85 },
      { kind: 'until', id: 'dThird', target: 1_001.0 },
      { kind: 'next' },
      { kind: 'next' },
      { kind: 'suspend' },
      { kind: 'advance', ms: 0.25 },
      { kind: 'resume' },
      { kind: 'next' }, // dThird promoted on resume -> already-eligible lower bound
      { kind: 'next' },
      { kind: 'advance', ms: 0.2 },
    ],
  },
  {
    id: 'competing-subnormal-and-exponent-wall-vs-duration',
    regime: 'subnormal',
    initialWall: 0,
    ops: [
      { kind: 'advance', ms: Number.MIN_VALUE },
      { kind: 'after', id: 'wSub', ms: Number.MIN_VALUE * 2 },
      { kind: 'until', id: 'dSub', target: Number.MIN_VALUE * 2 },
      { kind: 'next' },
      { kind: 'next' },
      { kind: 'advance', ms: 1 - Number.EPSILON },
      { kind: 'suspend' },
      { kind: 'advance', ms: Number.EPSILON },
      { kind: 'resume' },
      { kind: 'after', id: 'wExp', ms: Number.EPSILON },
      { kind: 'until', id: 'dExp', target: 1 + 4 * Number.EPSILON },
      { kind: 'next' },
      { kind: 'next' },
      { kind: 'advance', ms: 0.5 },
    ],
  },
  {
    id: 'competing-coarse-origin-wall-vs-duration',
    regime: 'coarse-origin',
    // Aligned so `wall` reaches `1_000` exactly when monotonic time reaches `2^53`, keeping `until(1_001.5)` strictly
    // in the future (+1.5 ms inside the 2 ms ULP of 2^53) competing against `after(2)`.
    initialWall: 1_000 - 2 ** 53,
    ops: [
      { kind: 'advance', ms: 2 ** 53 },
      { kind: 'after', id: 'wCoarse', ms: 2 },
      { kind: 'until', id: 'dHalf', target: 1_001.5 },
      { kind: 'until', id: 'dPast', target: 999.5 },
      { kind: 'next', expectCrossingKind: 'already-eligible', expectWinner: 'dPast' },
      { kind: 'next', expectCrossingKind: 'strict-future', expectWinner: 'dHalf' },
      { kind: 'suspend' },
      { kind: 'advance', ms: 4 },
      { kind: 'resume' },
      { kind: 'next', expectCrossingKind: 'strict-future', expectWinner: 'wCoarse' },
      { kind: 'advance', ms: 2 },
    ],
  },
  {
    id: 'competing-backward-wall-retained-eligibility',
    regime: 'coarse-origin',
    // Advancing by `2^53` latches high-water `said = 2^53 + 1_000`; a subsequent backward `setWall(1_000)` cannot lower
    // `said`, so `until(1_001.5)` is already eligible at `2^53` before `after(2)`.
    initialWall: 1_000,
    ops: [
      { kind: 'advance', ms: 2 ** 53 },
      { kind: 'setWall', wall: 1_000 },
      { kind: 'after', id: 'wCoarse', ms: 2 },
      { kind: 'until', id: 'dRetained', target: 1_001.5 },
      { kind: 'next', expectCrossingKind: 'already-eligible', expectWinner: 'dRetained' },
      { kind: 'next', expectCrossingKind: 'strict-future', expectWinner: 'wCoarse' },
      { kind: 'advance', ms: 2 },
    ],
  },
  {
    id: 'competing-explicit-observe-clamped-arbitration',
    regime: 'ordinary-fractional',
    // Immediate `observe()` couples the observation boundary (`clear = 10`) right after `after(0)` so `setWall(1_000)`
    // clamps `D` to `due = 10` with a fresh ticket behind `W` on both controller and oracle.
    initialWall: 0,
    ops: [
      { kind: 'until', id: 'D', target: 100 },
      { kind: 'advance', ms: 10 },
      { kind: 'after', id: 'W', ms: 0 },
      { kind: 'observe' },
      { kind: 'setWall', wall: 1_000 },
      { kind: 'next', checkTieArbitration: true, expectTiedIds: ['W', 'D'], expectCrossingKind: 'already-eligible', expectWinner: 'W' },
      { kind: 'next', expectCrossingKind: 'already-eligible', expectWinner: 'D' },
    ],
  },
  {
    id: 'competing-explicit-observe-eligibility-promotion',
    regime: 'ordinary-fractional',
    // Immediate `observe()` right after `after(1)` couples the wall=1_000 observation and immediate deadline promotion
    // before the backward `setWall(0)`, preserving retained eligibility of `deadline` at t=0.
    initialWall: 0,
    ops: [
      { kind: 'until', id: 'deadline', target: 100 },
      { kind: 'setWall', wall: 1_000 },
      { kind: 'after', id: 'duration', ms: 1 },
      { kind: 'observe' },
      { kind: 'setWall', wall: 0 },
      { kind: 'next', expectCrossingKind: 'already-eligible', expectWinner: 'deadline' },
      { kind: 'next', expectCrossingKind: 'strict-future', expectWinner: 'duration' },
    ],
  },
  {
    id: 'competing-zero-span-resume-while-turning',
    regime: 'ordinary-fractional',
    // `resume()` observes wall unconditionally when unresolved deadlines exist, even while a turn is already
    // queued (`turning === true`), so the transient wall=200 crossing admits `D` behind `W` before wall resets to 0.
    initialWall: 0,
    ops: [
      { kind: 'until', id: 'D', target: 100 },
      { kind: 'after', id: 'W', ms: 0 },
      { kind: 'suspend' },
      { kind: 'setWall', wall: 200 },
      { kind: 'resume' },
      { kind: 'setWall', wall: 0 },
      { kind: 'next', checkTieArbitration: true, expectTiedIds: ['W', 'D'], expectCrossingKind: 'already-eligible', expectWinner: 'W' },
      { kind: 'next', expectCrossingKind: 'already-eligible', expectWinner: 'D' },
    ],
  },
  {
    id: 'competing-equal-time-arbitration-separate',
    regime: 'ordinary-fractional',
    initialWall: 500,
    ops: [
      { kind: 'after', id: 'waitFirst', ms: 1.5 },
      { kind: 'until', id: 'deadlineSecond', target: 501.5 },
      { kind: 'next', checkTieArbitration: true, expectTiedIds: ['waitFirst', 'deadlineSecond'], expectCrossingKind: 'strict-future', expectWinner: 'waitFirst' },
      { kind: 'next', expectCrossingKind: 'already-eligible', expectWinner: 'deadlineSecond' },
      { kind: 'until', id: 'deadlineFirst', target: 503.5 },
      { kind: 'after', id: 'waitSecond', ms: 2 },
      { kind: 'next', checkTieArbitration: true, expectTiedIds: ['deadlineFirst', 'waitSecond'], expectCrossingKind: 'strict-future', expectWinner: 'deadlineFirst' },
      { kind: 'next', expectCrossingKind: 'already-eligible', expectWinner: 'waitSecond' },
      { kind: 'suspend' },
      { kind: 'advance', ms: 0.25 },
      { kind: 'resume' },
      { kind: 'after', id: 'tieA', ms: 0.5 },
      { kind: 'after', id: 'tieB', ms: 0.5 },
      { kind: 'next', checkTieArbitration: true, expectTiedIds: ['tieA', 'tieB'], expectCrossingKind: 'strict-future', expectWinner: 'tieA' },
      { kind: 'next', expectCrossingKind: 'already-eligible', expectWinner: 'tieB' },
    ],
  },
  {
    id: 'competing-very-large-finite-wall-and-duration',
    regime: 'very-large-finite',
    initialWall: 1e200,
    ops: [
      { kind: 'advance', ms: 1e200 },
      { kind: 'suspend' },
      { kind: 'advance', ms: 1e199 },
      { kind: 'resume' },
      { kind: 'after', id: 'wLarge', ms: 2e199 },
      { kind: 'until', id: 'dLarge', target: 2.2e200 },
      { kind: 'next' },
      { kind: 'next' },
      { kind: 'advance', ms: 1e199 },
    ],
  },
  generateSeededCompetingHistory(404),
  generateSeededCompetingHistory(505),
  generateSeededCompetingHistory(606),
]

export const defineNumericalCorpus = (harness: CorpusHarness): void => {
  describe(`${harness.name} — independent rational-certified numerical corpus`, () => {
    it('certifies multi-suspend, continuation, and strict-future vs lower-bound duration histories across all numerical regimes', async () => {
      for (const history of DURATION_CORPUS) {
        await runCertifiedHistory(harness, history)
      }
    })

    if (harness.supportsWall) {
      it('certifies competing duration and wall first-crossing candidates and separate equal-time arbitration across all numerical regimes', async () => {
        for (const history of COMPETING_WALL_DURATION_CORPUS) {
          await runCertifiedHistory(harness, history)
        }
      })

      it('rejects uncoupled observation histories and late observe() checkpoints as HarnessScopeError rather than clock failures', async () => {
        const unsupportedCases: readonly CorpusHistory[] = [
          {
            id: 'uncoupled-clamped-arbitration',
            regime: 'ordinary-fractional',
            initialWall: 0,
            ops: [
              { kind: 'until', id: 'D', target: 100 },
              { kind: 'advance', ms: 10 },
              { kind: 'after', id: 'W', ms: 0 },
              { kind: 'setWall', wall: 1_000 },
              { kind: 'next', checkTieArbitration: true },
            ],
          },
          {
            id: 'late-observe-after-wall-jump-arbitration',
            regime: 'ordinary-fractional',
            initialWall: 0,
            ops: [
              { kind: 'until', id: 'D', target: 100 },
              { kind: 'advance', ms: 10 },
              { kind: 'after', id: 'W', ms: 0 },
              { kind: 'setWall', wall: 1_000 },
              { kind: 'observe' },
              { kind: 'next', checkTieArbitration: true },
            ],
          },
          {
            id: 'uncoupled-eligibility-promotion-backward-wall',
            regime: 'ordinary-fractional',
            initialWall: 0,
            ops: [
              { kind: 'until', id: 'deadline', target: 100 },
              { kind: 'setWall', wall: 1_000 },
              { kind: 'after', id: 'duration', ms: 1 },
              { kind: 'setWall', wall: 0 },
              { kind: 'next' },
            ],
          },
          {
            id: 'late-observe-after-backward-wall-eligibility',
            regime: 'ordinary-fractional',
            initialWall: 0,
            ops: [
              { kind: 'until', id: 'deadline', target: 100 },
              { kind: 'setWall', wall: 1_000 },
              { kind: 'after', id: 'duration', ms: 1 },
              { kind: 'setWall', wall: 0 },
              { kind: 'observe' },
              { kind: 'next' },
            ],
          },
        ]
        for (const history of unsupportedCases) {
          let caught: unknown
          try {
            await runCertifiedHistory(harness, history)
          } catch (error) {
            caught = error
          }
          expect(caught, history.id).toBeInstanceOf(HarnessScopeError)
          expect((caught as HarnessScopeError).reason, history.id).toBe('unsupported-observation-protocol')
        }
      })
    }

    if (harness.profile === 'exact') {
      it('certifies exact-profile positive wall overflow saturation at Number.MAX_VALUE', async () => {
        const saturationHistory: CorpusHistory = {
          id: 'exact-wall-positive-overflow-saturation',
          regime: 'very-large-finite',
          initialWall: Number.MAX_VALUE,
          ops: [
            { kind: 'advance', ms: Number.MAX_VALUE },
            { kind: 'observe' },
            { kind: 'until', id: 'dMax', target: Number.MAX_VALUE },
            { kind: 'next', expectCrossingKind: 'already-eligible', expectWinner: 'dMax' },
          ],
        }
        await runCertifiedHistory(harness, saturationHistory)
      })
    }

    it('preserves failure identity during reduction and reproduces the exact identity from serialized bit-exact replay', async () => {
      // Fault-injected proxy biasing elapsed() ONLY during `next()` dispatch so preceding ops succeed and the failure
      // specifically exercises the crossing certificate + identity-preserving greedy trace reducer + serialized replay.
      const faultyHarness: CorpusHarness = {
        ...harness,
        createTestClock: (options) => {
          const inner = harness.createTestClock(options)
          let insideNext = false
          return {
            clock: inner.clock,
            elapsed: () => {
              const raw = inner.elapsed()
              return insideNext && raw > 0 ? raw + Number.EPSILON * Math.max(1, raw) : raw
            },
            waiting: () => inner.waiting(),
            suspend: () => inner.suspend(),
            resume: () => inner.resume(),
            close: () => inner.close(),
            advance: (ms: number) => inner.advance(ms),
            next: async () => {
              insideNext = true
              try {
                return await inner.next()
              } finally {
                insideNext = false
              }
            },
            drain: () => inner.drain(),
            setWall: (wall: number | Date) => inner.setWall(wall),
          }
        },
      }
      const seeded = generateSeededDurationHistory(101)
      let caught: unknown
      try {
        await runCertifiedHistory(faultyHarness, seeded)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(CorpusFailureError)
      const err = caught as CorpusFailureError
      expect(err.identity.profile).toBe(harness.profile)
      expect(err.identity.invariant).toBe('crossing-elapsed')
      expect(err.identity.opId).toMatch(/^op#\d+$/)
      expect(err.identity.subjectIds.length).toBe(1)
      expect(err.message).toContain('elapsed at crossing mismatch')
      expect(err.message).toContain('seed=101')
      expect(err.message).toMatch(/0x[0-9a-f]{16}/)
      expect(err.message).toContain('Reduced replayable trace (')
      expect(err.reducedHistory).toBeDefined()
      expect(err.reducedHistory!.ops.length).toBeGreaterThanOrEqual(2)
      expect(err.reducedHistory!.ops.length).toBeLessThan(seeded.ops.length)

      // Bit-exact serialization -> deserialization -> replay must reproduce the exact same failure identity.
      const serialized = serializeHistory(err.reducedHistory!)
      expect(serialized).toContain('"initialWallHex": "0x')
      expect(serialized).toContain(`"opId": ${JSON.stringify(err.identity.opId)}`)
      const deserialized = deserializeHistory(serialized)
      let replayedErr: unknown
      try {
        await runOnce(faultyHarness, deserialized)
      } catch (error) {
        replayedErr = error
      }
      expect(replayedErr).toBeInstanceOf(CorpusFailureError)
      expect(sameFailureIdentity((replayedErr as CorpusFailureError).identity, err.identity)).toBe(true)

      // Reduction must refuse slices that drift to a different subject id (e.g. dropping wA so wB fails at the same opId).
      // Register wB before wA so backward pruning attempts deleting wA first and directly encounters the [wB, next] drift candidate.
      const driftHistory: CorpusHistory = {
        id: 'reducer-subject-drift-guard',
        regime: 'ordinary-fractional',
        initialWall: 0,
        ops: [
          { kind: 'after', id: 'wB', ms: 0.2 },
          { kind: 'after', id: 'wA', ms: 0.1 },
          { kind: 'next' },
        ],
      }
      let driftCaught: unknown
      try {
        await runCertifiedHistory(faultyHarness, driftHistory)
      } catch (error) {
        driftCaught = error
      }
      expect(driftCaught).toBeInstanceOf(CorpusFailureError)
      const driftErr = driftCaught as CorpusFailureError
      expect(driftErr.identity).toEqual({
        profile: harness.profile,
        invariant: 'crossing-elapsed',
        opId: 'op#2',
        subjectIds: ['wA'],
      })
      expect(driftErr.reducedHistory!.ops.map((o) => (o.kind === 'after' ? o.id : o.kind))).toEqual(['wA', 'next'])

      // Duplicate opIds must be rejected upfront as invalid history shape so reducer prefix/identity handling stays unambiguous.
      const dupOpIdHistory: CorpusHistory = {
        id: 'duplicate-op-id-rejected',
        regime: 'ordinary-fractional',
        initialWall: 0,
        ops: [
          { kind: 'after', id: 'a', ms: 1, opId: 'dup' },
          { kind: 'after', id: 'b', ms: 2, opId: 'other' },
          { kind: 'next', expectWinner: 'b', opId: 'dup' },
        ],
      }
      let dupOpIdCaught: unknown
      try {
        await runCertifiedHistory(harness, dupOpIdHistory)
      } catch (error) {
        dupOpIdCaught = error
      }
      expect(dupOpIdCaught).toBeInstanceOf(HarnessScopeError)
      expect((dupOpIdCaught as HarnessScopeError).reason).toBe('invalid-history')
      expect((dupOpIdCaught as HarnessScopeError).message).toContain('duplicate opId "dup"')

      // Empty opIds and duplicate expectTiedIds entries must also be rejected upfront as invalid history shape.
      for (const [label, invalidHistory, expectedFragment] of [
        [
          'empty-op-id',
          {
            id: 'empty-op-id-rejected',
            regime: 'ordinary-fractional' as const,
            initialWall: 0,
            ops: [{ kind: 'after' as const, id: 'a', ms: 1, opId: '' }, { kind: 'next' as const }],
          },
          'opId must be a non-empty string',
        ],
        [
          'duplicate-tied-ids',
          {
            id: 'duplicate-tied-ids-rejected',
            regime: 'ordinary-fractional' as const,
            initialWall: 0,
            ops: [
              { kind: 'after' as const, id: 'a', ms: 1 },
              { kind: 'next' as const, expectTiedIds: ['a', 'a'] },
            ],
          },
          'duplicate expectTiedIds entry "a"',
        ],
      ] as const) {
        let invalidCaught: unknown
        try {
          await runCertifiedHistory(harness, invalidHistory)
        } catch (error) {
          invalidCaught = error
        }
        expect(invalidCaught, label).toBeInstanceOf(HarnessScopeError)
        expect((invalidCaught as HarnessScopeError).reason, label).toBe('invalid-history')
        expect((invalidCaught as HarnessScopeError).message, label).toContain(expectedFragment)
      }

      // Negative finite after(ms) delays clamp to 0 in both the production clocks and the independent oracle,
      // preserving FIFO tie-breaking behind an earlier after(0) registration.
      await runCertifiedHistory(harness, {
        id: 'negative-after-clamps-to-zero',
        regime: 'ordinary-fractional',
        initialWall: 0,
        ops: [
          { kind: 'after', id: 'first', ms: 0 },
          { kind: 'after', id: 'neg', ms: -5 },
          { kind: 'next', checkTieArbitration: true, expectTiedIds: ['first', 'neg'], expectWinner: 'first' },
          { kind: 'next', expectWinner: 'neg' },
        ],
      })

      // Harness fault-injection calibration: comma-containing IDs in advance() cannot hide swapped callback order,
      // suspended next() cannot silently fire a callback, and successful next() cannot move time again after callback return.
      {
        const commaSwapHarness: CorpusHarness = {
          ...harness,
          createTestClock: (options) => {
            const inner = harness.createTestClock(options)
            const queued: Array<{ readonly ms: number; readonly run: () => void }> = []
            return {
              ...inner,
              clock: {
                ...inner.clock,
                after: (ms, run) => {
                  queued.push({ ms, run })
                  return inner.clock.after(ms, () => {
                    if (queued.length === 2) {
                      const second = queued[1]!.run
                      const first = queued[0]!.run
                      queued.length = 0
                      second()
                      first()
                    }
                  })
                },
              },
            }
          },
        }
        let commaCaught: unknown
        try {
          await runOnce(commaSwapHarness, {
            id: 'comma-id-swap-rejected',
            regime: 'ordinary-fractional',
            initialWall: 0,
            ops: [
              { kind: 'after', id: 'a,a', ms: 1 },
              { kind: 'after', id: 'a', ms: 1 },
              { kind: 'advance', ms: 2 },
            ],
          })
        } catch (error) {
          commaCaught = error
        }
        expect(commaCaught).toBeInstanceOf(CorpusFailureError)
        expect((commaCaught as CorpusFailureError).identity.invariant).toBe('advance-sequence')
      }

      {
        const suspendedFireHarness: CorpusHarness = {
          ...harness,
          createTestClock: (options) => {
            const inner = harness.createTestClock(options)
            let captured: (() => void) | undefined
            let suspended = false
            return {
              ...inner,
              clock: {
                ...inner.clock,
                after: (ms, run) => {
                  captured = run
                  return inner.clock.after(ms, run)
                },
              },
              suspend: () => { suspended = true; inner.suspend() },
              resume: () => { suspended = false; inner.resume() },
              next: async () => {
                if (suspended && captured) {
                  const run = captured
                  captured = undefined
                  run()
                  return false
                }
                return inner.next()
              },
            }
          },
        }
        let suspCaught: unknown
        try {
          await runOnce(suspendedFireHarness, {
            id: 'suspended-next-fire-rejected',
            regime: 'ordinary-fractional',
            initialWall: 0,
            ops: [
              { kind: 'after', id: 'w', ms: 5 },
              { kind: 'suspend' },
              { kind: 'next' },
            ],
          })
        } catch (error) {
          suspCaught = error
        }
        expect(suspCaught).toBeInstanceOf(CorpusFailureError)
        expect((suspCaught as CorpusFailureError).identity.invariant).toBe('next-idle-dispatch-count')
      }

      {
        const postNextDriftHarness: CorpusHarness = {
          ...harness,
          createTestClock: (options) => {
            const inner = harness.createTestClock(options)
            return {
              ...inner,
              next: async () => {
                const ok = await inner.next()
                if (ok) await inner.advance(1)
                return ok
              },
            }
          },
        }
        let driftNextCaught: unknown
        try {
          await runOnce(postNextDriftHarness, {
            id: 'post-next-drift-rejected',
            regime: 'ordinary-fractional',
            initialWall: 0,
            ops: [
              { kind: 'after', id: 'w', ms: 5 },
              { kind: 'next' },
            ],
          })
        } catch (error) {
          driftNextCaught = error
        }
        expect(driftNextCaught).toBeInstanceOf(CorpusFailureError)
        expect((driftNextCaught as CorpusFailureError).identity.invariant).toBe('post-next-elapsed')
      }

      // Fault-injection checks: synchronous inline dispatch during `after()`, `setWall()`, `observe()`, or `until()` must fail immediately.
      {
        const inlineAfterHarness: CorpusHarness = {
          ...harness,
          createTestClock: (options) => {
            const inner = harness.createTestClock(options)
            return {
              ...inner,
              clock: {
                ...inner.clock,
                after: (_ms, run) => { run(); return () => {} },
              },
            }
          },
        }
        let inlineAfterCaught: unknown
        try {
          await runOnce(inlineAfterHarness, {
            id: 'inline-after-rejected',
            regime: 'ordinary-fractional',
            initialWall: 0,
            ops: [{ kind: 'after', id: 'w', ms: 10 }],
          })
        } catch (error) {
          inlineAfterCaught = error
        }
        expect(inlineAfterCaught).toBeInstanceOf(CorpusFailureError)
        expect((inlineAfterCaught as CorpusFailureError).identity.invariant).toBe('post-after-dispatch-count')

        const inlineSetWallHarness: CorpusHarness = {
          ...harness,
          createTestClock: (options) => {
            const inner = harness.createTestClock(options)
            let savedRun: (() => void) | undefined
            return {
              ...inner,
              clock: {
                ...inner.clock,
                after: (ms, run) => { savedRun = run; return inner.clock.after(ms, run) },
              },
              setWall: (w) => { inner.setWall(w); savedRun?.() },
            }
          },
        }
        let inlineSetWallCaught: unknown
        try {
          await runOnce(inlineSetWallHarness, {
            id: 'inline-setWall-rejected',
            regime: 'ordinary-fractional',
            initialWall: 0,
            ops: [{ kind: 'after', id: 'w', ms: 10 }, { kind: 'setWall', wall: 200 }],
          })
        } catch (error) {
          inlineSetWallCaught = error
        }
        expect(inlineSetWallCaught).toBeInstanceOf(CorpusFailureError)
        expect((inlineSetWallCaught as CorpusFailureError).identity.invariant).toBe('post-setWall-dispatch-count')

        const inlineObserveHarness: CorpusHarness = {
          ...harness,
          createTestClock: (options) => {
            const inner = harness.createTestClock(options)
            let savedRun: (() => void) | undefined
            return {
              ...inner,
              clock: {
                ...inner.clock,
                after: (ms, run) => { savedRun = run; return inner.clock.after(ms, run) },
                now: () => { const v = inner.clock.now(); const r = savedRun; savedRun = undefined; r?.(); return v },
              },
            }
          },
        }
        let inlineObserveCaught: unknown
        try {
          await runOnce(inlineObserveHarness, {
            id: 'inline-observe-rejected',
            regime: 'ordinary-fractional',
            initialWall: 0,
            ops: [{ kind: 'after', id: 'w', ms: 10 }, { kind: 'observe' }],
          })
        } catch (error) {
          inlineObserveCaught = error
        }
        expect(inlineObserveCaught).toBeInstanceOf(CorpusFailureError)
        expect((inlineObserveCaught as CorpusFailureError).identity.invariant).toBe('post-observe-dispatch-count')

        if (harness.supportsWall) {
          const inlineUntilHarness: CorpusHarness = {
            ...harness,
            createTestClock: (options) => {
              const inner = harness.createTestClock(options) as DeadlineTestClock
              return {
                ...inner,
                clock: {
                  ...inner.clock,
                  until: (_target: number, run: () => void) => { run(); return () => {} },
                },
              } as VariantTestClock
            },
          }
          let inlineUntilCaught: unknown
          try {
            await runOnce(inlineUntilHarness, {
              id: 'inline-until-rejected',
              regime: 'ordinary-fractional',
              initialWall: 0,
              ops: [{ kind: 'until', id: 'd', target: 100 }],
            })
          } catch (error) {
            inlineUntilCaught = error
          }
          expect(inlineUntilCaught).toBeInstanceOf(CorpusFailureError)
          expect((inlineUntilCaught as CorpusFailureError).identity.invariant).toBe('post-until-dispatch-count')
        }
      }

      // On wall-capable profiles, reduction must refuse dropping a required `observe()` that would turn the contract
      // failure into a `HarnessScopeError('unsupported-observation-protocol')`.
      if (harness.supportsWall) {
        const scopeGuardHistory: CorpusHistory = {
          id: 'reducer-scope-error-guard',
          regime: 'ordinary-fractional',
          initialWall: 0,
          ops: [
            { kind: 'until', id: 'D', target: 100 },
            { kind: 'advance', ms: 10 },
            { kind: 'after', id: 'W', ms: 0 },
            { kind: 'observe' },
            { kind: 'setWall', wall: 1_000 },
            { kind: 'next' },
          ],
        }
        let scopeGuardCaught: unknown
        try {
          await runCertifiedHistory(faultyHarness, scopeGuardHistory)
        } catch (error) {
          scopeGuardCaught = error
        }
        expect(scopeGuardCaught).toBeInstanceOf(CorpusFailureError)
        const sgErr = scopeGuardCaught as CorpusFailureError
        expect(sgErr.identity.invariant).toBe('crossing-elapsed')
        expect(sgErr.identity.subjectIds).toEqual(['W'])
        // Replaying the reduced trace must NOT hit HarnessScopeError; it must reproduce the exact contract failure identity.
        let sgReplay: unknown
        try {
          await runOnce(faultyHarness, deserializeHistory(serializeHistory(sgErr.reducedHistory!)))
        } catch (error) {
          sgReplay = error
        }
        expect(sgReplay).toBeInstanceOf(CorpusFailureError)
        expect(sameFailureIdentity((sgReplay as CorpusFailureError).identity, sgErr.identity)).toBe(true)
      }
    })
  })
}

export interface CoupledControllerSources {
  readonly monotonic: () => number
  readonly wall: () => number
  readonly timer: (ms: number, run: () => void) => () => void
  readonly turn: (run: () => void) => void
}

export interface CoupledControllerLike {
  readonly waiting: () => number
  readonly suspend: () => void
  readonly resume: () => void
  readonly clock: {
    readonly monotonic: () => number
    readonly now: () => number
    readonly after: (ms: number, run: () => void) => () => void
    readonly until: (time: number, run: () => void) => () => void
  }
  readonly close: () => void
}

interface RecordedWallObservation {
  readonly rawMono: number
  readonly rawWall: number
}

/**
 * Feeds passively recorded `(rawMono, rawWall)` source observations into an independent rational oracle without
 * introducing extra reads, calling back into the controller, or duplicating internal timer-plan logic (`covered()`).
 */
const applyRecordedObservations = (
  oracle: NumberOracle | ExactOracle,
  observations: readonly RecordedWallObservation[],
  fromIndex: number,
): number => {
  for (let i = fromIndex; i < observations.length; i++) {
    const obs = observations[i]!
    const t = oracleExactOf(obs.rawMono)
    oracle.nowT = t
    oracle.setWall(obs.rawWall)
    if (oracle instanceof ExactOracle) oracle.lookAt(t, t)
    else oracle.lookAt(t, obs.rawMono)
  }
  return observations.length
}

/**
 * Certifies unmodified automatic-observation witnesses directly against `ClockController` by passively recording
 * actual `(rawMono, rawWall)` source observations via `ClockSources.wall` and replaying those exact observation
 * events into the independent rational oracle.
 */
export const defineCoupledObservationTests = (
  name: string,
  profile: CorpusProfile,
  createController: (sources: CoupledControllerSources) => CoupledControllerLike,
): void => {
  describe(`${name} — coupled source-observation witnesses`, () => {
    it('matches the independent oracle on until(100) / advance(10) / after(0) / setWall(1000) / next()', () => {
      let rawMono = 0
      let rawWall = 0
      const turns: Array<() => void> = []
      const observedWalls: RecordedWallObservation[] = []
      let synced = 0
      const seen: string[] = []

      const oracle = profile === 'exact' ? new ExactOracle(0) : new NumberOracle(0, true)

      const controller = createController({
        monotonic: () => rawMono,
        wall: () => {
          observedWalls.push({ rawMono, rawWall })
          return rawWall
        },
        timer: () => () => {},
        turn: (run) => { turns.push(run) },
      })

      try {
        // 1. Register until(100): controller passively records wall=0 at rawMono=0 (clear=0).
        controller.clock.until(100, () => { seen.push('D') })
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        oracle.deadlines.push({
          kind: 'deadline',
          id: 'D',
          ticket: oracle.nextTicket++,
          target: 100,
          targetT: oracleExactOf(100),
        })

        // 2. Advance raw monotonic and wall by 10.
        rawMono = 10
        rawWall = 10

        // 3. Register after(0): enqueue W in oracle, run controller.after(0), then replay the recorded observation(s).
        const obsBeforeAfter = observedWalls.length
        if (oracle instanceof ExactOracle) {
          oracle.waits.push({ kind: 'wait', id: 'W', ticket: oracle.nextTicket++, dueT: oracleExactOf(10) })
        } else {
          oracle.waits.push({ kind: 'wait', id: 'W', ticket: oracle.nextTicket++, due: 10 })
        }
        controller.clock.after(0, () => { seen.push('W') })
        expect(observedWalls.length).toBeGreaterThan(obsBeforeAfter)
        expect(observedWalls[observedWalls.length - 1]).toEqual({ rawMono: 10, rawWall: 10 })
        synced = applyRecordedObservations(oracle, observedWalls, synced)

        // 4. Jump wall to 1000 and run the first turn: both controller and coupled oracle select 'W' first, then 'D'.
        rawWall = 1_000
        expect(turns.length).toBe(1)
        turns.shift()!()
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        const firstWinner = oracle.pickArbitrationWinnerAt(oracleExactOf(10))
        expect(firstWinner.id).toBe('W')
        expect(seen).toEqual(['W'])
        expect(controller.clock.monotonic()).toBe(10)
        expect(controller.clock.now()).toBe(1_000)
        oracle.removeById('W')

        // 5. Next turn runs the clamped deadline 'D'.
        expect(turns.length).toBe(1)
        turns.shift()!()
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        const secondWinner = oracle.pickArbitrationWinnerAt(oracleExactOf(10))
        expect(secondWinner.id).toBe('D')
        expect(seen).toEqual(['W', 'D'])
      } finally {
        controller.close()
      }
    })

    it('matches the independent oracle on until(100) / setWall(1000) / after(1) / setWall(0) / next()', () => {
      let rawMono = 0
      let rawWall = 0
      const turns: Array<() => void> = []
      const observedWalls: RecordedWallObservation[] = []
      let synced = 0
      const seen: string[] = []

      const oracle = profile === 'exact' ? new ExactOracle(0) : new NumberOracle(0, true)

      const controller = createController({
        monotonic: () => rawMono,
        wall: () => {
          observedWalls.push({ rawMono, rawWall })
          return rawWall
        },
        timer: () => () => {},
        turn: (run) => { turns.push(run) },
      })

      try {
        // 1. Register until(100) at wall=0.
        controller.clock.until(100, () => { seen.push('deadline') })
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        oracle.deadlines.push({
          kind: 'deadline',
          id: 'deadline',
          ticket: oracle.nextTicket++,
          target: 100,
          targetT: oracleExactOf(100),
        })

        // 2. Jump wall forward to 1_000, register after(1) (whose arm() observes wall=1_000 and promotes deadline!),
        //    then reset raw wall back to 0.
        rawWall = 1_000
        const obsBeforeAfter = observedWalls.length
        if (oracle instanceof ExactOracle) {
          oracle.waits.push({ kind: 'wait', id: 'duration', ticket: oracle.nextTicket++, dueT: oracleExactOf(1) })
        } else {
          oracle.waits.push({ kind: 'wait', id: 'duration', ticket: oracle.nextTicket++, due: 1 })
        }
        controller.clock.after(1, () => { seen.push('duration') })
        expect(observedWalls.length).toBeGreaterThan(obsBeforeAfter)
        expect(observedWalls[observedWalls.length - 1]).toEqual({ rawMono: 0, rawWall: 1_000 })
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        rawWall = 0

        // 3. First turn dispatches the already-promoted deadline at elapsed=0, retained now=1_000, waiting=1.
        expect(turns.length).toBe(1)
        turns.shift()!()
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        const winner = oracle.pickArbitrationWinnerAt(oracleExactOf(0))
        expect(winner.id).toBe('deadline')
        expect(seen).toEqual(['deadline'])
        expect(controller.clock.monotonic()).toBe(0)
        expect(controller.clock.now()).toBe(1_000)
        expect(controller.waiting()).toBe(1)
        oracle.removeById('deadline')
        expect(oracle.waitingCount()).toBe(1)
      } finally {
        controller.close()
      }
    })

    it('matches the independent oracle on until(100) / after(0) / suspend() / setWall(200) / resume() / setWall(0) / next()', () => {
      let rawMono = 0
      let rawWall = 0
      const turns: Array<() => void> = []
      const observedWalls: RecordedWallObservation[] = []
      let synced = 0
      const seen: string[] = []

      const oracle = profile === 'exact' ? new ExactOracle(0) : new NumberOracle(0, true)

      const controller = createController({
        monotonic: () => rawMono,
        wall: () => {
          observedWalls.push({ rawMono, rawWall })
          return rawWall
        },
        timer: () => () => {},
        turn: (run) => { turns.push(run) },
      })

      try {
        // 1. Register until(100) and after(0) (which queues a turn, setting turning=true).
        controller.clock.until(100, () => { seen.push('D') })
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        oracle.deadlines.push({
          kind: 'deadline',
          id: 'D',
          ticket: oracle.nextTicket++,
          target: 100,
          targetT: oracleExactOf(100),
        })
        if (oracle instanceof ExactOracle) {
          oracle.waits.push({ kind: 'wait', id: 'W', ticket: oracle.nextTicket++, dueT: oracleExactOf(0) })
        } else {
          oracle.waits.push({ kind: 'wait', id: 'W', ticket: oracle.nextTicket++, due: 0 })
        }
        controller.clock.after(0, () => { seen.push('W') })
        synced = applyRecordedObservations(oracle, observedWalls, synced)

        // 2. Zero-span suspend, jump wall to 200, resume while turning===true: resume() observes wall=200 once and
        //    admits D behind W before rawWall resets to 0.
        controller.suspend()
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        rawWall = 200
        const obsBeforeResume = observedWalls.length
        controller.resume()
        expect(observedWalls.length).toBe(obsBeforeResume + 1)
        expect(observedWalls[observedWalls.length - 1]).toEqual({ rawMono: 0, rawWall: 200 })
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        rawWall = 0

        // 3. First turn runs W at monotonic=0, retained now=200, waiting=1 (D already promoted in heap); second turn runs D.
        expect(turns.length).toBe(1)
        turns.shift()!()
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        const firstWinner = oracle.pickArbitrationWinnerAt(oracleExactOf(0))
        expect(firstWinner.id).toBe('W')
        expect(seen).toEqual(['W'])
        expect(controller.clock.monotonic()).toBe(0)
        expect(controller.clock.now()).toBe(200)
        expect(controller.waiting()).toBe(1)
        oracle.removeById('W')
        expect(oracle.hasUnresolvedDeadline('D')).toBe(false)
        expect(oracle.waitingCount()).toBe(1)

        expect(turns.length).toBe(1)
        turns.shift()!()
        synced = applyRecordedObservations(oracle, observedWalls, synced)
        const secondWinner = oracle.pickArbitrationWinnerAt(oracleExactOf(0))
        expect(secondWinner.id).toBe('D')
        expect(seen).toEqual(['W', 'D'])
        expect(controller.clock.now()).toBe(200)
        expect(controller.waiting()).toBe(0)
        oracle.removeById('D')
        expect(oracle.waitingCount()).toBe(0)
      } finally {
        controller.close()
      }
    })
  })
}

export const numberCorpusHarness = (harness: ClockVariantHarness, supportsWall: boolean): CorpusHarness => ({
  name: harness.name,
  profile: 'number',
  supportsWall,
  createTestClock: harness.createTestClock,
})
