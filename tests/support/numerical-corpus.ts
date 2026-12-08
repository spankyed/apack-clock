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
  | { readonly kind: 'after'; readonly id: string; readonly ms: number }
  | { readonly kind: 'until'; readonly id: string; readonly target: number }
  | { readonly kind: 'next'; readonly checkTieArbitration?: boolean }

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

interface ProfileOracle {
  nowT: bigint
  isSuspended(): boolean
  hasDeadlines(): boolean
  waitingCount(): number
  elapsedAt(t: bigint): number
  activeAt(t: bigint): number
  currentActive(): number
  observeWallAt(t: bigint): number
  after(id: string, ms: number): void
  until(id: string, target: number): void
  suspend(): void
  resume(): void
  setWall(wall: number): void
  advanceEndpoint(ms: number): bigint
  allCertificates(): readonly Certificate[]
  assertStrictFuturePredecessor(cert: Certificate, minT: bigint, ctx: (detail: string) => string): void
  pickArbitrationWinnerAt(minT: bigint): { readonly id: string }
  removeById(id: string): void
}

const formatOp = (op: CorpusOp): string => {
  switch (op.kind) {
    case 'advance': return `advance(${oracleHex(op.ms)})`
    case 'setWall': return `setWall(${oracleHex(op.wall)})`
    case 'after': return `after(${JSON.stringify(op.id)}, ${oracleHex(op.ms)})`
    case 'until': return `until(${JSON.stringify(op.id)}, ${oracleHex(op.target)})`
    case 'next': return op.checkTieArbitration ? 'next(checkTie)' : 'next()'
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
  elapsedAt(t: bigint): number { return oracleFloorF64(t) }
  wallAtT(t: bigint): number { return oracleFloorF64(this.wallBaseT + (t - this.wallAnchorT)) }
  activeAtRaw(raw: number): number { return Math.min(this.activeBase + (raw - this.resumeAnchor), raw) }
  activeAt(t: bigint): number { return this.activeAtRaw(this.elapsedAt(t)) }
  currentRaw(): number { return this.suspendedRaw ?? this.elapsedAt(this.nowT) }
  currentActive(): number { return this.activeAtRaw(this.currentRaw()) }

  effectiveSaidAt(t: bigint): number {
    const w = this.wallAtT(t)
    return this.said === undefined ? w : Math.max(this.said, w)
  }

  observeWallAt(t: bigint): number {
    this.said = this.effectiveSaidAt(t)
    return this.said
  }

  lookAt(t: bigint, raw: number): void {
    const wall = this.wallAtT(t)
    this.said = this.said === undefined ? wall : Math.max(this.said, wall)
    const at = this.activeAtRaw(raw)
    this.deadlines.sort((a, b) => (a.target !== b.target ? a.target - b.target : a.ticket - b.ticket))
    while (this.deadlines.length > 0 && this.deadlines[0]!.target <= this.said) {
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

  after(id: string, ms: number): void {
    const due = this.currentActive() + ms
    this.waits.push({ kind: 'wait', id, ticket: this.nextTicket++, due })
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

  assertStrictFuturePredecessor(cert: Certificate, minT: bigint, ctx: (detail: string) => string): void {
    const c = cert.candidate as NumberCandidate
    if (c.kind === 'wait') {
      const expectedElapsed = this.elapsedAt(minT)
      const prevRaw = oraclePrevFinite(expectedElapsed)
      expect(
        this.activeAtRaw(prevRaw),
        ctx(`strict-future duration predecessor ${oracleHex(prevRaw)} must be ineligible (< due ${oracleHex(c.due)})`),
      ).toBeLessThan(c.due)
      expect(
        this.activeAtRaw(expectedElapsed),
        ctx('selected duration crossing must satisfy active >= due'),
      ).toBeGreaterThanOrEqual(c.due)
      return
    }
    const prevWall = this.wallAtT(minT - 1n)
    const atWall = this.wallAtT(minT)
    expect(
      prevWall,
      ctx(`strict-future wall predecessor at minT-1 (${oracleHex(prevWall)}) must be < target ${oracleHex(c.target)}`),
    ).toBeLessThan(c.target)
    expect(
      atWall,
      ctx(`selected wall crossing (${oracleHex(atWall)}) must be >= target ${oracleHex(c.target)}`),
    ).toBeGreaterThanOrEqual(c.target)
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
  wallAtT(t: bigint): number { return oracleFloorF64(this.wallBaseT + (t - this.wallAnchorT)) }
  activeAtT(t: bigint): bigint { return this.activeBaseT + (t - this.resumeAnchorT) }
  activeAt(t: bigint): number { return oracleNearestEvenF64(this.activeAtT(t)) }
  currentActiveT(): bigint { return this.activeAtT(this.suspendedT ?? this.nowT) }
  currentActive(): number { return oracleNearestEvenF64(this.currentActiveT()) }

  effectiveSaidAt(t: bigint): number {
    const w = this.wallAtT(t)
    return this.said === undefined ? w : Math.max(this.said, w)
  }

  observeWallAt(t: bigint): number {
    this.said = this.effectiveSaidAt(t)
    this.saidT = oracleExactOf(this.said)
    return this.said
  }

  lookAt(t: bigint, rawT: bigint): void {
    this.observeWallAt(t)
    const at = this.activeAtT(rawT)
    this.deadlines.sort((a, b) => (a.targetT !== b.targetT ? (a.targetT < b.targetT ? -1 : 1) : a.ticket - b.ticket))
    while (this.deadlines.length > 0 && this.deadlines[0]!.targetT <= this.saidT!) {
      const d = this.deadlines.shift()!
      const projected = at - (this.saidT! - d.targetT)
      if (projected <= this.clearT) {
        this.waits.push({ kind: 'wait', id: d.id, ticket: this.nextTicket++, dueT: this.clearT })
      } else {
        this.waits.push({ kind: 'wait', id: d.id, ticket: d.ticket, dueT: projected })
      }
    }
    this.clearT = at
  }

  after(id: string, ms: number): void {
    const dueT = this.currentActiveT() + oracleExactOf(ms)
    this.waits.push({ kind: 'wait', id, ticket: this.nextTicket++, dueT })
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

  assertStrictFuturePredecessor(cert: Certificate, minT: bigint, ctx: (detail: string) => string): void {
    const c = cert.candidate as ExactCandidate
    if (c.kind === 'wait') {
      expect(
        this.activeAtT(minT - 1n) < c.dueT,
        ctx('strict-future exact duration predecessor at minT-1 must be < dueT'),
      ).toBe(true)
      expect(
        this.activeAtT(minT) >= c.dueT,
        ctx('selected exact duration crossing must satisfy activeAtT(minT) >= dueT'),
      ).toBe(true)
      return
    }
    const prevWall = this.wallAtT(minT - 1n)
    const atWall = this.wallAtT(minT)
    expect(
      prevWall,
      ctx(`strict-future wall predecessor at minT-1 (${oracleHex(prevWall)}) must be < target ${oracleHex(c.target)}`),
    ).toBeLessThan(c.target)
    expect(
      atWall,
      ctx(`selected wall crossing (${oracleHex(atWall)}) must be >= target ${oracleHex(c.target)}`),
    ).toBeGreaterThanOrEqual(c.target)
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

const runOnce = async (harness: CorpusHarness, history: CorpusHistory): Promise<void> => {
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
      switch (op.kind) {
        case 'after':
          oracle.after(op.id, op.ms)
          t.clock.after(op.ms, () => recordFire(op.id))
          break
        case 'until':
          if (!harness.supportsWall) throw new Error(ctx('until() requires a deadline-capable harness'))
          oracle.until(op.id, op.target)
          ;(t as DeadlineTestClock).clock.until(op.target, () => recordFire(op.id))
          break
        case 'suspend':
          oracle.suspend()
          t.suspend()
          break
        case 'resume':
          oracle.resume()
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
          expect(actualEvents.map((e) => e.id), ctx('advance() callback sequence mismatch')).toEqual(expectedEvents.map((e) => e.id))
          for (let j = 0; j < expectedEvents.length; j++) {
            const act = actualEvents[j]!
            const exp = expectedEvents[j]!
            expect(act.elapsed, ctx(`advance() callback #${j} (${exp.id}) elapsed mismatch: expected ${oracleHex(exp.elapsed)}, got ${oracleHex(act.elapsed)}`)).toBe(exp.elapsed)
            expect(act.active, ctx(`advance() callback #${j} (${exp.id}) active mismatch: expected ${oracleHex(exp.active)}, got ${oracleHex(act.active)}`)).toBe(exp.active)
            expect(act.wall, ctx(`advance() callback #${j} (${exp.id}) wall mismatch: expected ${oracleHex(exp.wall)}, got ${oracleHex(act.wall)}`)).toBe(exp.wall)
          }
          expect(t.elapsed(), ctx(`post-advance elapsed mismatch (expected ${oracleHex(oracle.elapsedAt(oracle.nowT))}, got ${oracleHex(t.elapsed())})`)).toBe(oracle.elapsedAt(oracle.nowT))
          expect(t.clock.monotonic(), ctx(`post-advance monotonic mismatch (expected ${oracleHex(oracle.currentActive())}, got ${oracleHex(t.clock.monotonic())})`)).toBe(oracle.currentActive())
          if (!oracle.hasDeadlines()) {
            const expectedWall = oracle.observeWallAt(oracle.nowT)
            expect(t.clock.now(), ctx(`post-advance wall mismatch (expected ${oracleHex(expectedWall)}, got ${oracleHex(t.clock.now())})`)).toBe(expectedWall)
          }
          expect(t.waiting(), ctx('post-advance waiting() count mismatch')).toBe(oracle.waitingCount())
          break
        }
        case 'next': {
          const beforeNowT = oracle.nowT
          const beforeElapsed = oracle.elapsedAt(beforeNowT)
          const beforeLen = fired.length
          const certs = oracle.isSuspended() ? [] : oracle.allCertificates()

          if (certs.length === 0) {
            const stepped = await t.next()
            expect(stepped, ctx('expected next() to return false with no eligible/pending work')).toBe(false)
            expect(t.elapsed(), ctx('idle next() must not advance elapsed()')).toBe(beforeElapsed)
            break
          }

          let minT = certs[0]!.firstT
          for (const c of certs) if (c.firstT < minT) minT = c.firstT

          const stepped = await t.next()
          expect(stepped, ctx('expected next() to dispatch a pending candidate')).toBe(true)
          expect(fired.length, ctx('expected exactly one callback during next()')).toBe(beforeLen + 1)

          const ev = fired[beforeLen]!
          const selectedCert = certs.find((c) => c.candidate.id === ev.id)
          expect(selectedCert, ctx(`fired unknown/non-pending id ${JSON.stringify(ev.id)}`)).toBeDefined()

          // Certificate 1 (Minimum crossing): no still-pending candidate may have a strictly earlier eligible coordinate.
          expect(
            selectedCert!.firstT,
            ctx(`competing-candidate certificate failed: selected ${ev.id} at firstT=${selectedCert!.firstT}, minimum pending firstT=${minT}`),
          ).toBe(minT)

          const expectedElapsed = oracle.elapsedAt(minT)
          const expectedActive = oracle.activeAt(minT)
          expect(ev.elapsed, ctx(`elapsed at crossing mismatch: expected ${oracleHex(expectedElapsed)}, got ${oracleHex(ev.elapsed)}`)).toBe(expectedElapsed)
          expect(ev.active, ctx(`active monotonic at crossing mismatch: expected ${oracleHex(expectedActive)}, got ${oracleHex(ev.active)}`)).toBe(expectedActive)

          // Certificate 2 (Strict-future vs lower-bound crossing distinction):
          if (selectedCert!.crossingKind === 'strict-future') {
            expect(minT > beforeNowT, ctx('strict-future crossing must advance strictly past beforeNowT')).toBe(true)
            oracle.assertStrictFuturePredecessor(selectedCert!, minT, ctx)
          } else {
            expect(minT, ctx('already-eligible lower bound must stay at beforeNowT')).toBe(beforeNowT)
            expect(ev.elapsed, ctx('already-eligible lower bound must keep elapsed unchanged')).toBe(beforeElapsed)
          }

          // Certificate 3 (Separate equal-time arbitration & wall observation):
          oracle.nowT = minT
          const arbitrationWinner = oracle.pickArbitrationWinnerAt(minT)
          const expectedWall = oracle.observeWallAt(minT)
          expect(ev.wall, ctx(`wall at crossing mismatch: expected ${oracleHex(expectedWall)}, got ${oracleHex(ev.wall)}`)).toBe(expectedWall)

          const tiedCount = certs.filter((c) => c.firstT === minT).length
          if (op.checkTieArbitration || tiedCount > 1) {
            expect(
              ev.id,
              ctx(`equal-time arbitration mismatch among ${tiedCount} candidates tied at minT=${minT}: expected ${arbitrationWinner.id}, got ${ev.id}`),
            ).toBe(arbitrationWinner.id)
          }
          oracle.removeById(ev.id)
          expect(t.waiting(), ctx('post-next waiting() count mismatch')).toBe(oracle.waitingCount())
          break
        }
      }
    }
  } finally {
    t.close()
  }
}

const reproducesFailure = async (harness: CorpusHarness, history: CorpusHistory): Promise<boolean> => {
  try {
    await runOnce(harness, history)
    return false
  } catch {
    return true
  }
}

/** Shrinks a failing history via prefix truncation and greedy op-pruning so failures report a replayable minimized trace. */
const minimizeFailingHistory = async (harness: CorpusHarness, history: CorpusHistory): Promise<CorpusHistory> => {
  let ops = [...history.ops]
  let lo = 1
  let hi = ops.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (await reproducesFailure(harness, { ...history, ops: ops.slice(0, mid) })) hi = mid
    else lo = mid + 1
  }
  ops = ops.slice(0, lo)
  for (let i = ops.length - 2; i >= 0; i--) {
    const candidate = [...ops.slice(0, i), ...ops.slice(i + 1)]
    if (await reproducesFailure(harness, { ...history, ops: candidate })) {
      ops = candidate
    }
  }
  return { ...history, ops }
}

export const runCertifiedHistory = async (harness: CorpusHarness, history: CorpusHistory): Promise<void> => {
  try {
    await runOnce(harness, history)
  } catch (error) {
    const minimized = await minimizeFailingHistory(harness, history)
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(
      `${message}\nMinimized replayable trace (${minimized.ops.length}/${history.ops.length} ops):\n${formatTrace(minimized, minimized.ops.length - 1)}`,
    )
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
  const starts = [0.1, 1, 2 ** 53]
  const deltas = [0.1, 0.2, 0.35, 0.5, 0.7, 1, 2]
  const start = pick(rng, starts)
  const wallStart = 1_000
  const ops: CorpusOp[] = [{ kind: 'advance', ms: start }, { kind: 'setWall', wall: wallStart }]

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
  return { id: `seeded-competing-${seed}`, regime: 'mixed-seeded', seed, initialWall: wallStart, ops }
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
    initialWall: 1_000,
    ops: [
      { kind: 'advance', ms: 2 ** 53 },
      { kind: 'setWall', wall: 1_000 },
      { kind: 'after', id: 'wCoarse', ms: 2 },
      { kind: 'until', id: 'dHalf', target: 1_001.5 },
      { kind: 'until', id: 'dPast', target: 999.5 },
      { kind: 'next' },
      { kind: 'next' },
      { kind: 'suspend' },
      { kind: 'advance', ms: 4 },
      { kind: 'resume' },
      { kind: 'next' },
      { kind: 'advance', ms: 2 },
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
    }

    it('records bit-exact hex inputs, seed, and a replayable minimized trace when a driver violates a next() crossing certificate', async () => {
      // Fault-injected proxy biasing elapsed() ONLY during `next()` dispatch so preceding ops succeed and the failure
      // specifically exercises the crossing certificate + multi-op greedy trace minimizer.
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
      let caught: Error | undefined
      try {
        await runCertifiedHistory(faultyHarness, seeded)
      } catch (error) {
        caught = error instanceof Error ? error : new Error(String(error))
      }
      expect(caught).toBeDefined()
      expect(caught!.message).toContain('elapsed at crossing mismatch')
      expect(caught!.message).toContain('seed=101')
      expect(caught!.message).toMatch(/0x[0-9a-f]{16}/)
      const match = caught!.message.match(/Minimized replayable trace \((\d+)\/(\d+) ops\):/)
      expect(match).not.toBeNull()
      const minLen = Number(match![1])
      const origLen = Number(match![2])
      expect(minLen).toBeGreaterThanOrEqual(2)
      expect(minLen).toBeLessThan(origLen)
    })
  })
}

export const numberCorpusHarness = (harness: ClockVariantHarness, supportsWall: boolean): CorpusHarness => ({
  name: harness.name,
  profile: 'number',
  supportsWall,
  createTestClock: harness.createTestClock,
})
