// Experiment C regression & witness verification suite.
//
// Usage:
//   node --test docs/technical-paper/experiments/experiment-c/experiment-c.spec.ts

import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, it } from 'node:test'

import {
  DEFAULT_POLICY,
  checkReferenceOracle,
  runReliableRequest,
  runUnrepairedRegistrationRequest,
  type RequestOutcome,
  type TraceEvent,
} from './consumer.ts'
import {
  CLOCK_PROFILES,
  loadOrderings,
  makeManualTransport,
  runConsumerSyncAbortWitnesses,
  runCrossProfileMatrix,
  runNegativeComparisonNowOnly,
  runOrderingsExploration,
  runWallDeadlineExtension,
} from './run-experiment-c.ts'

describe('Experiment C: Composed consumer, witnesses, exploration, and evidence', () => {
  it('executes unchanged runReliableRequest identically across default, deadline-clock, and exact-clock profiles', async () => {
    const cross = await runCrossProfileMatrix()
    assert.equal(cross.identicalAcrossAllThreeProfiles, true)
    assert.deepEqual(Object.keys(cross.profiles), [
      '@apackdev/clock',
      '@apackdev/clock/deadline-clock',
      '@apackdev/clock/exact-clock',
    ])
  })

  it('preserves consumer synchronous-abort witnesses (W1/W2) and verifies the post-registration abort recheck across all 3 profiles', async () => {
    const witnesses = await runConsumerSyncAbortWitnesses()
    assert.equal(witnesses.identicalAcrossAllThreeProfiles, true)
    for (const profile of Object.values(witnesses.profiles) as Array<Record<string, {
      unrepairedWitness: { outcome: RequestOutcome; check: { ok: boolean; violations: readonly string[] } }
      repairedResult: { outcome: RequestOutcome; check: { ok: boolean; violations: readonly string[] } }
    }>>) {
      assert.equal(profile.w1SyncAbortInTransportSend!.unrepairedWitness.outcome.kind, 'timed_out')
      assert.equal(profile.w1SyncAbortInTransportSend!.unrepairedWitness.check.ok, false)
      assert.equal(profile.w1SyncAbortInTransportSend!.repairedResult.outcome.kind, 'aborted')
      assert.equal(profile.w1SyncAbortInTransportSend!.repairedResult.outcome.elapsedMs, 0)
      assert.equal(profile.w1SyncAbortInTransportSend!.repairedResult.check.ok, true)

      assert.equal(profile.w2SyncAbortInAttemptStartEvent!.unrepairedWitness.outcome.kind, 'timed_out')
      assert.equal(profile.w2SyncAbortInAttemptStartEvent!.unrepairedWitness.check.ok, false)
      assert.equal(profile.w2SyncAbortInAttemptStartEvent!.repairedResult.outcome.kind, 'aborted')
      assert.equal(profile.w2SyncAbortInAttemptStartEvent!.repairedResult.outcome.elapsedMs, 0)
      assert.equal(profile.w2SyncAbortInAttemptStartEvent!.repairedResult.check.ok, true)
    }
  })

  it('reproduces W1/W2 synchronous abort under @apackdev/orderings (unrepaired misses abort; repaired settles cleanly)', async () => {
    const { explore } = await loadOrderings()
    const policy = { maxAttempts: 1, timeoutMs: 100, backoffMs: [] } as const

    for (const repaired of [false, true]) {
      const res = await explore((schedule) => {
        const trace: TraceEvent[] = []
        const ac = new AbortController()
        const { transport } = makeManualTransport(
          schedule.clock,
          (e) => trace.push(e),
          () => {
            trace.push({
              type: 'abort_signaled',
              reason: 'sync-abort-in-send',
              activeMs: schedule.clock.monotonic(),
              wallMs: schedule.clock.now(),
            })
            ac.abort('sync-abort-in-send')
          },
        )
        let outcome!: RequestOutcome
        const runner = repaired ? runReliableRequest : runUnrepairedRegistrationRequest
        const done = runner(schedule.clock, transport, policy, {
          signal: ac.signal,
          onEvent: (e) => trace.push(e),
        }).then((o) => { outcome = o })
        return async () => {
          await done
          const check = checkReferenceOracle(trace, policy, schedule.clockControl.waiting())
          if (repaired) {
            assert.equal(outcome.kind, 'aborted')
            assert.equal(outcome.elapsedMs, 0)
            assert.equal(check.ok, true)
          } else {
            assert.equal(outcome.kind, 'timed_out')
            assert.equal(check.ok, false)
          }
        }
      }, { reduce: false })
      assert.equal(res.complete, true)
      assert.equal(res.failure, undefined)
    }
  })

  it('ignores synthetic non-aborted abort events on AbortSignal across all 3 clock profiles', async () => {
    for (const [, TestClockCtor] of CLOCK_PROFILES) {
      const t = new TestClockCtor({ wall: 10_000 })
      const trace: TraceEvent[] = []
      const ac = new AbortController()
      const { transport, attempts } = makeManualTransport(t.clock, (e) => trace.push(e))
      const done = runReliableRequest(t.clock, transport, DEFAULT_POLICY, {
        signal: ac.signal,
        onEvent: (e) => trace.push(e),
      })
      await t.advance(30)
      ac.signal.dispatchEvent(new Event('abort'))
      await t.advance(20)
      attempts[0]!.deliver('ok-after-synth')
      await t.advance(0)
      const outcome = await done
      const check = checkReferenceOracle(trace, DEFAULT_POLICY, t.waiting())
      t.close()
      assert.equal(outcome.kind, 'succeeded')
      assert.equal(outcome.value, 'ok-after-synth')
      assert.equal(check.ok, true)
    }
  })

  it('passes exhaustive @apackdev/orderings exploration (112 schedules), deterministic replay, and buggy-mutant bite', async () => {
    const ord = await runOrderingsExploration()
    assert.equal(ord.o1ReplyVsTimeout.orderings, 8)
    assert.equal(ord.o1ReplyVsTimeout.complete, true)
    assert.equal(ord.o2AbortVsRetryVsTimeout.orderings, 22)
    assert.equal(ord.o2AbortVsRetryVsTimeout.complete, true)
    assert.deepEqual(ord.o3DeterministicReplay.choices, [1, 0, 1])
    assert.equal(ord.o3DeterministicReplay.oracleOk, true)
    assert.equal(ord.o3DeterministicReplay.twoReplaysIdentical, true)
    assert.equal(ord.o4BuggyMutantBite.caughtAtOrdering, 2)
    assert.deepEqual(ord.o4BuggyMutantBite.choices, [1, 0, 0])
    assert.equal(ord.o4BuggyMutantBite.replayedTakenIdentical, true)
    assert.equal(ord.o4BuggyMutantBite.replayedErrorIdentical, true)
    assert.equal(ord.o5HostClosureRaces.orderings, 22)
    assert.equal(ord.o5HostClosureRaces.complete, true)
    assert.equal(ord.o6PowerSuspendRaces.orderings, 60)
    assert.equal(ord.o6PowerSuspendRaces.complete, true)
  })

  it('passes optional wall-deadline scenarios identically across deadline-clock and exact-clock', async () => {
    const wd = await runWallDeadlineExtension()
    assert.equal(wd.identicalAcrossDeadlineProfiles, true)
  })

  it('demonstrates the now()-only ambient timer negative comparison', async () => {
    const neg = await runNegativeComparisonNowOnly()
    assert.equal(neg.case1VirtualJumpDoesNotTriggerAmbientTimeout.settledAfterVirtualJump, false)
    assert.equal(neg.case2AmbientTimeoutFiresWithZeroInjectedElapsed.observedInjectedElapsedMs, 0)
  })

  it('keeps committed evidence.json present, machine-independent, and consistent with the suite', () => {
    const evidencePath = path.join(import.meta.dirname, 'evidence.json')
    const raw = fs.readFileSync(evidencePath, 'utf8')
    assert.equal(raw.includes('/Users/'), false, 'evidence.json must not contain machine-specific paths')
    const parsed = JSON.parse(raw) as {
      crossProfile: { identicalAcrossAllThreeProfiles: boolean }
      consumerAbortWitnesses: { identicalAcrossAllThreeProfiles: boolean }
      orderings: {
        o1ReplyVsTimeout: { orderings: number; complete: boolean }
        o2AbortVsRetryVsTimeout: { orderings: number; complete: boolean }
        o3DeterministicReplay: { choices: number[]; oracleOk: boolean; twoReplaysIdentical: boolean }
        o4BuggyMutantBite: { caughtAtOrdering: number; choices: number[] }
        o5HostClosureRaces: { orderings: number; complete: boolean }
        o6PowerSuspendRaces: { orderings: number; complete: boolean }
      }
      wallDeadline: { identicalAcrossDeadlineProfiles: boolean }
    }
    assert.equal(parsed.crossProfile.identicalAcrossAllThreeProfiles, true)
    assert.equal(parsed.consumerAbortWitnesses.identicalAcrossAllThreeProfiles, true)
    assert.equal(parsed.orderings.o1ReplyVsTimeout.orderings, 8)
    assert.equal(parsed.orderings.o2AbortVsRetryVsTimeout.orderings, 22)
    assert.deepEqual(parsed.orderings.o3DeterministicReplay.choices, [1, 0, 1])
    assert.equal(parsed.orderings.o4BuggyMutantBite.caughtAtOrdering, 2)
    assert.equal(parsed.orderings.o5HostClosureRaces.orderings, 22)
    assert.equal(parsed.orderings.o6PowerSuspendRaces.orderings, 60)
    assert.equal(parsed.wallDeadline.identicalAcrossDeadlineProfiles, true)
  })
})
