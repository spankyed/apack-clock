import { it } from 'vitest'
import { TestClock as Deadline } from '../src/deadline-clock/testing.ts'
import { TestClock as Exact } from '../src/exact-clock/testing.ts'
import { runOnce, type CorpusHarness, type CorpusOp } from './support/numerical-corpus.ts'

// Bounded seeded exercise for the resumption-checkpoint contract. Duration registrations
// retain an explicit observation; actual resumption must supply its own checkpoint.
for (const [profile, Clock] of [['number', Deadline], ['exact', Exact]] as const) {
  it(`${profile}: 600 deterministic histories with automatic resumption observations`, async () => {
    const h: CorpusHarness = { name: profile, profile, supportsWall: true, createTestClock: o => new Clock(o) }
    for (let seed = 1; seed <= 600; seed++) {
      let state = seed
      const rand = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 0x100000000) * n) }
      const ops: CorpusOp[] = []
      let id = 0
      for (let i = 0; i < 14; i++) {
        switch (rand(8)) {
          case 0: ops.push({ kind: 'after', id: `w${id++}`, ms: [0, 0.1, 1, 2][rand(4)]! }, { kind: 'observe' }); break
          case 1: ops.push({ kind: 'until', id: `d${id++}`, target: [-1, 0, 0.1, 1, 10, 100][rand(6)]! }); break
          case 2: ops.push({ kind: 'advance', ms: [0, 0.1, 1, 2][rand(4)]! }); break
          case 3: ops.push({ kind: 'setWall', wall: [-10, 0, 1, 10, 100][rand(5)]! }); break
          case 4: ops.push({ kind: 'suspend' }); break
          case 5: ops.push({ kind: 'resume' }); break
          case 6: ops.push({ kind: 'next' }); break
          case 7: ops.push({ kind: 'observe' }); break
        }
      }
      await runOnce(h, { id: `protocol-audit-${seed}`, regime: 'mixed-seeded', seed, initialWall: 0, ops })
    }
  })
}
