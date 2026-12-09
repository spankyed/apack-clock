// Differential conformance suite proving `@apackdev/clock/deadline-clock` is a conservative extension of
// `@apackdev/clock` over the common interface (`now`, `monotonic`, `after`, `sleep`, `suspend`, `resume`, `close`,
// and `TestClock` stepping). Runs identical seeded command streams against both implementations in lockstep.
import { describe, expect, it } from 'vitest'
import { ClockController as DefaultClockController } from '../../src/index.ts'
import { TestClock as DefaultTestClock } from '../../src/testing.ts'
import { ClockController as DeadlineClockController } from '../../src/deadline-clock/index.ts'
import { TestClock as DeadlineTestClock } from '../../src/deadline-clock/testing.ts'
import { checkedSources } from '../support/checked-sources.ts'

/** Deterministic Mulberry32 PRNG. */
const prng = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000
  }
}

const errorTag = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : String(error)

const captureSync = <T>(fn: () => T): { ok: true; value: T } | { ok: false; err: string } => {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, err: errorTag(error) }
  }
}

const captureAsync = async <T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; err: string }> => {
  try {
    return { ok: true, value: await fn() }
  } catch (error) {
    return { ok: false, err: errorTag(error) }
  }
}

interface ControlledControllerPeer {
  readonly controller: DefaultClockController | DeadlineClockController
  readonly log: string[]
  readonly turns: Array<() => void>
  readonly staleTimers: Array<() => void>
  armed: { readonly ms: number; readonly run: () => void } | undefined
  readonly cancels: Array<() => void>
  readonly sleeps: Array<{ readonly id: number; outcome: string }>
}

const makePeer = (
  Ctor: typeof DefaultClockController | typeof DeadlineClockController,
  readMono: () => number,
  readWall: () => number,
): ControlledControllerPeer => {
  const peer: ControlledControllerPeer = {
    controller: undefined as unknown as DefaultClockController,
    log: [],
    turns: [],
    staleTimers: [],
    armed: undefined,
    cancels: [],
    sleeps: [],
  }
  const controller = new Ctor(checkedSources({
    monotonic: readMono,
    wall: readWall,
    timer: (ms, run) => {
      expect(peer.armed).toBeUndefined()
      const entry = { ms, run }
      peer.armed = entry
      return () => {
        if (peer.armed === entry) {
          peer.armed = undefined
          peer.staleTimers.push(run)
        }
      }
    },
    turn: (run) => {
      peer.turns.push(run)
    },
  }))
  return Object.assign(peer, { controller })
}

