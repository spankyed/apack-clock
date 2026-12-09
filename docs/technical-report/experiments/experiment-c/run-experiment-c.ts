// Experiment C: Reproducible runner and evidence generator.
//
// Usage:
//   node docs/technical-report/experiments/experiment-c/run-experiment-c.ts
//   APACK_ORDERINGS_PATH=/path/to/apack-orderings/src/index.ts node docs/technical-report/experiments/experiment-c/run-experiment-c.ts
//   APACK_EXPERIMENT_C_OUT=/path/to/evidence.json node docs/technical-report/experiments/experiment-c/run-experiment-c.ts

import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Clock } from '../../../../src/index.ts'
import { TestClock as DefaultTestClock } from '../../../../src/testing.ts'
import { TestClock as DeadlineTestClock } from '../../../../src/deadline-clock/testing.ts'
import { TestClock as ExactTestClock } from '../../../../src/exact-clock/testing.ts'

import {
  DEFAULT_POLICY,
  checkReferenceOracle,
  runBuggyLateReplyConsumer,
  runReliableRequest,
  runWithWallDeadline,
  type OracleCheckResult,
  type RequestOutcome,
  type RequestTransport,
  type TraceEvent,
} from './consumer.ts'

// ============================================================================
// Dynamic `@apackdev/orderings` loader & git SHA helpers (no hardcoded paths)
// ============================================================================

interface OrderingsRunRecord {
  readonly ordering: number
  readonly choices: readonly number[]
  readonly taken: readonly string[]
  readonly error?: unknown
}

interface OrderingsSchedule {
  readonly clock: Clock
  readonly clockControl: {
    waiting(): number
    suspend(): void
    resume(): void
    close(): void
  }
  does(label: string, ...steps: ReadonlyArray<readonly [what: string, run: () => void]>): void
}

interface OrderingsModule {
  explore(
    scenario: (schedule: OrderingsSchedule) => () => void | Promise<void>,
    options?: { readonly reduce?: boolean; readonly limit?: number; readonly onRun?: (run: OrderingsRunRecord) => void },
  ): Promise<{
    readonly orderings: number
    readonly complete: boolean
    readonly reduced?: true
    readonly failure?: { readonly choices: readonly number[]; readonly taken: readonly string[]; readonly error: unknown }
  }>
  replay(
    scenario: (schedule: OrderingsSchedule) => () => void | Promise<void>,
    choices: readonly number[],
  ): Promise<{ readonly taken: readonly string[]; readonly error?: unknown }>
}

const REPO_ROOT = path.resolve(process.env.APACK_CLOCK_ROOT ?? path.resolve(import.meta.dirname, '..', '..', '..', '..'))
const DEFAULT_ORDERINGS_ENTRY = path.resolve(REPO_ROOT, '..', 'apack-orderings', 'src', 'index.ts')

export function resolveOrderingsEntry(): string {
  return path.resolve(process.env.APACK_ORDERINGS_PATH ?? DEFAULT_ORDERINGS_ENTRY)
}

export async function loadOrderings(): Promise<OrderingsModule> {
  const entry = resolveOrderingsEntry()
  if (!fs.existsSync(entry)) {
    throw new Error(
      `Could not find @apackdev/orderings at ${entry}. Set APACK_ORDERINGS_PATH to apack-orderings/src/index.ts (or dist/index.js).`,
    )
  }
  return (await import(pathToFileURL(entry).href)) as OrderingsModule
}

function readGitCommit(dir: string): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

// ============================================================================
// Shared Manual Transport Helper
// ============================================================================

interface ManualAttemptControl {
  readonly attempt: number
  readonly deliver: (value: string) => void
  readonly fail: (error: unknown) => void
  readonly isCancelled: () => boolean
}

export function makeManualTransport(
  clock: Clock,
  emit: (event: TraceEvent) => void,
  onSend?: (attempt: number) => void,
): { readonly transport: RequestTransport; readonly attempts: ManualAttemptControl[] } {
  const attempts: ManualAttemptControl[] = []
  const transport: RequestTransport = {
    send(attempt) {
      let resolveFn!: (v: string) => void
      let rejectFn!: (e: unknown) => void
      let cancelled = false
      const promise = new Promise<string>((resolve, reject) => {
        resolveFn = resolve
        rejectFn = reject
      })
      attempts.push({
        attempt,
        deliver(value) {
          emit({ type: 'reply_delivered', attempt, value, activeMs: clock.monotonic(), wallMs: clock.now() })
          resolveFn(value)
        },
        fail(error) { emit({ type: 'error_delivered', attempt, error, activeMs: clock.monotonic(), wallMs: clock.now() }); rejectFn(error) },
        isCancelled: () => cancelled,
      })
      onSend?.(attempt)
      return {
        attempt,
        promise,
        cancel() {
          if (!cancelled) {
            cancelled = true
            emit({ type: 'attempt_cancelled', attempt, activeMs: clock.monotonic(), wallMs: clock.now() })
          }
        },
      }
    },
  }
  return { transport, attempts }
}

