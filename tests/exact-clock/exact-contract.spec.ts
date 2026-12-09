import { describe, expect, it } from 'vitest'
import { ClockController } from '../../src/exact-clock/clock.ts'
import { exactMonotonicSources, exactToFloat, exactToFloor, floatToExact } from '../../src/exact-clock/exact.ts'
import { TestClock, type TestClockOptions } from '../../src/exact-clock/testing.ts'
import { defineCoupledObservationTests, defineNumericalCorpus } from '../support/numerical-corpus.ts'
import { oracleHex } from '../support/numerical-oracle.ts'
import { defineDeadlineRegistrationLifecycleTests, defineMessageChannelSubprocessTests, defineRegistrationLifecycleTests } from '../support/registration-lifecycle.ts'

/** These cases specify observable behavior, independently of heap layout and virtual event selection. */
const withTestClock = async <T>(work: (clock: TestClock) => Promise<T>, options: TestClockOptions = {}): Promise<T> => {
  const clock = new TestClock(options)
  try { return await work(clock) } finally { clock.close() }
}

/** A host whose samples, early wakeups, and later turns are controlled independently. */
const controlled = (precise: boolean) => {
  let sample = 0
  let exactSample = 0n
  let wall = 1_000
  let timer: (() => void) | undefined
  const turns: Array<() => void> = []
  const arms: number[] = []
  const monotonic = (): number => sample
  if (precise) exactMonotonicSources.set(monotonic, () => exactSample)
  const controller = new ClockController({
    monotonic,
    wall: () => wall,
    timer: (ms, run) => {
      if (timer !== undefined) throw new Error('More than one timer is owned')
      arms.push(ms)
      timer = run
      return () => { if (timer === run) timer = undefined }
    },
    turn: (run) => { turns.push(run) },
  })
  return {
    controller,
    arms,
    set(value: number, nextWall = wall): void {
      sample = value
      exactSample = floatToExact(value)
      wall = nextWall
    },
    setExact(value: bigint): void {
      exactSample = value
      sample = exactToFloat(value)
    },
    isArmed(): boolean {
      return timer !== undefined
    },
    wake(): void {
      if (!timer) throw new Error('No timer is armed')
      const run = timer
      timer = undefined
      run()
    },
    settle(): void {
      let steps = 0
      while (turns.length > 0) {
        if (++steps > 100) throw new Error('Unexpected unbounded turn chain')
        turns.shift()!()
      }
    },
  }
}

