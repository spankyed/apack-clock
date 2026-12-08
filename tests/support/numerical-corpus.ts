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
  | { readonly kind: 'next'; readonly expectFired?: boolean; readonly checkTieArbitration?: boolean }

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
  readonly wall: number | undefined
}

const formatOp = (op: CorpusOp): string => {
  switch (op.kind) {
    case 'advance': return `advance(${oracleHex(op.ms)})`
    case 'setWall': return `setWall(${oracleHex(op.wall)})`
    case 'after': return `after(${JSON.stringify(op.id)}, ${oracleHex(op.ms)})`
    case 'until': return `until(${JSON.stringify(op.id)}, ${oracleHex(op.target)})`
    case 'next': return `next(${op.expectFired === false ? 'idle' : 'fire'})`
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

interface CandidateCertificate {
  readonly candidate: NumberCandidate
  readonly firstT: bigint
  readonly crossingKind: 'already-eligible' | 'strict-future'
}

class NumberOracle {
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

  rawAtT(t: bigint): number {
    return oracleFloorF64(t)
  }

  wallAtT(t: bigint): number {
    return oracleFloorF64(this.wallBaseT + (t - this.wallAnchorT))
  }

  activeAtRaw(raw: number): number {
    return Math.min(this.activeBase + (raw - this.resumeAnchor), raw)
  }

  currentRaw(): number {
    return this.suspendedRaw ?? this.rawAtT(this.nowT)
  }

  currentActive(): number {
    return this.activeAtRaw(this.currentRaw())
  }

  effectiveSaidAt(t: bigint): number {
    const w = this.wallAtT(t)
    return this.said === undefined ? w : Math.max(this.said, w)
  }

  /** Models `look(raw)` wall-deadline promotion at `(t, raw)`. */
  lookAt(t: bigint, raw: number): void {
    const wall = this.wallAtT(t)
    this.said = this.said === undefined ? wall : Math.max(this.said, wall)
    const at = this.activeAtRaw(raw)
    // Promote all deadlines with `target <= said` in ascending `(target, ticket)` order.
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

  /** Independently computes the first eligible coordinate for a single pending wait or deadline at `this.nowT`. */
  certifyCandidate(c: NumberCandidate): CandidateCertificate {
    const curRaw = this.rawAtT(this.nowT)
    if (c.kind === 'wait') {
      if (this.activeAtRaw(curRaw) >= c.due) {
        return { candidate: c, firstT: this.nowT, crossingKind: 'already-eligible' }
      }
      const minRaw = oracleFirstRawAtOrAfter(curRaw, (r) => this.activeAtRaw(r) >= c.due)
      const firstT = oracleExactOf(minRaw)
      return { candidate: c, firstT, crossingKind: 'strict-future' }
    }
    const effSaid = this.effectiveSaidAt(this.nowT)
    if (c.target <= effSaid) {
      return { candidate: c, firstT: this.nowT, crossingKind: 'already-eligible' }
    }
    const firstT = this.wallAnchorT + (c.targetT - this.wallBaseT)
    return { candidate: c, firstT, crossingKind: 'strict-future' }
  }

  allCertificates(): CandidateCertificate[] {
    return [
      ...this.waits.map((w) => this.certifyCandidate(w)),
      ...this.deadlines.map((d) => this.certifyCandidate(d)),
    ]
  }

  /** Computes the documented Number-profile `advance(ms)` endpoint `endT`. */
  advanceEndpoint(ms: number): bigint {
    const exactEndT = this.nowT + oracleExactOf(ms)
    if (this.suspendedRaw !== undefined) return exactEndT
    const targetActive = this.currentActive() + ms
    const minRaw = oracleFirstRawAtOrAfter(this.rawAtT(this.nowT), (r) => this.activeAtRaw(r) >= targetActive)
    return maxBig(exactEndT, oracleExactOf(minRaw))
  }

  /** Selects the expected equal-time winner after promoting deadlines at `minT` (separate from min-crossing certificate). */
  pickArbitrationWinnerAt(minT: bigint): NumberWait {
    const raw = this.rawAtT(minT)
    if (this.supportsWall && this.deadlines.length > 0) {
      this.lookAt(minT, raw)
    }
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

interface ExactCandidateCertificate {
  readonly candidate: ExactCandidate
  readonly firstT: bigint
  readonly crossingKind: 'already-eligible' | 'strict-future'
}

class ExactOracle {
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

  elapsedAtT(t: bigint): number {
    return oracleNearestEvenF64(t)
  }

  wallAtT(t: bigint): number {
    return oracleFloorF64(this.wallBaseT + (t - this.wallAnchorT))
  }

  activeAtT(t: bigint): bigint {
    return this.activeBaseT + (t - this.resumeAnchorT)
  }

  currentActiveT(): bigint {
    return this.activeAtT(this.suspendedT ?? this.nowT)
  }

  effectiveSaidAt(t: bigint): number {
    const w = this.wallAtT(t)
    return this.said === undefined ? w : Math.max(this.said, w)
  }

  lookAt(t: bigint, rawT: bigint): void {
    const wall = this.wallAtT(t)
    this.said = this.said === undefined ? wall : Math.max(this.said, wall)
    this.saidT = oracleExactOf(this.said)
    const at = this.activeAtT(rawT)
    this.deadlines.sort((a, b) => (a.targetT !== b.targetT ? (a.targetT < b.targetT ? -1 : 1) : a.ticket - b.ticket))
    while (this.deadlines.length > 0 && this.deadlines[0]!.targetT <= this.saidT) {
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

  certifyCandidate(c: ExactCandidate): ExactCandidateCertificate {
    if (c.kind === 'wait') {
      const curActive = this.activeAtT(this.nowT)
      if (curActive >= c.dueT) {
        return { candidate: c, firstT: this.nowT, crossingKind: 'already-eligible' }
      }
      const firstT = this.resumeAnchorT + (c.dueT - this.activeBaseT)
      return { candidate: c, firstT, crossingKind: 'strict-future' }
    }
    const effSaid = this.effectiveSaidAt(this.nowT)
    if (c.target <= effSaid) {
      return { candidate: c, firstT: this.nowT, crossingKind: 'already-eligible' }
    }
    const firstT = this.wallAnchorT + (c.targetT - this.wallBaseT)
    return { candidate: c, firstT, crossingKind: 'strict-future' }
  }

  allCertificates(): ExactCandidateCertificate[] {
    return [
      ...this.waits.map((w) => this.certifyCandidate(w)),
      ...this.deadlines.map((d) => this.certifyCandidate(d)),
    ]
  }

  pickArbitrationWinnerAt(minT: bigint): ExactWait {
    if (this.deadlines.length > 0) {
      this.lookAt(minT, minT)
    }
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

// ─── History Executor & Independent Certificate Verifier ──────────────────────────────────────────────────────────────

const runNumberHistory = async (harness: CorpusHarness, history: CorpusHistory): Promise<void> => {
  const initialWall = history.initialWall ?? 0
  const t = harness.createTestClock({ wall: initialWall })
  const oracle = new NumberOracle(initialWall, harness.supportsWall)
  const fired: FiredEvent[] = []

  const recordFire = (id: string): void => {
    fired.push({
      id,
      elapsed: t.elapsed(),
      active: t.clock.monotonic(),
      wall: harness.supportsWall ? t.clock.now() : undefined,
    })
  }

  try {
    for (let i = 0; i < history.ops.length; i++) {
      const op = history.ops[i]!
      switch (op.kind) {
        case 'after': {
          const due = oracle.currentActive() + op.ms
          oracle.waits.push({ kind: 'wait', id: op.id, ticket: oracle.nextTicket++, due })
          t.clock.after(op.ms, () => recordFire(op.id))
          break
        }
        case 'until': {
          if (!harness.supportsWall) throw new Error(failContext(history, 'number', i, 'until() requires a deadline-capable harness'))
          const raw = oracle.currentRaw()
          oracle.lookAt(oracle.nowT, raw)
          if (op.target <= oracle.said!) {
            oracle.waits.push({ kind: 'wait', id: op.id, ticket: oracle.nextTicket++, due: oracle.clear })
          } else {
            oracle.deadlines.push({
              kind: 'deadline',
              id: op.id,
              ticket: oracle.nextTicket++,
              target: op.target,
              targetT: oracleExactOf(op.target),
            })
          }
          ;(t as DeadlineTestClock).clock.until(op.target, () => recordFire(op.id))
          break
        }
        case 'suspend': {
          if (oracle.suspendedRaw === undefined) {
            const raw = oracle.rawAtT(oracle.nowT)
            oracle.suspendedRaw = raw
            if (harness.supportsWall && oracle.deadlines.length > 0) {
              oracle.lookAt(oracle.nowT, raw)
            }
          }
          t.suspend()
          break
        }
        case 'resume': {
          if (oracle.suspendedRaw !== undefined) {
            const raw = oracle.rawAtT(oracle.nowT)
            if (raw !== oracle.suspendedRaw) {
              oracle.activeBase = oracle.activeAtRaw(oracle.suspendedRaw)
              oracle.resumeAnchor = raw
            }
            oracle.suspendedRaw = undefined
            if (harness.supportsWall && oracle.deadlines.length > 0) {
              oracle.lookAt(oracle.nowT, raw)
            }
          }
          t.resume()
          break
        }
        case 'setWall': {
          oracle.wallBaseT = oracleExactOf(op.wall)
          oracle.wallAnchorT = oracle.nowT
          t.setWall(op.wall)
          break
        }
        case 'advance': {
          const beforeLen = fired.length
          const endT = oracle.advanceEndpoint(op.ms)
          // Advance oracle event-by-event across all candidates reaching eligibility at or before `endT`.
          const expectedFiredIds: string[] = []
          if (oracle.suspendedRaw === undefined) {
            while (true) {
              const certs = oracle.allCertificates()
              if (certs.length === 0) break
              let minT = certs[0]!.firstT
              for (const c of certs) if (c.firstT < minT) minT = c.firstT
              if (minT > endT) break
              oracle.nowT = minT
              const winner = oracle.pickArbitrationWinnerAt(minT)
              oracle.removeById(winner.id)
              expectedFiredIds.push(winner.id)
            }
          }
          oracle.nowT = endT
          await t.advance(op.ms)

          const actualIds = fired.slice(beforeLen).map((e) => e.id)
          expect(actualIds, failContext(history, 'number', i, 'advance() callback sequence mismatch')).toEqual(expectedFiredIds)
          expect(t.elapsed(), failContext(history, 'number', i, `post-advance elapsed mismatch (expected ${oracleHex(oracle.rawAtT(oracle.nowT))}, got ${oracleHex(t.elapsed())})`)).toBe(oracle.rawAtT(oracle.nowT))
          expect(t.clock.monotonic(), failContext(history, 'number', i, `post-advance monotonic mismatch (expected ${oracleHex(oracle.currentActive())}, got ${oracleHex(t.clock.monotonic())})`)).toBe(oracle.currentActive())
          expect(t.waiting(), failContext(history, 'number', i, 'post-advance waiting() count mismatch')).toBe(oracle.waits.length + oracle.deadlines.length)
          break
        }
        case 'next': {
          const beforeNowT = oracle.nowT
          const beforeElapsed = oracle.rawAtT(beforeNowT)
          const beforeLen = fired.length
          const certs = oracle.suspendedRaw !== undefined ? [] : oracle.allCertificates()

          if (certs.length === 0) {
            const stepped = await t.next()
            expect(stepped, failContext(history, 'number', i, 'expected next() to return false with no eligible/pending work')).toBe(false)
            expect(t.elapsed(), failContext(history, 'number', i, 'idle next() must not advance elapsed()')).toBe(beforeElapsed)
            break
          }

          let minT = certs[0]!.firstT
          for (const c of certs) if (c.firstT < minT) minT = c.firstT

          const stepped = await t.next()
          expect(stepped, failContext(history, 'number', i, 'expected next() to dispatch a pending candidate')).toBe(true)
          expect(fired.length, failContext(history, 'number', i, 'expected exactly one callback during next()')).toBe(beforeLen + 1)

          const ev = fired[beforeLen]!
          const selectedCert = certs.find((c) => c.candidate.id === ev.id)
          expect(selectedCert, failContext(history, 'number', i, `fired unknown/non-pending id ${JSON.stringify(ev.id)}`)).toBeDefined()

          // Certificate 1 (Minimum crossing): no still-pending candidate may have a strictly earlier eligible coordinate.
          expect(
            selectedCert!.firstT,
            failContext(
              history,
              'number',
              i,
              `competing-candidate certificate failed: selected ${ev.id} at firstT=${selectedCert!.firstT}, but minimum pending firstT=${minT}`,
            ),
          ).toBe(minT)

          const expectedElapsed = oracle.rawAtT(minT)
          const expectedActive = oracle.activeAtRaw(expectedElapsed)
          expect(ev.elapsed, failContext(history, 'number', i, `elapsed at crossing mismatch: expected ${oracleHex(expectedElapsed)}, got ${oracleHex(ev.elapsed)}`)).toBe(expectedElapsed)
          expect(ev.active, failContext(history, 'number', i, `active monotonic at crossing mismatch: expected ${oracleHex(expectedActive)}, got ${oracleHex(ev.active)}`)).toBe(expectedActive)

          // Certificate 2 (Strict-future vs lower-bound crossing distinction):
          if (selectedCert!.crossingKind === 'strict-future') {
            expect(minT > beforeNowT, failContext(history, 'number', i, 'strict-future crossing must advance strictly past beforeNowT')).toBe(true)
            if (selectedCert!.candidate.kind === 'wait') {
              const prevRaw = oraclePrevFinite(expectedElapsed)
              expect(
                oracle.activeAtRaw(prevRaw),
                failContext(history, 'number', i, `strict-future duration predecessor ${oracleHex(prevRaw)} must be ineligible (< due ${oracleHex(selectedCert!.candidate.due)})`),
              ).toBeLessThan(selectedCert!.candidate.due)
              expect(
                expectedActive,
                failContext(history, 'number', i, 'selected duration crossing must satisfy active >= due'),
              ).toBeGreaterThanOrEqual(selectedCert!.candidate.due)
            } else {
              const prevWall = oracle.wallAtT(minT - 1n)
              const atWall = oracle.wallAtT(minT)
              expect(
                prevWall,
                failContext(history, 'number', i, `strict-future wall predecessor at minT-1 (${oracleHex(prevWall)}) must be < target ${oracleHex(selectedCert!.candidate.target)}`),
              ).toBeLessThan(selectedCert!.candidate.target)
              expect(
                atWall,
                failContext(history, 'number', i, `selected wall crossing (${oracleHex(atWall)}) must be >= target ${oracleHex(selectedCert!.candidate.target)}`),
              ).toBeGreaterThanOrEqual(selectedCert!.candidate.target)
            }
          } else {
            // Already-eligible lower bound: time must NOT move and predecessor ineligibility does NOT apply.
            expect(minT, failContext(history, 'number', i, 'already-eligible lower bound must stay at beforeNowT')).toBe(beforeNowT)
            expect(ev.elapsed, failContext(history, 'number', i, 'already-eligible lower bound must keep elapsed unchanged')).toBe(beforeElapsed)
          }

          // Certificate 3 (Separate equal-time arbitration check):
          oracle.nowT = minT
          const arbitrationWinner = oracle.pickArbitrationWinnerAt(minT)
          const tiedCount = certs.filter((c) => c.firstT === minT).length
          if (op.checkTieArbitration || tiedCount > 1) {
            expect(
              ev.id,
              failContext(history, 'number', i, `equal-time arbitration mismatch among ${tiedCount} candidates tied at minT=${minT}: expected ${arbitrationWinner.id}, got ${ev.id}`),
            ).toBe(arbitrationWinner.id)
          }
          oracle.removeById(ev.id)
          expect(t.waiting(), failContext(history, 'number', i, 'post-next waiting() count mismatch')).toBe(oracle.waits.length + oracle.deadlines.length)
          break
        }
      }
    }
  } finally {
    t.close()
  }
}

const runExactHistory = async (harness: CorpusHarness, history: CorpusHistory): Promise<void> => {
  const initialWall = history.initialWall ?? 0
  const t = harness.createTestClock({ wall: initialWall }) as DeadlineTestClock
  const oracle = new ExactOracle(initialWall)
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
      switch (op.kind) {
        case 'after': {
          const dueT = oracle.currentActiveT() + oracleExactOf(op.ms)
          oracle.waits.push({ kind: 'wait', id: op.id, ticket: oracle.nextTicket++, dueT })
          t.clock.after(op.ms, () => recordFire(op.id))
          break
        }
        case 'until': {
          const rawT = oracle.suspendedT ?? oracle.nowT
          oracle.lookAt(oracle.nowT, rawT)
          const targetT = oracleExactOf(op.target)
          if (targetT <= oracle.saidT!) {
            oracle.waits.push({ kind: 'wait', id: op.id, ticket: oracle.nextTicket++, dueT: oracle.clearT })
          } else {
            oracle.deadlines.push({
              kind: 'deadline',
              id: op.id,
              ticket: oracle.nextTicket++,
              target: op.target,
              targetT,
            })
          }
          t.clock.until(op.target, () => recordFire(op.id))
          break
        }
        case 'suspend': {
          if (oracle.suspendedT === undefined) {
            oracle.suspendedT = oracle.nowT
            if (oracle.deadlines.length > 0) {
              oracle.lookAt(oracle.nowT, oracle.nowT)
            }
          }
          t.suspend()
          break
        }
        case 'resume': {
          if (oracle.suspendedT !== undefined) {
            oracle.activeBaseT = oracle.activeAtT(oracle.suspendedT)
            oracle.resumeAnchorT = oracle.nowT
            oracle.suspendedT = undefined
            if (oracle.deadlines.length > 0) {
              oracle.lookAt(oracle.nowT, oracle.nowT)
            }
          }
          t.resume()
          break
        }
        case 'setWall': {
          oracle.wallBaseT = oracleExactOf(op.wall)
          oracle.wallAnchorT = oracle.nowT
          t.setWall(op.wall)
          break
        }
        case 'advance': {
          const beforeLen = fired.length
          const endT = oracle.nowT + oracleExactOf(op.ms)
          const expectedFiredIds: string[] = []
          if (oracle.suspendedT === undefined) {
            while (true) {
              const certs = oracle.allCertificates()
              if (certs.length === 0) break
              let minT = certs[0]!.firstT
              for (const c of certs) if (c.firstT < minT) minT = c.firstT
              if (minT > endT) break
              oracle.nowT = minT
              const winner = oracle.pickArbitrationWinnerAt(minT)
              oracle.removeById(winner.id)
              expectedFiredIds.push(winner.id)
            }
          }
          oracle.nowT = endT
          await t.advance(op.ms)

          const actualIds = fired.slice(beforeLen).map((e) => e.id)
          expect(actualIds, failContext(history, 'exact', i, 'advance() callback sequence mismatch')).toEqual(expectedFiredIds)
          expect(t.elapsed(), failContext(history, 'exact', i, `post-advance elapsed mismatch (expected ${oracleHex(oracle.elapsedAtT(oracle.nowT))}, got ${oracleHex(t.elapsed())})`)).toBe(oracle.elapsedAtT(oracle.nowT))
          expect(t.clock.monotonic(), failContext(history, 'exact', i, `post-advance monotonic mismatch (expected ${oracleHex(oracleNearestEvenF64(oracle.currentActiveT()))}, got ${oracleHex(t.clock.monotonic())})`)).toBe(oracleNearestEvenF64(oracle.currentActiveT()))
          expect(t.waiting(), failContext(history, 'exact', i, 'post-advance waiting() count mismatch')).toBe(oracle.waits.length + oracle.deadlines.length)
          break
        }
        case 'next': {
          const beforeNowT = oracle.nowT
          const beforeElapsed = oracle.elapsedAtT(beforeNowT)
          const beforeLen = fired.length
          const certs = oracle.suspendedT !== undefined ? [] : oracle.allCertificates()

          if (certs.length === 0) {
            const stepped = await t.next()
            expect(stepped, failContext(history, 'exact', i, 'expected next() to return false with no eligible/pending work')).toBe(false)
            expect(t.elapsed(), failContext(history, 'exact', i, 'idle next() must not advance elapsed()')).toBe(beforeElapsed)
            break
          }

          let minT = certs[0]!.firstT
          for (const c of certs) if (c.firstT < minT) minT = c.firstT

          const stepped = await t.next()
          expect(stepped, failContext(history, 'exact', i, 'expected next() to dispatch a pending candidate')).toBe(true)
          expect(fired.length, failContext(history, 'exact', i, 'expected exactly one callback during next()')).toBe(beforeLen + 1)

          const ev = fired[beforeLen]!
          const selectedCert = certs.find((c) => c.candidate.id === ev.id)
          expect(selectedCert, failContext(history, 'exact', i, `fired unknown/non-pending id ${JSON.stringify(ev.id)}`)).toBeDefined()

          // Certificate 1 (Minimum crossing):
          expect(
            selectedCert!.firstT,
            failContext(history, 'exact', i, `competing-candidate certificate failed: selected ${ev.id} at firstT=${selectedCert!.firstT}, minimum pending firstT=${minT}`),
          ).toBe(minT)

          const expectedElapsed = oracle.elapsedAtT(minT)
          const expectedActive = oracleNearestEvenF64(oracle.activeAtT(minT))
          expect(ev.elapsed, failContext(history, 'exact', i, `elapsed at crossing mismatch: expected ${oracleHex(expectedElapsed)}, got ${oracleHex(ev.elapsed)}`)).toBe(expectedElapsed)
          expect(ev.active, failContext(history, 'exact', i, `active monotonic at crossing mismatch: expected ${oracleHex(expectedActive)}, got ${oracleHex(ev.active)}`)).toBe(expectedActive)

          // Certificate 2 (Strict-future vs lower-bound crossing distinction):
          if (selectedCert!.crossingKind === 'strict-future') {
            expect(minT > beforeNowT, failContext(history, 'exact', i, 'strict-future crossing must advance strictly past beforeNowT')).toBe(true)
            if (selectedCert!.candidate.kind === 'wait') {
              expect(
                oracle.activeAtT(minT - 1n) < selectedCert!.candidate.dueT,
                failContext(history, 'exact', i, 'strict-future exact duration predecessor at minT-1 must be < dueT'),
              ).toBe(true)
              expect(
                oracle.activeAtT(minT) >= selectedCert!.candidate.dueT,
                failContext(history, 'exact', i, 'selected exact duration crossing must satisfy activeAtT(minT) >= dueT'),
              ).toBe(true)
            } else {
              const prevWall = oracle.wallAtT(minT - 1n)
              const atWall = oracle.wallAtT(minT)
              expect(
                prevWall,
                failContext(history, 'exact', i, `strict-future wall predecessor at minT-1 (${oracleHex(prevWall)}) must be < target ${oracleHex(selectedCert!.candidate.target)}`),
              ).toBeLessThan(selectedCert!.candidate.target)
              expect(
                atWall,
                failContext(history, 'exact', i, `selected wall crossing (${oracleHex(atWall)}) must be >= target ${oracleHex(selectedCert!.candidate.target)}`),
              ).toBeGreaterThanOrEqual(selectedCert!.candidate.target)
            }
          } else {
            expect(minT, failContext(history, 'exact', i, 'already-eligible lower bound must stay at beforeNowT')).toBe(beforeNowT)
            expect(ev.elapsed, failContext(history, 'exact', i, 'already-eligible lower bound must keep elapsed unchanged')).toBe(beforeElapsed)
          }

          // Certificate 3 (Separate equal-time arbitration check):
          oracle.nowT = minT
          const arbitrationWinner = oracle.pickArbitrationWinnerAt(minT)
          const tiedCount = certs.filter((c) => c.firstT === minT).length
          if (op.checkTieArbitration || tiedCount > 1) {
            expect(
              ev.id,
              failContext(history, 'exact', i, `equal-time arbitration mismatch among ${tiedCount} candidates tied at minT=${minT}: expected ${arbitrationWinner.id}, got ${ev.id}`),
            ).toBe(arbitrationWinner.id)
          }
          oracle.removeById(ev.id)
          expect(t.waiting(), failContext(history, 'exact', i, 'post-next waiting() count mismatch')).toBe(oracle.waits.length + oracle.deadlines.length)
          break
        }
      }
    }
  } finally {
    t.close()
  }
}

const runOnce = (harness: CorpusHarness, history: CorpusHistory): Promise<void> =>
  harness.profile === 'exact' ? runExactHistory(harness, history) : runNumberHistory(harness, history)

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
  // 1. Binary search for shortest failing prefix.
  let lo = 1
  let hi = ops.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (await reproducesFailure(harness, { ...history, ops: ops.slice(0, mid) })) hi = mid
    else lo = mid + 1
  }
  ops = ops.slice(0, lo)
  // 2. Greedy backward removal of non-essential ops (bounded to one pass so failure reporting stays fast).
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
    // Continue beyond crossing before the next suspend cycle.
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
      { kind: 'resume' },
      { kind: 'after', id: 'w1', ms: 0.2 },
      { kind: 'after', id: 'w2', ms: 0.5 },
      { kind: 'next' }, // w1 crosses strictly in future
      // Continuation beyond w1 crossing + second suspend + zero-span third suspend
      { kind: 'advance', ms: 0.15 },
      { kind: 'suspend' },
      { kind: 'advance', ms: 0.7 },
      { kind: 'resume' },
      { kind: 'after', id: 'w3', ms: 0.1 },
      { kind: 'suspend' },
      { kind: 'resume' }, // zero-span suspend identity
      { kind: 'next' }, // w3 vs w2 competing durations
      { kind: 'next' }, // remaining wait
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
      { kind: 'next' }, // sub1 strict-future subnormal crossing
      { kind: 'suspend' },
      { kind: 'advance', ms: 2 ** -1023 },
      { kind: 'resume' },
      { kind: 'next' }, // crosses subnormal -> normal boundary (2^-1022)
      { kind: 'advance', ms: 2 ** -1022 }, // continuation in normal domain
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
      { kind: 'next' }, // crosses 2^53 exponent transition
      { kind: 'next' },
      { kind: 'advance', ms: 2 },
    ],
  },
  {
    id: 'coarse-origin-sub-ulp-and-continuation',
    regime: 'coarse-origin',
    ops: [
      { kind: 'advance', ms: 2 ** 53 },
      // On Number profiles `2^53 + 0.25 === 2^53` (already-eligible lower bound); on Exact profile strict future!
      { kind: 'after', id: 'subUlp', ms: 0.25 },
      { kind: 'after', id: 'twoMs', ms: 2 },
      { kind: 'next' },
      { kind: 'suspend' },
      { kind: 'advance', ms: 4 },
      { kind: 'resume' },
      { kind: 'suspend' },
      { kind: 'advance', ms: 1 }, // sub-ULP suspend span at 2^53 + 4
      { kind: 'resume' },
      { kind: 'next' }, // twoMs crossing
      { kind: 'advance', ms: 1 }, // continuation: two 1ms advances accumulate exact 2ms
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
      // Wall is now ~1000.5, active monotonic is 0.2.
      { kind: 'after', id: 'wLate', ms: 0.6 },
      { kind: 'after', id: 'wMid', ms: 0.4 },
      { kind: 'until', id: 'dFirst', target: 1_000.85 },
      { kind: 'until', id: 'dThird', target: 1_001.0 },
      { kind: 'next' }, // dFirst wins (strict future)
      { kind: 'next' }, // wMid wins (strict future)
      // Suspend mid-race: wall advances past dThird while duration pauses!
      { kind: 'suspend' },
      { kind: 'advance', ms: 0.25 },
      { kind: 'resume' },
      { kind: 'next' }, // dThird promoted on resume -> already-eligible lower bound!
      { kind: 'next' }, // wLate strict-future crossing after continuation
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
      { kind: 'next' }, // dSub at 2*MIN_VALUE beats wSub at 3*MIN_VALUE
      { kind: 'next' }, // wSub at 3*MIN_VALUE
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
      { kind: 'until', id: 'dPast', target: 999.5 }, // already eligible lower bound!
      { kind: 'next' }, // dPast fires immediately without moving time
      { kind: 'next' }, // dHalf beats wCoarse
      { kind: 'suspend' },
      { kind: 'advance', ms: 4 },
      { kind: 'resume' },
      { kind: 'next' }, // wCoarse fires after suspend continuation
      { kind: 'advance', ms: 2 },
    ],
  },
  {
    id: 'competing-equal-time-arbitration-separate',
    regime: 'ordinary-fractional',
    initialWall: 500,
    ops: [
      // Case 1: duration registered first, then wall deadline at the exact same crossing coordinate.
      { kind: 'after', id: 'waitFirst', ms: 1.5 },
      { kind: 'until', id: 'deadlineSecond', target: 501.5 },
      { kind: 'next', checkTieArbitration: true },
      { kind: 'next', checkTieArbitration: true },
      // Case 2: wall deadline registered first, then duration at the exact same crossing coordinate.
      { kind: 'until', id: 'deadlineFirst', target: 503.5 },
      { kind: 'after', id: 'waitSecond', ms: 2 },
      { kind: 'next', checkTieArbitration: true },
      { kind: 'next', checkTieArbitration: true },
      // Case 3: two waits tying at the same exact due after a suspend.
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

    it('records bit-exact hex inputs, seed, and a replayable minimized trace when a driver violates a crossing certificate', async () => {
      // Fault-injected wrapper that biases elapsed() upward by 1 ULP on a single history to prove the certificate
      // and minimizer are non-vacuous.
      const faultyHarness: CorpusHarness = {
        ...harness,
        createTestClock: (options) => {
          const inner = harness.createTestClock(options)
          return {
            ...inner,
            elapsed: () => {
              const raw = inner.elapsed()
              return raw > 0 ? raw + Number.EPSILON * Math.max(1, raw) : raw
            },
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
      expect(caught!.message).toContain('seed=101')
      expect(caught!.message).toMatch(/0x[0-9a-f]{16}/)
      expect(caught!.message).toMatch(/Minimized replayable trace \(\d+\/\d+ ops\):/)
      const match = caught!.message.match(/Minimized replayable trace \((\d+)\/(\d+) ops\):/)
      expect(match).not.toBeNull()
      expect(Number(match![1])).toBeLessThan(Number(match![2]))
    })
  })
}

export const numberCorpusHarness = (harness: ClockVariantHarness, supportsWall: boolean): CorpusHarness => ({
  name: harness.name,
  profile: 'number',
  supportsWall,
  createTestClock: harness.createTestClock,
})