export const CLOCK_PROFILES = [
  ['@apackdev/clock', DefaultTestClock],
  ['@apackdev/clock/deadline-clock', DeadlineTestClock],
  ['@apackdev/clock/exact-clock', ExactTestClock],
] as const

// ============================================================================
// 1. Controlled Execution Across ALL THREE `apack-clock` Profiles (P1-P5)
// ============================================================================

export async function runCrossProfileMatrix() {
  const results: Record<string, Record<string, unknown>> = {}

  for (const [profileName, TestClockCtor] of CLOCK_PROFILES) {
    const profileOut: Record<string, unknown> = {}

    // P1: Attempt 1 times out (100ms) -> backoff (50ms) -> Attempt 2 starts (150ms) ->
    //     Late Attempt-1 reply arrives (160ms, ignored) -> Attempt 2 succeeds (175ms).
    {
      const t = new TestClockCtor({ wall: 10_000 })
      const trace: TraceEvent[] = []
      const { transport, attempts } = makeManualTransport(t.clock, (e) => trace.push(e))
      const done = runReliableRequest(t.clock, transport, DEFAULT_POLICY, { onEvent: (e) => trace.push(e) })
      await t.advance(100)
      await t.advance(50)
      await t.advance(10)
      attempts[0]!.deliver('stale-reply-1')
      await t.advance(15)
      attempts[1]!.deliver('fresh-reply-2')
      await t.advance(0)
      const outcome = await done
      const check = checkReferenceOracle(trace, DEFAULT_POLICY, t.waiting())
      t.close()
      if (!check.ok) throw new Error(`${profileName} P1 failed: ${check.violations.join('; ')}`)
      profileOut.timeoutRetryWithLateReply = { outcome, trace, check }
    }

    // P2: Abort during retry backoff (t=120ms) -> no Attempt 2, waiting() === 0.
    {
      const t = new TestClockCtor({ wall: 10_000 })
      const trace: TraceEvent[] = []
      const ac = new AbortController()
      const { transport } = makeManualTransport(t.clock, (e) => trace.push(e))
      const done = runReliableRequest(t.clock, transport, DEFAULT_POLICY, { signal: ac.signal, onEvent: (e) => trace.push(e) })
      await t.advance(120)
      trace.push({ type: 'abort_signaled', reason: 'user-cancel', activeMs: t.clock.monotonic(), wallMs: t.clock.now() })
      ac.abort('user-cancel')
      await t.advance(100)
      const outcome = await done
      const check = checkReferenceOracle(trace, DEFAULT_POLICY, t.waiting())
      t.close()
      if (!check.ok) throw new Error(`${profileName} P2 failed: ${check.violations.join('; ')}`)
      profileOut.abortDuringBackoff = { outcome, trace, check }
    }

    // P3: Host close() during in-flight Attempt 1 (t=40ms) -> closed outcome, attempt cancelled, late reply ignored.
    {
      const t = new TestClockCtor({ wall: 10_000 })
      const trace: TraceEvent[] = []
      const { transport, attempts } = makeManualTransport(t.clock, (e) => trace.push(e))
      const done = runReliableRequest(t.clock, transport, DEFAULT_POLICY, { onEvent: (e) => trace.push(e) })
      await t.advance(40)
      trace.push({ type: 'clock_closed', activeMs: t.clock.monotonic(), wallMs: t.clock.now() })
      t.close()
      const outcome = await done
      attempts[0]!.deliver('post-close-reply')
      const check = checkReferenceOracle(trace, DEFAULT_POLICY, t.waiting())
      if (!check.ok) throw new Error(`${profileName} P3 failed: ${check.violations.join('; ')}`)
      profileOut.closeDuringInFlight = { outcome, trace, check }
    }

    // P4: Host close() during retry backoff (t=125ms) -> closed outcome, no Attempt 2.
    {
      const t = new TestClockCtor({ wall: 10_000 })
      const trace: TraceEvent[] = []
      const { transport } = makeManualTransport(t.clock, (e) => trace.push(e))
      const done = runReliableRequest(t.clock, transport, DEFAULT_POLICY, { onEvent: (e) => trace.push(e) })
      await t.advance(125)
      trace.push({ type: 'clock_closed', activeMs: t.clock.monotonic(), wallMs: t.clock.now() })
      t.close()
      const outcome = await done
      const check = checkReferenceOracle(trace, DEFAULT_POLICY, t.waiting())
      if (!check.ok) throw new Error(`${profileName} P4 failed: ${check.violations.join('; ')}`)
      profileOut.closeDuringBackoff = { outcome, trace, check }
    }

    // P5: explicit clock suspension (500ms) during Attempt 1 -> active timeout pauses across suspend, reply at active=80ms succeeds.
    {
      const t = new TestClockCtor({ wall: 10_000 })
      const trace: TraceEvent[] = []
      const { transport, attempts } = makeManualTransport(t.clock, (e) => trace.push(e))
      const done = runReliableRequest(t.clock, transport, DEFAULT_POLICY, { onEvent: (e) => trace.push(e) })
      await t.advance(50)
      t.suspend()
      await t.advance(500)
      t.resume()
      await t.advance(30)
      attempts[0]!.deliver('post-resume-reply')
      await t.advance(0)
      const outcome = await done
      const check = checkReferenceOracle(trace, DEFAULT_POLICY, t.waiting())
      t.close()
      if (!check.ok) throw new Error(`${profileName} P5 failed: ${check.violations.join('; ')}`)
      profileOut.suspendDoesNotFalseTimeout = { outcome, trace, check }
    }

    results[profileName] = profileOut
  }

  const baseline = JSON.stringify(results['@apackdev/clock'])
  const deadlineMatches = JSON.stringify(results['@apackdev/clock/deadline-clock']) === baseline
  const exactMatches = JSON.stringify(results['@apackdev/clock/exact-clock']) === baseline
  if (!deadlineMatches || !exactMatches) {
    throw new Error(`Cross-profile divergence! deadline=${deadlineMatches} exact=${exactMatches}`)
  }

  return { identicalAcrossAllThreeProfiles: true, profiles: results }
}