describe('differential conformance (@apackdev/clock vs @apackdev/clock/deadline-clock)', () => {
  it('matches identically across 100 seeded ClockController traces with identical controlled sources', async () => {
    const delays = [-5, 0, 0.1, 0.2, 0.25, 0.3, 1, 5, 10, Number.NaN, Number.POSITIVE_INFINITY]

    for (let seed = 1; seed <= 100; seed++) {
      const rand = prng(seed)
      let mono = rand() < 0.2 ? -50 : rand() < 0.5 ? 0 : 100.5
      let wall = rand() < 0.2 ? Number.NaN : 1_000
      const a = makePeer(DefaultClockController, () => mono, () => wall)
      const b = makePeer(DeadlineClockController, () => mono, () => wall)
      const peers = [a, b] as const
      const aborters: AbortController[] = []
      let nextId = 0

      const assertAligned = (context: string): void => {
        expect(b.log, context).toEqual(a.log)
        expect(b.controller.waiting(), context).toBe(a.controller.waiting())
        expect(b.controller.clock.monotonic(), context).toBe(a.controller.clock.monotonic())
        expect(captureSync(() => b.controller.clock.now()), context).toEqual(captureSync(() => a.controller.clock.now()))
        expect(Boolean(b.armed), context).toBe(Boolean(a.armed))
        expect(b.armed?.ms, context).toBe(a.armed?.ms)
        expect(b.turns.length, context).toBe(a.turns.length)
      }

      for (let step = 0; step < 35; step++) {
        const roll = rand()
        const ctx = `seed=${seed} step=${step}`

        if (roll < 0.28) {
          const delay = delays[Math.floor(rand() * delays.length)]!
          const id = nextId++
          const shouldThrow = rand() < 0.12
          const reenter = !shouldThrow && rand() < 0.15
          const res = peers.map((p) => captureSync(() => {
            const cancel = p.controller.clock.after(delay, () => {
              p.log.push(`after:${id}@${p.controller.clock.monotonic()}`)
              if (reenter) {
                p.controller.clock.after(0.2, () => { p.log.push(`re:${id}@${p.controller.clock.monotonic()}`) })
              }
              if (shouldThrow) throw new Error(`boom-${id}`)
            })
            p.cancels.push(cancel)
          }))
          expect(res[1], ctx).toEqual(res[0])
        } else if (roll < 0.38) {
          const delay = delays[Math.floor(rand() * (delays.length - 2))]!
          const id = nextId++
          const abort = new AbortController()
          aborters.push(abort)
          for (const p of peers) {
            const slot = { id, outcome: 'pending' }
            p.sleeps.push(slot)
            void p.controller.clock.sleep(delay, { signal: abort.signal }).then(
              () => { slot.outcome = `ok@${p.controller.clock.monotonic()}` },
              (err) => { slot.outcome = `err:${errorTag(err)}` },
            )
          }
        } else if (roll < 0.46 && a.cancels.length > 0) {
          const idx = Math.floor(rand() * a.cancels.length)
          for (const p of peers) {
            p.cancels[idx]!()
            p.cancels[idx]!()
          }
        } else if (roll < 0.52 && aborters.length > 0) {
          const idx = Math.floor(rand() * aborters.length)
          aborters[idx]!.abort(new Error(`abort-${idx}`))
        } else if (roll < 0.68) {
          const inc = rand() < 0.4 ? Math.floor(rand() * 4) * 0.1 : Math.floor(rand() * 8)
          mono += inc
        } else if (roll < 0.76) {
          const r = rand()
          wall = r < 0.2 ? Number.NaN : r < 0.4 ? wall - 50 : (Number.isFinite(wall) ? wall : 1_000) + 25
        } else if (roll < 0.84) {
          if (rand() < 0.5) for (const p of peers) p.controller.suspend()
          else for (const p of peers) p.controller.resume()
        } else if (roll < 0.92 && a.armed) {
          const res = peers.map((p) => captureSync(() => {
            const armed = p.armed!
            p.armed = undefined
            armed.run()
          }))
          expect(res[1], ctx).toEqual(res[0])
        } else if (roll < 0.96 && a.turns.length > 0) {
          const res = peers.map((p) => captureSync(() => {
            p.turns.shift()!()
          }))
          expect(res[1], ctx).toEqual(res[0])
        } else if (roll < 0.99 && (a.staleTimers.length > 0 || b.staleTimers.length > 0)) {
          const pick = rand()
          for (const p of peers) {
            if (p.staleTimers.length > 0) p.staleTimers[Math.floor(pick * p.staleTimers.length)]!()
          }
        } else {
          for (const p of peers) p.controller.close()
        }

        assertAligned(ctx)
      }

      for (const p of peers) p.controller.close()
      await Promise.resolve()
      await Promise.resolve()
      assertAligned(`seed=${seed} final`)
      expect(b.sleeps, `seed=${seed} sleeps`).toEqual(a.sleeps)
    }
  })

  it('matches identically across 60 seeded TestClock traces (fractions, suspend, throws, maxSteps, wall jumps)', async () => {
    const fracDelays = [0, 0.1, 0.2, 0.25, 0.3, 0.4, 1, 5]

    for (let seed = 1; seed <= 60; seed++) {
      const rand = prng(seed + 10_000)
      const initialWall = rand() < 0.25 ? -10.5 : 1_700_000_000_000
      const a = new DefaultTestClock({ wall: initialWall, maxSteps: 25 })
      const b = new DeadlineTestClock({ wall: initialWall, maxSteps: 25 })
      const logs: [string[], string[]] = [[], []]
      const cancels: [Array<() => void>, Array<() => void>] = [[], []]
      const sleeps: [Array<{ id: number; outcome: string }>, Array<{ id: number; outcome: string }>] = [[], []]
      const aborters: AbortController[] = []
      let nextId = 0

      const assertAligned = (context: string): void => {
        expect(logs[1], context).toEqual(logs[0])
        expect(b.elapsed(), context).toBe(a.elapsed())
        expect(b.clock.monotonic(), context).toBe(a.clock.monotonic())
        expect(captureSync(() => b.clock.now()), context).toEqual(captureSync(() => a.clock.now()))
        expect(b.waiting(), context).toBe(a.waiting())
      }

      for (let step = 0; step < 25; step++) {
        const roll = rand()
        const ctx = `seed=${seed} step=${step}`

        if (roll < 0.32) {
          const delay = fracDelays[Math.floor(rand() * fracDelays.length)]!
          const id = nextId++
          const shouldThrow = rand() < 0.08
          const resA = captureSync(() => {
            cancels[0].push(a.clock.after(delay, () => {
              logs[0].push(`after:${id}@${a.elapsed()}/${a.clock.monotonic()}`)
              if (shouldThrow) throw new Error(`tc-boom-${id}`)
            }))
          })
          const resB = captureSync(() => {
            cancels[1].push(b.clock.after(delay, () => {
              logs[1].push(`after:${id}@${b.elapsed()}/${b.clock.monotonic()}`)
              if (shouldThrow) throw new Error(`tc-boom-${id}`)
            }))
          })
          expect(resB, ctx).toEqual(resA)
        } else if (roll < 0.42) {
          const delay = fracDelays[Math.floor(rand() * fracDelays.length)]!
          const id = nextId++
          const abort = new AbortController()
          aborters.push(abort)
          const slotA = { id, outcome: 'pending' }
          const slotB = { id, outcome: 'pending' }
          sleeps[0].push(slotA)
          sleeps[1].push(slotB)
          void a.clock.sleep(delay, { signal: abort.signal }).then(
            () => { slotA.outcome = `ok@${a.elapsed()}` },
            (err) => { slotA.outcome = `err:${errorTag(err)}` },
          )
          void b.clock.sleep(delay, { signal: abort.signal }).then(
            () => { slotB.outcome = `ok@${b.elapsed()}` },
            (err) => { slotB.outcome = `err:${errorTag(err)}` },
          )
        } else if (roll < 0.50 && cancels[0].length > 0) {
          const idx = Math.floor(rand() * cancels[0].length)
          cancels[0][idx]!()
          cancels[1][idx]!()
        } else if (roll < 0.55 && aborters.length > 0) {
          const idx = Math.floor(rand() * aborters.length)
          aborters[idx]!.abort(new Error(`tc-abort-${idx}`))
        } else if (roll < 0.72) {
          const delta = rand() < 0.05 ? -1 : fracDelays[Math.floor(rand() * fracDelays.length)]!
          const [resA, resB] = [await captureAsync(() => a.advance(delta)), await captureAsync(() => b.advance(delta))]
          expect(resB, ctx).toEqual(resA)
        } else if (roll < 0.82) {
          const [resA, resB] = [await captureAsync(() => a.next()), await captureAsync(() => b.next())]
          expect(resB, ctx).toEqual(resA)
        } else if (roll < 0.88) {
          const [resA, resB] = [await captureAsync(() => a.drain()), await captureAsync(() => b.drain())]
          expect(resB, ctx).toEqual(resA)
        } else if (roll < 0.94) {
          if (rand() < 0.5) { a.suspend(); b.suspend() }
          else { a.resume(); b.resume() }
        } else {
          const nextWall = rand() < 0.2 ? Number.NaN : initialWall + (Math.floor(rand() * 20) - 10)
          a.setWall(nextWall)
          b.setWall(nextWall)
        }

        assertAligned(ctx)
      }

      a.resume()
      b.resume()
      expect(await captureAsync(() => b.drain()), `seed=${seed} final-drain`).toEqual(await captureAsync(() => a.drain()))
      a.close()
      b.close()
      await Promise.resolve()
      await Promise.resolve()
      assertAligned(`seed=${seed} final`)
      expect(sleeps[1], `seed=${seed} sleeps`).toEqual(sleeps[0])
    }
  })
})
