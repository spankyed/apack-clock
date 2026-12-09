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
  oracleHex,
  oracleNearestEvenF64,
  oraclePrevFinite,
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
  | { readonly kind: 'advance'; readonly ms: number }
  | { readonly kind: 'suspend' }
  | { readonly kind: 'resume' }
  | { readonly kind: 'setWall'; readonly wall: number }
  | { readonly kind: 'observe' }
  | { readonly kind: 'after'; readonly id: string; readonly ms: number }
  | { readonly kind: 'until'; readonly id: string; readonly target: number }
  | {
      readonly kind: 'next'
      readonly checkTieArbitration?: boolean
      readonly expectCrossingKind?: 'already-eligible' | 'strict-future'
      readonly expectWinner?: string
    }

export type CorpusFailureCategory =
  | 'invalid-history'
  | 'uncoupled-observation'
  | 'observe-wall'
  | 'advance-sequence'
  | 'advance-callback-elapsed'
  | 'advance-callback-active'
  | 'advance-callback-wall'
  | 'post-advance-elapsed'
  | 'post-advance-monotonic'
  | 'post-advance-wall'
  | 'post-advance-waiting'
  | 'next-idle-return'
  | 'next-idle-elapsed'
  | 'next-dispatch-return'
  | 'next-dispatch-count'
  | 'next-unknown-id'
  | 'crossing-minimum'
  | 'crossing-elapsed'
  | 'crossing-active'
  | 'crossing-wall'
  | 'crossing-kind'
  | 'crossing-strict-future-advance'
  | 'crossing-predecessor'
  | 'crossing-lower-bound-t'
  | 'crossing-lower-bound-elapsed'
  | 'arbitration-winner'
  | 'expected-winner'
  | 'post-next-waiting'

export class CorpusFailureError extends Error {
  readonly category: CorpusFailureCategory
  constructor(category: CorpusFailureCategory, message: string) {
    super(message)
    this.name = 'CorpusFailureError'
    this.category = category
  }
}

const failCorpus = (category: CorpusFailureCategory, message: string): never => {
  throw new CorpusFailureError(category, `[category:${category}] ${message}`)
}

const assertCorpus = (category: CorpusFailureCategory, condition: boolean, message: string): void => {
  if (!condition) failCorpus(category, message)
}