// ============================================================================
// 3. Exhaustive Interleaving Exploration & Replay via `@apackdev/orderings`
// ============================================================================

interface ResourceObservation {
  readonly activeMs: number
  readonly wallMs: number
  readonly waiting: number
  readonly pendingSleeps: number
  readonly registeredSleeps: number
  readonly settledSleeps: number
}

interface ScenarioInfo {
  readonly outcome: RequestOutcome
  readonly trace: readonly TraceEvent[]
  readonly check: OracleCheckResult
  readonly cleanup: {
    readonly atSettlement: ResourceObservation
    readonly atRest: ResourceObservation
    readonly ok: boolean
    readonly violations: readonly string[]
  }
  readonly lifecycle: readonly { readonly operation: string; readonly activeMs: number; readonly wallMs: number }[]
}

interface CapturedRun extends ScenarioInfo {
  readonly ordering: number
  readonly choices: readonly number[]
  readonly taken: readonly string[]
}

function measuredClock(clock: Clock) {
  let registeredSleeps = 0
  let settledSleeps = 0
  const pending = new Set<number>()
  const consumerClock: Clock = {
    now: () => clock.now(),
    monotonic: () => clock.monotonic(),
    after: (ms, run) => clock.after(ms, run),
    sleep(ms, options) {
      const id = ++registeredSleeps
      pending.add(id)
      const result = clock.sleep(ms, options)
      const settled = (): void => { pending.delete(id); settledSleeps++ }
      void result.then(settled, settled)
      return result
    },
  }
  return { clock: consumerClock, snapshot: () => ({ pendingSleeps: pending.size, registeredSleeps, settledSleeps }) }
}

/** Scoped to this consumer-owned clock: remaining modeled lanes create no timers. */
export function checkConsumerCleanup(atSettlement: ResourceObservation, atRest: ResourceObservation): readonly string[] {
  const violations: string[] = []
  if (atSettlement.waiting !== 0) violations.push('temporal queue nonempty at request settlement')
  if (atSettlement.pendingSleeps !== 0) violations.push('consumer sleep still pending at request settlement')
  if (atRest.waiting !== 0 || atRest.pendingSleeps !== 0) violations.push('temporal work remains at rest')
  if (atRest.activeMs !== atSettlement.activeMs || atRest.wallMs !== atSettlement.wallMs) {
    violations.push('modeled time advanced after request settlement')
  }
  return violations
}