describe('shared exact active-time prototype contract', () => {
  it('preserves positive duration completeness across subnormal, ordinary, and coarse coordinates', async () => {
    const origins = [0, 0.1, 1, 2 ** 53, 2 ** 60, 2 ** 970, Number.MAX_VALUE / 2]
    const durations = [Number.MIN_VALUE, 2 ** -1022, 0.1, 0.3, 1.1, 2 ** 40]
    for (const origin of origins) {
      for (const duration of durations) {
        await withTestClock(async (t) => {
          await t.advance(origin)
          let ran = 0
          t.clock.after(duration, () => { ran++ })
          await t.advance(0)
          expect(ran, `after(${duration}) must remain positive at ${origin}`).toBe(0)
          await t.advance(duration)
          expect(ran, `after(${duration}) completes at ${origin}`).toBe(1)
          expect(t.waiting()).toBe(0)
        })
      }
    }
  })

  it('completes after(d) and sleep(d) after exactly d, including a nonzero fractional history', async () => {
    await withTestClock(async (t) => {
      await t.advance(1)
      let callbacks = 0
      let resolved = false
      t.clock.after(0.1, () => { callbacks++ })
      const sleeping = t.clock.sleep(0.1).then(() => { resolved = true })
      await t.advance(0.1)
      expect(callbacks).toBe(1)
      expect(resolved).toBe(true)
      expect(t.elapsed()).toBe(1.1)
      expect(t.waiting()).toBe(0)
      await sleeping
    })
    await withTestClock(async (t) => {
      await t.advance(0.1)
      await t.advance(0.2)
      expect(t.clock.monotonic()).toBe(0.30000000000000004)
      let callbackAt: number | undefined
      t.clock.after(0.3, () => { callbackAt = t.clock.monotonic() })
      await t.advance(0.3)
      // The public reading is a projection, not an operand used to construct the exact deadline.
      expect(callbackAt).toBe(0.6)
      expect(0.30000000000000004 + 0.3).toBe(0.6000000000000001)
      expect(t.waiting()).toBe(0)
    })
  })

  it('excludes an exact suspended span without introducing a new duration boundary', async () => {
    await withTestClock(async (t) => {
      await t.advance(0.1)
      t.suspend()
      await t.advance(0.9)
      expect(t.clock.monotonic()).toBe(0.1)
      t.resume()
      let ran = false
      t.clock.after(0.2, () => { ran = true })
      await t.advance(0.2)
      expect(ran).toBe(true)
      expect(t.clock.monotonic()).toBe(0.30000000000000004)
      expect(t.elapsed()).toBe(1.2)
      expect(t.waiting()).toBe(0)
    })
  })

  it('completes a positive sub-ULP duration without extending the virtual wall endpoint', async () => {
    await withTestClock(async (t) => {
      await t.advance(2 ** 53)
      t.setWall(1_000)
      const log: string[] = []
      t.clock.after(1.1, () => { log.push('duration') })
      t.clock.until(1_001.5, () => { log.push('deadline') })
      await t.advance(1.1)
      expect(log).toEqual(['duration'])
      expect(t.clock.now()).toBe(1_001.0999999999999)
      expect(t.clock.now()).toBeLessThan(1_001.5)
      // Rounding the public coordinate upward is not latent-time overshoot.
      expect(t.elapsed()).toBe(2 ** 53 + 2)
      expect(t.waiting()).toBe(1)
      expect(await t.next()).toBe(true)
      expect(log).toEqual(['duration', 'deadline'])
      expect(t.clock.now()).toBe(1_001.5)
    })
  })

  it('does not change surviving behavior when no-op deadlines add intermediate events', async () => {
    const run = async (mode: 'next' | 'drain', cancelDuration: boolean, extraWork: boolean) => withTestClock(async (t) => {
      await t.advance(2 ** 53)
      t.setWall(1_000)
      const trace: Array<{ name: string; wall: number; elapsed: number }> = []
      const record = (name: string): void => { trace.push({ name, wall: t.clock.now(), elapsed: t.elapsed() }) }
      const cancel = t.clock.after(2, () => { record('duration') })
      t.clock.until(1_001.5, () => {
        record('deadline')
        if (cancelDuration) cancel()
      })
      if (extraWork) {
        t.clock.until(1_000.5, () => {})
        t.clock.until(1_001, () => {})
      }
      if (mode === 'drain') await t.drain()
      else {
        let callbacks = 0
        while (await t.next()) expect(++callbacks).toBeLessThanOrEqual(4)
      }
      return { trace, elapsed: t.elapsed(), wall: t.clock.now(), waiting: t.waiting() }
    }, { wall: 1_000 })
    for (const cancel of [false, true]) {
      const reference = await run('drain', cancel, false)
      expect(reference.trace.map(({ name }) => name)).toEqual(cancel ? ['deadline'] : ['deadline', 'duration'])
      expect(reference.wall).toBe(cancel ? 1_001.5 : 1_002)
      expect(reference.waiting).toBe(0)
      for (const mode of ['drain', 'next'] as const) {
        for (const extra of [false, true]) expect(await run(mode, cancel, extra)).toEqual(reference)
      }
    }
  })

  it('retains a mid-callback wall anchor at a sub-ULP offset during drain()', async () => {
    await withTestClock(async (t) => {
      let reading: number | undefined
      t.clock.after(2 ** 53, () => {
        t.setWall(1_000)
        t.clock.until(1_000.25, () => { reading = t.clock.now() })
      })
      await t.drain()
      expect(reading).toBe(1_000.25)
      expect(t.clock.now()).toBe(1_000.25)
      expect(t.elapsed()).toBe(2 ** 53)
    })
  })

  it('floors a finite wall sum without intermediate overflow in either operand order', async () => {
    const a = -3 * 2 ** 970
    const b = Number.MAX_VALUE
    const expected = 1.7976931348623153e308
    expect(exactToFloor(floatToExact(a) + floatToExact(b))).toBe(expected)
    expect(exactToFloor(floatToExact(b) + floatToExact(a))).toBe(expected)
    await withTestClock(async (t) => {
      let ran = false
      t.clock.until(a + b, () => { ran = true })
      await t.advance(b)
      expect(t.clock.now()).toBe(expected)
      expect(ran).toBe(false)
      expect(t.waiting()).toBe(1)
    }, { wall: a })
  })

  it('reaches the largest finite wall deadline before raw wall overflow', async () => {
    await withTestClock(async (t) => {
      let ran = false
      t.clock.until(Number.MAX_VALUE, () => { ran = true })
      expect(await t.next()).toBe(true)
      expect(ran).toBe(true)
      expect(t.elapsed()).toBe(1.7976931348623155e308)
      expect(t.clock.now()).toBe(Number.MAX_VALUE)
      expect(t.waiting()).toBe(0)
    }, { wall: 3 * 2 ** 969 })
  })

  it('uses an exact source before projection, rejecting even one-quantum-early wakeups', () => {
    const host = controlled(true)
    try {
      const origin = floatToExact(2 ** 53)
      const due = origin + floatToExact(0.25)
      host.setExact(origin)
      let ran = 0
      host.controller.clock.after(0.25, () => { ran++ })
      host.setExact(due - 1n)
      expect(host.controller.clock.monotonic()).toBe(2 ** 53)
      host.wake()
      host.settle()
      expect(ran).toBe(0)
      expect(host.controller.waiting()).toBe(1)
      host.setExact(due)
      // A callback becomes eligible even though the Number observation did not change.
      expect(host.controller.clock.monotonic()).toBe(2 ** 53)
      host.wake()
      host.settle()
      expect(ran).toBe(1)
      expect(host.controller.waiting()).toBe(0)
      expect(host.arms).toEqual([1, 1])
    } finally { host.controller.close() }
  })

  it('does not invent precision in the ordinary Number source adapter', () => {
    const host = controlled(false)
    try {
      host.set(2 ** 53)
      let ran = false
      host.controller.clock.after(0.25, () => { ran = true })
      host.wake()
      host.settle()
      expect(ran).toBe(false)
      host.set(2 ** 53 + 2)
      host.wake()
      host.settle()
      expect(ran).toBe(true)
    } finally { host.controller.close() }
  })

  it('retains a covering fractional timer plan across a ceiling boundary after time advances', () => {
    const host = controlled(false)
    try {
      host.set(0, 0)
      host.controller.clock.after(10.0001, () => {})
      expect(host.arms).toEqual([11])
      host.set(0.0001, 0)
      // Its exact remaining duration is just below 10ms. The newly added wall deadline is 10ms away,
      // so the original nominal plan already covers it, despite a fresh ceil(10) being earlier than
      // the existing timer's 10.9999ms remaining delivery budget. Its original <1ms slack is retained.
      host.controller.clock.until(10, () => {})
      expect(host.arms).toEqual([11])
    } finally { host.controller.close() }
  })

  it('uses identical scheduling for Number samples and exact embeddings of the same samples', () => {
    const run = (precise: boolean) => {
      const host = controlled(precise)
      try {
        const clock = host.controller.clock
        const trace: Array<{ name: string; mono: number; wall: number }> = []
        const record = (name: string) => (): void => { trace.push({ name, mono: clock.monotonic(), wall: clock.now() }) }
        host.set(0.1)
        clock.after(0.2, record('duration'))
        clock.until(1_000.1, record('deadline'))
        host.set(0.3, 1_000.1)
        host.wake()
        host.settle()
        expect(trace.map(({ name }) => name)).toEqual(['deadline'])
        host.set(0.30000000000000004, 1_000.1)
        host.wake()
        host.settle()
        expect(trace.map(({ name }) => name)).toEqual(['deadline', 'duration'])
        clock.after(0.2, record('resumed'))
        host.controller.suspend()
        host.set(1_000, 2_000)
        host.controller.resume()
        host.wake()
        host.settle()
        expect(trace).toHaveLength(2)
        host.set(1_000.5, 2_000.5)
        host.wake()
        host.settle()
        expect(trace.map(({ name }) => name)).toEqual(['deadline', 'duration', 'resumed'])
        return { trace, arms: host.arms, waiting: host.controller.waiting() }
      } finally { host.controller.close() }
    }
    expect(run(true)).toEqual(run(false))
  })

  it('keeps exact-source progression independent of advance partition and increment order', async () => {
    const run = async (increments: readonly number[]) => withTestClock(async (t) => {
      const trace: Array<[string, number, number]> = []
      const record = (name: string) => (): void => { trace.push([name, t.clock.monotonic(), t.clock.now()]) }
      t.clock.after(0.1, record('a'))
      t.clock.after(0.3, () => {
        record('b')()
        t.clock.after(0.1, record('nested'))
      })
      t.clock.until(0.5, record('deadline'))
      t.clock.after(0.6, record('last'))
      for (const increment of increments) await t.advance(increment)
      return { trace, elapsed: t.elapsed(), wall: t.clock.now(), waiting: t.waiting() }
    })
    const reference = await run([0.1, 0.2, 0.3])
    expect(reference.trace.map(([name]) => name)).toEqual(['a', 'b', 'nested', 'deadline', 'last'])
    for (const increments of [[0.3, 0.1, 0.2], [0.2, 0.3, 0.1], [0.05, 0.05, 0.1, 0.1, 0.15, 0.15]]) {
      // Every list has the same exact sum of its binary64 operands; no rounded merge such as 0.1 + 0.2 is used.
      expect(await run(increments)).toEqual(reference)
    }
  })

  it('rejects an out-of-range exact endpoint before dispatch or time mutation', async () => {
    await withTestClock(async (t) => {
      await t.advance(Number.MAX_VALUE)
      let ran = false
      expect(() => t.clock.after(Number.MIN_VALUE, () => { ran = true })).toThrow(RangeError)
      expect(t.waiting()).toBe(0)
      t.clock.after(0, () => { ran = true })
      // Number.MAX_VALUE + Number.MIN_VALUE rounds to MAX_VALUE, but the exact coordinate would exceed the cap.
      await expect(t.advance(Number.MIN_VALUE)).rejects.toThrow(RangeError)
      expect(ran).toBe(false)
      expect(t.elapsed()).toBe(Number.MAX_VALUE)
      expect(t.waiting()).toBe(1)
      await t.advance(0)
      expect(ran).toBe(true)
      expect(t.waiting()).toBe(0)
    })
  })

  it('retains wall-deadline eligibility rather than promising until(now() + d) duration equivalence', async () => {
    const epoch = 1_700_000_000_000
    await withTestClock(async (t) => {
      const target = t.clock.now() + 0.1
      const trace: string[] = []
      t.clock.after(0.1, () => { trace.push('duration') })
      t.clock.until(target, () => { trace.push('deadline') })
      await t.advance(0.1)
      expect(trace).toEqual(['duration'])
      expect(t.clock.now()).toBeLessThan(target)
      expect(t.waiting()).toBe(1)
      expect(await t.next()).toBe(true)
      expect(trace).toEqual(['duration', 'deadline'])
      expect(t.clock.now()).toBe(target)
    }, { wall: epoch })
  })

  it('preserves exact timer-coverage boundaries, MAX_VALUE dispatch, and non-backward wall jumps in next()', async () => {
    // 1. Equal rounded ceiling (ceil(10.2) === 11 === armedLeft(0)) keeps the armed 11 ms timer without re-arming.
    {
      const setDelays: number[] = []
      const mono = 0
      const wall = 1_000
      const c = new ClockController({
        monotonic: () => mono,
        wall: () => wall,
        timer: (ms) => { setDelays.push(ms); return () => {} },
        turn: () => {},
      })
      c.clock.after(10.5, () => {})
      c.clock.until(wall + 10.2, () => {})
      expect(setDelays).toEqual([11])
      c.close()
    }

    // 2. Non-head after(0) behind an already-due head wait keeps the armed timer rather than re-arming.
    {
      let mono = 0
      const turns: Array<() => void> = []
      const setDelays: number[] = []
      const c = new ClockController({
        monotonic: () => mono,
        wall: () => 0,
        timer: (ms) => { setDelays.push(ms); return () => {} },
        turn: (run) => { turns.push(run) },
      })
      c.clock.after(10, () => {})
      mono = 10
      c.clock.after(0, () => {})
      expect(setDelays).toEqual([10])
      expect(turns).toHaveLength(0)
      c.close()
    }

    // 3. Non-head until() after a < SET_AFTER_MS wall drift keeps the armed timer.
    {
      let wall = 1_000
      const setDelays: number[] = []
      const c = new ClockController({
        monotonic: () => 0,
        wall: () => wall,
        timer: (ms) => { setDelays.push(ms); return () => {} },
        turn: () => {},
      })
      c.clock.until(1_010, () => {})
      wall = 1_001.5
      c.clock.until(1_020, () => {})
      expect(setDelays).toEqual([10])
      c.close()
    }

    // 4. Waiting exactly until Number.MAX_VALUE succeeds in next() (wakeAt === MAX_EXACT is valid).
    await withTestClock(async (t) => {
      let firedAt = -1
      t.clock.after(Number.MAX_VALUE, () => { firedAt = t.elapsed() })
      expect(await t.next()).toBe(true)
      expect(firedAt).toBe(Number.MAX_VALUE)
      expect(t.waiting()).toBe(0)
    })

    // 5. setWall() jumping past a pending deadline after advancing runs it on next() without moving elapsed() backward.
    await withTestClock(async (t) => {
      let seenElapsed = -1
      t.clock.until(1_050, () => { seenElapsed = t.elapsed() })
      await t.advance(10)
      t.setWall(1_055)
      expect(await t.next()).toBe(true)
      expect(seenElapsed).toBe(10)
      expect(t.elapsed()).toBe(10)
    }, { wall: 1_000 })
  })

  it('saturates positive virtual wall overflow to Number.MAX_VALUE without losing finite observations', async () => {
    await withTestClock(async (t) => {
      await t.advance(Number.MAX_VALUE)
      expect(t.elapsed()).toBe(Number.MAX_VALUE)
      expect(t.clock.now()).toBe(Number.MAX_VALUE)
    }, { wall: Number.MAX_VALUE })
  })
})