const assertCorpusEq = <T>(category: CorpusFailureCategory, actual: T, expected: T, message: string): void => {
  if (!Object.is(actual, expected)) failCorpus(category, `${message} (expected ${String(expected)}, got ${String(actual)})`)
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
    readonly until: (time: number | Date, run: () => void) => () => void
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

interface BaseCandidate {
  readonly kind: 'wait' | 'deadline'
  readonly id: string
}

interface Certificate<C extends BaseCandidate = BaseCandidate> {
  readonly candidate: C
  readonly firstT: bigint
  readonly crossingKind: 'already-eligible' | 'strict-future'
}

type UncoupledHook = (detail: string) => never

interface ProfileOracle {
  nowT: bigint
  isSuspended(): boolean
  hasDeadlines(): boolean
  waitingCount(): number
  elapsedAt(t: bigint): number
  activeAt(t: bigint): number
  currentActive(): number
  observeWallAt(t: bigint): number
  observeCheckpoint(onUncoupled: UncoupledHook): number
  after(id: string, ms: number): void
  until(id: string, target: number, onUncoupled: UncoupledHook): void
  suspend(onUncoupled: UncoupledHook): void
  resume(onUncoupled: UncoupledHook): void
  setWall(wall: number): void
  advanceEndpoint(ms: number): bigint
  allCertificates(): readonly Certificate[]
  assertStrictFuturePredecessor(cert: Certificate, minT: bigint, ctx: (detail: string) => string): void
  pickArbitrationWinnerAt(minT: bigint, onUncoupled: UncoupledHook): { readonly id: string }
  removeById(id: string): void
}

const formatOp = (op: CorpusOp): string => {
  switch (op.kind) {
    case 'advance': return `advance(${oracleHex(op.ms)})`
    case 'setWall': return `setWall(${oracleHex(op.wall)})`
    case 'observe': return 'observe()'
    case 'after': return `after(${JSON.stringify(op.id)}, ${oracleHex(op.ms)})`
    case 'until': return `until(${JSON.stringify(op.id)}, ${oracleHex(op.target)})`
    case 'next': {
      const parts: string[] = []
      if (op.checkTieArbitration) parts.push('checkTie')
      if (op.expectCrossingKind) parts.push(`kind=${op.expectCrossingKind}`)
      if (op.expectWinner) parts.push(`winner=${JSON.stringify(op.expectWinner)}`)
      return parts.length > 0 ? `next(${parts.join(', ')})` : 'next()'
    }
    case 'suspend': return 'suspend()'
    case 'resume': return 'resume()'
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
  for (let i = 0; i < history.ops.length; i++) {
    const op = history.ops[i]!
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
        if (op.expectWinner !== undefined && !seenIds.has(op.expectWinner)) {
          return `op#${i} expectWinner ${JSON.stringify(op.expectWinner)} was never registered before next()`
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

interface NumberWait extends BaseCandidate {
  readonly kind: 'wait'
  readonly ticket: number
  readonly due: number
}

interface NumberDeadline extends BaseCandidate {
  readonly kind: 'deadline'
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
  /** Upper bound on the controller's internal `clear` when an uncoupled `after()` ran while deadlines waited. */
  uncertainClearMax: number | undefined = undefined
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

  lookAt(t: bigint, raw: number, onUncoupled: UncoupledHook): void {
    const wall = this.wallAtT(t)
    if (Number.isFinite(wall)) {
      this.said = this.said === undefined ? wall : Math.max(this.said, wall)
    }
    const at = this.activeAtRaw(raw)
    this.deadlines.sort((a, b) => (a.target !== b.target ? a.target - b.target : a.ticket - b.ticket))
    while (this.deadlines.length > 0 && this.said !== undefined && this.deadlines[0]!.target <= this.said) {
      const d = this.deadlines.shift()!
      const projected = at - (this.said - d.target)
      if (this.uncertainClearMax !== undefined && projected <= this.uncertainClearMax) {
        onUncoupled(
          `uncoupled observation boundary for deadline ${JSON.stringify(d.id)}: ` +
          `projected=${oracleHex(projected)} <= uncertainClearMax=${oracleHex(this.uncertainClearMax)} ` +
          `(oracle clear=${oracleHex(this.clear)}). Insert an explicit observe() checkpoint after after() when deadlines wait.`,
        )
      }
      if (projected <= this.clear) {
        this.waits.push({ kind: 'wait', id: d.id, ticket: this.nextTicket++, due: this.clear })
      } else {
        this.waits.push({ kind: 'wait', id: d.id, ticket: d.ticket, due: projected })
      }
    }
    this.clear = at
    this.uncertainClearMax = undefined
  }

  observeCheckpoint(onUncoupled: UncoupledHook): number {
    if (this.supportsWall && this.deadlines.length > 0) {
      this.lookAt(this.nowT, this.currentRaw(), onUncoupled)
      return this.said!
    }
    return this.observeWallAt(this.nowT)
  }

  after(id: string, ms: number): void {
    const at = this.currentActive()
    const due = at + ms
    this.waits.push({ kind: 'wait', id, ticket: this.nextTicket++, due })
    if (this.supportsWall && this.deadlines.length > 0 && !this.isSuspended()) {
      this.uncertainClearMax = this.uncertainClearMax === undefined ? at : Math.max(this.uncertainClearMax, at)
    }
  }

  until(id: string, target: number, onUncoupled: UncoupledHook): void {
    this.lookAt(this.nowT, this.currentRaw(), onUncoupled)
    if (target <= this.said!) {
      this.waits.push({ kind: 'wait', id, ticket: this.nextTicket++, due: this.clear })
    } else {
      this.deadlines.push({ kind: 'deadline', id, ticket: this.nextTicket++, target, targetT: oracleExactOf(target) })
    }
  }

  suspend(onUncoupled: UncoupledHook): void {
    if (this.suspendedRaw !== undefined) return
    const raw = this.elapsedAt(this.nowT)
    this.suspendedRaw = raw
    if (this.supportsWall && this.deadlines.length > 0) this.lookAt(this.nowT, raw, onUncoupled)
  }

  resume(onUncoupled: UncoupledHook): void {
    if (this.suspendedRaw === undefined) return
    const raw = this.elapsedAt(this.nowT)
    if (raw !== this.suspendedRaw) {
      this.activeBase = this.activeAtRaw(this.suspendedRaw)
      this.resumeAnchor = raw
    }
    this.suspendedRaw = undefined
    if (this.supportsWall && this.deadlines.length > 0) this.lookAt(this.nowT, raw, onUncoupled)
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

  assertStrictFuturePredecessor(cert: Certificate, minT: bigint, ctx: (detail: string) => string): void {
    const c = cert.candidate as NumberCandidate
    if (c.kind === 'wait') {
      const expectedElapsed = this.elapsedAt(minT)
      const prevRaw = oraclePrevFinite(expectedElapsed)
      assertCorpus(
        'crossing-predecessor',
        this.activeAtRaw(prevRaw) < c.due,
        ctx(`strict-future duration predecessor ${oracleHex(prevRaw)} must be ineligible (< due ${oracleHex(c.due)})`),
      )
      assertCorpus(
        'crossing-predecessor',
        this.activeAtRaw(expectedElapsed) >= c.due,
        ctx('selected duration crossing must satisfy active >= due'),
      )
      return
    }
    const prevWall = this.wallAtT(minT - 1n)
    const atWall = this.wallAtT(minT)
    assertCorpus(
      'crossing-predecessor',
      prevWall < c.target,
      ctx(`strict-future wall predecessor at minT-1 (${oracleHex(prevWall)}) must be < target ${oracleHex(c.target)}`),
    )
    assertCorpus(
      'crossing-predecessor',
      atWall >= c.target,
      ctx(`selected wall crossing (${oracleHex(atWall)}) must be >= target ${oracleHex(c.target)}`),
    )
  }

  pickArbitrationWinnerAt(minT: bigint, onUncoupled: UncoupledHook): NumberWait {
    const raw = this.elapsedAt(minT)
    if (this.supportsWall && this.deadlines.length > 0) this.lookAt(minT, raw, onUncoupled)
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

interface ExactWait extends BaseCandidate {
  readonly kind: 'wait'
  readonly ticket: number
  readonly dueT: bigint
}

interface ExactDeadline extends BaseCandidate {
  readonly kind: 'deadline'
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
  /** Upper bound on the controller's internal `clear` when an uncoupled `after()` ran while deadlines waited. */
  uncertainClearMaxT: bigint | undefined = undefined
  nextTicket = 0
  readonly waits: ExactWait[] = []
  readonly deadlines: ExactDeadline[] = []

  constructor(initialWall: number) {
    this.wallBaseT = oracleExactOf(initialWall)
  }

  isSuspended(): boolean { return this.suspendedT !== undefined }
  hasDeadlines(): boolean { return this.deadlines.length > 0 }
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

  lookAt(t: bigint, rawT: bigint, onUncoupled: UncoupledHook): void {
    this.observeWallAt(t)
    const at = this.activeAtT(rawT)
    this.deadlines.sort((a, b) => (a.targetT !== b.targetT ? (a.targetT < b.targetT ? -1 : 1) : a.ticket - b.ticket))
    while (this.deadlines.length > 0 && this.saidT !== undefined && this.deadlines[0]!.targetT <= this.saidT) {
      const d = this.deadlines.shift()!
      const projected = at - (this.saidT - d.targetT)
      if (this.uncertainClearMaxT !== undefined && projected <= this.uncertainClearMaxT) {
        onUncoupled(
          `uncoupled observation boundary for deadline ${JSON.stringify(d.id)}: ` +
          `projected=${projected} <= uncertainClearMaxT=${this.uncertainClearMaxT} ` +
          `(oracle clearT=${this.clearT}). Insert an explicit observe() checkpoint after after() when deadlines wait.`,
        )
      }
      if (projected <= this.clearT) {
        this.waits.push({ kind: 'wait', id: d.id, ticket: this.nextTicket++, dueT: this.clearT })
      } else {
        this.waits.push({ kind: 'wait', id: d.id, ticket: d.ticket, dueT: projected })
      }
    }
    this.clearT = at
    this.uncertainClearMaxT = undefined
  }

  observeCheckpoint(onUncoupled: UncoupledHook): number {
    if (this.deadlines.length > 0) {
      this.lookAt(this.nowT, this.suspendedT ?? this.nowT, onUncoupled)
      return this.said!
    }
    return this.observeWallAt(this.nowT)
  }

  after(id: string, ms: number): void {
    const at = this.currentActiveT()
    const dueT = at + oracleExactOf(ms)
    this.waits.push({ kind: 'wait', id, ticket: this.nextTicket++, dueT })
    if (this.deadlines.length > 0 && !this.isSuspended()) {
      this.uncertainClearMaxT = this.uncertainClearMaxT === undefined ? at : maxBig(this.uncertainClearMaxT, at)
    }
  }

  until(id: string, target: number, onUncoupled: UncoupledHook): void {
    this.lookAt(this.nowT, this.suspendedT ?? this.nowT, onUncoupled)
    const targetT = oracleExactOf(target)
    if (targetT <= this.saidT!) {
      this.waits.push({ kind: 'wait', id, ticket: this.nextTicket++, dueT: this.clearT })
    } else {
      this.deadlines.push({ kind: 'deadline', id, ticket: this.nextTicket++, target, targetT })
    }
  }

  suspend(onUncoupled: UncoupledHook): void {
    if (this.suspendedT !== undefined) return
    this.suspendedT = this.nowT
    if (this.deadlines.length > 0) this.lookAt(this.nowT, this.nowT, onUncoupled)
  }

  resume(onUncoupled: UncoupledHook): void {
    if (this.suspendedT === undefined) return
    this.activeBaseT = this.activeAtT(this.suspendedT)
    this.resumeAnchorT = this.nowT
    this.suspendedT = undefined
    if (this.deadlines.length > 0) this.lookAt(this.nowT, this.nowT, onUncoupled)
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

  assertStrictFuturePredecessor(cert: Certificate, minT: bigint, ctx: (detail: string) => string): void {
    const c = cert.candidate as ExactCandidate
    if (c.kind === 'wait') {
      assertCorpus(
        'crossing-predecessor',
        this.activeAtT(minT - 1n) < c.dueT,
        ctx('strict-future exact duration predecessor at minT-1 must be < dueT'),
      )
      assertCorpus(
        'crossing-predecessor',
        this.activeAtT(minT) >= c.dueT,
        ctx('selected exact duration crossing must satisfy activeAtT(minT) >= dueT'),
      )
      return
    }
    const prevWall = this.wallAtT(minT - 1n)
    const atWall = this.wallAtT(minT)
    assertCorpus(
      'crossing-predecessor',
      prevWall < c.target,
      ctx(`strict-future wall predecessor at minT-1 (${oracleHex(prevWall)}) must be < target ${oracleHex(c.target)}`),
    )
    assertCorpus(
      'crossing-predecessor',
      atWall >= c.target,
      ctx(`selected wall crossing (${oracleHex(atWall)}) must be >= target ${oracleHex(c.target)}`),
    )
  }

  pickArbitrationWinnerAt(minT: bigint, onUncoupled: UncoupledHook): ExactWait {
    if (this.deadlines.length > 0) this.lookAt(minT, minT, onUncoupled)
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

const runOnce = async (harness: CorpusHarness, history: CorpusHistory): Promise<void> => {
  const shapeError = validateHistoryShape(harness, history)
  if (shapeError !== undefined) {
    failCorpus('invalid-history', `[corpus:${history.id} profile=${harness.profile}] ${shapeError}`)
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

  try {
    for (let i = 0; i < history.ops.length; i++) {
      const op = history.ops[i]!
      const ctx = (detail: string): string => failContext(history, harness.profile, i, detail)
      const onUncoupled: UncoupledHook = (detail) => failCorpus('uncoupled-observation', ctx(detail))
      switch (op.kind) {
        case 'after':
          oracle.after(op.id, op.ms)
          t.clock.after(op.ms, () => recordFire(op.id))
          break
        case 'until':
          oracle.until(op.id, op.target, onUncoupled)
          ;(t as DeadlineTestClock).clock.until(op.target, () => recordFire(op.id))
          break
        case 'observe': {
          const expectedWall = oracle.observeCheckpoint(onUncoupled)
          const actualWall = t.clock.now()
          assertCorpusEq(
            'observe-wall',
            actualWall,
            expectedWall,
            ctx(`observe() wall mismatch: expected ${oracleHex(expectedWall)}, got ${oracleHex(actualWall)}`),
          )
          break
        }
        case 'suspend':
          oracle.suspend(onUncoupled)
          t.suspend()
          break
        case 'resume':
          oracle.resume(onUncoupled)
          t.resume()
          break
        case 'setWall':
          oracle.setWall(op.wall)
          t.setWall(op.wall)
          break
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
              const winner = oracle.pickArbitrationWinnerAt(minT, onUncoupled)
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
          const actualIds = actualEvents.map((e) => e.id).join(',')
          const expectedIds = expectedEvents.map((e) => e.id).join(',')
          assertCorpusEq('advance-sequence', actualIds, expectedIds, ctx('advance() callback sequence mismatch'))
          for (let j = 0; j < expectedEvents.length; j++) {
            const act = actualEvents[j]!
            const exp = expectedEvents[j]!
            assertCorpusEq(
              'advance-callback-elapsed',
              act.elapsed,
              exp.elapsed,
              ctx(`advance() callback #${j} (${exp.id}) elapsed mismatch: expected ${oracleHex(exp.elapsed)}, got ${oracleHex(act.elapsed)}`),
            )
            assertCorpusEq(
              'advance-callback-active',
              act.active,
              exp.active,
              ctx(`advance() callback #${j} (${exp.id}) active mismatch: expected ${oracleHex(exp.active)}, got ${oracleHex(act.active)}`),
            )
            assertCorpusEq(
              'advance-callback-wall',
              act.wall,
              exp.wall,
              ctx(`advance() callback #${j} (${exp.id}) wall mismatch: expected ${oracleHex(exp.wall)}, got ${oracleHex(act.wall)}`),
            )
          }
          const expectedPostElapsed = oracle.elapsedAt(oracle.nowT)
          assertCorpusEq(
            'post-advance-elapsed',
            t.elapsed(),
            expectedPostElapsed,
            ctx(`post-advance elapsed mismatch (expected ${oracleHex(expectedPostElapsed)}, got ${oracleHex(t.elapsed())})`),
          )
          const expectedPostMono = oracle.currentActive()
          assertCorpusEq(
            'post-advance-monotonic',
            t.clock.monotonic(),
            expectedPostMono,
            ctx(`post-advance monotonic mismatch (expected ${oracleHex(expectedPostMono)}, got ${oracleHex(t.clock.monotonic())})`),
          )
          if (!oracle.hasDeadlines()) {
            const expectedWall = oracle.observeWallAt(oracle.nowT)
            assertCorpusEq(
              'post-advance-wall',
              t.clock.now(),
              expectedWall,
              ctx(`post-advance wall mismatch (expected ${oracleHex(expectedWall)}, got ${oracleHex(t.clock.now())})`),
            )
          }
          assertCorpusEq('post-advance-waiting', t.waiting(), oracle.waitingCount(), ctx('post-advance waiting() count mismatch'))
          break
        }
        case 'next': {
          const beforeNowT = oracle.nowT
          const beforeElapsed = oracle.elapsedAt(beforeNowT)
          const beforeLen = fired.length
          const certs = oracle.isSuspended() ? [] : oracle.allCertificates()

          if (certs.length === 0) {
            const stepped = await t.next()
            assertCorpusEq('next-idle-return', stepped, false, ctx('expected next() to return false with no eligible/pending work'))
            assertCorpusEq('next-idle-elapsed', t.elapsed(), beforeElapsed, ctx('idle next() must not advance elapsed()'))
            break
          }

          let minT = certs[0]!.firstT
          for (const c of certs) if (c.firstT < minT) minT = c.firstT

          const stepped = await t.next()
          assertCorpusEq('next-dispatch-return', stepped, true, ctx('expected next() to dispatch a pending candidate'))
          assertCorpusEq('next-dispatch-count', fired.length, beforeLen + 1, ctx('expected exactly one callback during next()'))

          const ev = fired[beforeLen]!
          const selectedCert = certs.find((c) => c.candidate.id === ev.id)
          assertCorpus('next-unknown-id', selectedCert !== undefined, ctx(`fired unknown/non-pending id ${JSON.stringify(ev.id)}`))

          // Certificate 1 (Minimum crossing): no still-pending candidate may have a strictly earlier eligible coordinate.
          assertCorpusEq(
            'crossing-minimum',
            selectedCert!.firstT,
            minT,
            ctx(`competing-candidate certificate failed: selected ${ev.id} at firstT=${selectedCert!.firstT}, minimum pending firstT=${minT}`),
          )

          const expectedElapsed = oracle.elapsedAt(minT)
          const expectedActive = oracle.activeAt(minT)
          assertCorpusEq(
            'crossing-elapsed',
            ev.elapsed,
            expectedElapsed,
            ctx(`elapsed at crossing mismatch: expected ${oracleHex(expectedElapsed)}, got ${oracleHex(ev.elapsed)}`),
          )
          assertCorpusEq(
            'crossing-active',
            ev.active,
            expectedActive,
            ctx(`active monotonic at crossing mismatch: expected ${oracleHex(expectedActive)}, got ${oracleHex(ev.active)}`),
          )

          if (op.expectCrossingKind !== undefined) {
            assertCorpusEq(
              'crossing-kind',
              selectedCert!.crossingKind,
              op.expectCrossingKind,
              ctx(`expected crossingKind=${op.expectCrossingKind}, got ${selectedCert!.crossingKind}`),
            )
          }

          // Certificate 2 (Strict-future vs lower-bound crossing distinction):
          if (selectedCert!.crossingKind === 'strict-future') {
            assertCorpus('crossing-strict-future-advance', minT > beforeNowT, ctx('strict-future crossing must advance strictly past beforeNowT'))
            oracle.assertStrictFuturePredecessor(selectedCert!, minT, ctx)
          } else {
            assertCorpusEq('crossing-lower-bound-t', minT, beforeNowT, ctx('already-eligible lower bound must stay at beforeNowT'))
            assertCorpusEq('crossing-lower-bound-elapsed', ev.elapsed, beforeElapsed, ctx('already-eligible lower bound must keep elapsed unchanged'))
          }

          // Certificate 3 (Separate equal-time arbitration & wall observation):
          oracle.nowT = minT
          const arbitrationWinner = oracle.pickArbitrationWinnerAt(minT, onUncoupled)
          const expectedWall = oracle.observeWallAt(minT)
          assertCorpusEq(
            'crossing-wall',
            ev.wall,
            expectedWall,
            ctx(`wall at crossing mismatch: expected ${oracleHex(expectedWall)}, got ${oracleHex(ev.wall)}`),
          )

          const tiedCount = certs.filter((c) => c.firstT === minT).length
          if (op.checkTieArbitration || tiedCount > 1) {
            assertCorpusEq(
              'arbitration-winner',
              ev.id,
              arbitrationWinner.id,
              ctx(`equal-time arbitration mismatch among ${tiedCount} candidates tied at minT=${minT}: expected ${arbitrationWinner.id}, got ${ev.id}`),
            )
          }
          if (op.expectWinner !== undefined) {
            assertCorpusEq(
              'expected-winner',
              ev.id,
              op.expectWinner,
              ctx(`expected winner ${JSON.stringify(op.expectWinner)}, got ${JSON.stringify(ev.id)}`),
            )
          }
          oracle.removeById(ev.id)
          assertCorpusEq('post-next-waiting', t.waiting(), oracle.waitingCount(), ctx('post-next waiting() count mismatch'))
          break
        }
      }
    }
  } finally {
    t.close()
  }
}

const reproducesCategory = async (
  harness: CorpusHarness,
  history: CorpusHistory,
  category: CorpusFailureCategory,
): Promise<boolean> => {
  if (validateHistoryShape(harness, history) !== undefined) return false
  try {
    await runOnce(harness, history)
    return false
  } catch (error) {
    return error instanceof CorpusFailureError && error.category === category
  }
}

/**
 * Greedily reduces a failing history via prefix truncation and op-pruning while preserving both valid history shape
 * and the exact `CorpusFailureCategory`. Produces a reduced failing trace (not guaranteed globally minimal).
 */
const reduceFailingHistory = async (
  harness: CorpusHarness,
  history: CorpusHistory,
  category: CorpusFailureCategory,
): Promise<CorpusHistory> => {
  let ops = [...history.ops]
  let lo = 1
  let hi = ops.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (await reproducesCategory(harness, { ...history, ops: ops.slice(0, mid) }, category)) hi = mid
    else lo = mid + 1
  }
  ops = ops.slice(0, lo)
  for (let i = ops.length - 2; i >= 0; i--) {
    const candidate = [...ops.slice(0, i), ...ops.slice(i + 1)]
    if (await reproducesCategory(harness, { ...history, ops: candidate }, category)) {
      ops = candidate
    }
  }
  return { ...history, ops }
}

export const runCertifiedHistory = async (harness: CorpusHarness, history: CorpusHistory): Promise<void> => {
  try {
    await runOnce(harness, history)
  } catch (error) {
    if (error instanceof CorpusFailureError) {
      const reduced = await reduceFailingHistory(harness, history, error.category)
      throw new CorpusFailureError(
        error.category,
        `${error.message}\nReduced replayable trace (${reduced.ops.length}/${history.ops.length} ops, category=${error.category}):\n${formatTrace(reduced, reduced.ops.length - 1)}`,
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
    // Explicit `observe()` couples the observation boundary (`clear = 10`) after `after(0)` so `setWall(1_000)` clamps
    // `D` to `due = 10` with a fresh ticket behind `W` on both controller and oracle.
    initialWall: 0,
    ops: [
      { kind: 'until', id: 'D', target: 100 },
      { kind: 'advance', ms: 10 },
      { kind: 'after', id: 'W', ms: 0 },
      { kind: 'observe' },
      { kind: 'setWall', wall: 1_000 },
      { kind: 'next', checkTieArbitration: true, expectCrossingKind: 'already-eligible', expectWinner: 'W' },
      { kind: 'next', checkTieArbitration: true, expectCrossingKind: 'already-eligible', expectWinner: 'D' },
    ],
  },
  {
    id: 'competing-equal-time-arbitration-separate',
    regime: 'ordinary-fractional',
    initialWall: 500,
    ops: [
      { kind: 'after', id: 'waitFirst', ms: 1.5 },
      { kind: 'until', id: 'deadlineSecond', target: 501.5 },
      { kind: 'next', checkTieArbitration: true },
      { kind: 'next', checkTieArbitration: true },
      { kind: 'until', id: 'deadlineFirst', target: 503.5 },
      { kind: 'after', id: 'waitSecond', ms: 2 },
      { kind: 'next', checkTieArbitration: true },
      { kind: 'next', checkTieArbitration: true },
      { kind: 'suspend' },
      { kind: 'advance', ms: 0.25 },
      { kind: 'resume' },
      { kind: 'after', id: 'tieA', ms: 0.5 },
      { kind: 'after', id: 'tieB', ms: 0.5 },
      { kind: 'next', checkTieArbitration: true },
      { kind: 'next', checkTieArbitration: true },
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

      it('rejects uncoupled clamped-deadline arbitration explicitly instead of comparing under mismatched observation histories', async () => {
        const uncoupled: CorpusHistory = {
          id: 'uncoupled-after-then-setwall-witness',
          regime: 'ordinary-fractional',
          initialWall: 0,
          ops: [
            { kind: 'until', id: 'D', target: 100 },
            { kind: 'advance', ms: 10 },
            { kind: 'after', id: 'W', ms: 0 },
            { kind: 'setWall', wall: 1_000 },
            { kind: 'next', checkTieArbitration: true },
          ],
        }
        let caught: unknown
        try {
          await runOnce(harness, uncoupled)
        } catch (error) {
          caught = error
        }
        expect(caught).toBeInstanceOf(CorpusFailureError)
        expect((caught as CorpusFailureError).category).toBe('uncoupled-observation')
        expect((caught as CorpusFailureError).message).toContain('observe()')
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

    it('records bit-exact hex inputs, seed, failure category, and a category-preserving reduced trace on crossing violation', async () => {
      // Fault-injected proxy biasing elapsed() ONLY during `next()` dispatch so preceding ops succeed and the failure
      // specifically exercises the crossing certificate + category-preserving greedy trace reducer.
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
      expect(err.category).toBe('crossing-elapsed')
      expect(err.message).toContain('[category:crossing-elapsed]')
      expect(err.message).toContain('elapsed at crossing mismatch')
      expect(err.message).toContain('seed=101')
      expect(err.message).toMatch(/0x[0-9a-f]{16}/)
      const match = err.message.match(/Reduced replayable trace \((\d+)\/(\d+) ops, category=crossing-elapsed\):/)
      expect(match).not.toBeNull()
      const reducedLen = Number(match![1])
      const origLen = Number(match![2])
      expect(reducedLen).toBeGreaterThanOrEqual(2)
      expect(reducedLen).toBeLessThan(origLen)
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
  readonly clock: {
    readonly monotonic: () => number
    readonly now: () => number
    readonly after: (ms: number, run: () => void) => () => void
    readonly until: (time: number, run: () => void) => () => void
  }
  readonly close: () => void
}

/**
 * Certifies the reviewer's `until(100) / advance(10) / after(0) / setWall(1_000) / next()` arbitration witness directly
 * against `ClockController` by recording the controller's actual `(raw, wall)` observation events via `ClockSources.wall`
 * and replaying those exact observation boundaries into the independent rational oracle (without duplicating internal
 * timer-plan logic such as `covered()`).
 */
export const defineCoupledObservationTests = (
  name: string,
  profile: CorpusProfile,
  createController: (sources: CoupledControllerSources) => CoupledControllerLike,
): void => {
  describe(`${name} — coupled observation-trace arbitration witness`, () => {
    it('matches the independent oracle on until(100) / advance(10) / after(0) / setWall(1000) / next() when observations are coupled', () => {
      let rawMono = 0
      let rawWall = 0
      const turns: Array<() => void> = []
      const observedWalls: Array<{ readonly rawMono: number; readonly rawWall: number }> = []
      const seen: string[] = []

      const oracle = profile === 'exact' ? new ExactOracle(0) : new NumberOracle(0, true)
      const onUncoupled: UncoupledHook = (detail) => failCorpus('uncoupled-observation', detail)

      const controller = createController({
        monotonic: () => rawMono,
        wall: () => {
          observedWalls.push({ rawMono, rawWall })
          // Couple the independent oracle to the exact observation event performed by the controller.
          if (oracle instanceof ExactOracle) {
            const t = oracleExactOf(rawMono)
            oracle.nowT = t
            oracle.setWall(rawWall)
            oracle.lookAt(t, t, onUncoupled)
          } else {
            const t = oracleExactOf(rawMono)
            oracle.nowT = t
            oracle.setWall(rawWall)
            oracle.lookAt(t, rawMono, onUncoupled)
          }
          return rawWall
        },
        timer: () => () => {},
        turn: (run) => { turns.push(run) },
      })

      try {
        // 1. Register until(100): controller observes wall=0 at rawMono=0 (clear=0).
        const dTicketBefore = oracle.nextTicket
        controller.clock.until(100, () => { seen.push('D') })
        oracle.deadlines.push({
          kind: 'deadline',
          id: 'D',
          ticket: dTicketBefore,
          target: 100,
          targetT: oracleExactOf(100),
        })
        oracle.nextTicket++

        // 2. Advance raw monotonic and wall by 10.
        rawMono = 10
        rawWall = 10

        // 3. Register after(0): enqueue W (matching controller's enqueue-before-arm order), then controller's arm()
        //    observes wall=10 at rawMono=10, advancing clear to 10 in both the controller and the coupled oracle!
        const obsBeforeAfter = observedWalls.length
        if (oracle instanceof ExactOracle) {
          oracle.waits.push({ kind: 'wait', id: 'W', ticket: oracle.nextTicket++, dueT: oracleExactOf(10) })
        } else {
          oracle.waits.push({ kind: 'wait', id: 'W', ticket: oracle.nextTicket++, due: 10 })
        }
        controller.clock.after(0, () => { seen.push('W') })
        // Confirm the controller actually performed the wall observation during after(0) reconciliation.
        expect(observedWalls.length).toBeGreaterThan(obsBeforeAfter)
        expect(observedWalls[observedWalls.length - 1]).toEqual({ rawMono: 10, rawWall: 10 })

        // 4. Jump wall to 1000 and run the first turn: both controller and coupled oracle select 'W' first, then 'D'.
        rawWall = 1_000
        expect(turns.length).toBe(1)
        turns.shift()!()
        const firstWinner = oracle.pickArbitrationWinnerAt(oracleExactOf(10), onUncoupled)
        expect(firstWinner.id).toBe('W')
        expect(seen).toEqual(['W'])
        expect(controller.clock.monotonic()).toBe(10)
        expect(controller.clock.now()).toBe(1_000)
        oracle.removeById('W')

        // 5. Next turn runs the clamped deadline 'D'.
        expect(turns.length).toBe(1)
        turns.shift()!()
        const secondWinner = oracle.pickArbitrationWinnerAt(oracleExactOf(10), onUncoupled)
        expect(secondWinner.id).toBe('D')
        expect(seen).toEqual(['W', 'D'])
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
