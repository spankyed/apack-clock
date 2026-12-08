// Experiment C: Reproducible runner and evidence generator.
//
// Usage:
//   node docs/technical-paper/experiments/experiment-c/run-experiment-c.ts
//   APACK_ORDERINGS_PATH=/path/to/apack-orderings/src/index.ts node docs/technical-paper/experiments/experiment-c/run-experiment-c.ts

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
  runUnrepairedRegistrationRequest,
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

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..')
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

function readGitShortSha(dir: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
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
  readonly fail: (error: Error) => void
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
      let rejectFn!: (e: Error) => void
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
        fail(error) { rejectFn(error) },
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

    // P5: OS suspend (500ms) during Attempt 1 -> active timeout pauses across suspend, reply at active=80ms succeeds.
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
// 2. Preserved Consumer Synchronous-Abort Witnesses (W1 & W2)
//    Demonstrates a consumer-side registration defect (separate from apack-clock)
//    and verifies the 1-line post-registration abort recheck across all 3 profiles.
// ============================================================================

async function runSyncAbortWitnessCase(
  TestClockCtor: (typeof CLOCK_PROFILES)[number][1],
  triggerPoint: 'during-transport-send' | 'during-attempt-start-event',
  repaired: boolean,
) {
  const t = new TestClockCtor({ wall: 10_000 })
  const trace: TraceEvent[] = []
  const ac = new AbortController()
  const fireAbort = (reason: string): void => {
    if (!ac.signal.aborted) {
      trace.push({ type: 'abort_signaled', reason, activeMs: t.clock.monotonic(), wallMs: t.clock.now() })
      ac.abort(reason)
    }
  }
  const { transport } = makeManualTransport(
    t.clock,
    (e) => trace.push(e),
    triggerPoint === 'during-transport-send' ? () => fireAbort('sync-abort-in-send') : undefined,
  )
  const onEvent = (e: TraceEvent): void => {
    trace.push(e)
    if (triggerPoint === 'during-attempt-start-event' && e.type === 'attempt_start') {
      fireAbort('sync-abort-in-onEvent')
    }
  }
  const runner = repaired ? runReliableRequest : runUnrepairedRegistrationRequest
  const singleAttemptPolicy = { maxAttempts: 1, timeoutMs: 100, backoffMs: [] } as const
  const done = runner(t.clock, transport, singleAttemptPolicy, { signal: ac.signal, onEvent })
  // Advance past the 100ms timeout: unrepaired misses the abort and times out at 100ms;
  // repaired settles immediately at 0ms and cancels the timer before any time passes.
  await t.advance(100)
  const outcome = await done
  const check = checkReferenceOracle(trace, singleAttemptPolicy, t.waiting())
  t.close()
  return { outcome, trace, check }
}

export async function runConsumerSyncAbortWitnesses() {
  const byProfile: Record<string, unknown> = {}
  for (const [profileName, TestClockCtor] of CLOCK_PROFILES) {
    const w1Unrepaired = await runSyncAbortWitnessCase(TestClockCtor, 'during-transport-send', false)
    const w1Repaired = await runSyncAbortWitnessCase(TestClockCtor, 'during-transport-send', true)
    const w2Unrepaired = await runSyncAbortWitnessCase(TestClockCtor, 'during-attempt-start-event', false)
    const w2Repaired = await runSyncAbortWitnessCase(TestClockCtor, 'during-attempt-start-event', true)

    if (w1Unrepaired.outcome.kind !== 'timed_out' || w1Unrepaired.check.ok) {
      throw new Error(`${profileName}: W1 unrepaired witness did not reproduce missed synchronous abort`)
    }
    if (w2Unrepaired.outcome.kind !== 'timed_out' || w2Unrepaired.check.ok) {
      throw new Error(`${profileName}: W2 unrepaired witness did not reproduce missed synchronous abort`)
    }
    if (w1Repaired.outcome.kind !== 'aborted' || w1Repaired.outcome.elapsedMs !== 0 || !w1Repaired.check.ok) {
      throw new Error(`${profileName}: W1 repaired consumer failed: ${JSON.stringify(w1Repaired)}`)
    }
    if (w2Repaired.outcome.kind !== 'aborted' || w2Repaired.outcome.elapsedMs !== 0 || !w2Repaired.check.ok) {
      throw new Error(`${profileName}: W2 repaired consumer failed: ${JSON.stringify(w2Repaired)}`)
    }

    byProfile[profileName] = {
      w1SyncAbortInTransportSend: { unrepairedWitness: w1Unrepaired, repairedResult: w1Repaired },
      w2SyncAbortInAttemptStartEvent: { unrepairedWitness: w2Unrepaired, repairedResult: w2Repaired },
    }
  }

  const baseline = JSON.stringify(byProfile['@apackdev/clock'])
  const identical =
    JSON.stringify(byProfile['@apackdev/clock/deadline-clock']) === baseline &&
    JSON.stringify(byProfile['@apackdev/clock/exact-clock']) === baseline
  if (!identical) throw new Error('Consumer sync-abort witness divergence across clock profiles!')

  return {
    scopeNote: 'Consumer registration-window defect (separate from apack-clock), fixed by one post-registration abort-state recheck.',
    identicalAcrossAllThreeProfiles: true,
    profiles: byProfile,
  }
}

// ============================================================================
// 3. Exhaustive Interleaving Exploration & Replay via `@apackdev/orderings`
// ============================================================================

export function buildOrderingsScenario(opts: {
  readonly withAbort?: boolean
  readonly withHostClose?: boolean
  readonly withPowerSuspend?: boolean
  readonly injectLateReplyBug?: boolean
}) {
  return (
    onRunSummary?: (info: {
      readonly outcome: RequestOutcome
      readonly trace: readonly TraceEvent[]
      readonly check: OracleCheckResult
    }) => void,
  ) => (schedule: OrderingsSchedule) => {
    const trace: TraceEvent[] = []
    const emit = (e: TraceEvent): void => { trace.push(e) }
    const ac = new AbortController()

    const transport: RequestTransport = {
      send(attempt) {
        let resolveFn!: (v: string) => void
        let cancelled = false
        const promise = new Promise<string>((resolve) => { resolveFn = resolve })
        schedule.does(`net-${attempt}`, [
          `reply-${attempt}`,
          () => {
            emit({
              type: 'reply_delivered',
              attempt,
              value: `ok-${attempt}`,
              activeMs: schedule.clock.monotonic(),
              wallMs: schedule.clock.now(),
            })
            resolveFn(`ok-${attempt}`)
          },
        ])
        return {
          attempt,
          promise,
          cancel() {
            if (!cancelled) {
              cancelled = true
              emit({
                type: 'attempt_cancelled',
                attempt,
                activeMs: schedule.clock.monotonic(),
                wallMs: schedule.clock.now(),
              })
            }
          },
        }
      },
    }

    if (opts.withAbort) {
      schedule.does('caller', [
        'abort',
        () => {
          emit({ type: 'abort_signaled', reason: 'caller-abort', activeMs: schedule.clock.monotonic(), wallMs: schedule.clock.now() })
          ac.abort('caller-abort')
        },
      ])
    }

    if (opts.withHostClose) {
      schedule.does('host', [
        'close',
        () => {
          emit({ type: 'clock_closed', activeMs: schedule.clock.monotonic(), wallMs: schedule.clock.now() })
          schedule.clockControl.close()
        },
      ])
    }

    if (opts.withPowerSuspend) {
      schedule.does('power', [
        'suspend',
        () => { schedule.clockControl.suspend() },
      ], [
        'resume',
        () => { schedule.clockControl.resume() },
      ])
    }

    let outcome!: RequestOutcome
    const runner = opts.injectLateReplyBug
      ? runBuggyLateReplyConsumer(schedule.clock, transport, DEFAULT_POLICY, { signal: opts.withAbort ? ac.signal : undefined, onEvent: emit })
      : runReliableRequest(schedule.clock, transport, DEFAULT_POLICY, { signal: opts.withAbort ? ac.signal : undefined, onEvent: emit })

    const done = runner.then((res) => { outcome = res })

    return async () => {
      await done
      const check = checkReferenceOracle(trace, DEFAULT_POLICY, schedule.clockControl.waiting())
      onRunSummary?.({ outcome, trace, check })
      if (!check.ok) {
        throw new Error(`Oracle violation: ${check.violations.join(' | ')}`)
      }
    }
  }
}

export async function runOrderingsExploration(orderingsMod?: OrderingsModule) {
  const { explore, replay } = orderingsMod ?? (await loadOrderings())

  // O1: Reply vs. Timeout + Late Reply (2 attempts, no abort)
  const o1Outcomes: Record<string, number> = {}
  let o1LateReplyRuns = 0
  const o1Factory = buildOrderingsScenario({ withAbort: false })
  const o1Explored = await explore(
    o1Factory(({ outcome, trace }) => {
      const key = outcome.kind === 'succeeded' ? `succeeded:attempt-${outcome.attempt}` : outcome.kind
      o1Outcomes[key] = (o1Outcomes[key] ?? 0) + 1
      const hasLateReply = trace.some((e) => e.type === 'attempt_timeout' && e.attempt === 1) &&
        trace.some((e) => e.type === 'reply_delivered' && e.attempt === 1)
      if (hasLateReply) o1LateReplyRuns++
    }),
    { reduce: false },
  )
  if (!o1Explored.complete || o1Explored.failure) {
    throw new Error(`O1 exploration failed: ${JSON.stringify(o1Explored)}`)
  }
  const o1Reduced = await explore(o1Factory(), { reduce: true })

  // O2: Full Reply vs. Timeout vs. Abort vs. Retry Backoff
  const o2Outcomes: Record<string, number> = {}
  let o2LateReplyRuns = 0
  const o2Factory = buildOrderingsScenario({ withAbort: true })
  const o2Explored = await explore(
    o2Factory(({ outcome, trace }) => {
      let key: string = outcome.kind
      if (outcome.kind === 'succeeded') key = `succeeded:attempt-${outcome.attempt}`
      else if (outcome.kind === 'aborted') {
        const hadRetryScheduled = trace.some((e) => e.type === 'retry_scheduled')
        const hadAttempt2 = trace.some((e) => e.type === 'attempt_start' && e.attempt === 2)
        if (outcome.attempts === 0) key = 'aborted:before-attempt-1'
        else if (hadAttempt2) key = 'aborted:during-attempt-2'
        else if (hadRetryScheduled) key = 'aborted:during-backoff'
        else key = 'aborted:during-attempt-1'
      }
      o2Outcomes[key] = (o2Outcomes[key] ?? 0) + 1
      const hasLateReply = trace.some((e) => e.type === 'attempt_timeout' && e.attempt === 1) &&
        trace.some((e) => e.type === 'reply_delivered' && e.attempt === 1)
      if (hasLateReply) o2LateReplyRuns++
    }),
    { reduce: false },
  )
  if (!o2Explored.complete || o2Explored.failure) {
    throw new Error(`O2 exploration failed: ${JSON.stringify(o2Explored)}`)
  }

  // O3: Replay a passing modeled schedule captured directly via `explore(..., { onRun })`
  let capturedChoices: readonly number[] = []
  let capturedTaken: readonly string[] = []
  let lastRunInfo: { outcome: RequestOutcome; trace: readonly TraceEvent[]; check: OracleCheckResult } | undefined
  await explore(
    o1Factory((info) => { lastRunInfo = info }),
    {
      reduce: false,
      onRun: (run) => {
        if (capturedChoices.length > 0 || !lastRunInfo) return
        const { outcome, trace } = lastRunInfo
        const t1Idx = trace.findIndex((e) => e.type === 'attempt_timeout' && e.attempt === 1)
        const r1Idx = trace.findIndex((e) => e.type === 'reply_delivered' && e.attempt === 1)
        const a2Idx = trace.findIndex((e) => e.type === 'attempt_start' && e.attempt === 2)
        if (outcome.kind === 'succeeded' && outcome.attempt === 2 && t1Idx >= 0 && r1Idx > t1Idx && r1Idx < a2Idx) {
          capturedChoices = run.choices
          capturedTaken = run.taken
        }
      },
    },
  )
  if (!capturedChoices.length) throw new Error('Could not locate target replay schedule via onRun!')

  let replay1!: { outcome: RequestOutcome; trace: readonly TraceEvent[]; check: OracleCheckResult }
  let replay2!: { outcome: RequestOutcome; trace: readonly TraceEvent[]; check: OracleCheckResult }
  await replay(o1Factory((info) => { replay1 = info }), capturedChoices)
  await replay(o1Factory((info) => { replay2 = info }), capturedChoices)
  if (JSON.stringify(replay1) !== JSON.stringify(replay2) || !replay1.check.ok) {
    throw new Error('Replay determinism failed!')
  }

  // O4: Fault-detection bite — buggy late-reply consumer caught automatically by explore() + oracle and replayed
  const buggyFactory = buildOrderingsScenario({ withAbort: false, injectLateReplyBug: true })
  const buggyExplored = await explore(buggyFactory(), { reduce: false })
  if (!buggyExplored.failure) throw new Error('Buggy consumer was NOT caught by exploration!')
  const replayedBug = await replay(buggyFactory(), buggyExplored.failure.choices)
  const exploredErr = buggyExplored.failure.error instanceof Error ? buggyExplored.failure.error.message : String(buggyExplored.failure.error)
  const replayedErr = replayedBug.error instanceof Error ? replayedBug.error.message : String(replayedBug.error)

  // O5: Host closure racing against reply, timeout, and retry backoff directly inside `@apackdev/orderings`
  const o5Outcomes: Record<string, number> = {}
  const o5Factory = buildOrderingsScenario({ withHostClose: true })
  const o5Explored = await explore(
    o5Factory(({ outcome, trace }) => {
      let key: string = outcome.kind
      if (outcome.kind === 'succeeded') key = `succeeded:attempt-${outcome.attempt}`
      else if (outcome.kind === 'closed') {
        const hadAttempt2 = trace.some((e) => e.type === 'attempt_start' && e.attempt === 2)
        const hadRetry = trace.some((e) => e.type === 'retry_scheduled')
        key = hadAttempt2 ? 'closed:during-attempt-2' : hadRetry ? 'closed:during-backoff' : 'closed:during-attempt-1'
      }
      o5Outcomes[key] = (o5Outcomes[key] ?? 0) + 1
    }),
    { reduce: false },
  )
  if (!o5Explored.complete || o5Explored.failure) {
    throw new Error(`O5 closure exploration failed: ${JSON.stringify(o5Explored)}`)
  }

  // O6: Power suspend/resume racing against reply, timeout, and retry backoff directly inside `@apackdev/orderings`
  const o6Outcomes: Record<string, number> = {}
  const o6Factory = buildOrderingsScenario({ withPowerSuspend: true })
  const o6Explored = await explore(
    o6Factory(({ outcome }) => {
      const key = outcome.kind === 'succeeded' ? `succeeded:attempt-${outcome.attempt}` : outcome.kind
      o6Outcomes[key] = (o6Outcomes[key] ?? 0) + 1
    }),
    { reduce: false },
  )
  if (!o6Explored.complete || o6Explored.failure) {
    throw new Error(`O6 suspend exploration failed: ${JSON.stringify(o6Explored)}`)
  }

  return {
    o1ReplyVsTimeout: {
      orderings: o1Explored.orderings,
      complete: o1Explored.complete,
      reducedOrderings: o1Reduced.orderings,
      reducedFlag: Boolean(o1Reduced.reduced),
      outcomes: o1Outcomes,
      lateReplyRuns: o1LateReplyRuns,
    },
    o2AbortVsRetryVsTimeout: {
      orderings: o2Explored.orderings,
      complete: o2Explored.complete,
      outcomes: o2Outcomes,
      lateReplyRuns: o2LateReplyRuns,
    },
    o3DeterministicReplay: {
      choices: capturedChoices,
      taken: capturedTaken,
      outcome: replay1.outcome,
      trace: replay1.trace,
      oracleOk: replay1.check.ok,
      twoReplaysIdentical: JSON.stringify(replay1) === JSON.stringify(replay2),
    },
    o4BuggyMutantBite: {
      caughtAtOrdering: buggyExplored.orderings,
      choices: buggyExplored.failure.choices,
      taken: buggyExplored.failure.taken,
      error: exploredErr,
      replayedTakenIdentical: JSON.stringify(replayedBug.taken) === JSON.stringify(buggyExplored.failure.taken),
      replayedErrorIdentical: replayedErr === exploredErr,
    },
    o5HostClosureRaces: {
      orderings: o5Explored.orderings,
      complete: o5Explored.complete,
      outcomes: o5Outcomes,
    },
    o6PowerSuspendRaces: {
      orderings: o6Explored.orderings,
      complete: o6Explored.complete,
      outcomes: o6Outcomes,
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

    // D3: OS suspend spanning across wallDeadline -> active timeout pauses, wall deadline aborts cleanly on resume()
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

export async function runAllExperimentC() {
  const orderingsEntry = resolveOrderingsEntry()
  const orderingsDir = path.dirname(orderingsEntry)
  const orderingsMod = await loadOrderings()

  const crossProfile = await runCrossProfileMatrix()
  const consumerAbortWitnesses = await runConsumerSyncAbortWitnesses()
  const orderings = await runOrderingsExploration(orderingsMod)
  const wallDeadline = await runWallDeadlineExtension()
  const negativeComparison = await runNegativeComparisonNowOnly()

  return {
    runtime: {
      node: process.version,
      platform: process.platform,
      apackClockCommit: readGitShortSha(REPO_ROOT),
      apackOrderingsCommit: readGitShortSha(orderingsDir),
    },
    policy: DEFAULT_POLICY,
    crossProfile,
    consumerAbortWitnesses,
    orderings,
    wallDeadline,
    negativeComparison,
  }
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
if (isMain) {
  const evidence = await runAllExperimentC()
  const outPath = path.join(import.meta.dirname, 'evidence.json')
  fs.writeFileSync(outPath, `${JSON.stringify(evidence, null, 2)}\n`)

  console.log('=== EXPERIMENT C COMPLETE ===')
  console.log('Runtime:', JSON.stringify(evidence.runtime))
  console.log('Cross-profile identical across default/deadline/exact:', evidence.crossProfile.identicalAcrossAllThreeProfiles)
  console.log('Consumer sync-abort witnesses (W1/W2) identical:', evidence.consumerAbortWitnesses.identicalAcrossAllThreeProfiles)
  console.log('O1 (Reply vs Timeout + Late Reply):', JSON.stringify(evidence.orderings.o1ReplyVsTimeout))
  console.log('O2 (Abort vs Retry vs Timeout + Late Reply):', JSON.stringify(evidence.orderings.o2AbortVsRetryVsTimeout))
  console.log('O3 (Deterministic Replay):', JSON.stringify({
    choices: evidence.orderings.o3DeterministicReplay.choices,
    taken: evidence.orderings.o3DeterministicReplay.taken,
    outcome: evidence.orderings.o3DeterministicReplay.outcome,
    oracleOk: evidence.orderings.o3DeterministicReplay.oracleOk,
    twoReplaysIdentical: evidence.orderings.o3DeterministicReplay.twoReplaysIdentical,
  }))
  console.log('O4 (Buggy Mutant Bite):', JSON.stringify(evidence.orderings.o4BuggyMutantBite))
  console.log('O5 (Host Closure Races in orderings):', JSON.stringify(evidence.orderings.o5HostClosureRaces))
  console.log('O6 (Power Suspend/Resume Races in orderings):', JSON.stringify(evidence.orderings.o6PowerSuspendRaces))
  console.log('Wall-deadline identical across deadline/exact:', evidence.wallDeadline.identicalAcrossDeadlineProfiles)
  console.log('Negative comparison (now()-only):', JSON.stringify(evidence.negativeComparison))
  console.log('Evidence written to:', path.relative(REPO_ROOT, outPath))
}
