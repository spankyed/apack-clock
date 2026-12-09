import * as assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import * as fs from 'node:fs'
import { describe, it } from 'node:test'
import { TestClock as DeadlineTestClock } from '../../../../src/deadline-clock/testing.ts'
import { TestClock as ExactTestClock } from '../../../../src/exact-clock/testing.ts'
import { DEFAULT_POLICY, runReliableRequest, runWithWallDeadline, type TraceEvent } from './consumer.ts'
import { CLOCK_PROFILES, DEFAULT_EVIDENCE_OUT, checkConsumerCleanup, makeManualTransport, runAllExperimentC } from './run-experiment-c.ts'

let evidencePromise: ReturnType<typeof runAllExperimentC> | undefined
const evidence = () => evidencePromise ??= runAllExperimentC()

describe('Experiment C: final bounded conformance study', () => {
  it('checks and retains exactly 112 positive schedules across four complete finite families', async () => {
    const result = await evidence()
    const families = [result.orderings.o1ReplyVsTimeout, result.orderings.o2AbortVsRetryVsTimeout, result.orderings.o5HostClosureRaces, result.orderings.o6PowerSuspendRaces]
    assert.deepEqual(families.map((family) => family.orderings), [8, 22, 22, 60])
    assert.equal(result.orderings.summary.positiveSchedules, 112)
    for (const family of families) {
      assert.equal(family.complete, true)
      assert.deepEqual(family.configuration, { reduce: false, limit: 50_000 })
      assert.equal(family.runs.length, family.orderings)
      for (const run of family.runs) {
        assert.equal(run.check.ok, true)
        assert.equal(run.cleanup.ok, true)
        assert.equal(run.cleanup.atSettlement.waiting, 0)
        assert.equal(run.cleanup.atSettlement.pendingSleeps, 0)
        assert.equal(run.cleanup.atRest.waiting, 0)
        assert.equal(run.cleanup.atRest.pendingSleeps, 0)
        assert.equal(run.cleanup.atRest.activeMs, run.cleanup.atSettlement.activeMs)
        assert.equal(run.cleanup.atRest.wallMs, run.cleanup.atSettlement.wallMs)
        assert.ok(Array.isArray(run.choices) && Array.isArray(run.taken))
      }
    }
  })

  it('replays the selected original run with identical steps, outcome, trace and resource observations', async () => {
    const result = (await evidence()).orderings.o3DeterministicReplay
    assert.deepEqual(result.choices, [1, 0, 1])
    assert.equal(result.originalMatchesReplay1, true)
    assert.equal(result.originalMatchesReplay2, true)
    assert.equal(result.twoReplaysIdentical, true)
    for (const replay of [result.replay1, result.replay2]) {
      assert.deepEqual(replay.taken, result.original.taken)
      assert.deepEqual(replay.outcome, result.original.outcome)
      assert.deepEqual(replay.trace, result.original.trace)
      assert.deepEqual(replay.cleanup, result.original.cleanup)
    }
  })

  it('rejects all six malformed-trace controls and deterministically replays the faulty-consumer control', async () => {
    const result = await evidence()
    assert.equal(result.oracleCalibration.total, 6)
    assert.equal(result.oracleCalibration.rejected, 6)
    for (const control of Object.values(result.oracleCalibration.controls)) assert.equal(control.result.ok, false)
    assert.equal(result.orderings.o4BuggyMutantBite.replayedTakenIdentical, true)
    assert.equal(result.orderings.o4BuggyMutantBite.replayedErrorIdentical, true)
  })

  it('rejects abandoned work at settlement even when explorer rest has an empty queue', () => {
    const atSettlement = { activeMs: 0, wallMs: 0, waiting: 1, pendingSleeps: 0, registeredSleeps: 0, settledSleeps: 0 }
    const atRest = { ...atSettlement, activeMs: 100, wallMs: 100, waiting: 0 }
    const result = checkConsumerCleanup(atSettlement, atRest)
    assert.ok(result.includes('temporal queue nonempty at request settlement'))
    assert.ok(result.includes('modeled time advanced after request settlement'))
  })

  it('retains positive elapsed suspension separately from the 60 lifecycle interleavings', async () => {
    const result = await evidence()
    for (const run of result.orderings.o6PowerSuspendRaces.runs) {
      assert.deepEqual(run.lifecycle.map((event) => event.operation), ['suspend', 'resume'])
      assert.equal(run.lifecycle[0]!.activeMs, run.lifecycle[1]!.activeMs)
      assert.equal(run.lifecycle[0]!.wallMs, run.lifecycle[1]!.wallMs)
    }
    for (const profile of Object.values(result.crossProfile.profiles)) {
      const value = profile.suspendDoesNotFalseTimeout as { outcome: { kind: string; elapsedMs: number }; trace: TraceEvent[] }
      assert.equal(value.outcome.kind, 'succeeded')
      assert.equal(value.outcome.elapsedMs, 80)
      const start = value.trace.find((event) => event.type === 'attempt_start')!
      const terminal = value.trace.find((event) => event.type === 'terminal')!
      assert.equal(terminal.wallMs - start.wallMs, 580)
    }
  })

  it('executes the same consumer across all three profiles and validates 15 fixed boundary controls', async () => {
    const result = await evidence()
    assert.equal(result.crossProfile.identicalAcrossAllThreeProfiles, true)
    assert.equal(result.consumerControls.total, 15)
    for (const profile of Object.values(result.consumerControls.profiles)) {
      for (const value of Object.values(profile)) {
        const control = value as { check: { ok: boolean }; cleanup: { ok: boolean } }
        assert.equal(control.check.ok, true)
        assert.equal(control.cleanup.ok, true)
      }
    }
  })

  it('executes wall-deadline controls identically on the two deadline-capable profiles', async () => {
    assert.equal((await evidence()).wallDeadline.identicalAcrossDeadlineProfiles, true)
  })

  it('settles synchronous registration-time aborts without retaining temporal work', async () => {
    for (const [, TC] of CLOCK_PROFILES) for (const trigger of ['transport', 'event']) {
      const t = new TC({ wall: 0 })
      const ac = new AbortController()
      const { transport } = makeManualTransport(t.clock, () => {}, trigger === 'transport' ? () => ac.abort('caller') : undefined)
      const done = runReliableRequest(t.clock, transport, DEFAULT_POLICY, {
        signal: ac.signal,
        onEvent: (event) => { if (trigger === 'event' && event.type === 'attempt_start') ac.abort('caller') },
      })
      await t.advance(0)
      const result = await done
      assert.equal(result.kind, 'aborted')
      assert.equal(result.elapsedMs, 0)
      assert.equal(t.waiting(), 0)
      t.close()
    }
  })

  it('ignores a synthetic abort event whose signal remains unaborted and still honors a later real abort', async () => {
    // 1. Direct request: synthetic abort alone leaves request healthy, and a subsequent real abort still settles aborted before a late reply.
    for (const [, TC] of CLOCK_PROFILES) {
      const t = new TC({ wall: 0 })
      const ac = new AbortController()
      const { transport, attempts } = makeManualTransport(t.clock, () => {})
      const done = runReliableRequest(t.clock, transport, DEFAULT_POLICY, { signal: ac.signal })
      await t.advance(30)
      ac.signal.dispatchEvent(new Event('abort'))
      await t.advance(20)
      attempts[0]!.deliver('reply')
      await t.advance(0)
      assert.equal((await done).kind, 'succeeded')
      assert.equal(t.waiting(), 0)
      assert.equal(getEventListeners(ac.signal, 'abort').length, 0)
      t.close()

      const t2 = new TC({ wall: 0 })
      const ac2 = new AbortController()
      const { transport: tr2, attempts: att2 } = makeManualTransport(t2.clock, () => {})
      let settled2 = false
      const done2 = runReliableRequest(t2.clock, tr2, DEFAULT_POLICY, { signal: ac2.signal }).then((r) => { settled2 = true; return r })
      await t2.advance(30)
      ac2.signal.dispatchEvent(new Event('abort'))
      await t2.advance(20)
      ac2.abort('actual-cancel')
      await t2.advance(0)
      assert.equal(settled2, true)
      assert.equal(t2.waiting(), 0)
      await t2.advance(25)
      att2[0]!.deliver('late-reply')
      const res2 = await done2
      assert.equal(res2.kind, 'aborted')
      assert.equal(res2.reason, 'actual-cancel')
      assert.equal(getEventListeners(ac2.signal, 'abort').length, 0)
      t2.close()
    }

    // 2. Wall-deadline wrapper: synthetic abort does not consume outer forwarding listener, and later real abort forwards cleanly.
    for (const TC of [DeadlineTestClock, ExactTestClock]) {
      const t = new TC({ wall: 0 })
      const ac = new AbortController()
      const { transport, attempts } = makeManualTransport(t.clock, () => {})
      let innerAborted = false
      let settled = false
      const done = runWithWallDeadline(
        t.clock,
        1_000,
        (innerSignal) => {
          innerSignal.addEventListener('abort', () => { innerAborted = true })
          return runReliableRequest(t.clock, transport, DEFAULT_POLICY, { signal: innerSignal })
        },
        { signal: ac.signal },
      ).then((r) => { settled = true; return r })
      await t.advance(30)
      ac.signal.dispatchEvent(new Event('abort'))
      await t.advance(20)
      ac.abort('wrapper-cancel')
      await t.advance(0)
      assert.equal(settled, true)
      assert.equal(innerAborted, true)
      assert.equal(t.waiting(), 0)
      await t.advance(25)
      attempts[0]!.deliver('late-reply')
      const res = await done
      assert.equal(res.kind, 'aborted')
      assert.equal(res.reason, 'wrapper-cancel')
      assert.equal(getEventListeners(ac.signal, 'abort').length, 0)
      t.close()
    }
  })

  it('removes caller abort listener when runWithWallDeadline admission fails', async () => {
    for (const TC of [DeadlineTestClock, ExactTestClock]) {
      // 1. Non-finite wallDeadline throws RangeError without leaking the caller's abort listener.
      {
        const t = new TC({ wall: 0 })
        const ac = new AbortController()
        let invoked = 0
        assert.equal(getEventListeners(ac.signal, 'abort').length, 0)
        await assert.rejects(
          () => runWithWallDeadline(t.clock, Number.NaN, async () => { invoked++ }, { signal: ac.signal }),
          (err: unknown) => err instanceof RangeError,
        )
        assert.equal(invoked, 0)
        assert.equal(getEventListeners(ac.signal, 'abort').length, 0)
        t.close()
      }

      // 2. Already-closed clock throws ClockClosedError without leaking the caller's abort listener.
      {
        const t = new TC({ wall: 0 })
        t.close()
        const ac = new AbortController()
        let invoked = 0
        assert.equal(getEventListeners(ac.signal, 'abort').length, 0)
        await assert.rejects(
          () => runWithWallDeadline(t.clock, 1_000, async () => { invoked++ }, { signal: ac.signal }),
          (err: unknown) => typeof err === 'object' && err !== null && 'name' in err && err.name === 'ClockClosedError',
        )
        assert.equal(invoked, 0)
        assert.equal(getEventListeners(ac.signal, 'abort').length, 0)
      }
    }
  })

  it('shows why timestamp injection alone does not control ambient timers', async () => {
    const value = (await evidence()).negativeComparison
    assert.equal(value.case1VirtualJumpDoesNotTriggerAmbientTimeout.settledAfterVirtualJump, false)
    assert.equal(value.case2AmbientTimeoutFiresWithZeroInjectedElapsed.observedInjectedElapsedMs, 0)
  })

  it('keeps generated evidence complete and free of local filesystem paths', async () => {
    let raw: string
    if (fs.existsSync(DEFAULT_EVIDENCE_OUT)) {
      raw = fs.readFileSync(DEFAULT_EVIDENCE_OUT, 'utf8')
    } else {
      raw = `${JSON.stringify(await evidence(), null, 2)}\n`
    }
    assert.equal(raw.includes('/Users/'), false)
    assert.equal(raw.includes('/workspace/'), false)
    const stored = JSON.parse(raw)
    assert.equal(stored.orderings.summary.positiveSchedules, 112)
    assert.equal(stored.oracleCalibration.rejected, 6)
    assert.equal(stored.runtime.apackClockCommit.length, 40)
    assert.equal(stored.runtime.apackOrderingsCommit.length, 40)
  })
})