export function buildOrderingsScenario(opts: {
  readonly withAbort?: boolean
  readonly withHostClose?: boolean
  readonly withPowerSuspend?: boolean
  readonly injectLateReplyBug?: boolean
}) {
  return (onRunSummary?: (info: ScenarioInfo) => void) => (schedule: OrderingsSchedule) => {
    const trace: TraceEvent[] = []
    const emit = (event: TraceEvent): void => { trace.push(event) }
    const ac = new AbortController()
    const measured = measuredClock(schedule.clock)
    const lifecycle: { operation: string; activeMs: number; wallMs: number }[] = []
    const observe = (): ResourceObservation => ({
      activeMs: schedule.clock.monotonic(),
      wallMs: schedule.clock.now(),
      waiting: schedule.clockControl.waiting(),
      ...measured.snapshot(),
    })
    const transport: RequestTransport = {
      send(attempt) {
        let resolveFn!: (value: string) => void
        let cancelled = false
        const promise = new Promise<string>((resolve) => { resolveFn = resolve })
        schedule.does(`net-${attempt}`, [`reply-${attempt}`, () => {
          emit({ type: 'reply_delivered', attempt, value: `ok-${attempt}`, activeMs: schedule.clock.monotonic(), wallMs: schedule.clock.now() })
          resolveFn(`ok-${attempt}`)
        }])
        return {
          attempt,
          promise,
          cancel() {
            if (!cancelled) {
              cancelled = true
              emit({ type: 'attempt_cancelled', attempt, activeMs: schedule.clock.monotonic(), wallMs: schedule.clock.now() })
            }
          },
        }
      },
    }
    if (opts.withAbort) {
      schedule.does('caller', ['abort', () => {
        emit({ type: 'abort_signaled', reason: 'caller-abort', activeMs: schedule.clock.monotonic(), wallMs: schedule.clock.now() })
        ac.abort('caller-abort')
      }])
    }
    if (opts.withHostClose) {
      schedule.does('host', ['close', () => {
        emit({ type: 'clock_closed', activeMs: schedule.clock.monotonic(), wallMs: schedule.clock.now() })
        schedule.clockControl.close()
      }])
    }
    if (opts.withPowerSuspend) {
      schedule.does('power', ['suspend', () => {
        lifecycle.push({ operation: 'suspend', activeMs: schedule.clock.monotonic(), wallMs: schedule.clock.now() })
        schedule.clockControl.suspend()
      }], ['resume', () => {
        lifecycle.push({ operation: 'resume', activeMs: schedule.clock.monotonic(), wallMs: schedule.clock.now() })
        schedule.clockControl.resume()
      }])
    }
    const consumer = opts.injectLateReplyBug ? runBuggyLateReplyConsumer : runReliableRequest
    let outcome!: RequestOutcome
    let atSettlement!: ResourceObservation
    const done = consumer(measured.clock, transport, DEFAULT_POLICY, {
      signal: opts.withAbort ? ac.signal : undefined,
      onEvent: emit,
    }).then((result) => {
      outcome = result
      // Runs after consumer finalization and before the explorer selects another modeled action.
      atSettlement = observe()
    })
    return async () => {
      await done
      const atRest = observe()
      const check = checkReferenceOracle(trace, DEFAULT_POLICY, atRest.waiting)
      const cleanupViolations = checkConsumerCleanup(atSettlement, atRest)
      const info: ScenarioInfo = {
        outcome,
        trace,
        check,
        cleanup: { atSettlement, atRest, ok: cleanupViolations.length === 0, violations: cleanupViolations },
        lifecycle,
      }
      onRunSummary?.(info)
      if (!check.ok || cleanupViolations.length) {
        throw new Error(`Oracle violation: ${[...check.violations, ...cleanupViolations].join(' | ')}`)
      }
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function runOrderingsExploration(orderingsMod?: OrderingsModule) {
  const { explore, replay } = orderingsMod ?? (await loadOrderings())
  const collect = async (opts: Parameters<typeof buildOrderingsScenario>[0], expectedCount: number) => {
    const runs: CapturedRun[] = []
    let completed: ScenarioInfo | undefined
    const factory = buildOrderingsScenario(opts)
    const result = await explore((schedule) => {
      completed = undefined
      return factory((info) => { completed = info })(schedule)
    }, {
      reduce: false,
      limit: 50_000,
      onRun: (run) => {
        if ('error' in run) throw new Error(`Explored run failed: ${errorText(run.error)}`)
        if (!completed) throw new Error('Explorer did not complete its application check')
        runs.push({ ...completed, ordering: run.ordering, choices: [...run.choices], taken: [...run.taken] })
      },
    })
    if (!result.complete || 'failure' in result || result.orderings !== expectedCount || runs.length !== expectedCount) {
      throw new Error(`Incomplete finite campaign: ${JSON.stringify(result)}`)
    }
    const outcomes: Record<string, number> = {}
    for (const { outcome, trace } of runs) {
      let key: string = outcome.kind
      if (outcome.kind === 'succeeded') key = `succeeded:attempt-${outcome.attempt}`
      else if (outcome.kind === 'aborted' || outcome.kind === 'closed') {
        const second = trace.some((event) => event.type === 'attempt_start' && event.attempt === 2)
        const retry = trace.some((event) => event.type === 'retry_scheduled')
        key = `${outcome.kind}:${second ? 'during-attempt-2' : retry ? 'during-backoff' : 'during-attempt-1'}`
      }
      outcomes[key] = (outcomes[key] ?? 0) + 1
    }
    return { orderings: result.orderings, complete: result.complete, configuration: { reduce: false, limit: 50_000 }, outcomes, runs }
  }
  const o1 = await collect({}, 8)
  const o2 = await collect({ withAbort: true }, 22)
  const o5 = await collect({ withHostClose: true }, 22)
  const o6 = await collect({ withPowerSuspend: true }, 60)

  // O3 reuses a successful O1 run, captured directly through onRun.
  const original = o1.runs.find(({ outcome, trace }) => {
    const timeout = trace.findIndex((event) => event.type === 'attempt_timeout' && event.attempt === 1)
    const reply = trace.findIndex((event) => event.type === 'reply_delivered' && event.attempt === 1)
    const nextAttempt = trace.findIndex((event) => event.type === 'attempt_start' && event.attempt === 2)
    return outcome.kind === 'succeeded' && outcome.attempt === 2 && timeout >= 0 && reply > timeout && reply < nextAttempt
  })
  if (!original) throw new Error('No matching successful original run for replay')
  const replayOnce = async () => {
    let completed: ScenarioInfo | undefined
    const result = await replay(buildOrderingsScenario({})((info) => { completed = info }), original.choices)
    if ('error' in result) throw new Error(`Replay failed: ${errorText(result.error)}`)
    if (!completed || !completed.check.ok || !completed.cleanup.ok) throw new Error('Replay application check did not complete successfully')
    return { ...completed, taken: [...result.taken] }
  }
  const replay1 = await replayOnce()
  const replay2 = await replayOnce()
  const semanticRun = (run: ScenarioInfo & { readonly taken: readonly string[] }) => ({
    taken: run.taken, outcome: run.outcome, trace: run.trace, check: run.check, cleanup: run.cleanup, lifecycle: run.lifecycle,
  })
  const originalMatchesReplay1 = JSON.stringify(semanticRun(original)) === JSON.stringify(semanticRun(replay1))
  const originalMatchesReplay2 = JSON.stringify(semanticRun(original)) === JSON.stringify(semanticRun(replay2))
  const twoReplaysIdentical = JSON.stringify(replay1) === JSON.stringify(replay2)
  if (!originalMatchesReplay1 || !originalMatchesReplay2 || !twoReplaysIdentical) throw new Error('Original-to-replay equality failed')

  // O4 is a fault-detection calibration; it is excluded from the 112 positive schedules.
  const faultyFactory = buildOrderingsScenario({ injectLateReplyBug: true })
  const faulty = await explore(faultyFactory(), { reduce: false, limit: 50_000 })
  if (!('failure' in faulty) || !faulty.failure) throw new Error('Deliberately faulty consumer escaped the monitor')
  const repeatedFault = await replay(faultyFactory(), faulty.failure.choices)
  if (!('error' in repeatedFault)) throw new Error('Fault calibration replay did not fail')
  const replayedTakenIdentical = JSON.stringify(repeatedFault.taken) === JSON.stringify(faulty.failure.taken)
  const replayedErrorIdentical = errorText(repeatedFault.error) === errorText(faulty.failure.error)
  if (!replayedTakenIdentical || !replayedErrorIdentical) throw new Error('Fault calibration replay changed')

  return {
    o1ReplyVsTimeout: o1,
    o2AbortVsRetryVsTimeout: o2,
    o3DeterministicReplay: {
      choices: original.choices, taken: original.taken, outcome: original.outcome, trace: original.trace,
      original, replay1, replay2, oracleOk: original.check.ok,
      originalMatchesReplay1, originalMatchesReplay2, twoReplaysIdentical,
    },
    o4BuggyMutantBite: {
      caughtAtOrdering: faulty.orderings, choices: faulty.failure.choices, taken: faulty.failure.taken,
      error: errorText(faulty.failure.error), replayedTakenIdentical, replayedErrorIdentical,
    },
    o5HostClosureRaces: o5,
    o6PowerSuspendRaces: {
      ...o6,
      scope: 'Bounded lifecycle interleavings at fixed modeled times; positive elapsed suspension is covered separately by P5.',
    },
    summary: {
      positiveSchedules: o1.orderings + o2.orderings + o5.orderings + o6.orderings,
      complete: true,
      violations: 0,
      resourceChecks: 'Actual queue and pending consumer sleeps at settlement and rest; no subsequent active or wall time increase on this consumer-owned clock.',
      scope: 'Four finite modeled scenario families. Replay and negative calibration are excluded from the 112 total.',
    },
  }
}

// ============================================================================
// 4. Optional Wall-Deadline Scenario (deadline-clock & exact-clock ONLY)
// ============================================================================

export async function runWallDeadlineExtension() {
  const out: Record<string, unknown> = {}
  for (const [name, TC] of [
    ['@apackdev/clock/deadline-clock', DeadlineTestClock],
    ['@apackdev/clock/exact-clock', ExactTestClock],
  ] as const) {
    // D1: Early success before wall deadline cancels until() -> waiting() === 0
    const t1 = new TC({ wall: 10_000 })
    const tr1: TraceEvent[] = []
    const m1 = makeManualTransport(t1.clock, (e) => tr1.push(e))
    const p1 = runWithWallDeadline(
      t1.clock,
      10_200,
      (signal) => runReliableRequest(t1.clock, m1.transport, DEFAULT_POLICY, { signal, onEvent: (e) => tr1.push(e) }),
      { onEvent: (e) => tr1.push(e) },
    )
    await t1.advance(40)
    m1.attempts[0]!.deliver('fast-ok')
    await t1.advance(0)
    const o1 = await p1
    const c1 = checkReferenceOracle(tr1, DEFAULT_POLICY, t1.waiting())
    t1.close()

    // D2: Forward wall jump past wallDeadline mid-backoff aborts retry immediately
    const t2 = new TC({ wall: 10_000 })
    const tr2: TraceEvent[] = []
    const m2 = makeManualTransport(t2.clock, (e) => tr2.push(e))
    const p2 = runWithWallDeadline(
      t2.clock,
      10_200,
      (signal) => runReliableRequest(t2.clock, m2.transport, DEFAULT_POLICY, { signal, onEvent: (e) => tr2.push(e) }),
      { onEvent: (e) => tr2.push(e) },
    )
    await t2.advance(110)
    t2.setWall(10_250)
    await t2.advance(0)
    const o2 = await p2
    const c2 = checkReferenceOracle(tr2, DEFAULT_POLICY, t2.waiting())
    t2.close()

    // D3: explicit clock suspension spanning across wallDeadline -> active timeout pauses, wall deadline aborts cleanly on resume()
    const t3 = new TC({ wall: 10_000 })
    const tr3: TraceEvent[] = []
    const m3 = makeManualTransport(t3.clock, (e) => tr3.push(e))
    const p3 = runWithWallDeadline(
      t3.clock,
      10_200,
      (signal) => runReliableRequest(t3.clock, m3.transport, DEFAULT_POLICY, { signal, onEvent: (e) => tr3.push(e) }),
      { onEvent: (e) => tr3.push(e) },
    )
    await t3.advance(50)
    t3.suspend()
    await t3.advance(300)
    t3.resume()
    await t3.advance(0)
    const o3 = await p3
    const c3 = checkReferenceOracle(tr3, DEFAULT_POLICY, t3.waiting())
    t3.close()

    if (!c1.ok || !c2.ok || !c3.ok) throw new Error(`Wall deadline oracle failed for ${name}`)
    out[name] = {
      earlySuccessCancelsDeadline: { outcome: o1, check: c1 },
      wallJumpMidBackoffAborts: {
        outcome: { ...o2, reasonName: o2.kind === 'aborted' && o2.reason instanceof Error ? o2.reason.name : undefined },
        trace: tr2,
        check: c2,
      },
      suspendAcrossWallDeadlineAbortsOnResume: {
        outcome: { ...o3, reasonName: o3.kind === 'aborted' && o3.reason instanceof Error ? o3.reason.name : undefined },
        trace: tr3,
        check: c3,
      },
    }
  }
  const match = JSON.stringify(out['@apackdev/clock/deadline-clock']) === JSON.stringify(out['@apackdev/clock/exact-clock'])
  if (!match) throw new Error('Wall-deadline divergence between deadline-clock and exact-clock!')
  return { identicalAcrossDeadlineProfiles: true, profiles: out }
}

// ============================================================================
// 5. Fair Negative Comparison: Injecting ONLY `now()` + Ambient `setTimeout`
// ============================================================================

export async function runNegativeComparisonNowOnly() {
  let fakeNow = 0
  const nowOnly = (): number => fakeNow

  const runNowOnlyAttempt = (timeoutMs: number): {
    readonly promise: Promise<{ readonly kind: 'timed_out'; readonly observedElapsedMs: number; readonly realElapsedMs: number }>
    readonly isSettled: () => boolean
    readonly cancel: () => void
  } => {
    const startFake = nowOnly()
    const startReal = performance.now()
    let settled = false
    let handle: ReturnType<typeof setTimeout>
    const promise = new Promise<{ readonly kind: 'timed_out'; readonly observedElapsedMs: number; readonly realElapsedMs: number }>((resolve) => {
      handle = setTimeout(() => {
        settled = true
        resolve({ kind: 'timed_out', observedElapsedMs: nowOnly() - startFake, realElapsedMs: performance.now() - startReal })
      }, timeoutMs)
    })
    return {
      promise,
      isSettled: () => settled,
      cancel: () => clearTimeout(handle),
    }
  }

  fakeNow = 0
  const a1 = runNowOnlyAttempt(100)
  fakeNow = 500
  await new Promise((r) => setImmediate(r))
  const settledAfterVirtualJump = a1.isSettled()
  const observedWhileStillPending = fakeNow
  a1.cancel()

  fakeNow = 0
  const a2 = runNowOnlyAttempt(15)
  const a2Result = await a2.promise

  return {
    case1VirtualJumpDoesNotTriggerAmbientTimeout: {
      injectedNowAfterJumpMs: observedWhileStillPending,
      timeoutMs: 100,
      settledAfterVirtualJump,
    },
    case2AmbientTimeoutFiresWithZeroInjectedElapsed: {
      timeoutMs: 15,
      observedInjectedElapsedMs: a2Result.observedElapsedMs,
      realHostElapsedMs: Number(a2Result.realElapsedMs.toFixed(2)),
    },
  }
}

/** Negative controls calibrate the monitor; they are not library defect reports. */
export function runOracleCalibration() {
  const event = (type: string, time: number, more: Record<string, unknown> = {}): TraceEvent =>
    ({ type, activeMs: time, wallMs: time, ...more }) as TraceEvent
  const success = (time: number, attempt = 1, value: unknown = 'ok') =>
    event('terminal', time, { outcome: { kind: 'succeeded', value, attempt, elapsedMs: time } })
  const traces: Record<string, readonly TraceEvent[]> = {
    staleReplyAccepted: [event('attempt_start', 0, { attempt: 1 }), event('attempt_timeout', 100, { attempt: 1 }), event('attempt_cancelled', 100, { attempt: 1 }), event('reply_delivered', 100, { attempt: 1, value: 'ok' }), success(100)],
    retryPolicyBypass: [event('attempt_start', 0, { attempt: 1 }), event('attempt_timeout', 100, { attempt: 1 }), event('attempt_cancelled', 100, { attempt: 1 }), event('retry_scheduled', 100, { attempt: 2, delayMs: 0 }), event('attempt_start', 100, { attempt: 2 }), event('reply_delivered', 100, { attempt: 2, value: 'ok' }), success(100, 2)],
    overlappingAttempts: [event('attempt_start', 0, { attempt: 1 }), event('attempt_cancelled', 1, { attempt: 1 }), event('attempt_start', 1, { attempt: 2 }), event('reply_delivered', 2, { attempt: 2, value: 'ok' }), success(2, 2)],
    failedWithoutError: [event('attempt_start', 0, { attempt: 1 }), event('terminal', 0, { outcome: { kind: 'failed', error: 'network failure', attempt: 1, elapsedMs: 0 } })],
    undefinedSuccessWithoutReply: [event('attempt_start', 0, { attempt: 1 }), event('terminal', 0, { outcome: { kind: 'succeeded', value: undefined, attempt: 1, elapsedMs: 0 } })],
    unknownTerminalKind: [event('attempt_start', 0, { attempt: 1 }), event('attempt_cancelled', 0, { attempt: 1 }), event('terminal', 0, { outcome: { kind: 'unknown', attempts: 1, elapsedMs: 0 } })],
  }
  const controls = Object.fromEntries(Object.entries(traces).map(([name, trace]) => {
    const result = checkReferenceOracle(trace, DEFAULT_POLICY, 0)
    if (result.ok) throw new Error(`Negative monitor control accepted: ${name}`)
    return [name, { rejected: !result.ok, trace, result }]
  }))
  return { controls, total: Object.keys(controls).length, rejected: Object.keys(controls).length }
}

/** Fixed boundary controls supplement the finite interleaving families. */
export async function runFocusedConsumerControls() {
  const profiles: Record<string, Record<string, unknown>> = {}
  const names = ['success-first', 'abort-in-flight', 'pre-aborted', 'transport-failure', 'timeout-final'] as const
  for (const [profile, TC] of CLOCK_PROFILES) {
    const cases: Record<string, unknown> = {}
    for (const name of names) {
      const t = new TC({ wall: 0 })
      const trace: TraceEvent[] = []
      const measured = measuredClock(t.clock)
      const ac = new AbortController()
      if (name === 'pre-aborted') {
        trace.push({ type: 'abort_signaled', reason: 'early', activeMs: 0, wallMs: 0 })
        ac.abort('early')
      }
      const { transport, attempts } = makeManualTransport(measured.clock, (event) => trace.push(event))
      let atSettlement!: ResourceObservation
      const observe = (): ResourceObservation => ({ activeMs: t.clock.monotonic(), wallMs: t.clock.now(), waiting: t.waiting(), ...measured.snapshot() })
      const done = runReliableRequest(measured.clock, transport, DEFAULT_POLICY, {
        signal: ac.signal,
        onEvent: (event) => trace.push(event),
      }).then((outcome) => { atSettlement = observe(); return outcome })
      if (name === 'success-first') { await t.advance(25); attempts[0]!.deliver('first') }
      if (name === 'abort-in-flight') {
        await t.advance(25)
        trace.push({ type: 'abort_signaled', reason: 'caller', activeMs: t.clock.monotonic(), wallMs: t.clock.now() })
        ac.abort('caller')
      }
      if (name === 'transport-failure') { await t.advance(25); attempts[0]!.fail('network failure') }
      await t.advance(name === 'timeout-final' ? 250 : 0)
      const outcome = await done
      if (attempts[0] && (name === 'abort-in-flight' || name === 'timeout-final')) {
        attempts[0].deliver('late')
        await t.advance(0)
      }
      const atRest = observe()
      const check = checkReferenceOracle(trace, DEFAULT_POLICY, atRest.waiting)
      const cleanupViolations = checkConsumerCleanup(atSettlement, atRest)
      if (!check.ok || cleanupViolations.length) throw new Error(`${profile}/${name}: ${[...check.violations, ...cleanupViolations].join(' | ')}`)
      cases[name] = { outcome, trace, check, cleanup: { atSettlement, atRest, ok: true } }
      t.close()
    }
    profiles[profile] = cases
  }
  return { casesPerProfile: names.length, total: names.length * CLOCK_PROFILES.length, profiles }
}

export async function runAllExperimentC() {
  const orderingsEntry = resolveOrderingsEntry()
  const orderingsDir = path.dirname(orderingsEntry)
  const orderingsMod = await loadOrderings()

  const crossProfile = await runCrossProfileMatrix()
  const orderings = await runOrderingsExploration(orderingsMod)
  const wallDeadline = await runWallDeadlineExtension()
  const negativeComparison = await runNegativeComparisonNowOnly()
  const oracleCalibration = runOracleCalibration()
  const consumerControls = await runFocusedConsumerControls()

  return {
    runtime: {
      node: process.version,
      platform: process.platform,
      apackClockCommit: readGitCommit(REPO_ROOT),
      apackOrderingsCommit: readGitCommit(orderingsDir),
    },
    policy: DEFAULT_POLICY,
    crossProfile,
    orderings,
    wallDeadline,
    negativeComparison,
    oracleCalibration,
    consumerControls,
  }
}

export const DEFAULT_EVIDENCE_OUT = path.resolve(
  process.env.APACK_EXPERIMENT_C_OUT ?? path.resolve(import.meta.dirname, '..', 'results', 'experiment-c', 'evidence.json'),
)

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
if (isMain) {
  const evidence = await runAllExperimentC()
  const outPath = DEFAULT_EVIDENCE_OUT
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, `${JSON.stringify(evidence, null, 2)}\n`)

  console.log('=== EXPERIMENT C COMPLETE ===')
  console.log('Runtime:', JSON.stringify(evidence.runtime))
  console.log('Cross-profile identical across default/deadline/exact:', evidence.crossProfile.identicalAcrossAllThreeProfiles)
  console.log('O1 (Reply vs Timeout + Late Reply):', JSON.stringify({ orderings: evidence.orderings.o1ReplyVsTimeout.orderings, complete: evidence.orderings.o1ReplyVsTimeout.complete, outcomes: evidence.orderings.o1ReplyVsTimeout.outcomes }))
  console.log('O2 (Abort vs Retry vs Timeout + Late Reply):', JSON.stringify({ orderings: evidence.orderings.o2AbortVsRetryVsTimeout.orderings, complete: evidence.orderings.o2AbortVsRetryVsTimeout.complete, outcomes: evidence.orderings.o2AbortVsRetryVsTimeout.outcomes }))
  console.log('O3 (Deterministic Replay):', JSON.stringify({
    choices: evidence.orderings.o3DeterministicReplay.choices,
    taken: evidence.orderings.o3DeterministicReplay.taken,
    outcome: evidence.orderings.o3DeterministicReplay.outcome,
    oracleOk: evidence.orderings.o3DeterministicReplay.oracleOk,
    twoReplaysIdentical: evidence.orderings.o3DeterministicReplay.twoReplaysIdentical,
  }))
  console.log('O4 (Buggy Mutant Bite):', JSON.stringify(evidence.orderings.o4BuggyMutantBite))
  console.log('O5 (Host Closure Races in orderings):', JSON.stringify({ orderings: evidence.orderings.o5HostClosureRaces.orderings, complete: evidence.orderings.o5HostClosureRaces.complete, outcomes: evidence.orderings.o5HostClosureRaces.outcomes }))
  console.log('O6 (Host Suspend/Resume Races in orderings):', JSON.stringify({ orderings: evidence.orderings.o6PowerSuspendRaces.orderings, complete: evidence.orderings.o6PowerSuspendRaces.complete, outcomes: evidence.orderings.o6PowerSuspendRaces.outcomes }))
  console.log('Wall-deadline identical across deadline/exact:', evidence.wallDeadline.identicalAcrossDeadlineProfiles)
  console.log('Negative comparison (now()-only):', JSON.stringify(evidence.negativeComparison))
  console.log('Evidence written to:', path.relative(REPO_ROOT, outPath))
}
