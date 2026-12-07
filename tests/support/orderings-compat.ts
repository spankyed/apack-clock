// Pinned `@apackdev/orderings` common ideal-clock profile compatibility fixture.
//
// Scope of this compatibility claim:
//   - Method set: `now()`, `monotonic()`, `after(ms, run)`, `sleep(ms, options?)` (no `suspend`/`resume`, no `until`).
//   - Wall origin: `1_000` ms (no wall-clock jumps).
//   - Delivery assumptions: ideal delivery (zero host timer jitter, single-callback-per-turn dispatch, FIFO tie-breaking
//     among callbacks sharing the same stored `Number` deadline).
//   - Promise / microtask treatment: microtasks queued by a callback settle before the next turn executes.
import { describe, expect, it } from 'vitest'
import type { Clock } from '../../src/index.ts'
import type { ClockVariantHarness } from './conformance.ts'

interface TraceEvent {
  readonly tag: string
  readonly active: number
  readonly wall: number
}

const runPinnedWorkload = async (clock: Clock): Promise<readonly TraceEvent[]> => {
  const log: TraceEvent[] = []
  const record = (tag: string): void => {
    log.push({ tag, active: clock.monotonic(), wall: clock.now() })
  }

  // Immediate `after(0)` scheduling: never inline, FIFO tie-breaking, microtasks settle before next turn.
  clock.after(0, () => {
    record('imm-1')
    queueMicrotask(() => { record('imm-1-micro') })
  })
  clock.after(0, () => {
    record('imm-2')
  })

  // Fractional waits with cancellation and re-scheduled continuation.
  const cancelMid = clock.after(0.15, () => { record('cancelled-mid') })
  clock.after(0.1, () => {
    record('frac-0.1')
    cancelMid()
    clock.after(0.1, () => { record('frac-0.1-chain') })
  })
  clock.after(0.2, () => {
    record('frac-0.2')
  })

  // Async sleep interleaved with synchronous `after` callbacks.
  const sleeper = (async () => {
    await clock.sleep(0.25)
    record('sleep-0.25')
    await clock.sleep(0)
    record('sleep-0-follow')
  })()

  await sleeper
  return log
}

const EXPECTED_COMMON_PROFILE_TRACE: readonly TraceEvent[] = [
  { tag: 'imm-1', active: 0, wall: 1000 },
  { tag: 'imm-1-micro', active: 0, wall: 1000 },
  { tag: 'imm-2', active: 0, wall: 1000 },
  { tag: 'frac-0.1', active: 0.1, wall: 1000.0999999999999 },
  { tag: 'frac-0.2', active: 0.2, wall: 1000.1999999999999 },
  { tag: 'frac-0.1-chain', active: 0.2, wall: 1000.1999999999999 },
  { tag: 'sleep-0.25', active: 0.25, wall: 1000.25 },
  { tag: 'sleep-0-follow', active: 0.25, wall: 1000.25 },
]

export const defineOrderingsProfileFixture = (harness: ClockVariantHarness): void => {
  describe(`${harness.name} — pinned orderings common-profile fixture`, () => {
    it('matches the pinned ideal-clock trace across drain(), advance(), and next()', async () => {
      for (const mode of ['drain', 'advance', 'next'] as const) {
        const t = harness.createTestClock({ wall: 1_000 })
        const done = runPinnedWorkload(t.clock)
        if (mode === 'drain') await t.drain()
        else if (mode === 'advance') await t.advance(1)
        else while (await t.next()) { /* step to idle */ }
        const trace = await done
        expect(trace, mode).toEqual(EXPECTED_COMMON_PROFILE_TRACE)
        expect(t.waiting(), mode).toBe(0)
        t.close()
      }
    })
  })
}
