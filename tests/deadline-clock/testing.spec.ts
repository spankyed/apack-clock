import { describe, expect, it, vi } from 'vitest'
import { MAX_TIMER_MS, type Clock } from '../../src/deadline-clock/clock.ts'
import { TestClock } from '../../src/deadline-clock/testing.ts'

/** Deterministic Mulberry32 PRNG for seeded randomized traces. */
const prng = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000
  }
}

describe('TestClock (@apackdev/clock/testing)', () => {
  it('advances event-by-event across chained async sleeps and deep microtask chains', async () => {
    const testClock = new TestClock({ wall: 1_000 })
    const clock: Clock = testClock.clock
    const log: string[] = []

    const task = (async () => {
      // Deep microtask chain before the first sleep must settle before advance() checks timers.
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      log.push(`start@${clock.now()}`)
      await clock.sleep(10)
      log.push(`mid@${clock.now()}`)
      await Promise.resolve().then(() => Promise.resolve())
      await clock.sleep(15)
      log.push(`end@${clock.now()}`)
    })()

    await testClock.advance(25)
    await task
    expect(log).toEqual(['start@1000', 'mid@1010', 'end@1025'])
    expect(testClock.elapsed()).toBe(25)
    expect(testClock.waiting()).toBe(0)
    testClock.close()
  })

  it('fires sub-millisecond waits at their exact deadlines in both advance() and next()', async () => {
    const testClock = new TestClock({ wall: 100 })
    const log: Array<{ readonly name: string; readonly elapsed: number; readonly wall: number }> = []

    testClock.clock.after(0.1, () => {
      log.push({ name: 'a', elapsed: testClock.elapsed(), wall: testClock.clock.now() })
    })
    testClock.clock.after(0.2, () => {
      log.push({ name: 'b', elapsed: testClock.elapsed(), wall: testClock.clock.now() })
    })

    // Advancing 0.05 ms must NOT fire the 0.1 ms wait.
    await testClock.advance(0.05)
    expect(log).toEqual([])
    expect(testClock.elapsed()).toBeCloseTo(0.05, 10)

    // Advancing another 0.45 ms (to 0.5 ms total) fires BOTH at their exact 0.1 and 0.2 timestamps.
    await testClock.advance(0.45)
    expect(log).toHaveLength(2)
    expect(log[0]!.name).toBe('a')
    expect(log[0]!.elapsed).toBeCloseTo(0.1, 10)
    expect(log[0]!.wall).toBeCloseTo(100.1, 10)
    expect(log[1]!.name).toBe('b')
    expect(log[1]!.elapsed).toBeCloseTo(0.2, 10)
    expect(log[1]!.wall).toBeCloseTo(100.2, 10)
    expect(testClock.elapsed()).toBeCloseTo(0.5, 10)

    // next() also jumps to the exact sub-ms deadline instead of Math.ceil(1 ms).
    let nextAt = -1
    testClock.clock.after(0.25, () => { nextAt = testClock.elapsed() })
    expect(await testClock.next()).toBe(true)
    expect(nextAt).toBeCloseTo(0.75, 10)
    expect(testClock.elapsed()).toBeCloseTo(0.75, 10)
    testClock.close()
  })

  it('supports advance(0) for immediate turns without moving time, and rejects invalid or overflowing durations', async () => {
    const testClock = new TestClock({ wall: 500 })
    const ran: string[] = []
    testClock.clock.after(0, () => { ran.push(`zero@${testClock.clock.now()}`) })
    testClock.clock.after(10, () => { ran.push(`ten@${testClock.clock.now()}`) })

    await testClock.advance(0)
    expect(ran).toEqual(['zero@500'])
    expect(testClock.clock.now()).toBe(500)
    expect(testClock.elapsed()).toBe(0)
    expect(testClock.waiting()).toBe(1)

    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      await expect(testClock.advance(bad)).rejects.toThrow(RangeError)
    }
    await expect(testClock.advance(-5)).rejects.toThrow(/given -5/)
    expect(testClock.clock.now()).toBe(500)

    await testClock.advance(10)
    expect(ran).toEqual(['zero@500', 'ten@510'])
    // Advancing past the last scheduled timer still advances wall and monotonic time by the remaining tail.
    await testClock.advance(25)
    expect(testClock.clock.now()).toBe(535)
    expect(testClock.elapsed()).toBe(35)

    // Overflowing mono + ms to Infinity rejects with RangeError without corrupting elapsed().
    const huge = new TestClock()
    await huge.advance(Number.MAX_VALUE)
    expect(huge.elapsed()).toBe(Number.MAX_VALUE)
    await expect(huge.advance(Number.MAX_VALUE)).rejects.toThrow(/overflow/)
    expect(huge.elapsed()).toBe(Number.MAX_VALUE)
    huge.close()
    testClock.close()
  })

  it('steps one real callback at a time with next() (skipping cancelled turns/timers) and drains with drain()', async () => {
    const testClock = new TestClock()
    const ran: string[] = []

    expect(await testClock.next()).toBe(false)

    // Cancelling the sole delayed timer disarms the driver so next() returns false and time does not jump.
    const cancelSole = testClock.clock.after(50, () => { ran.push('cancelled') })
    cancelSole()
    expect(await testClock.next()).toBe(false)
    expect(testClock.elapsed()).toBe(0)

    // Cancelling the sole 0-ms turn must also cause next() to return false (draining the stale turn invisibly).
    const cancelZero = testClock.clock.after(0, () => { ran.push('cancelled-zero') })
    cancelZero()
    expect(await testClock.next()).toBe(false)
    expect(ran).toEqual([])

    // Cancelling a 0-ms turn when a later timer waits causes next() to skip the stale turn and run the real timer.
    const cancelZero2 = testClock.clock.after(0, () => { ran.push('cancelled-zero-2') })
    testClock.clock.after(12, () => { ran.push(`after-stale@${testClock.elapsed()}`) })
    cancelZero2()
    expect(await testClock.next()).toBe(true)
    expect(ran).toEqual(['after-stale@12'])

    ran.length = 0
    testClock.clock.after(30, () => { ran.push(`c@${testClock.elapsed()}`) })
    testClock.clock.after(0, () => { ran.push(`a@${testClock.elapsed()}`) })
    testClock.clock.after(10, () => {
      ran.push(`b@${testClock.elapsed()}`)
      testClock.clock.after(5, () => { ran.push(`b2@${testClock.elapsed()}`) })
    })

    expect(await testClock.next()).toBe(true)
    expect(ran).toEqual(['a@12'])
    expect(await testClock.next()).toBe(true)
    expect(ran).toEqual(['a@12', 'b@22'])

    await testClock.drain()
    expect(ran).toEqual(['a@12', 'b@22', 'b2@27', 'c@42'])
    expect(testClock.waiting()).toBe(0)
    expect(await testClock.next()).toBe(false)
    testClock.close()
  })

  it('crosses multi-hop waits (> MAX_TIMER_MS) transparently in next(), advance(), and drain() without counting hops against maxSteps', async () => {
    const long = MAX_TIMER_MS * 2 + 50

    // One next() call crosses all internal MAX_TIMER_MS hops and runs the actual callback.
    const byNext = new TestClock({ maxSteps: 1 })
    const nextRan: number[] = []
    byNext.clock.after(long, () => { nextRan.push(byNext.elapsed()) })
    expect(await byNext.next()).toBe(true)
    expect(nextRan).toEqual([long])
    expect(byNext.waiting()).toBe(0)
    expect(await byNext.next()).toBe(false)
    byNext.close()

    // advance() across intermediate hops does not fire early, and drain() with maxSteps: 1 finishes the 1 callback.
    const byAdvance = new TestClock({ maxSteps: 1 })
    const advRan: number[] = []
    byAdvance.clock.after(long, () => { advRan.push(byAdvance.elapsed()) })
    await byAdvance.advance(MAX_TIMER_MS)
    expect(advRan).toEqual([])
    expect(byAdvance.elapsed()).toBe(MAX_TIMER_MS)
    expect(byAdvance.waiting()).toBe(1)
    await byAdvance.drain()
    expect(advRan).toEqual([long])
    expect(byAdvance.waiting()).toBe(0)
    byAdvance.close()

    // Extreme magnitudes where `mono + MAX_TIMER_MS === mono` (ULP > MAX_TIMER_MS) jump directly in O(1) without stalling.
    const extreme = new TestClock({ maxSteps: 1 })
    await extreme.advance(1e26)
    let extremeAt = 0
    extreme.clock.after(1e26, () => { extremeAt = extreme.elapsed() })
    expect(await extreme.next()).toBe(true)
    expect(extremeAt).toBe(2e26)
    expect(extreme.waiting()).toBe(0)
    extreme.close()

    // Overflowing `mono + ms` fails fast at after()/sleep() time so no non-finite deadline ever enters the heap.
    const overflowed = new TestClock()
    await overflowed.advance(Number.MAX_VALUE)
    expect(() => overflowed.clock.after(Number.MAX_VALUE, () => {})).toThrow(RangeError)
    await expect(overflowed.clock.sleep(Number.MAX_VALUE)).rejects.toThrow(RangeError)
    expect(overflowed.waiting()).toBe(0)
    overflowed.close()

    // A MAX_VALUE wait suspended across a MAX_VALUE span stays waiting (never fires early); next()/drain() rejects with RangeError.
    const unreachableResume = new TestClock()
    let firedUnreachable = false
    unreachableResume.clock.after(Number.MAX_VALUE, () => { firedUnreachable = true })
    unreachableResume.suspend()
    await unreachableResume.advance(Number.MAX_VALUE)
    unreachableResume.resume()
    await unreachableResume.advance(0)
    expect(firedUnreachable).toBe(false)
    expect(unreachableResume.clock.monotonic()).toBe(0)
    expect(unreachableResume.waiting()).toBe(1)
    await expect(unreachableResume.next()).rejects.toThrow(/beyond Number\.MAX_VALUE/)
    expect(unreachableResume.elapsed()).toBe(Number.MAX_VALUE)
    unreachableResume.close()

    // Fractional wait across a suspend span where `resumeAnchor + (due - activeBase)` rounds down by 1 ULP still fires cleanly at monotonic() >= due.
    const roundedResume = new TestClock()
    await roundedResume.advance(0.1)
    let firedMono = -1
    roundedResume.clock.after(0.1, () => { firedMono = roundedResume.clock.monotonic() })
    roundedResume.suspend()
    await roundedResume.advance(10)
    roundedResume.resume()
    expect(await roundedResume.next()).toBe(true)
    expect(firedMono).toBeGreaterThanOrEqual(0.2)
    expect(roundedResume.waiting()).toBe(0)
    roundedResume.close()
  })

  it('preserves ClockController wall clamping, elapsed() isolation, suspend/resume, AbortSignal, and close semantics', async () => {
    const testClock = new TestClock({ wall: 10_000 })
    const { clock } = testClock
    expect(clock.now()).toBe(10_000)
    expect(clock.monotonic()).toBe(0)
    expect(testClock.elapsed()).toBe(0)

    // Backward or non-finite wall jump never moves clock.now() backward or affects elapsed() / clock.monotonic().
    testClock.setWall(5_000)
    expect(clock.now()).toBe(10_000)
    testClock.setWall(Number.NaN)
    expect(clock.now()).toBe(10_000)
    await testClock.advance(25)
    expect(testClock.elapsed()).toBe(25)
    expect(clock.monotonic()).toBe(25)
    expect(clock.now()).toBe(10_000)
    testClock.setWall(12_000)
    expect(clock.now()).toBe(12_000)
    expect(clock.monotonic()).toBe(25)

    // Date values work in both constructor wall option and setWall() (including backward and invalid Date).
    const start = new Date('2026-01-01T00:00:00.000Z')
    const dated = new TestClock({ wall: start })
    expect(dated.clock.now()).toBe(start.getTime())
    dated.setWall(new Date('2025-12-31T23:59:00.000Z'))
    expect(dated.clock.now()).toBe(start.getTime())
    dated.setWall(new Date(Number.NaN))
    expect(dated.clock.now()).toBe(start.getTime())
    const later = new Date('2026-01-01T01:00:00.000Z')
    dated.setWall(later)
    expect(dated.clock.now()).toBe(later.getTime())
    dated.close()

    // Non-finite initial wall is rejected eagerly by the constructor, while setWall(NaN) before first now() throws until finite.
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, new Date('not a date')]) {
      expect(() => new TestClock({ wall: bad })).toThrow(RangeError)
    }
    expect(() => new TestClock({ wall: new Date('not a date') })).toThrow(/wall.*given NaN/)
    const unsetWall = new TestClock()
    unsetWall.setWall(Number.NaN)
    expect(() => unsetWall.clock.now()).toThrow(RangeError)
    unsetWall.setWall(42)
    expect(unsetWall.clock.now()).toBe(42)
    unsetWall.close()

    // Suspend when no turn is pending, then resume cleanly.
    testClock.suspend()
    expect(await testClock.next()).toBe(false)
    testClock.resume()

    // Suspend while a 0-ms turn is queued: nothing runs while suspended, next() returns false, resume() fires it.
    const ran: string[] = []
    const monoAtSchedule = clock.monotonic()
    clock.after(0, () => { ran.push('zero') })
    clock.after(20, () => { ran.push(`twenty@${clock.monotonic() - monoAtSchedule}`) })
    testClock.suspend()
    expect(await testClock.next()).toBe(false)
    await testClock.advance(100)
    expect(ran).toEqual([])
    expect(testClock.elapsed()).toBe(125)
    expect(clock.monotonic()).toBe(25)
    testClock.resume()
    expect(clock.monotonic()).toBe(25)
    await testClock.advance(0)
    expect(ran).toEqual(['zero'])
    await testClock.advance(20)
    expect(ran).toEqual(['zero', 'twenty@20'])
    expect(clock.monotonic()).toBe(45)

    // AbortSignal cancels sleep cleanly.
    const abort = new AbortController()
    const reason = new Error('aborted')
    const sleeping = clock.sleep(50, { signal: abort.signal })
    clock.after(10, () => { abort.abort(reason) })
    await Promise.all([
      expect(sleeping).rejects.toBe(reason),
      testClock.advance(10),
    ])
    expect(testClock.waiting()).toBe(0)

    // Closing from inside a callback rejects pending sleeps cleanly and releases channel in finally.
    let closeError: unknown
    const doomed = clock.sleep(50).catch((error) => { closeError = error })
    clock.after(5, () => { testClock.close() })
    await testClock.advance(10)
    await doomed
    expect(closeError).toBeInstanceOf(Error)
    expect((closeError as Error).name).toBe('ClockClosedError')
    expect(await testClock.next()).toBe(false)
  })

  it('guards against runaway loops with maxSteps in both advance() and drain() and validates maxSteps', async () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new TestClock({ maxSteps: bad })).toThrow(RangeError)
    }
    expect(() => new TestClock({ maxSteps: 0 })).toThrow(/given 0/)

    // A cancelled 0-ms turn before a real timer does not count against maxSteps: 1.
    const staleBeforeReal = new TestClock({ maxSteps: 1 })
    let ranReal = 0
    const cancelStale = staleBeforeReal.clock.after(0, () => { ranReal++ })
    staleBeforeReal.clock.after(5, () => { ranReal++ })
    cancelStale()
    await staleBeforeReal.advance(10)
    expect(ranReal).toBe(1)
    staleBeforeReal.close()

    // maxSteps === 1 succeeds when a microtask cancels the queued second 0-ms turn (leaving a stale pendingTurn with waiting() === 0).
    const staleAfterOne = new TestClock({ maxSteps: 1 })
    let ranOne = 0
    let cancelSecond = () => {}
    staleAfterOne.clock.after(0, () => {
      ranOne++
      void Promise.resolve().then(() => { cancelSecond() })
    })
    cancelSecond = staleAfterOne.clock.after(0, () => { ranOne++ })
    await staleAfterOne.advance(0)
    expect(ranOne).toBe(1)
    expect(staleAfterOne.waiting()).toBe(0)
    staleAfterOne.close()

    // maxSteps === 1 succeeds when a microtask cancels the queued second 0-ms turn while a later timer sits past target.
    const staleWithFuture = new TestClock({ maxSteps: 1 })
    let ranFuture = 0
    let cancelSecondTurn = () => {}
    staleWithFuture.clock.after(0, () => {
      ranFuture++
      staleWithFuture.clock.after(10, () => { ranFuture++ })
      void Promise.resolve().then(() => { cancelSecondTurn() })
    })
    cancelSecondTurn = staleWithFuture.clock.after(0, () => { ranFuture++ })
    await staleWithFuture.advance(0)
    expect(ranFuture).toBe(1)
    expect(staleWithFuture.waiting()).toBe(1)
    await staleWithFuture.advance(10)
    expect(ranFuture).toBe(2)
    staleWithFuture.close()

    // maxSteps === 1 succeeds when a microtask suspends the clock before the queued second 0-ms turn can run, and resumes enforcing maxSteps after resume().
    const suspendedAfterOne = new TestClock({ maxSteps: 1 })
    const suspendedRan: string[] = []
    suspendedAfterOne.clock.after(0, () => {
      suspendedRan.push('first')
      queueMicrotask(() => { suspendedAfterOne.suspend() })
    })
    suspendedAfterOne.clock.after(0, () => { suspendedRan.push('second') })
    await suspendedAfterOne.drain()
    expect(suspendedRan).toEqual(['first'])
    expect(suspendedAfterOne.waiting()).toBe(1)
    suspendedAfterOne.clock.after(0, () => { suspendedRan.push('third') })
    suspendedAfterOne.resume()
    await expect(suspendedAfterOne.drain()).rejects.toThrow(/maxSteps \(1\) during drain\(\)/)
    expect(suspendedRan).toEqual(['first', 'second'])
    suspendedAfterOne.close()

    // Exact boundary: 2 steps allowed when maxSteps === 2, even if a later timer sits past target.
    const exact = new TestClock({ maxSteps: 2 })
    const ran: number[] = []
    exact.clock.after(1, () => { ran.push(1) })
    exact.clock.after(2, () => { ran.push(2) })
    exact.clock.after(50, () => { ran.push(3) })
    await exact.advance(10)
    expect(ran).toEqual([1, 2])
    exact.close()

    // Exact boundary: a 3rd timer sitting at due === target (and sub-ms due <= target) trips maxSteps === 2.
    const atTarget = new TestClock({ maxSteps: 2 })
    atTarget.clock.after(1, () => {})
    atTarget.clock.after(2, () => {})
    atTarget.clock.after(10, () => {})
    await expect(atTarget.advance(10)).rejects.toThrow(/maxSteps \(2\) during advance\(10\)/)
    atTarget.close()

    const subMsAtTarget = new TestClock({ maxSteps: 2 })
    subMsAtTarget.clock.after(0.1, () => {})
    subMsAtTarget.clock.after(0.2, () => {})
    subMsAtTarget.clock.after(0.3, () => {})
    await expect(subMsAtTarget.advance(0.5)).rejects.toThrow(/maxSteps \(2\) during advance\(0.5\)/)
    subMsAtTarget.close()

    // Exceeding maxSteps in advance() throws before the (maxSteps + 1)th step (both turn and timer cases).
    const loopTurn = new TestClock({ maxSteps: 3 })
    let turnCount = 0
    const repeatTurn = () => { turnCount++; loopTurn.clock.after(0, repeatTurn) }
    loopTurn.clock.after(0, repeatTurn)
    await expect(loopTurn.advance(0)).rejects.toThrow(/maxSteps \(3\) during advance\(0\)/)
    expect(turnCount).toBe(3)
    loopTurn.close()

    const loopTimer = new TestClock({ maxSteps: 2 })
    let timerCount = 0
    const repeatTimer = () => { timerCount++; loopTimer.clock.after(1, repeatTimer) }
    loopTimer.clock.after(1, repeatTimer)
    await expect(loopTimer.advance(10)).rejects.toThrow(/maxSteps \(2\) during advance\(10\)/)
    expect(timerCount).toBe(2)
    loopTimer.close()

    // Exceeding maxSteps in drain() throws cleanly for both turns and timers.
    const drainExact = new TestClock({ maxSteps: 2 })
    let drained = 0
    drainExact.clock.after(1, () => { drained++ })
    drainExact.clock.after(2, () => { drained++ })
    await drainExact.drain()
    expect(drained).toBe(2)
    drainExact.close()

    const drainLoop = new TestClock({ maxSteps: 2 })
    let drainTurnCount = 0
    const repeatDrainTurn = () => { drainTurnCount++; drainLoop.clock.after(0, repeatDrainTurn) }
    drainLoop.clock.after(0, repeatDrainTurn)
    await expect(drainLoop.drain()).rejects.toThrow(/maxSteps \(2\) during drain\(\)/)
    expect(drainTurnCount).toBe(2)
    drainLoop.close()

    const drainTimerLoop = new TestClock({ maxSteps: 2 })
    let drainTimerCount = 0
    const repeatDrainTimer = () => { drainTimerCount++; drainTimerLoop.clock.after(5, repeatDrainTimer) }
    drainTimerLoop.clock.after(5, repeatDrainTimer)
    await expect(drainTimerLoop.drain()).rejects.toThrow(/maxSteps \(2\) during drain\(\)/)
    expect(drainTimerCount).toBe(2)
    drainTimerLoop.close()
  })

  it('rejects concurrent/re-entrant stepping and recovers after a throwing callback', async () => {
    const testClock = new TestClock()
    let reentrantError: unknown
    testClock.clock.after(5, () => {
      void testClock.advance(5).catch((error) => { reentrantError = error })
    })
    await testClock.advance(5)
    expect(reentrantError).toBeInstanceOf(Error)
    expect((reentrantError as Error).message).toMatch(/already stepping/)

    // A throwing callback rejects advance() at that callback's timestamp without wedging TestClock; remaining timers still run.
    const ran: string[] = []
    testClock.clock.after(10, () => { throw new Error('boom') })
    testClock.clock.after(20, () => { ran.push(`after-boom@${testClock.elapsed()}`) })
    await expect(testClock.advance(20)).rejects.toThrow('boom')
    expect(testClock.elapsed()).toBe(15)
    await testClock.advance(10)
    expect(ran).toEqual(['after-boom@25'])
    testClock.close()
  })

  it('refs and unrefs its MessageChannel around flushes and closes both ports on close()', async () => {
    const RealMessageChannel = globalThis.MessageChannel
    let refs = 0
    let unrefs = 0
    let closed1 = 0
    let closed2 = 0
    let created = 0
    const FakeChannel = class {
      port1: { onmessage: (() => void) | null; ref(): void; unref(): void; close(): void }
      port2: { postMessage(value: unknown): void; close(): void }
      constructor() {
        created++
        const inner = new RealMessageChannel()
        const innerPort1 = inner.port1 as unknown as { onmessage: (() => void) | null; unref?: () => void; close(): void }
        innerPort1.unref?.()
        this.port1 = {
          get onmessage() { return innerPort1.onmessage },
          set onmessage(fn) { innerPort1.onmessage = fn },
          ref() { refs++ },
          unref() { unrefs++ },
          close() { closed1++; innerPort1.close() },
        }
        this.port2 = {
          postMessage(value: unknown) { inner.port2.postMessage(value) },
          close() { closed2++; inner.port2.close() },
        }
      }
    }
    vi.stubGlobal('MessageChannel', FakeChannel)
    try {
      const testClock = new TestClock()
      // Closing before any flush allocates no channel.
      testClock.close()
      expect(created).toBe(0)

      const active = new TestClock()
      await active.advance(0)
      await active.advance(0)
      expect(created).toBe(1)
      expect(refs).toBe(2)
      expect(unrefs).toBe(2)
      active.close()
      expect(closed1).toBe(1)
      expect(closed2).toBe(1)
      // Second close is a no-op.
      active.close()
      expect(closed1).toBe(1)
      expect(closed2).toBe(1)

      // Closing from inside an advance() callback defers channel closure until the post-close flush completes
      // (so no second channel is allocated) and closes both ports in finally.
      const midClose = new TestClock()
      midClose.clock.after(5, () => { midClose.close() })
      await midClose.advance(5)
      expect(created).toBe(2)
      expect(closed1).toBe(2)
      expect(closed2).toBe(2)

      // Browser-like MessagePort without ref/unref works without throwing.
      const BrowserLikeChannel = class {
        port1: { onmessage: (() => void) | null; close(): void }
        port2: { postMessage(value: unknown): void; close(): void }
        constructor() {
          const inner = new RealMessageChannel()
          const innerPort1 = inner.port1 as unknown as { onmessage: (() => void) | null; unref?: () => void; close(): void }
          innerPort1.unref?.()
          this.port1 = {
            get onmessage() { return innerPort1.onmessage },
            set onmessage(fn) { innerPort1.onmessage = fn },
            close() { innerPort1.close() },
          }
          this.port2 = {
            postMessage(value: unknown) { inner.port2.postMessage(value) },
            close() { inner.port2.close() },
          }
        }
      }
      vi.stubGlobal('MessageChannel', BrowserLikeChannel)
      const browserClock = new TestClock()
      await browserClock.advance(0)
      browserClock.close()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reaches deadlines as the wall time gets to them, in order with waits, each at its exact time', async () => {
    const testClock = new TestClock({ wall: 1_000 })
    const { clock } = testClock
    const log: string[] = []
    const note = (name: string) => () => { log.push(`${name}@${clock.now()}/${testClock.elapsed()}`) }

    clock.until(1_025, note('d'))
    clock.after(10, note('w'))
    clock.after(40, note('w2'))
    clock.until(1_035.5, note('d2'))
    expect(testClock.waiting()).toBe(4)

    await testClock.advance(30)
    expect(log).toEqual(['w@1010/10', 'd@1025/25'])
    expect(testClock.elapsed()).toBe(30)
    expect(clock.now()).toBe(1_030)
    // One at a time, a deadline first and then a wait.
    expect(await testClock.next()).toBe(true)
    expect(log).toEqual(['w@1010/10', 'd@1025/25', 'd2@1035.5/35.5'])
    expect(await testClock.next()).toBe(true)
    expect(log).toEqual(['w@1010/10', 'd@1025/25', 'd2@1035.5/35.5', 'w2@1040/40'])
    expect(await testClock.next()).toBe(false)

    // Deadlines alone, with no wait behind them, drained and stepped to.
    clock.until(1_100, note('d3'))
    clock.until(1_200, note('d4'))
    await testClock.drain()
    expect(log.slice(4)).toEqual(['d3@1100/100', 'd4@1200/200'])
    clock.until(1_300, note('d5'))
    await testClock.advance(99)
    expect(log).toHaveLength(6)
    await testClock.advance(1)
    expect(log.slice(6)).toEqual(['d5@1300/300'])
    expect(testClock.waiting()).toBe(0)
    testClock.close()
  })

  it('runs a wait and a deadline that fall on the same step in the order they were asked, at the exact time of each', async () => {
    // At both small and realistic epoch walls, integer and dyadic waits/deadlines align at the exact same offset and
    // run in registration order.
    for (const [wall, delay, expectedWall] of [[1_700_000_000_000, 25, 1_700_000_000_025], [1_000, 0.25, 1_000.25]] as const) {
      for (const order of [['d', 'w'], ['w', 'd']] as const) {
        const testClock = new TestClock({ wall })
        const { clock } = testClock
        const log: string[] = []
        const ask = {
          d: () => { clock.until(expectedWall, () => { log.push(`d@${clock.now()}/${testClock.elapsed()}`) }) },
          w: () => { clock.after(delay, () => { log.push(`w@${clock.now()}/${testClock.elapsed()}`) }) },
        }
        for (const name of order) ask[name]()
        await testClock.drain()
        expect(log).toEqual(order.map((name) => `${name}@${expectedWall}/${delay}`))
        testClock.close()
      }
    }

    // For `mono = 1, after(0.1)` (`due = 1.1`), exact floor-to-float64 monotonic time reaches `1.1` at exact `1.1`,
    // never half an ULP early; `wall` advances by the exact same `exact(1.1) - exact(1)` span to `0.1 + (1.1 - 1)`.
    const sub = new TestClock({ wall: 0.1 })
    await sub.advance(1)
    sub.setWall(0.1)
    let waitWall: number | undefined
    let waitMono: number | undefined
    sub.clock.after(0.1, () => { waitWall = sub.clock.now(); waitMono = sub.elapsed() })
    expect(await sub.next()).toBe(true)
    expect(waitMono).toBe(1.1)
    expect(waitWall).toBe(0.1 + (1.1 - 1))
    sub.close()

    // The deadline alone gets its exact time too.
    const alone = new TestClock({ wall: 0.1 })
    await alone.advance(1)
    alone.setWall(0.1)
    let at: number | undefined
    alone.clock.until(0.2, () => { at = alone.clock.now() })
    expect(await alone.next()).toBe(true)
    expect(at).toBe(0.2)
    expect(alone.elapsed()).toBe(1.0999999999999999)
    alone.close()
  })

  it('reaches a deadline at the first moment the wall time reads its time, where the step worked out for it falls short', async () => {
    // A step whose length does not add back up to the deadline: 790.2 + (3128.9 - 790.2) is short of 3128.9.
    const wall = 790.2
    const time = 3128.9
    const step = time - wall
    expect(wall + step).toBeLessThan(time)

    const testClock = new TestClock({ wall })
    const { clock } = testClock
    const log: string[] = []
    clock.until(time, () => { log.push(`d@${clock.now()}/${testClock.elapsed()}`) })
    clock.after(step, () => { log.push(`w@${clock.now()}/${testClock.elapsed()}`) })
    await testClock.drain()
    // The wait is due first at exact `step` (wall still short of `time`); the deadline then fires at exact
    // `exact(time) - exact(wall)`, strictly between `step` and the next float64, so `elapsed()` floors to `step`.
    expect(log).toEqual([`w@${wall + step}/${step}`, `d@${time}/${step}`])
    testClock.close()
  })

  it('reaches a deadline where virtual time has become too coarse to move by as little as it is off', async () => {
    const testClock = new TestClock({ wall: 1_000 })
    await testClock.advance(2 ** 53)
    testClock.setWall(1_000)
    let at: number | undefined
    testClock.clock.until(1_000.25, () => { at = testClock.clock.now() })
    // Advancing by nothing, or by less than the deadline is off, reaches no time that has not come.
    await testClock.advance(0)
    await testClock.advance(0.125)
    expect(at).toBeUndefined()
    expect(testClock.clock.now()).toBe(1_000.125)
    expect(testClock.elapsed()).toBe(2 ** 53)
    // Stepping to the deadline reaches its exact time without jumping elapsed() past a coarse ULP.
    expect(await testClock.next()).toBe(true)
    expect(at).toBe(1_000.25)
    expect(testClock.elapsed()).toBe(2 ** 53)
    testClock.close()

    // Asked to advance by as much as the deadline is off, it reaches it, though virtual time cannot move by so little.
    const asked = new TestClock({ wall: 1_000 })
    await asked.advance(2 ** 53)
    asked.setWall(1_000)
    let reached: number | undefined
    asked.clock.until(1_000.25, () => { reached = asked.clock.now() })
    await asked.advance(0.25)
    expect(reached).toBe(1_000.25)
    expect(asked.elapsed()).toBe(2 ** 53)
    asked.close()

    // At coarse monotonic origins, a no-op deadline never erases wall time from advance(), waits and deadlines stay
    // in exact chronological order, and repeated next() steps keep elapsed() aligned with wall time.
    const noLoss = new TestClock({ wall: 1_000 })
    await noLoss.advance(2 ** 60)
    noLoss.setWall(1_000)
    noLoss.clock.until(1_001, () => {})
    await noLoss.advance(256)
    expect(noLoss.clock.now()).toBe(1_256)
    expect(noLoss.elapsed()).toBe(2 ** 60 + 256)
    noLoss.close()

    const ordered = new TestClock({ wall: 1_000 })
    await ordered.advance(2 ** 53)
    ordered.setWall(1_000)
    const log: string[] = []
    ordered.clock.after(2, () => { log.push(`w@${ordered.clock.now()}`) })
    ordered.clock.until(1_001, () => { log.push(`d@${ordered.clock.now()}`) })
    await ordered.advance(2)
    // Exact floor-to-float64 monotonic time reaches `2**53 + 2` at exact `+2 ms` (never 1 ms early), so `d` runs at 1001 and `w` at 1002.
    expect(log).toEqual(['d@1001', 'w@1002'])
    expect(ordered.clock.now()).toBe(1_002)
    expect(ordered.elapsed()).toBe(2 ** 53 + 2)
    ordered.close()

    const aligned = new TestClock({ wall: 1_000 })
    await aligned.advance(2 ** 53)
    aligned.setWall(1_000)
    for (let i = 0; i < 10; i++) {
      aligned.clock.until(aligned.clock.now() + 0.25, () => {})
      expect(await aligned.next()).toBe(true)
    }
    expect(aligned.clock.now()).toBe(1_002.5)
    // Exact dyadic progression preserves cumulative elapsed time across repeated `next()` steps, matching `advance(2.5)`.
    expect(aligned.elapsed()).toBe(2 ** 53 + 2)
    aligned.close()

    // Sub-ULP waits scheduled after suspend/resume + setWall settle in O(1) without spinning on a tiny offset.
    for (const [span, delay] of [[1_000, 1e-14], [2 ** 53, 0.25]] as const) {
      const subUlp = new TestClock({ wall: 1_000 })
      subUlp.suspend()
      await subUlp.advance(span)
      subUlp.resume()
      subUlp.setWall(1_000)
      let ran = false
      subUlp.clock.after(delay, () => {
        ran = true
        expect(subUlp.clock.monotonic()).toBeGreaterThanOrEqual(delay)
      })
      expect(await subUlp.next()).toBe(true)
      expect(ran).toBe(true)
      subUlp.close()
    }

    // Wait whose offset `wakeMono - monoBase` rounds a ULP short of `wakeMono` still lands at or past its exact due.
    const shortOffset = new TestClock({ wall: 0 })
    let wokeAt: number | undefined
    shortOffset.clock.after(3128.9, () => { wokeAt = shortOffset.clock.monotonic() })
    await shortOffset.advance(790.2)
    shortOffset.setWall(0)
    expect(790.2 + (3128.9 - 790.2)).toBeLessThan(3128.9)
    expect(await shortOffset.next()).toBe(true)
    expect(wokeAt).toBeGreaterThanOrEqual(3128.9)
    shortOffset.close()
  })

  it('leaves no deadline waiting that the floor-to-float64 wall time has reached once advance resolves', async () => {
    // Exact integer and dyadic sums are reached at their exact elapsed offset, even at epoch scale.
    for (const [wall, ms] of [[1_700_000_000_000, 0.5], [1_700_000_000_000, 25], [1_000, 25], [0.1, 0.1], [-1_000, 25]] as const) {
      const testClock = new TestClock({ wall })
      const time = testClock.clock.now() + ms
      let at: number | undefined
      let elapsedAt: number | undefined
      testClock.clock.until(time, () => { at = testClock.clock.now(); elapsedAt = testClock.elapsed() })
      await testClock.advance(ms)
      expect(at).toBe(time)
      expect(elapsedAt).toBe(ms)
      expect(testClock.waiting()).toBe(0)
      expect(testClock.elapsed()).toBe(ms)
      testClock.close()
    }

    // Where `wall + ms` rounds UP in float64 (`1.7e12 + 0.1 = 1.7e12 + 0.10009765625`), floor-to-float64 wall time
    // never jumps ahead of true elapsed time: `advance(0.1)` leaves it pending, and `next()` reaches it at exact `0.10009765625`.
    const epoch = 1_700_000_000_000
    const roundedUp = new TestClock({ wall: epoch })
    const roundedTarget = roundedUp.clock.now() + 0.1
    let firedAt: number | undefined
    roundedUp.clock.until(roundedTarget, () => { firedAt = roundedUp.elapsed() })
    await roundedUp.advance(0.1)
    expect(firedAt).toBeUndefined()
    expect(roundedUp.waiting()).toBe(1)
    expect(await roundedUp.next()).toBe(true)
    expect(firedAt).toBe(roundedTarget - epoch)
    expect(roundedUp.clock.now()).toBe(roundedTarget)
    roundedUp.close()

    // Floor-to-float64 wall time never reports `wall + 0.5` early at `0.4999`; `next()` and `advance(0.5)` both hit `0.5`.
    const early = new TestClock({ wall: epoch })
    let reached: string | undefined
    early.clock.until(epoch + 0.5, () => { reached = `${early.clock.now() - epoch}/${early.elapsed()}` })
    await early.advance(0.4999)
    expect(reached).toBeUndefined()
    expect(early.clock.now()).toBeLessThan(epoch + 0.5)
    await early.advance(0.0001)
    expect(reached).toBe('0.5/0.5')
    early.close()
  })

  it('follows the actual virtual floor readings without snapping when targets lie beyond the advance endpoint', async () => {
    const wall = 1_000.3
    const testClock = new TestClock({ wall })
    await testClock.advance(0.1)
    const target = 1_000.6
    expect(wall + (0.1 + 0.2)).toBeLessThan(target)
    const log: string[] = []
    testClock.clock.after(0.2, () => { log.push(`w@${testClock.clock.now()}/${testClock.elapsed()}`) })
    testClock.clock.until(target, () => { log.push(`d@${testClock.clock.now()}/${testClock.elapsed()}`) })
    await testClock.advance(0.2)
    // Active `advance(0.2)` reaches the duration target `0.1 + 0.2`, so `w` ran while `d` at `1_000.6` stays pending.
    expect(log).toEqual([`w@1000.5999999999999/${0.1 + 0.2}`])
    expect(testClock.elapsed()).toBe(0.1 + 0.2)
    expect(testClock.clock.now()).toBeLessThan(target)
    expect(testClock.waiting()).toBe(1)
    expect(await testClock.next()).toBe(true)
    expect(log[1]).toBe(`d@${target}/${target - wall}`)
    expect(testClock.waiting()).toBe(0)
    testClock.close()

    // Mid-advance setWall preserves the remaining duration cleanly, including fractional endpoints (`2.1`).
    const mid = new TestClock({ wall: 1_000 })
    const midLog: string[] = []
    mid.clock.after(10, () => {
      midLog.push(`set@${mid.elapsed()}`)
      mid.setWall(5_000)
      mid.clock.until(5_090, () => { midLog.push(`d@${mid.clock.now()}/${mid.elapsed()}`) })
      mid.clock.until(5_091, () => { midLog.push('late') })
    })
    await mid.advance(100)
    expect(midLog).toEqual(['set@10', 'd@5090/100'])
    expect(mid.elapsed()).toBe(100)
    expect(mid.clock.now()).toBe(5_090)
    expect(mid.waiting()).toBe(1)
    mid.close()

    const stableEnd = new TestClock({ wall: 1_000 })
    let endWaitRan = false
    stableEnd.clock.after(0.3, () => { stableEnd.setWall(5_000) })
    stableEnd.clock.after(2.1, () => { endWaitRan = true })
    await stableEnd.advance(2.1)
    expect(endWaitRan).toBe(true)
    expect(stableEnd.elapsed()).toBe(2.1)
    expect(stableEnd.waiting()).toBe(0)
    stableEnd.close()
  })

  it('enforces wall-operation isolation, no-op non-reversal, next/advance agreement, and finite-state preservation', async () => {
    // 1. Wall-operation isolation: a no-op `setWall(clock.now())` never alters monotonic progression, and active
    // `advance(0.1); advance(0.2); advance(0.3)` reaches `0.1 + 0.2 + 0.3` and completes `after(0.3)` at `0.1 + 0.2`.
    for (const resetWall of [false, true]) {
      const t = new TestClock()
      let ran = false
      let ranStep = false
      t.clock.after(0.1 + 0.2 + 0.3, () => { ran = true })
      await t.advance(0.1)
      if (resetWall) t.setWall(t.clock.now())
      await t.advance(0.2)
      t.clock.after(0.3, () => { ranStep = true })
      await t.advance(0.3)
      expect(ran).toBe(true)
      expect(ranStep).toBe(true)
      expect(t.elapsed()).toBe(0.1 + 0.2 + 0.3)
      expect(t.waiting()).toBe(0)
      t.close()
    }

    // 2. Coarse-origin consistency: `setWall(1000)` at `2**53` behaves identically outside and inside `advance()`.
    const runCoarse = async (inside: boolean) => {
      const t = new TestClock()
      await t.advance(2 ** 53)
      if (!inside) t.setWall(1_000)
      else t.clock.after(0, () => { t.setWall(1_000) })
      const walls: number[] = []
      for (let i = 0; i < 4; i++) {
        await t.advance(0.25)
        walls.push(t.clock.now())
      }
      const res = { walls, elapsed: t.elapsed() }
      t.close()
      return res
    }
    expect(await runCoarse(true)).toEqual(await runCoarse(false))
    expect((await runCoarse(false)).walls).toEqual([1_000.25, 1_000.5, 1_000.75, 1_001])

    // 3. No-op insertion non-reversal & `next()`/`advance()` agreement on epoch wall plateaus.
    const epoch = 1_700_000_000_000
    const runPlateau = async (addNoop: boolean) => {
      const t = new TestClock({ wall: epoch })
      const events: Array<[string, number]> = []
      t.clock.after(0.49995, () => { events.push(['wait', t.elapsed()]) })
      t.clock.until(epoch + 0.5, () => { events.push(['deadline', t.elapsed()]) })
      if (addNoop) t.clock.after(0.4999, () => {})
      await t.advance(1)
      t.close()
      return events
    }
    expect(await runPlateau(false)).toEqual([['wait', 0.49995], ['deadline', 0.5]])
    expect(await runPlateau(true)).toEqual([['wait', 0.49995], ['deadline', 0.5]])

    const tNext = new TestClock({ wall: epoch })
    let nextAt: number | undefined
    tNext.clock.until(epoch + 0.5, () => { nextAt = tNext.elapsed() })
    expect(await tNext.next()).toBe(true)
    tNext.close()

    const tAdv = new TestClock({ wall: epoch })
    let advAt: number | undefined
    tAdv.clock.until(epoch + 0.5, () => { advAt = tAdv.elapsed() })
    await tAdv.advance(1)
    tAdv.close()
    expect(nextAt).toBe(0.5)
    expect(advAt).toBe(nextAt)

    // 4. Negative-wall directed floor boundaries (including subnormal carry into exponent, middle-bit remainder, and `-1 + 1 === 0`).
    const neg = new TestClock({ wall: -1 })
    let zeroRan = false
    neg.clock.until(0, () => { zeroRan = true })
    await neg.advance(Number.MIN_VALUE)
    expect(neg.clock.now()).toBe(-1)
    expect(neg.elapsed()).toBe(Number.MIN_VALUE)
    await neg.advance(2 ** -1023)
    expect(neg.elapsed()).toBe(2 ** -1023 + Number.MIN_VALUE)
    neg.setWall(-1)
    await neg.advance(2 ** -52 - 2 ** -60)
    expect(neg.clock.now()).toBe(-0.9999999999999999)
    neg.setWall(-1)
    await neg.advance(1 - 2 ** -53)
    expect(zeroRan).toBe(false)
    expect(neg.clock.now()).toBeLessThan(0)
    await neg.advance(2 ** -53)
    expect(zeroRan).toBe(true)
    expect(neg.clock.now()).toBe(0)
    neg.close()

    // 5. Finite-state preservation: overflow check validates both `elapsed() + ms` and exact accumulated `nowT`, and
    // unreachable waits or deadlines past `Number.MAX_VALUE` stay pending in `advance()` and reject in `next()`.
    const a = 1.7976931348623155e308
    const b = 9.9792015476736e291
    const c = 1.99584030953472e292
    const maxClock = new TestClock()
    await maxClock.advance(a)
    maxClock.setWall(0)
    await maxClock.advance(b)
    await maxClock.advance(c)
    expect(Number.isFinite(maxClock.elapsed())).toBe(true)
    expect(maxClock.elapsed()).toBe(Number.MAX_VALUE)
    await expect(maxClock.advance(1e292)).rejects.toThrow(/overflow virtual monotonic time/)
    // Exact-quantum boundaries (`q = Number.MIN_VALUE = 2^-1074`): `MAX`, `MAX + q`, and increments of `2**969`
    // (`0.25 * ULP(MAX)`, where `MAX + 2**969 === MAX`) stay finite at `Number.MAX_VALUE` while exact `nowT < 2^1024`,
    // and reject with `RangeError` as soon as exact `nowT` crosses `2^1024`.
    const exactOverflow = new TestClock()
    await exactOverflow.advance(Number.MAX_VALUE)
    await exactOverflow.advance(Number.MIN_VALUE)
    expect(exactOverflow.elapsed()).toBe(Number.MAX_VALUE)
    await exactOverflow.advance(2 ** 969)
    await exactOverflow.advance(2 ** 969)
    await exactOverflow.advance(2 ** 969)
    expect(exactOverflow.elapsed()).toBe(Number.MAX_VALUE)
    await expect(exactOverflow.advance(2 ** 969)).rejects.toThrow(/overflow virtual monotonic time/)
    expect(exactOverflow.elapsed()).toBe(Number.MAX_VALUE)
    exactOverflow.close()
    maxClock.close()

    // Finite positive wall sums past `Number.MAX_VALUE` saturate cleanly at `Number.MAX_VALUE` (never `NaN` or `+Infinity`).
    const wallInf = new TestClock({ wall: Number.MAX_VALUE })
    await wallInf.advance(Number.MAX_VALUE)
    expect(wallInf.clock.now()).toBe(Number.MAX_VALUE)
    wallInf.close()

    const exp2048 = new TestClock({ wall: -Number.MAX_VALUE })
    await exp2048.advance(Number.MAX_VALUE)
    exp2048.setWall(-Number.MAX_VALUE)
    exp2048.clock.until(Number.MAX_VALUE, () => {})
    await expect(exp2048.next()).rejects.toThrow(RangeError)
    exp2048.close()

    // An immediately-due sub-ULP wait at a fractional `nowT` (`2**53 + 0.25`) never moves `nowT` backward.
    const noBack = new TestClock()
    let subWaitWall: number | undefined
    noBack.clock.after(2 ** 53, () => {
      noBack.setWall(1_000)
      noBack.clock.until(1_000.25, () => {
        noBack.clock.after(0.25, () => { subWaitWall = noBack.clock.now() })
      })
    })
    await noBack.drain()
    expect(subWaitWall).toBe(1_000.25)
    await noBack.advance(0.25)
    expect(noBack.clock.now()).toBe(1_000.5)
    noBack.close()

    const beyond = new TestClock({ wall: -1e308 })
    beyond.clock.until(1e308, () => {})
    await beyond.advance(10)
    expect(beyond.waiting()).toBe(1)
    await expect(beyond.next()).rejects.toThrow(RangeError)
    // Rejecting an unreachable deadline leaves elapsed unchanged instead of jumping to Number.MAX_VALUE first.
    expect(beyond.elapsed()).toBe(10)
    beyond.close()

    // A wait made unreachable past `Number.MAX_VALUE` by a large suspend span stays pending in `advance()` and rejects in `next()`.
    const beyondWait = new TestClock()
    beyondWait.clock.after(1e308, () => {})
    beyondWait.suspend()
    await beyondWait.advance(1e308)
    beyondWait.resume()
    await beyondWait.advance(10)
    const afterAdvance = beyondWait.elapsed()
    expect(beyondWait.waiting()).toBe(1)
    await expect(beyondWait.next()).rejects.toThrow(RangeError)
    expect(beyondWait.elapsed()).toBe(afterAdvance)
    beyondWait.close()

    // Exact dyadic timeline agrees identically across `advance()`, `drain()`, and repeated `next()`, including after
    // nonzero mid-step `setWall()` resets at both decimal and coarse (`2**53`) scales.
    for (const mode of ['advance', 'drain', 'next'] as const) {
      const coarseReset = new TestClock({ wall: 0 })
      let rec: [number, number] | undefined
      coarseReset.clock.after(2 ** 53, () => {
        coarseReset.setWall(1_000)
        coarseReset.clock.until(1_000.25, () => { rec = [coarseReset.elapsed(), coarseReset.clock.now()] })
      })
      if (mode === 'advance') await coarseReset.advance(2 ** 53 + 2)
      else if (mode === 'drain') await coarseReset.drain()
      else while (await coarseReset.next()) { /* step all */ }
      expect(rec).toEqual([2 ** 53, 1_000.25])
      coarseReset.close()
    }
  })

  it('enforces relational no-op independence and driver-mode equivalence across advance(), drain(), and next()', async () => {
    // 1. Minimized regression: adding a no-op deadline never reverses or cancels existing work in any driver mode.
    for (const mode of ['advance', 'drain', 'next', 'next+advance'] as const) {
      const runNoop = async (extra: boolean) => {
        const t = new TestClock()
        await t.advance(0.2)
        t.setWall(0)
        const events: Array<[string, number, number]> = []
        const cancelWait = t.clock.after(0.2, () => { events.push(['wait', t.elapsed(), t.clock.now()]) })
        t.clock.until(0.2, () => { events.push(['deadline', t.elapsed(), t.clock.now()]); cancelWait() })
        if (extra) t.clock.until(0.15, () => {})
        if (mode === 'advance') await t.advance(1)
        else if (mode === 'drain') await t.drain()
        else if (mode === 'next') while (await t.next()) { /* step all */ }
        else { await t.next(); await t.advance(1) }
        t.close()
        return events
      }
      expect(await runNoop(true)).toEqual(await runNoop(false))
      expect(await runNoop(false)).toEqual([['wait', 0.4, 0.2], ['deadline', 0.4, 0.2]])
    }

    // 2. Minimized regression: nonzero mid-step `setWall()` agrees across `advance()`, `drain()`, and repeated `next()`.
    const runMidReset = async (mode: 'advance' | 'drain' | 'next') => {
      const t = new TestClock()
      const events: Array<[string, number, number]> = []
      t.clock.after(0.1, () => {
        t.setWall(0)
        const cancelWait = t.clock.after(0.3, () => { events.push(['wait', t.elapsed(), t.clock.now()]) })
        t.clock.until(0.3, () => { events.push(['deadline', t.elapsed(), t.clock.now()]); cancelWait() })
      })
      if (mode === 'advance') await t.advance(2)
      else if (mode === 'drain') await t.drain()
      else while (await t.next()) { /* step all */ }
      t.close()
      return events
    }
    const midAdvance = await runMidReset('advance')
    expect(await runMidReset('drain')).toEqual(midAdvance)
    expect(await runMidReset('next')).toEqual(midAdvance)

    // 3. Pure integer tie after `advance(30)` + `setWall(1000)`: `until(1010)` and `after(10)` tie at exact `40 / 1010`.
    for (const mode of ['advance', 'drain', 'next'] as const) {
      const t = new TestClock()
      await t.advance(30)
      t.setWall(1_000)
      const events: Array<[string, number, number]> = []
      t.clock.until(1_010, () => { events.push(['deadline', t.elapsed(), t.clock.now()]) })
      t.clock.after(10, () => { events.push(['wait', t.elapsed(), t.clock.now()]) })
      if (mode === 'advance') await t.advance(10)
      else if (mode === 'drain') await t.drain()
      else while (await t.next()) { /* step all */ }
      expect(events).toEqual([['deadline', 40, 1_010], ['wait', 40, 1_010]])
      t.close()
    }

    // 4. Witness 1: empty work at coarse origin `2**53` never reverses or changes cancellation under `drain()` or repeated `next()`.
    for (const mode of ['drain', 'next'] as const) {
      for (const cancel of [false, true]) {
        const runCoarseNoop = async (extraWork: boolean) => {
          const t = new TestClock({ wall: 1_000 })
          await t.advance(2 ** 53)
          t.setWall(1_000)
          const events: string[] = []
          const cancelDuration = t.clock.after(2, () => { events.push('duration') })
          t.clock.until(1_001.5, () => {
            events.push('deadline')
            if (cancel) cancelDuration()
          })
          if (extraWork) {
            t.clock.until(1_000.5, () => {})
            t.clock.until(1_001, () => {})
          }
          if (mode === 'drain') await t.drain()
          else while (await t.next()) { /* step all */ }
          const out = { events, elapsed: t.elapsed(), now: t.clock.now() }
          t.close()
          return out
        }
        const without = await runCoarseNoop(false)
        expect(await runCoarseNoop(true)).toEqual(without)
        expect(without).toEqual(
          cancel
            ? { events: ['deadline'], elapsed: 2 ** 53, now: 1_001.5 }
            : { events: ['deadline', 'duration'], elapsed: 2 ** 53 + 2, now: 1_002 },
        )
      }
    }

    // 5. Active-target advancement contract (suspension accounting, coarse-origin additional progress independent of
    // queued work, suspended exact-delta progression), plus W2 and W3.
    // Suspension accounting: `activeBase = 0.1, resumeAnchor = 1, raw = 1`; `after(0.2)` has `due = 0.1 + 0.2`
    // (`0.30000000000000004`), which raw `1.2` misses (`0.1 + (1.2 - 1) = 0.29999999999999993`), yet active `advance(0.2)` reaches it.
    const suspTarget = new TestClock()
    await suspTarget.advance(0.1)
    suspTarget.suspend()
    await suspTarget.advance(0.9)
    suspTarget.resume()
    expect(suspTarget.elapsed()).toBe(1)
    expect(suspTarget.clock.monotonic()).toBe(0.1)
    let suspRan = false
    let suspSlept = false
    suspTarget.clock.after(0.2, () => { suspRan = true })
    const suspSleep = suspTarget.clock.sleep(0.2).then(() => { suspSlept = true })
    await suspTarget.advance(0.2)
    await suspSleep
    expect(suspRan).toBe(true)
    expect(suspSlept).toBe(true)
    expect(suspTarget.clock.monotonic()).toBeGreaterThanOrEqual(0.1 + 0.2)
    expect(suspTarget.waiting()).toBe(0)
    suspTarget.close()

    // While suspended, `advance(ms)` advances `nowT` by exact `floatToExact(ms)` without active-target rounding up.
    const suspExact = new TestClock()
    await suspExact.advance(1)
    suspExact.suspend()
    await suspExact.advance(0.1)
    expect(suspExact.elapsed()).toBe(1.0999999999999999)
    suspExact.close()

    // At coarse origin `2**53`, active `advance(1.1)` targets `2**53 + 1.1 = 2**53 + 2` independently of queued work,
    // so `after(1.1)` completes and the endpoint is identical with or without scheduled callbacks.
    for (const withWait of [false, true]) {
      const coarseAdv = new TestClock({ wall: 0 })
      await coarseAdv.advance(2 ** 53)
      coarseAdv.setWall(1_000)
      let ranCoarse = false
      if (withWait) coarseAdv.clock.after(1.1, () => { ranCoarse = true })
      await coarseAdv.advance(1.1)
      expect(ranCoarse).toBe(withWait)
      expect(coarseAdv.elapsed()).toBe(2 ** 53 + 2)
      expect(coarseAdv.clock.now()).toBe(1_002)
      coarseAdv.close()
    }

    // W2: TwoSum intermediate-overflow witness (`-3 * 2**970 + Number.MAX_VALUE`) rounds downward accurately.
    const w2Base = -3 * 2 ** 970
    const w2Clock = new TestClock({ wall: w2Base })
    let w2Fired = false
    w2Clock.clock.until(w2Base + Number.MAX_VALUE, () => { w2Fired = true })
    await w2Clock.advance(Number.MAX_VALUE)
    expect(w2Fired).toBe(false)
    expect(w2Clock.clock.now()).toBe(1.7976931348623153e308)
    w2Clock.close()

    // W3: `wall = 3 * 2**969` reaching `Number.MAX_VALUE` lands on finite `elapsed` and dispatches the deadline,
    // and is minimal: stopping strictly before exact `MAX - 3 * 2**969` keeps `now() < MAX` and the deadline pending.
    const w3Clock = new TestClock({ wall: 3 * 2 ** 969 })
    let w3Ran = false
    w3Clock.clock.until(Number.MAX_VALUE, () => { w3Ran = true })
    expect(await w3Clock.next()).toBe(true)
    expect(w3Ran).toBe(true)
    expect(w3Clock.elapsed()).toBe(1.7976931348623155e308)
    expect(w3Clock.clock.now()).toBe(Number.MAX_VALUE)
    expect(w3Clock.waiting()).toBe(0)
    w3Clock.close()

    const w3Min = new TestClock({ wall: 3 * 2 ** 969 })
    let w3MinRan = false
    w3Min.clock.until(Number.MAX_VALUE, () => { w3MinRan = true })
    await w3Min.advance(1.7976931348623155e308)
    await w3Min.advance(2 ** 969 - 2 ** 918)
    expect(w3MinRan).toBe(false)
    expect(w3Min.clock.now()).toBeLessThan(Number.MAX_VALUE)
    expect(w3Min.waiting()).toBe(1)
    await w3Min.advance(2 ** 918)
    expect(w3MinRan).toBe(true)
    expect(w3Min.clock.now()).toBe(Number.MAX_VALUE)
    expect(w3Min.waiting()).toBe(0)
    w3Min.close()

    // Exact binary64 accumulation (exercised via suspended exact-delta steps) preserves the `25 / 2^51` residual of
    // `2,000 × f64(0.1)` even when both histories display `200`, distinguishable by a subsequent `advance(3 * 2**-47)`.
    const histSteps = new TestClock()
    histSteps.suspend()
    for (let i = 0; i < 2_000; i++) await histSteps.advance(0.1)
    const histDirect = new TestClock()
    histDirect.suspend()
    await histDirect.advance(200)
    expect(histSteps.elapsed()).toBe(200)
    expect(histDirect.elapsed()).toBe(200)
    await histSteps.advance(3 * 2 ** -47)
    await histDirect.advance(3 * 2 ** -47)
    expect(histSteps.elapsed()).toBe(200.00000000000003)
    expect(histDirect.elapsed()).toBe(200)
    histSteps.close()
    histDirect.close()

    // 6. Randomized relational check: across decimal and epoch walls, mid-step `setWall()`, cancellations, and extra
    // no-op waits/deadlines, `advance(horizon)`, `drain()`, and repeated `next()` produce identical traces and readings.
    for (let seed = 1; seed <= 20; seed++) {
      const runScenario = async (mode: 'advance' | 'drain' | 'next', withNoops: boolean) => {
        const rand = prng(seed * 97 + 13)
        const baseWall = seed % 2 === 0 ? 1_700_000_000_000 : 0
        const t = new TestClock({ wall: baseWall })
        const initAdv = [0, 0.1, 0.2, 1][Math.floor(rand() * 4)]!
        if (initAdv > 0) await t.advance(initAdv)
        const resetInit = baseWall + (rand() < 0.5 ? 0 : 0.3)
        t.setWall(resetInit)
        const trace: Array<[string, number, number]> = []
        const cancels: Array<() => void> = []
        for (let i = 0; i < 6; i++) {
          const offset = (Math.floor(rand() * 20) + 1) * 0.05
          if (i % 2 === 0) {
            const c = t.clock.after(offset, () => {
              trace.push([`w${i}`, t.elapsed(), t.clock.now()])
              if (i === 0) {
                t.setWall(resetInit + 10)
                t.clock.until(resetInit + 10.25, () => { trace.push(['mid-d', t.elapsed(), t.clock.now()]) })
                t.clock.after(0.25, () => { trace.push(['mid-w', t.elapsed(), t.clock.now()]) })
              }
            })
            cancels.push(c)
          } else {
            const targetIdx = cancels.length - 1
            t.clock.until(resetInit + offset, () => {
              trace.push([`d${i}`, t.elapsed(), t.clock.now()])
              if (targetIdx >= 0 && i === 3) cancels[targetIdx]!()
            })
          }
        }
        if (withNoops) {
          for (let j = 1; j <= 5; j++) {
            t.clock.after(j * 0.07, () => {})
            t.clock.until(resetInit + j * 0.09, () => {})
          }
        }
        if (mode === 'advance') await t.advance(5)
        else if (mode === 'drain') await t.drain()
        else while (await t.next()) { /* step all */ }
        t.close()
        return trace
      }
      const baseline = await runScenario('advance', false)
      expect(await runScenario('advance', true)).toEqual(baseline)
      expect(await runScenario('drain', false)).toEqual(baseline)
      expect(await runScenario('drain', true)).toEqual(baseline)
      expect(await runScenario('next', false)).toEqual(baseline)
      expect(await runScenario('next', true)).toEqual(baseline)
    }
  })

  it('keeps wall progression and unrelated callback ordering invariant under repeated small-step no-op deadlines', async () => {
    // At a realistic epoch, `(wall + 0.1) - wall` rounds up by ~0.0000977 ms; 2,000 steps would drift wall time by
    // ~0.195 ms under implicit wall snapping and flip which callback wins between `200.05` and `wall + 200.15`.
    const wall = 1_700_000_000_000
    expect(wall + 0.1 - wall).toBeGreaterThan(0.1)
    const run = async (addNoopDeadlines: boolean) => {
      const t = new TestClock({ wall })
      const log: string[] = []
      const cancelWait = t.clock.after(200.05, () => { log.push('wait') })
      t.clock.until(wall + 200.15, () => { cancelWait(); log.push('wall') })
      for (let i = 0; i < 2_000; i++) {
        if (addNoopDeadlines) t.clock.until(t.clock.now() + 0.1, () => {})
        await t.advance(0.1)
      }
      const midElapsed = t.elapsed()
      const midWall = t.clock.now()
      await t.advance(0.2)
      const result = { log, midElapsed, midWall, endElapsed: t.elapsed(), endWall: t.clock.now() }
      t.close()
      return result
    }

    const baseline = await run(false)
    const withNoops = await run(true)
    expect(baseline.log).toEqual(['wait', 'wall'])
    expect(withNoops).toEqual(baseline)
  })

  it('dispatches duration waits reached at the advance boundary after setWall or a no-op deadline', async () => {
    // Active `advance(0.1)` from `1` reaches `1 + 0.1 = 1.1`, completing both `after(0.1)` and `sleep(0.1)` after `setWall`.
    const afterSetWall = new TestClock()
    await afterSetWall.advance(1)
    afterSetWall.setWall(1_000)
    let ran = false
    afterSetWall.clock.after(0.1, () => { ran = true })
    let slept = false
    const sleeping = afterSetWall.clock.sleep(0.1).then(() => { slept = true })
    await afterSetWall.advance(0.1)
    await sleeping
    expect(ran).toBe(true)
    expect(slept).toBe(true)
    expect(afterSetWall.elapsed()).toBe(1.1)
    expect(afterSetWall.clock.monotonic()).toBe(1.1)
    expect(afterSetWall.waiting()).toBe(0)
    afterSetWall.close()

    // Adding a no-op deadline mid-way never alters whether an existing wait completes or what `elapsed()` reads.
    const runWith = async (insertDeadline: boolean) => {
      const t = new TestClock({ wall: 1_700_000_000_000 })
      await t.advance(0.1)
      let done = false
      t.clock.after(0.2, () => { done = true })
      if (insertDeadline) t.clock.until(t.clock.now() + 0.1, () => {})
      await t.advance(0.1)
      await t.advance(0.1)
      const result = { done, elapsed: t.elapsed(), waiting: t.waiting() }
      t.close()
      return result
    }
    const without = await runWith(false)
    const withDeadline = await runWith(true)
    expect(without).toEqual({ done: true, elapsed: 0.1 + 0.1 + 0.1, waiting: 0 })
    expect(withDeadline).toEqual(without)

    // Mid-advance waits fire at their exact elapsed timestamps after non-zero `activeBase` (suspend/resume) and
    // non-zero `monoBase` (`setWall`), not shifted by base/anchor sign errors.
    const afterSuspend = new TestClock({ wall: 1_000 })
    await afterSuspend.advance(10)
    afterSuspend.suspend()
    await afterSuspend.advance(20)
    afterSuspend.resume()
    let suspendFireAt: number | undefined
    afterSuspend.clock.after(5, () => { suspendFireAt = afterSuspend.elapsed() })
    await afterSuspend.advance(100)
    expect(suspendFireAt).toBe(35)
    afterSuspend.close()

    const afterWall = new TestClock({ wall: 1_000 })
    await afterWall.advance(10)
    afterWall.setWall(5_000)
    let wallFireAt: number | undefined
    afterWall.clock.after(5, () => { wallFireAt = afterWall.elapsed() })
    await afterWall.advance(100)
    expect(wallFireAt).toBe(15)
    afterWall.close()
  })

  it('keeps the wall time to what has passed, however small the steps', async () => {
    // Steps too small to move a wall time this large by adding each to it: they add up all the same.
    const wall = 1_700_000_000_000
    expect(wall + 0.0001).toBe(wall)
    const testClock = new TestClock({ wall })
    let ranAt: number | undefined
    testClock.clock.until(wall + 0.25, () => { ranAt = testClock.elapsed() })
    for (let step = 0; step < 3_000; step++) await testClock.advance(0.0001)
    expect(ranAt).toBeGreaterThan(0.2498)
    expect(ranAt).toBeLessThan(0.2502)
    expect(testClock.elapsed()).toBeCloseTo(0.3, 9)
    expect(testClock.clock.now() - wall).toBeCloseTo(0.3, 3)
    testClock.close()
  })

  it('moves a deadline with setWall: set past it, it runs with no time passing; set back, it is as much further off', async () => {
    const testClock = new TestClock({ wall: 1_000 })
    const { clock } = testClock
    const log: string[] = []
    const note = (name: string) => () => { log.push(`${name}@${clock.now()}/${testClock.elapsed()}`) }

    clock.until(1_025, note('past'))
    clock.after(10, note('w'))
    testClock.setWall(2_000)
    // The clock is not told the wall time was set, and the next step is what finds the deadline due.
    expect(log).toEqual([])
    expect(await testClock.next()).toBe(true)
    expect(log).toEqual(['past@2000/0'])
    await testClock.advance(0)
    expect(log).toEqual(['past@2000/0'])

    clock.until(2_050, note('back'))
    testClock.setWall(1_500)
    await testClock.advance(50)
    // Fifty passed and the wait ran; the deadline is five hundred further off than it was.
    expect(log).toEqual(['past@2000/0', 'w@2000/10'])
    await testClock.advance(499)
    expect(log).toHaveLength(2)
    await testClock.advance(1)
    expect(log).toEqual(['past@2000/0', 'w@2000/10', 'back@2050/550'])
    testClock.close()
  })

  it('leaves a deadline waiting while the wall time is not finite, and goes on running waits', async () => {
    for (const not of [Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]) {
      const testClock = new TestClock({ wall: 1_000 })
      const { clock } = testClock
      const log: string[] = []
      clock.until(1_025, () => { log.push('d') })
      testClock.setWall(not)
      expect(await testClock.next()).toBe(false)
      await testClock.advance(1_000)
      await testClock.drain()
      expect(log).toEqual([])
      expect(testClock.waiting()).toBe(1)

      clock.after(5, () => { log.push('w') })
      expect(await testClock.next()).toBe(true)
      await testClock.drain()
      expect(log).toEqual(['w'])
      expect(testClock.waiting()).toBe(1)

      testClock.setWall(1_030)
      expect(await testClock.next()).toBe(true)
      expect(log).toEqual(['w', 'd'])
      expect(testClock.waiting()).toBe(0)
      testClock.close()
    }
  })

  it('does not run a deadline while suspended, and runs one whose time passed once resumed, with no time passing', async () => {
    const testClock = new TestClock({ wall: 1_000 })
    const { clock } = testClock
    const log: string[] = []
    const note = (name: string) => () => { log.push(`${name}@${clock.now()}/${testClock.elapsed()}`) }
    clock.until(1_050, note('d'))
    clock.after(20, note('w'))
    testClock.suspend()
    // Suspended next() must not advance virtual time via a disarmed timer handle.
    expect(await testClock.next()).toBe(false)
    expect(testClock.elapsed()).toBe(0)
    expect(clock.now()).toBe(1_000)
    await testClock.advance(100)
    expect(await testClock.next()).toBe(false)
    await testClock.drain()
    expect(log).toEqual([])
    expect(clock.now()).toBe(1_100)
    testClock.resume()
    expect(await testClock.next()).toBe(true)
    // The deadline's time passed in the suspended span; the wait counted none of it.
    expect(log).toEqual(['d@1100/100'])
    await testClock.drain()
    expect(log).toEqual(['d@1100/100', 'w@1120/120'])
    testClock.close()
  })

  it('counts a deadline that keeps asking for another against maxSteps, and stops clean where the last step is the last', async () => {
    const runaway = new TestClock({ wall: 1_000, maxSteps: 5 })
    let ran = 0
    const again = (): void => { ran++; runaway.clock.until(runaway.clock.now() + 1, again) }
    runaway.clock.until(1_001, again)
    await expect(runaway.drain()).rejects.toThrow(/exceeded maxSteps \(5\) during drain\(\)/)
    expect(ran).toBe(5)
    runaway.close()

    const exact = new TestClock({ wall: 1_000, maxSteps: 3 })
    let done = 0
    for (const time of [1_001, 1_002, 1_003]) exact.clock.until(time, () => { done++ })
    await exact.drain()
    expect(done).toBe(3)
    // A deadline further off than the limit is not work left for this advance.
    exact.clock.until(1_010, () => { done++ })
    exact.clock.until(1_011, () => { done++ })
    exact.clock.until(1_012, () => { done++ })
    exact.clock.until(2_000, () => { done++ })
    await exact.advance(50)
    expect(done).toBe(6)
    exact.close()
  })

  it('counts a deadline that keeps asking for one already due against maxSteps, whatever the wall time reads', async () => {
    // The wall time set back: what the clock has said stands, and a deadline for that time is due at once.
    const back = new TestClock({ wall: 1_000, maxSteps: 5 })
    let ran = 0
    const again = (): void => { ran++; back.clock.until(back.clock.now(), again) }
    back.clock.now()
    back.setWall(0)
    back.clock.until(1_000, again)
    await expect(back.advance(10)).rejects.toThrow(/exceeded maxSteps \(5\) during advance\(10\)/)
    expect(ran).toBe(5)
    back.close()

    // The wall time reading as no time.
    const none = new TestClock({ wall: 1_000, maxSteps: 5 })
    let ranNone = 0
    const againNone = (): void => { ranNone++; none.clock.until(1_000, againNone) }
    none.clock.now()
    none.setWall(Number.NaN)
    none.clock.until(1_000, againNone)
    await expect(none.drain()).rejects.toThrow(/exceeded maxSteps \(5\) during drain\(\)/)
    expect(ranNone).toBe(5)
    none.close()

    // One that is due is run by next(), though no advancing reaches a time of day from there.
    const due = new TestClock({ wall: 1_000 })
    let ranDue = 0
    due.clock.now()
    due.setWall(Number.NaN)
    due.clock.until(900, () => { ranDue++ })
    due.clock.until(1_001, () => { ranDue++ })
    expect(await due.next()).toBe(true)
    expect(await due.next()).toBe(false)
    expect(ranDue).toBe(1)
    expect(due.waiting()).toBe(1)
    due.close()
  })

  it('preserves ordering, exact non-early firing, wall monotonicity, and waiting() across 40 randomized traces', async () => {
    let deadlinesAsked = 0
    for (let seed = 1; seed <= 40; seed++) {
      let askedHere = 0
      const rand = prng(seed)
      // Half the runs are at a wall time of today's size with deadlines a tenth of a millisecond off, where the sums
      // of a wall time and what has passed round.
      const testClock = new TestClock({ wall: seed % 2 ? 1_700_000_000_000 : 10_000 })
      const fraction = seed % 2 ? 0.1 : 0.25
      const { clock } = testClock
      let lastWall = clock.now()
      let lastElapsed = 0
      let suspended = false
      const live: Array<{ id: number; due: number; cancel: () => void; ran: boolean }> = []
      const deadlines: Array<{ time: number; cancel: () => void; ran: boolean }> = []
      let nextId = 0

      for (let step = 0; step < 30; step++) {
        const roll = rand()
        if (roll < 0.15) {
          // A deadline, for a time before, at, or after what the clock says now, sometimes a fraction of a millisecond off.
          const entry = {
            time: clock.now() + Math.floor(rand() * 60) - 20 + (rand() < 0.25 ? fraction : 0),
            cancel: () => {},
            ran: false,
          }
          entry.cancel = clock.until(entry.time, () => {
            expect(entry.ran).toBe(false)
            expect(suspended).toBe(false)
            expect(clock.now()).toBeGreaterThanOrEqual(entry.time)
            entry.ran = true
            const idx = deadlines.indexOf(entry)
            expect(idx).toBeGreaterThanOrEqual(0)
            deadlines.splice(idx, 1)
          })
          deadlines.push(entry)
          askedHere++
        } else if (roll < 0.20 && deadlines.length > 0) {
          const idx = Math.floor(rand() * deadlines.length)
          const [removed] = deadlines.splice(idx, 1)
          removed!.cancel()
        } else if (roll < 0.40) {
          const delay = rand() < 0.25 ? Math.floor(rand() * 4) * fraction : Math.floor(rand() * 20)
          const id = nextId++
          const entry = {
            id,
            due: clock.monotonic() + delay,
            cancel: () => {},
            ran: false,
          }
          entry.cancel = clock.after(delay, () => {
            expect(entry.ran).toBe(false)
            expect(suspended).toBe(false)
            expect(clock.monotonic()).toBeGreaterThanOrEqual(entry.due)
            // No uncancelled duration wait with an earlier due (or equal due and earlier registration) may remain behind this one.
            for (const other of live) {
              expect(other.due > entry.due || (other.due === entry.due && other.id >= entry.id)).toBe(true)
            }
            entry.ran = true
            const idx = live.indexOf(entry)
            expect(idx).toBeGreaterThanOrEqual(0)
            live.splice(idx, 1)
          })
          live.push(entry)
        } else if (roll < 0.55 && live.length > 0) {
          const idx = Math.floor(rand() * live.length)
          const [removed] = live.splice(idx, 1)
          removed!.cancel()
        } else if (roll < 0.75) {
          const delta = rand() < 0.3 ? Math.floor(rand() * 4) * fraction : Math.floor(rand() * 15)
          await testClock.advance(delta)
          // No deadline the wall time has reached, and no duration wait whose active monotonic due was reached, is left waiting.
          if (!suspended) {
            for (const entry of deadlines) expect(entry.time).toBeGreaterThan(clock.now())
            for (const entry of live) expect(entry.due).toBeGreaterThan(clock.monotonic())
          }
        } else if (roll < 0.85) {
          await testClock.next()
        } else if (roll < 0.93) {
          if (!suspended) {
            suspended = true
            testClock.suspend()
          } else {
            suspended = false
            testClock.resume()
          }
        } else {
          testClock.setWall(clock.now() + (Math.floor(rand() * 200) - 100))
        }

        const nowWall = clock.now()
        const nowElapsed = testClock.elapsed()
        expect(nowWall).toBeGreaterThanOrEqual(lastWall)
        expect(nowElapsed).toBeGreaterThanOrEqual(lastElapsed)
        lastWall = nowWall
        lastElapsed = nowElapsed
        expect(testClock.waiting()).toBe(live.length + deadlines.length)
      }

      if (suspended) {
        suspended = false
        testClock.resume()
      }
      await testClock.drain()
      expect(live).toHaveLength(0)
      expect(deadlines).toHaveLength(0)
      expect(testClock.waiting()).toBe(0)
      deadlinesAsked += askedHere
      testClock.close()
    }
    // The runs do something with deadlines: across them these were asked for, and every one ran or was called off.
    expect(deadlinesAsked).toBeGreaterThan(100)
  })

  it('saturates finite positive virtual wall overflow at Number.MAX_VALUE so now() stays finite and suspended MAX_VALUE deadlines still fire', async () => {
    const withoutSuspend = new TestClock({ wall: Number.MAX_VALUE })
    await withoutSuspend.advance(2 ** 972)
    expect(withoutSuspend.clock.now()).toBe(Number.MAX_VALUE)
    withoutSuspend.close()

    const suspended = new TestClock({ wall: Number.MAX_VALUE - 2 ** 971 })
    let firedAt: number | undefined
    suspended.clock.until(Number.MAX_VALUE, () => { firedAt = suspended.clock.now() })
    suspended.suspend()
    await suspended.advance(Number.MAX_VALUE)
    suspended.resume()
    expect(await suspended.next()).toBe(true)
    expect(firedAt).toBe(Number.MAX_VALUE)
    expect(suspended.waiting()).toBe(0)
    suspended.close()
  })
})