defineNumericalCorpus({
  name: '@apackdev/clock/exact-clock',
  profile: 'exact',
  supportsWall: true,
  createTestClock: (options) => new TestClock(options),
})
defineCoupledObservationTests('@apackdev/clock/exact-clock', 'exact', (sources) => new ClockController(sources))

// Secondary differential addition (Experiment A): generated equal-authority histories comparing ordinary Number
// `ClockSources` against `exactMonotonicSources` when every sample lands on an exact binary64 coordinate.
// Note: a same-kernel comparison is differential evidence, not an independent proof of that kernel.
describe('@apackdev/clock/exact-clock — equal-authority differential histories (Number vs exact sources)', () => {
  it('matches callback traces, observations, and timer plans across 16 seeded equal-authority histories', () => {
    const nextRand = (state: { s: number }): number => {
      state.s = (state.s + 0x6d2b79f5) >>> 0
      let t = Math.imul(state.s ^ (state.s >>> 15), 1 | state.s)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }

    const originPool = [0, Number.MIN_VALUE, 2 ** -1022, 0.1, 1 - Number.EPSILON, 2 ** 53]
    const monoStepPool = [0, Number.MIN_VALUE, Number.EPSILON, 0.1, 0.25, 0.3, 1, 2.5]
    const delayPool = [0, Number.MIN_VALUE, 0.1, 0.25, 0.3, 1.5, 3]
    const wallShiftPool = [-1, 0, 0.1, 0.5, 1, 3]

    for (let seed = 1; seed <= 16; seed++) {
      const rng = { s: seed * 9_973 }
      const numSide = controlled(false)
      const exactSide = controlled(true)
      const numLog: string[] = []
      const exactLog: string[] = []
      const traceOps: string[] = []

      let curMono = originPool[(seed - 1) % originPool.length]!
      let curWall = 1_000
      if (curMono > 0) {
        traceOps.push(`set(mono=${oracleHex(curMono)}, wall=${oracleHex(curWall)})`)
        numSide.set(curMono, curWall)
        exactSide.set(curMono, curWall)
      }
      let id = 0

      try {
        for (let step = 0; step < 18; step++) {
          const action = Math.floor(nextRand(rng) * 7)
          if (action === 0) {
            const ms = delayPool[Math.floor(nextRand(rng) * delayPool.length)]!
            const label = `w${++id}`
            traceOps.push(`after(${label}, ${oracleHex(ms)})`)
            numSide.controller.clock.after(ms, () => { numLog.push(`${label}@${numSide.controller.clock.monotonic()}`) })
            exactSide.controller.clock.after(ms, () => { exactLog.push(`${label}@${exactSide.controller.clock.monotonic()}`) })
          } else if (action === 1) {
            const offset = delayPool[Math.floor(nextRand(rng) * delayPool.length)]!
            const target = curWall + offset
            const label = `d${++id}`
            traceOps.push(`until(${label}, ${oracleHex(target)})`)
            numSide.controller.clock.until(target, () => { numLog.push(`${label}@${numSide.controller.clock.now()}`) })
            exactSide.controller.clock.until(target, () => { exactLog.push(`${label}@${exactSide.controller.clock.now()}`) })
          } else if (action === 2) {
            const delta = monoStepPool[Math.floor(nextRand(rng) * monoStepPool.length)]!
            const wallShift = wallShiftPool[Math.floor(nextRand(rng) * wallShiftPool.length)]!
            curMono = curMono + delta
            curWall = curWall + delta + wallShift
            traceOps.push(`set(mono=${oracleHex(curMono)}, wall=${oracleHex(curWall)})`)
            numSide.set(curMono, curWall)
            exactSide.set(curMono, curWall)
          } else if (action === 3) {
            traceOps.push('suspend()')
            numSide.controller.suspend()
            exactSide.controller.suspend()
          } else if (action === 4) {
            traceOps.push('resume()')
            numSide.controller.resume()
            exactSide.controller.resume()
          } else if (action === 5) {
            traceOps.push('settle()')
            numSide.settle()
            exactSide.settle()
          } else {
            traceOps.push('wake()+settle()')
            expect(numSide.isArmed(), `armed parity before wake at seed=${seed} step=${step}`).toBe(exactSide.isArmed())
            if (numSide.isArmed()) {
              numSide.wake()
              exactSide.wake()
            }
            numSide.settle()
            exactSide.settle()
          }

          const ctx = `equal-authority seed=${seed} step=${step}\n${traceOps.join('\n')}`
          expect(numSide.isArmed(), ctx).toBe(exactSide.isArmed())
          expect(numSide.controller.clock.monotonic(), ctx).toBe(exactSide.controller.clock.monotonic())
          expect(numSide.controller.clock.now(), ctx).toBe(exactSide.controller.clock.now())
          expect(numSide.controller.waiting(), ctx).toBe(exactSide.controller.waiting())
          expect(numSide.arms, ctx).toEqual(exactSide.arms)
          expect(numLog, ctx).toEqual(exactLog)
        }
      } finally {
        numSide.controller.close()
        exactSide.controller.close()
      }
    }
  })
})

defineRegistrationLifecycleTests('@apackdev/clock/exact-clock', (sources) => new ClockController(sources))
defineDeadlineRegistrationLifecycleTests('@apackdev/clock/exact-clock', (sources) => new ClockController(sources))
defineMessageChannelSubprocessTests('@apackdev/clock/exact-clock', '../../src/exact-clock/index.ts')
