import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClockController, ClockClosedError, MAX_TIMER_MS, type Clock } from '../../src/deadline-clock/clock.ts'
import { world } from './support/world.ts'

/** A clock controller in a world, its consumer clock, and what ran, in the order it ran. */
const made = () => {
  const at = world()
  const ran: string[] = []
  const controller = new ClockController(at.sources)
  return { at, ran, controller, clock: controller.clock, note: (what: string) => () => { ran.push(what) } }
}

describe('what runs, and when', () => {
  it('runs what was asked for once that long has passed, and not before', () => {
    const { at, ran, controller, clock, note } = made()
    expect(controller.waiting()).toBe(0)
    clock.after(100, note('a'))
    expect(controller.waiting()).toBe(1)
    expect(at.timers).toEqual([{ at: 100, ms: 100, run: expect.any(Function) }])
    at.wake()
    expect(ran).toEqual(['a'])
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
  })

  it('runs nothing as it is asked: what is due at once has a later turn', () => {
    const { at, ran, controller, clock, note } = made()
    clock.after(0, note('a'))
    expect(ran).toEqual([])
    expect(at.timers).toEqual([])
    expect(controller.waiting()).toBe(1)
    at.settle()
    expect(ran).toEqual(['a'])
    expect(controller.waiting()).toBe(0)
  })

  it('takes negative finite lengths as nothing', () => {
    const { at, ran, clock, note } = made()
    clock.after(-50, note('a'))
    clock.after(-0.5, note('b'))
    at.settle()
    expect(ran).toEqual(['a', 'b'])
  })

  it('runs in the order things are due, whatever order they were asked in', () => {
    const { at, ran, controller, clock, note } = made()
    clock.after(30, note('c'))
    clock.after(10, note('a'))
    clock.after(20, note('b'))
    clock.after(25, note('b2'))
    clock.after(5, note('a0'))
    clock.after(15, note('a2'))
    // One timer, for the first of them.
    expect(at.timers.map((timer) => timer.at)).toEqual([5])
    while (at.timers.length) at.wake()
    expect(ran).toEqual(['a0', 'a', 'a2', 'b', 'b2', 'c'])
    expect(controller.waiting()).toBe(0)
  })

  it('runs the one set first, of two due at the same moment', () => {
    const { at, ran, clock, note } = made()
    clock.after(10, note('first'))
    clock.after(10, note('second'))
    at.mono = 4
    clock.after(6, note('third'))
    clock.after(6, note('fourth'))
    at.wake()
    at.settle()
    expect(ran).toEqual(['first', 'second', 'third', 'fourth'])
  })

  it('gives each thing it runs a turn to itself, however many are due', () => {
    const { at, ran, clock, note } = made()
    for (const name of ['a', 'b', 'c']) clock.after(10, note(name))
    at.wake(500)
    expect(ran).toEqual(['a'])
    expect(at.timers).toEqual([])
    expect(at.turn()).toBe(true)
    expect(ran).toEqual(['a', 'b'])
    expect(at.turn()).toBe(true)
    expect(ran).toEqual(['a', 'b', 'c'])
    expect(at.turn()).toBe(false)
  })

  it('runs nothing early when its timer runs before it was set to, rounding sub-ms remainders up', () => {
    const { at, ran, clock, note } = made()
    clock.after(100, note('a'))
    at.wake(-1)
    expect(ran).toEqual([])
    expect(at.timers.map((timer) => timer.ms)).toEqual([1])
    at.wake(-0.8)
    expect(ran).toEqual([])
    // 0.8ms remaining rounds up to 1ms rather than passing a sub-ms delay that truncates to 0.
    expect(at.timers.map((timer) => timer.ms)).toEqual([1])
    at.wake()
    expect(ran).toEqual(['a'])
  })

  it('ignores a spurious wakeup from a timer that was already called off', () => {
    const { at, ran, clock, note } = made()
    const offA = clock.after(100, note('a'))
    clock.after(200, note('b'))
    offA()
    expect(at.cancelled).toHaveLength(1)
    // Even if an old timer fires late at t=150, it must not clobber b's timer or run prematurely.
    at.mono = 150
    at.cancelled[0]!()
    expect(ran).toEqual([])
    expect(at.timers.map((timer) => timer.at)).toEqual([200])
    at.wake()
    expect(ran).toEqual(['b'])
  })

  it('runs what is due however late it is woken, and sets its timer for what is not', () => {
    const { at, ran, clock, note } = made()
    clock.after(10, note('a'))
    clock.after(5_000, note('b'))
    at.wake(60_000)
    at.settle()
    expect(ran).toEqual(['a', 'b'])
    clock.after(10, note('c'))
    clock.after(900, note('d'))
    at.wake(100)
    at.settle()
    expect(ran).toEqual(['a', 'b', 'c'])
    expect(at.timers.map((timer) => timer.ms)).toEqual([790])
  })

  it('waits longer than a timer can be set for, a hop at a time', () => {
    const { at, ran, clock, note } = made()
    const long = MAX_TIMER_MS * 2 + 500
    clock.after(long, note('a'))
    at.wake()
    at.wake()
    expect(ran).toEqual([])
    at.wake()
    expect(ran).toEqual(['a'])
    expect(at.set).toEqual([MAX_TIMER_MS, MAX_TIMER_MS, 500])
    expect(at.mono).toBe(long)
  })

  it('throws for what is not a finite length of time, and sets nothing', () => {
    const { at, controller, clock } = made()
    for (const not of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '5' as unknown as number, undefined as unknown as number]) {
      expect(() => clock.after(not, () => {})).toThrow(RangeError)
    }
    expect(() => clock.after(Number.NaN, () => {})).toThrow(/given NaN/)
    // Overflowing `monotonic() + ms` to Infinity is also rejected before touching the heap.
    at.mono = Number.MAX_VALUE
    expect(() => clock.after(Number.MAX_VALUE, () => {})).toThrow(/overflows the monotonic deadline/)
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
    expect(at.turns).toBe(0)
  })

  it('resolves a sleep when that long has passed and removes its abort listener', async () => {
    const { at, ran, controller, clock } = made()
    const abort = new AbortController()
    const remove = vi.spyOn(abort.signal, 'removeEventListener')
    const waiting = clock.sleep(50, { signal: abort.signal }).then(() => { ran.push('woke') })
    await Promise.resolve()
    expect(ran).toEqual([])
    at.wake()
    await waiting
    expect(ran).toEqual(['woke'])
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    // Aborting after resolution does nothing, and closing later does nothing.
    abort.abort(new Error('too late'))
    controller.close()
  })

  it('aborts a sleep via AbortSignal, cancels its timer, and rejects already-aborted or non-finite sleeps', async () => {
    const { at, controller, clock } = made()
    await expect(clock.sleep(Number.NaN)).rejects.toThrow(RangeError)

    const already = new AbortController()
    const reason = new Error('stopped already')
    already.abort(reason)
    await expect(clock.sleep(Number.NaN, { signal: already.signal })).rejects.toThrow(RangeError)
    const addSpy = vi.spyOn(already.signal, 'addEventListener')
    await expect(clock.sleep(50, { signal: already.signal })).rejects.toBe(reason)
    expect(addSpy).not.toHaveBeenCalled()
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])

    const live = new AbortController()
    const liveReason = new Error('cancelled mid-sleep')
    const waiting = clock.sleep(50, { signal: live.signal })
    expect(controller.waiting()).toBe(1)
    live.abort(liveReason)
    await expect(waiting).rejects.toBe(liveReason)
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])

    // Even if an earlier abort listener calls stopImmediatePropagation(), sleep rejects at the deadline instead of resolving.
    const suppressed = new AbortController()
    const suppressedReason = new Error('suppressed abort')
    suppressed.signal.addEventListener('abort', (event) => { event.stopImmediatePropagation() })
    const suppressedSleep = clock.sleep(50, { signal: suppressed.signal })
    suppressed.abort(suppressedReason)
    expect(controller.waiting()).toBe(1)
    at.wake()
    await expect(suppressedSleep).rejects.toBe(suppressedReason)
    expect(controller.waiting()).toBe(0)

    // A synthetic 'abort' event while signal.aborted is false does not cancel the sleep.
    const synthetic = new AbortController()
    let syntheticDone = false
    const syntheticSleep = clock.sleep(50, { signal: synthetic.signal }).then(() => { syntheticDone = true })
    synthetic.signal.dispatchEvent(new Event('abort'))
    expect(synthetic.signal.aborted).toBe(false)
    expect(controller.waiting()).toBe(1)
    await Promise.resolve()
    expect(syntheticDone).toBe(false)
    at.wake()
    await syntheticSleep
    expect(syntheticDone).toBe(true)
    expect(controller.waiting()).toBe(0)
  })
})

describe('calling off', () => {
  it('does not run what was called off, and sets its timer for what is then first', () => {
    const { at, ran, controller, clock, note } = made()
    const off = clock.after(10, note('a'))
    clock.after(20, note('b'))
    off()
    expect(controller.waiting()).toBe(1)
    expect(at.timers.map((timer) => timer.at)).toEqual([20])
    at.wake()
    expect(ran).toEqual(['b'])
  })

  it('leaves the timer as it is when what is called off was not first, and preserves heap order', () => {
    const { at, ran, clock, note } = made()
    // Build a 7-node heap where removing an interior node triggers siftUp (swap with a smaller leaf on another branch).
    clock.after(10, note('10'))
    clock.after(50, note('50'))
    clock.after(20, note('20'))
    const off60 = clock.after(60, note('60'))
    const off70 = clock.after(70, note('70'))
    clock.after(25, note('25'))
    clock.after(22, note('22'))
    // Removing 60 replaces it with 22 (which must siftUp past parent 50); removing 70 replaces it with 25 (siftUp past 50).
    off60()
    off70()
    expect(at.set).toEqual([10])
    while (at.timers.length) at.wake()
    expect(ran).toEqual(['10', '20', '22', '25', '50'])
    expect(at.timers).toEqual([])
  })

  it('sets no timer once nothing waits', () => {
    const { at, controller, clock, note } = made()
    const off = clock.after(10, note('a'))
    off()
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
  })

  it('does nothing called twice, or after what it would call off has run', () => {
    const { at, ran, clock, note } = made()
    const first = clock.after(10, note('a'))
    clock.after(20, note('b'))
    at.wake()
    first()
    first()
    expect(at.timers.map((timer) => timer.at)).toEqual([20])
    expect(at.set).toEqual([10, 10])
    at.wake()
    expect(ran).toEqual(['a', 'b'])
  })

  it('does not run what is called off while it waits for its turn', () => {
    const { at, ran, clock, note } = made()
    const off = clock.after(0, note('a'))
    clock.after(0, note('b'))
    off()
    at.settle()
    expect(ran).toEqual(['b'])
  })

  it.skipIf(typeof process === 'undefined' || !process.versions?.node)('releases callbacks on dispatch, cancel, and close even while cancel handles stay reachable', async () => {
    if (typeof globalThis.gc !== 'function') throw new Error('run with --expose-gc (npm test)')
    const { at, controller, clock } = made()
    const schedule = (ms: number): { readonly cancel: () => void; readonly ref: WeakRef<object> } => {
      const held = { payload: new Uint8Array(1024) }
      const ref = new WeakRef(held)
      const cancel = clock.after(ms, () => { void held.payload.byteLength })
      return { cancel, ref }
    }
    const dispatched = schedule(10)
    const cancelled = schedule(20)
    const closed = schedule(30)
    // Keep all three cancel handles strongly reachable across GC.
    const retainedCancels = [dispatched.cancel, cancelled.cancel, closed.cancel]
    at.wake()
    cancelled.cancel()
    controller.close()

    const refs = [dispatched.ref, cancelled.ref, closed.ref]
    for (let attempt = 0; attempt < 20 && refs.some((ref) => ref.deref() !== undefined); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      globalThis.gc!()
    }
    expect(refs.map((ref) => ref.deref())).toEqual([undefined, undefined, undefined])
    expect(retainedCancels).toHaveLength(3)
  })
})

describe('what is asked for as something runs', () => {
  it('takes what is asked for from inside what it runs without mid-callback timer churn', () => {
    const { at, ran, clock, note } = made()
    clock.after(10, () => {
      ran.push('a')
      const offTemp = clock.after(25, note('temp'))
      clock.after(15, note('earlier'))
      offTemp()
      clock.after(50, note('later'))
      // Still inside callback: no new underlying timer has been churned yet.
      expect(at.set).toEqual([10])
      clock.after(0, note('at once'))
    })
    clock.after(30, note('b'))
    at.wake()
    expect(ran).toEqual(['a'])
    // Only the initial 10ms timer was set; `at once` is handled via turn without arming a timer mid-callback.
    expect(at.set).toEqual([10])
    at.settle()
    expect(ran).toEqual(['a', 'at once'])
    while (at.timers.length) at.wake()
    expect(ran).toEqual(['a', 'at once', 'earlier', 'b', 'later'])
    expect(at.timers).toEqual([])
  })

  it('drops a later due timer cancelled from inside an earlier callback', () => {
    const { at, ran, clock, note } = made()
    let cancelB = () => {}
    clock.after(10, () => { ran.push('a'); cancelB() })
    cancelB = clock.after(10, note('b'))
    clock.after(10, note('c'))
    at.wake()
    at.settle()
    expect(ran).toEqual(['a', 'c'])
  })

  it('honours suspend called from inside a callback before the next due timer runs', () => {
    const { at, ran, controller, clock, note } = made()
    clock.after(10, () => { ran.push('a'); controller.suspend() })
    clock.after(10, note('b'))
    at.wake()
    expect(ran).toEqual(['a'])
    expect(at.turns).toBe(0)
    expect(at.timers).toEqual([])
    at.mono = 500
    controller.resume()
    at.settle()
    expect(ran).toEqual(['a', 'b'])
  })

  it('honours close called from inside a callback and drops remaining due timers', () => {
    const { at, ran, controller, clock, note } = made()
    clock.after(10, () => { ran.push('a'); controller.close() })
    clock.after(10, note('b'))
    clock.after(20, note('c'))
    at.wake()
    at.settle()
    expect(ran).toEqual(['a'])
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
    expect(at.turns).toBe(0)
  })

  it('goes on to what waits after something it ran threw, and hands on what was thrown', () => {
    const { at, ran, clock, note } = made()
    clock.after(10, () => { throw new Error('broke') })
    clock.after(10, note('b'))
    clock.after(20, note('c'))
    expect(() => { at.wake() }).toThrow('broke')
    at.settle()
    expect(ran).toEqual(['b'])
    at.wake()
    expect(ran).toEqual(['b', 'c'])
  })
})

describe('the time it is', () => {
  it('says the time of day', () => {
    const { at, clock } = made()
    expect(clock.now()).toBe(1_000_000)
    at.wall += 250
    expect(clock.now()).toBe(1_000_250)
  })

  it('never says a time earlier than it said, where the time of day is set back, and ignores non-finite values', () => {
    const { at, clock } = made()
    at.wall = 5_000
    expect(clock.now()).toBe(5_000)
    at.wall = 3_000
    expect(clock.now()).toBe(5_000)
    at.wall = Number.NaN
    expect(clock.now()).toBe(5_000)
    at.wall = Number.POSITIVE_INFINITY
    expect(clock.now()).toBe(5_000)
    at.wall = 5_001
    expect(clock.now()).toBe(5_001)
  })

  it('throws RangeError from now() until wall() produces a finite reading, and accepts negative finite readings', () => {
    const { at, clock } = made()
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      at.wall = bad
      expect(() => clock.now()).toThrow(RangeError)
    }
    at.wall = Number.NaN
    expect(() => clock.now()).toThrow(/given NaN/)
    at.wall = -1_000
    expect(clock.now()).toBe(-1_000)
    at.wall = Number.NaN
    expect(clock.now()).toBe(-1_000)
    at.wall = -500
    expect(clock.now()).toBe(-500)
  })

  it('moves nothing that waits when the time of day is set', () => {
    const { at, ran, clock, note } = made()
    clock.after(100, note('a'))
    at.wall += 3_600_000
    clock.now()
    expect(at.timers.map((timer) => timer.at)).toEqual([100])
    at.wall -= 7_200_000
    at.wake()
    expect(ran).toEqual(['a'])
  })

  it('exposes monotonic() independent of wall-clock jumps', () => {
    const { at, clock } = made()
    expect(clock.monotonic()).toBe(0)
    at.mono = 25
    at.wall += 3_600_000
    expect(clock.monotonic()).toBe(25)
    at.wall -= 7_200_000
    expect(clock.monotonic()).toBe(25)
  })

  it('excludes suspended spans from monotonic() so elapsed time matches after() across suspend/resume cycles', () => {
    const { at, controller, clock } = made()
    at.mono = 25
    const start = clock.monotonic()
    let firedAt = -1
    clock.after(100, () => { firedAt = clock.monotonic() })

    at.mono = 65 // +40 active
    expect(clock.monotonic()).toBe(65)
    controller.suspend()
    at.mono = 10_065 // +10_000 suspended (excluded)
    expect(clock.monotonic()).toBe(65)
    controller.resume()
    expect(clock.monotonic()).toBe(65)

    at.mono = 10_095 // +30 active (total 95)
    expect(clock.monotonic()).toBe(95)
    controller.suspend()
    at.mono = 60_095 // +50_000 suspended (excluded)
    expect(clock.monotonic()).toBe(95)
    controller.resume()
    expect(clock.monotonic()).toBe(95)

    // Remaining 30 ms of the 100 ms wait fires at active monotonic 125 (start + 100).
    at.wake()
    expect(firedAt).toBe(start + 100)
    expect(clock.monotonic()).toBe(125)
  })

  it('keeps monotonic() continuous across large suspend spans without floating-point dips', () => {
    const { at, controller, clock } = made()
    at.mono = 0.3
    expect(clock.monotonic()).toBe(0.3)
    controller.suspend()
    at.mono = 100.3
    expect(clock.monotonic()).toBe(0.3)
    controller.resume()
    // Must stay exact 0.3 rather than dipping to 0.29999999999999716.
    expect(clock.monotonic()).toBe(0.3)
    at.mono = 100.8
    expect(clock.monotonic()).toBe(0.8)
  })

  it('keeps monotonic() continuous across close() whether active or suspended', () => {
    const active = made()
    active.at.mono = 12
    active.controller.close()
    expect(active.clock.monotonic()).toBe(12)
    active.at.mono = 20
    expect(active.clock.monotonic()).toBe(20)

    const closedSuspended = made()
    closedSuspended.at.mono = 15
    closedSuspended.controller.suspend()
    closedSuspended.at.mono = 5_015
    expect(closedSuspended.clock.monotonic()).toBe(15)
    closedSuspended.controller.close()
    expect(closedSuspended.clock.monotonic()).toBe(15)
    closedSuspended.at.mono = 5_040
    expect(closedSuspended.clock.monotonic()).toBe(40)
  })
})

describe('what runs at a time of day', () => {
  it('runs what was asked for once the time of day has reached its time, and not before', () => {
    const { at, ran, controller, clock, note } = made()
    clock.until(1_000_500, note('a'))
    expect(controller.waiting()).toBe(1)
    expect(at.timers).toEqual([{ at: 500, ms: 500, run: expect.any(Function) }])
    // Its timer runs, and the time of day is a millisecond short: what decides is the time, never the timer.
    at.wall = 1_000_499
    at.wake()
    expect(ran).toEqual([])
    expect(at.timers.map((timer) => timer.ms)).toEqual([1])
    at.wall = 1_000_500
    at.wake()
    expect(ran).toEqual(['a'])
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
  })

  it('runs nothing as it is asked: a time already reached has a later turn', () => {
    const { at, ran, controller, clock, note } = made()
    clock.until(1_000_000, note('now'))
    clock.until(999_000, note('past'))
    expect(ran).toEqual([])
    expect(at.timers).toEqual([])
    expect(at.turns).toBe(1)
    expect(controller.waiting()).toBe(2)
    at.settle()
    // Each is due from where it was asked, whichever time is the earlier.
    expect(ran).toEqual(['now', 'past'])
    expect(controller.waiting()).toBe(0)
  })

  it('runs in the order of their times, the one asked first of two for the same time, each on a turn of its own', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_030, note('c'))
    clock.until(1_000_010, note('a'))
    clock.until(1_000_020, note('b'))
    clock.until(1_000_010, note('a2'))
    // One timer, for the first of them.
    expect(at.timers.map((timer) => timer.ms)).toEqual([10])
    at.wall = 1_000_030
    at.wake()
    expect(ran).toEqual(['a'])
    expect(at.timers).toEqual([])
    expect(at.turn()).toBe(true)
    expect(ran).toEqual(['a', 'a2'])
    at.settle()
    expect(ran).toEqual(['a', 'a2', 'b', 'c'])
  })

  it('rounds a sub-ms remainder up, and runs nothing until the time of day is there', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_000.4, note('a'))
    expect(at.timers.map((timer) => timer.ms)).toEqual([1])
    at.wall = 1_000_000.3
    at.wake()
    expect(ran).toEqual([])
    expect(at.timers.map((timer) => timer.ms)).toEqual([1])
    at.wall = 1_000_000.4
    at.wake()
    expect(ran).toEqual(['a'])
  })

  it('waits for a time further off than a timer can be set for, a hop at a time, and for any finite time at all', () => {
    const { at, ran, controller, clock, note } = made()
    clock.until(1_000_000 + MAX_TIMER_MS * 2 + 500, note('a'))
    at.wall += MAX_TIMER_MS
    at.wake()
    at.wall += MAX_TIMER_MS
    at.wake()
    expect(ran).toEqual([])
    at.wall += 500
    at.wake()
    expect(ran).toEqual(['a'])
    expect(at.set).toEqual([MAX_TIMER_MS, MAX_TIMER_MS, 500])
    // As far apart as two times can be: how long is left is more than a number holds, and a hop is still a hop,
    // cleared cleanly when called off.
    at.wall = -Number.MAX_VALUE
    const offNever = clock.until(Number.MAX_VALUE, note('never'))
    expect(at.timers.map((timer) => timer.ms)).toEqual([MAX_TIMER_MS])
    expect(controller.waiting()).toBe(1)
    offNever()
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
  })

  it('throws for what is not a finite time, or before the time of day has been read, and sets nothing', () => {
    const { at, controller, clock } = made()
    for (const not of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '5' as unknown as number, undefined as unknown as number]) {
      expect(() => clock.until(not, () => {})).toThrow(RangeError)
    }
    expect(() => clock.until(Number.NaN, () => {})).toThrow(/finite time of day in milliseconds since 1970, and was given NaN/)
    // With no time of day read yet there is nothing to hold a time to: it throws as `now` does, and keeps nothing.
    at.wall = Number.NaN
    expect(() => clock.until(5, () => {})).toThrow(RangeError)
    expect(() => clock.until(5, () => {})).toThrow(/finite wall time, and was given NaN/)
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
    expect(at.turns).toBe(0)
  })

  it('counts waits and deadlines together in waiting()', () => {
    const { controller, clock, note } = made()
    clock.after(10, note('w'))
    clock.until(1_000_010, note('d'))
    clock.until(1_000_020, note('d2'))
    expect(controller.waiting()).toBe(3)
  })
})

describe('a wait and a deadline together', () => {
  it('keeps one timer, for whichever is due first', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_050, note('d'))
    clock.after(10, note('w'))
    expect(at.timers.map((timer) => timer.ms)).toEqual([10])
    // The wait is due and the deadline, asked first, is not: only what is due runs.
    at.wake()
    expect(ran).toEqual(['w'])
    expect(at.timers.map((timer) => timer.ms)).toEqual([50])
    at.wall = 1_000_050
    at.wake()
    expect(ran).toEqual(['w', 'd'])
    expect(at.timers).toEqual([])

    clock.after(100, note('w2'))
    clock.until(1_000_060, note('d2'))
    expect(at.timers.map((timer) => timer.ms)).toEqual([10])
    at.wall = 1_000_060
    at.wake()
    expect(ran).toEqual(['w', 'd', 'd2'])
    // Ninety are left of the wait's hundred.
    expect(at.timers.map((timer) => timer.ms)).toEqual([90])
    at.wake()
    expect(ran).toEqual(['w', 'd', 'd2', 'w2'])
  })

  it('runs the one that became due first, of a wait and a deadline both due', () => {
    const first = made()
    first.clock.after(10, first.note('w'))
    first.clock.until(1_000_004, first.note('d'))
    // Woken at twenty: the wait became due at ten, and the deadline at four, sixteen before the time of day now read.
    first.at.wall = 1_000_020
    first.at.wake(16)
    first.at.settle()
    expect(first.ran).toEqual(['d', 'w'])

    const second = made()
    second.clock.until(1_000_004, second.note('d'))
    second.clock.after(10, second.note('w'))
    // Woken at twenty: the wait became due at ten, and the deadline at nineteen, one before the time of day now read.
    second.at.wall = 1_000_005
    second.at.wake(16)
    second.at.settle()
    expect(second.ran).toEqual(['w', 'd'])
  })

  it('runs the one asked first, of a wait and a deadline that became due at the same moment', () => {
    const first = made()
    first.clock.after(10, first.note('w'))
    first.clock.until(1_000_010, first.note('d'))
    first.at.wall = 1_000_010
    first.at.wake()
    expect(first.ran).toEqual(['w'])
    first.at.settle()
    expect(first.ran).toEqual(['w', 'd'])

    const second = made()
    second.clock.until(1_000_010, second.note('d'))
    second.clock.after(10, second.note('w'))
    second.at.wall = 1_000_010
    second.at.wake()
    expect(second.ran).toEqual(['d'])
    second.at.settle()
    expect(second.ran).toEqual(['d', 'w'])
  })

  it('runs a deadline asked for a time already come behind everything already due, as a wait for no time is', () => {
    const { at, ran, clock, note } = made()
    clock.after(0, note('w1'))
    clock.until(999_000, note('past'))
    clock.until(1_000_000, note('now'))
    clock.after(0, note('w2'))
    at.settle()
    expect(ran).toEqual(['w1', 'past', 'now', 'w2'])
  })

  it('runs a deadline for the time it is before a wait asked after it, though the count has gone on and the time of day has not', () => {
    // The time of day reads in whole milliseconds on the real sources, and the count finer.
    const { at, ran, clock, note } = made()
    clock.until(clock.now(), note('d'))
    at.mono = 0.25
    clock.after(0, note('w'))
    at.settle()
    expect(ran).toEqual(['d', 'w'])

    // Asked for as something runs, it is due from where it was asked, and not from when what asked for it is done.
    const inside = made()
    inside.clock.after(0, () => {
      inside.clock.until(inside.clock.now(), inside.note('d'))
      inside.at.mono = 1
      inside.clock.after(0, inside.note('w'))
      inside.at.mono = 2
    })
    inside.at.settle()
    expect(inside.ran).toEqual(['d', 'w'])
  })

  it('does not let a deadline that keeps asking for a time long past hold back what is already due', () => {
    const { at, ran, clock, note } = made()
    let asked = 0
    const again = (): void => {
      ran.push(`past${asked}`)
      if (++asked < 3) clock.until(0, again)
    }
    clock.until(0, again)
    clock.after(0, note('w'))
    clock.until(1_000_000, note('d'))
    at.settle()
    expect(ran).toEqual(['past0', 'w', 'd', 'past1', 'past2'])
  })

  it('takes a deadline the time of day was set past to have become due no earlier than it last looked', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_000 + 3_600_000, note('d'))
    at.mono = 5
    clock.after(0, note('w'))
    at.mono = 6
    // The clock looks, at six: the deadline is not due.
    clock.now()
    // Set forward two hours. The deadline's time is an hour gone, and the count has not gone on an hour: all that is
    // known is that the deadline became due since six, which is after the wait did.
    at.mono = 8
    at.wall += 7_200_000
    at.settle()
    expect(ran).toEqual(['w', 'd'])
  })

  it('runs clamped deadlines in target-time order behind entries already due at the last look, preserving survivor order on cancel', () => {
    const run = (cancelAB: 'none' | 'beforeLook' | 'afterLook'): string[] => {
      const { at, ran, clock, note } = made()
      clock.until(1_000_000 + 3 * 3_600_000, note('c'))
      clock.after(0, note('w'))
      const offB1 = clock.until(1_000_000 + 2 * 3_600_000, note('b1'))
      const offB2 = clock.until(1_000_000 + 2 * 3_600_000, note('b2'))
      const offA = clock.until(1_000_000 + 3_600_000, note('a'))
      // Set past all four with the clock not having looked since: each clamps to `clear` in target-time, then registration order.
      at.wall += 4 * 3_600_000
      if (cancelAB === 'beforeLook') { offA(); offB1(); offB2() }
      if (cancelAB === 'afterLook') { clock.now(); offA(); offB1(); offB2() }
      at.settle()
      return ran
    }
    expect(run('none')).toEqual(['w', 'a', 'b1', 'b2', 'c'])
    // Cancelling `a`, `b1`, and `b2` must not reverse the relative order of surviving `w` and `c` (cancellation invariance).
    expect(run('beforeLook')).toEqual(['w', 'c'])
    expect(run('afterLook')).toEqual(['w', 'c'])

    // Exact `projected === clear` observation boundary: `w` was already due at `clear`, so `d` joins after it.
    const exact = made()
    exact.clock.until(1_000_010, exact.note('d'))
    exact.clock.after(0, exact.note('w'))
    exact.at.wall = 1_000_010
    exact.at.settle()
    expect(exact.ran).toEqual(['w', 'd'])
  })

  it('orders distinct wall targets that project onto the same representable active timestamp strictly by (due, order)', () => {
    // At `mono = 2 ** 53` (ULP = 2), both `at - (20 - 10.2)` and `at - (20 - 10.1)` project strictly past `clear`
    // onto the exact same representable active timestamp `2 ** 53 + 10`, retaining their registration `order` and
    // maintaining valid heap invariants even though `deadlines` extracts the earlier wall target first.
    const origin = 2 ** 53
    expect(origin + 20 - (20 - 10.2)).toBe(origin + 10)
    expect(origin + 20 - (20 - 10.1)).toBe(origin + 10)
    const run = (cancelMid: boolean): string[] => {
      const { at, ran, clock, note } = made()
      at.mono = origin
      clock.until(1_000_010.2, note('laterTargetFirstAsked'))
      const offMid = clock.after(10, note('midWait'))
      clock.until(1_000_010.1, note('earlierTargetLastAsked'))
      at.mono = origin + 20
      at.wall = 1_000_020
      clock.now()
      if (cancelMid) offMid()
      at.settle()
      return ran
    }
    expect(run(false)).toEqual(['laterTargetFirstAsked', 'midWait', 'earlierTargetLastAsked'])
    expect(run(true)).toEqual(['laterTargetFirstAsked', 'earlierTargetLastAsked'])
  })

  it('schedules a turn when until() promotes a newly-due deadline even if the armed timer covers the newly added future deadline', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_010, note('due'))
    expect(at.timers.map((timer) => timer.ms)).toEqual([10])
    at.wall = 1_000_020
    // New future deadline is 30 ms away (covered by the existing 10 ms timer), yet the look promoted `due`.
    clock.until(1_000_050, note('later'))
    expect(at.turns).toBe(1)
    expect(at.timers).toEqual([])
    at.turn()
    expect(ran).toEqual(['due'])
    expect(at.timers.map((timer) => timer.ms)).toEqual([30])
  })

  it('sets no timer for what is asked behind the first of its kind, though it is due sooner than the timer was set for', () => {
    const { at, clock, note } = made()
    clock.after(100, note('a'))
    at.mono = 60
    // Forty are left of the hundred the timer was set for, and this is due in fifty: behind `a`, which the timer is for.
    clock.after(50, note('b'))
    expect(at.set).toEqual([100])

    const second = made()
    second.clock.until(1_000_100, second.note('a'))
    second.at.mono = 60
    second.at.wall = 1_000_060
    second.clock.until(1_000_110, second.note('b'))
    expect(second.at.set).toEqual([100])
  })

  it('leaves the timer as it is for a new first of either kind that is due no sooner than the timer wakes', () => {
    const first = made()
    first.clock.after(100, first.note('w'))
    // The first deadline, and then a new first: both later than the wait the timer is for.
    first.clock.until(1_000_500, first.note('d'))
    first.clock.until(1_000_400, first.note('d2'))
    // As far off as the wait: the timer wakes in time for both.
    first.clock.until(1_000_100, first.note('d3'))
    expect(first.at.set).toEqual([100])
    // Sooner than the wait: the timer is set for it.
    first.clock.until(1_000_099, first.note('d4'))
    expect(first.at.set).toEqual([100, 99])

    const second = made()
    second.clock.until(1_000_100, second.note('d'))
    second.clock.after(500, second.note('w'))
    second.clock.after(400, second.note('w2'))
    second.clock.after(100, second.note('w3'))
    expect(second.at.set).toEqual([100])
    second.clock.after(99, second.note('w4'))
    expect(second.at.set).toEqual([100, 99])

    // Elapsed monotonic time shrinks what is left on the armed timer: a new head of the other kind still behind what
    // remains leaves the timer alone, while one sooner than what remains (or due now) sees to it.
    const elapsed = made()
    elapsed.clock.after(100, elapsed.note('w'))
    elapsed.at.mono = 90
    elapsed.at.wall += 90
    const offBehind = elapsed.clock.until(elapsed.at.wall + 50, elapsed.note('behind'))
    offBehind()
    elapsed.clock.until(elapsed.at.wall + 10, elapsed.note('tied'))()
    expect(elapsed.at.set).toEqual([100])
    elapsed.clock.until(elapsed.at.wall + 9, elapsed.note('sooner'))
    expect(elapsed.at.set).toEqual([100, 9])

    // Once the armed timer is already overdue (remaining <= 0), asking for something due now still schedules a turn,
    // including a positive sub-ULP wait whose monotonic deadline rounds to `clock.monotonic()`.
    const overdue = made()
    overdue.clock.until(1_000_010, overdue.note('d'))
    overdue.at.mono = 20
    overdue.clock.after(0, overdue.note('now'))
    expect(overdue.at.timers).toEqual([])
    expect(overdue.at.turns).toBe(1)
    overdue.at.settle()
    expect(overdue.ran).toEqual(['now'])

    const subUlp = made()
    subUlp.at.mono = 1_000
    subUlp.clock.until(1_000_010, subUlp.note('d'))
    subUlp.at.mono = 1_020
    expect(1_020 + 5e-14).toBe(1_020)
    subUlp.clock.after(5e-14, subUlp.note('sub'))
    expect(subUlp.at.timers).toEqual([])
    expect(subUlp.at.turns).toBe(1)
    subUlp.at.settle()
    expect(subUlp.ran).toEqual(['sub'])

    // Fractional work behind the other queue does not cancel and rearm the same rounded host timer (both directions).
    const fracDeadlines = made()
    fracDeadlines.clock.after(10.1, fracDeadlines.note('w'))
    for (let i = 0; i < 100; i++) fracDeadlines.clock.until(1_000_010.9 - i * 0.007, fracDeadlines.note(`d${i}`))
    expect(fracDeadlines.at.set).toEqual([11])

    const fracWaits = made()
    fracWaits.clock.until(1_000_010.1, fracWaits.note('d'))
    for (let i = 0; i < 100; i++) fracWaits.clock.after(10.9 - i * 0.007, fracWaits.note(`w${i}`))
    expect(fracWaits.at.set).toEqual([11])

    // Partially elapsed fractional wait: work behind the rounded remaining budget leaves the timer alone.
    const partialFrac = made()
    partialFrac.clock.after(10.1, partialFrac.note('w'))
    partialFrac.at.mono = 0.3
    partialFrac.at.wall = 1_000_000.3
    partialFrac.clock.until(1_000_010.8, partialFrac.note('d'))
    expect(partialFrac.at.set).toEqual([11])

    // Non-head ask in the SAME heap whose `Math.ceil(left)` is smaller than the partially-elapsed armed timer
    // leaves the armed timer alone (testing `heap[0] !== wasFirst` and `deadlines[0] !== wasFirst` directly).
    const nonHeadWait = made()
    nonHeadWait.clock.after(100.1, nonHeadWait.note('a'))
    nonHeadWait.at.mono = 0.5
    nonHeadWait.clock.after(99.8, nonHeadWait.note('b'))
    expect(nonHeadWait.at.set).toEqual([101])

    const nonHeadDeadline = made()
    nonHeadDeadline.clock.until(1_000_100.1, nonHeadDeadline.note('a'))
    nonHeadDeadline.at.mono = 0.5
    nonHeadDeadline.at.wall = 1_000_000.5
    nonHeadDeadline.clock.until(1_000_100.3, nonHeadDeadline.note('b'))
    expect(nonHeadDeadline.at.set).toEqual([101])
  })

  it('sets the timer again, as something is called off, only where it was what the timer was set for', () => {
    // The timer is for the wait: calling off the first deadline leaves it, and calling off the wait sets it again.
    const first = made()
    const offWait = first.clock.after(100, first.note('w'))
    const offDeadline = first.clock.until(1_000_500, first.note('d'))
    offDeadline()
    expect(first.at.set).toEqual([100])
    first.clock.until(1_000_500, first.note('d2'))
    offWait()
    expect(first.at.set).toEqual([100, 500])

    // The timer is for the deadline: calling off the first wait leaves it, and calling off the deadline sets it again.
    const second = made()
    const offSecondDeadline = second.clock.until(1_000_100, second.note('d'))
    second.clock.after(500, second.note('w'))()
    expect(second.at.set).toEqual([100])
    second.clock.after(500, second.note('w2'))
    offSecondDeadline()
    expect(second.at.set).toEqual([100, 500])

    // The timer is set with a wait and a deadline as far off as each other: it wakes in time for the wait with the
    // deadline called off, and is set again with the wait called off.
    const third = made()
    third.clock.after(50, third.note('x'))
    const offTiedDeadline = third.clock.until(1_000_100, third.note('d'))
    const offTiedWait = third.clock.after(100, third.note('w'))
    third.at.wall += 50
    third.at.wake()
    expect(third.ran).toEqual(['x'])
    expect(third.at.set).toEqual([50, 50])
    offTiedDeadline()
    expect(third.at.set).toEqual([50, 50])
    third.clock.until(1_000_100, third.note('d2'))
    expect(third.at.set).toEqual([50, 50])
    offTiedWait()
    expect(third.at.set).toEqual([50, 50, 50])
  })
})

describe('setting the time of day', () => {
  it('runs a deadline the time of day was set past when the clock is next woken, however long its timer had left', () => {
    const { at, ran, clock, note } = made()
    clock.after(10, note('w'))
    clock.until(1_000_000 + 3_600_000, note('d'))
    expect(at.timers.map((timer) => timer.ms)).toEqual([10])
    // Set forward, five past the deadline: the clock is not told, and is woken for the wait.
    at.wall = 1_000_005 + 3_600_000
    expect(ran).toEqual([])
    at.wake()
    expect(ran).toEqual(['d'])
    at.settle()
    expect(ran).toEqual(['d', 'w'])
  })

  it('sees to a deadline the time of day was set past where it is asked the time, with one turn', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_000 + 3_600_000, note('d'))
    expect(at.set).toEqual([3_600_000])
    // Asked the time once it is the deadline's: a turn is asked for in place of the timer, and once.
    at.wall = 1_000_000 + 3_600_000
    expect(clock.now()).toBe(1_000_000 + 3_600_000)
    expect(at.timers).toEqual([])
    expect(at.turns).toBe(1)
    clock.now()
    expect(at.turns).toBe(1)
    expect(ran).toEqual([])
    at.settle()
    expect(ran).toEqual(['d'])
  })

  it('sets its timer again where it is asked the time with the time of day set forward, short of a deadline', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_000 + 3_600_000, note('d'))
    expect(at.set).toEqual([3_600_000])
    // Set forward to a second short of it. Asked the time, the clock sets its timer for the second that is left.
    at.wall = 1_000_000 + 3_599_000
    expect(clock.now()).toBe(1_000_000 + 3_599_000)
    expect(at.set).toEqual([3_600_000, 1_000])
    expect(at.timers.map((timer) => timer.ms)).toEqual([1_000])
    expect(at.turns).toBe(0)
    at.wall += 1_000
    at.wake()
    expect(ran).toEqual(['d'])
    expect(at.mono).toBe(1_000)
  })

  it('leaves its timer alone where it is asked the time with the time of day gone on as the count has, or set by less than a timer tells', () => {
    const { at, clock, note } = made()
    clock.until(1_000_000 + 3_600_000, note('d'))
    // Half an hour passes, on the count and on the time of day alike.
    at.mono += 1_800_000
    at.wall += 1_800_000
    clock.now()
    expect(at.set).toEqual([3_600_000])
    // Set forward by one: the timer would wake one after the deadline is due, which is within what a timer set in
    // whole milliseconds by a time of day read in whole milliseconds does anyway.
    at.wall += 1
    clock.now()
    expect(at.set).toEqual([3_600_000])
    // By two: it is set again, for what is left.
    at.wall += 1
    clock.now()
    expect(at.set).toEqual([3_600_000, 1_799_998])
    // Set back, the timer wakes early, which runs nothing: it is left.
    at.wall -= 500
    clock.now()
    expect(at.set).toHaveLength(2)
    // And where the time of day reads as no time, there is nothing to set it by.
    for (const none of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN]) {
      at.wall = none
      clock.now()
    }
    expect(at.set).toHaveLength(2)
    expect(at.timers).toHaveLength(1)
  })

  it('sets its timer again for a deadline further off than a timer goes, once the time of day is set to within reach of it', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_000 + MAX_TIMER_MS + 36_000_000, note('far'))
    expect(at.set).toEqual([MAX_TIMER_MS])
    // Set forward to an hour short of it.
    at.wall = 1_000_000 + MAX_TIMER_MS + 32_400_000
    clock.now()
    expect(at.timers.map((timer) => timer.ms)).toEqual([3_600_000])
    at.wall += 3_600_000
    at.wake()
    expect(ran).toEqual(['far'])
  })

  it('sets its timer for a deadline the time of day is set to before the wait the timer was for', () => {
    const { at, ran, clock, note } = made()
    clock.after(5_000, note('w'))
    clock.until(1_000_000 + 3_600_000, note('d'))
    expect(at.set).toEqual([5_000])
    // Set forward until the deadline is as far off as the wait: the timer wakes in time for both.
    at.wall = 1_000_000 + 3_595_000
    clock.now()
    expect(at.set).toEqual([5_000])
    // And until it is a second off: the timer is set for it.
    at.wall += 4_000
    clock.now()
    expect(at.timers.map((timer) => timer.ms)).toEqual([1_000])
    at.wall += 1_000
    at.wake()
    expect(ran).toEqual(['d'])
    // Four of the wait's five seconds are left.
    expect(at.timers.map((timer) => timer.ms)).toEqual([4_000])
  })

  it('sees to a deadline the time of day was set past as another is asked for, though that one is not first', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_000 + 3_600_000, note('a'))
    // Set two hours forward, with the clock not having looked. It is `until` that looks.
    at.wall += 7_200_000
    clock.until(at.wall + 1, note('b'))
    expect(at.timers).toEqual([])
    expect(at.turns).toBe(1)
    at.settle()
    expect(ran).toEqual(['a'])
    expect(at.timers.map((timer) => timer.ms)).toEqual([1])
  })

  it('arms at most one timer in a single until() even when the time of day jumped forward toward an existing deadline', () => {
    const { at, clock, note } = made()
    clock.until(1_000_000 + 3_600_000, note('a'))
    expect(at.set).toEqual([3_600_000])
    // Wall jumps forward to 10s before `a`, and caller asks for an earlier deadline `b` (5s away): one timer (5s), no throwaway 10s timer.
    at.wall = 1_000_000 + 3_590_000
    clock.until(1_000_000 + 3_595_000, note('b'))
    expect(at.set).toEqual([3_600_000, 5_000])
    expect(at.timers.map((timer) => timer.ms)).toEqual([5_000])
  })

  it('tracks remaining timer budget by monotonic difference so large monotonic origins neither churn nor miss forward jumps', () => {
    // At 2**60 (ULP = 256 ms), adding `ms` to `monotonic()` rounds 150 up to 256 and 100 down to 0.
    const churn = made()
    churn.at.mono = 2 ** 60
    churn.clock.until(1_000_150, churn.note('a'))
    for (let i = 0; i < 5; i++) churn.clock.now()
    expect(churn.at.set).toEqual([150])

    const miss = made()
    miss.at.mono = 2 ** 60
    miss.clock.until(1_000_100, miss.note('a'))
    miss.at.wall = 1_000_090
    miss.clock.now()
    expect(miss.at.set).toEqual([100, 10])
  })

  it('reads monotonic() and wall() at most once in one operation, and neither where it has no use for it', () => {
    const at = world()
    let monoReads = 0
    let wallReads = 0
    const controller = new ClockController({
      ...at.sources,
      monotonic: () => { monoReads++; return at.sources.monotonic() },
      wall: () => { wallReads++; return at.sources.wall() },
    })
    const { clock } = controller

    // Head-changing after() reads monotonic() once and never reads wall().
    clock.after(100, () => {})
    expect([monoReads, wallReads]).toEqual([1, 0])

    // Asked the time with no deadline waiting, it reads wall() once and has no use for monotonic().
    monoReads = 0; wallReads = 0
    clock.now()
    expect([monoReads, wallReads]).toEqual([0, 1])

    // Each until() looks once: the moment it looked at, and the time of day it read then.
    monoReads = 0; wallReads = 0
    clock.until(1_000_500, () => {})
    clock.until(1_000_100, () => {})
    expect([monoReads, wallReads]).toEqual([2, 2])

    // Head-changing after() at a non-zero monotonic reading also reads monotonic() once when checking covered().
    const coveredMono = world()
    let coveredMonoReads = 0
    const coveredController = new ClockController({
      ...coveredMono.sources,
      monotonic: () => { coveredMonoReads++; return coveredMono.sources.monotonic() },
    })
    coveredController.clock.until(1_000_050, () => {})
    coveredMono.mono = 10
    coveredMonoReads = 0
    coveredController.clock.after(45, () => {})
    expect(coveredMonoReads).toBe(1)
    expect(coveredMono.set).toEqual([50])
    coveredController.close()

    // Non-head fractional waits and deadlines behind a rounded-up head do not re-arm the timer.
    const frac = made()
    frac.clock.after(10.1, () => {})
    frac.clock.after(10.5, () => {})
    expect(frac.at.set).toEqual([11])
    const fracD = made()
    fracD.clock.until(1_000_010.1, () => {})
    fracD.clock.until(1_000_010.5, () => {})
    expect(fracD.at.set).toEqual([11])

    // Cross-queue fractional timer-plan stability while both sources progress (and re-arming when genuinely earlier):
    // 1. Stationary earlier-in-same-ceil-bucket deadline (`10.05 < 10.1`, `ceil === 11`) leaves `11` armed.
    const sameBucket = made()
    sameBucket.clock.after(10.1, () => {})
    sameBucket.clock.until(1_000_010.05, () => {})
    expect(sameBucket.at.set).toEqual([11])
    sameBucket.controller.close()

    // 1b. Non-head `after()` behind a covered wait head, and non-head `until()` after a sub-SET_AFTER_MS wall jump, do not re-arm.
    const nonHeadAfter = made()
    nonHeadAfter.clock.after(10.1, () => {})
    nonHeadAfter.clock.after(10.05, () => {})
    nonHeadAfter.at.mono = 0.3
    nonHeadAfter.clock.after(9.76, () => {})
    expect(nonHeadAfter.at.set).toEqual([11])
    nonHeadAfter.controller.close()

    const nonHeadUntil = made()
    nonHeadUntil.at.mono = 0
    nonHeadUntil.at.wall = 0
    nonHeadUntil.clock.until(10, () => {})
    nonHeadUntil.at.wall = 1.5
    nonHeadUntil.clock.until(20, () => {})
    expect(nonHeadUntil.at.set).toEqual([10])
    nonHeadUntil.controller.close()

    // 2. Progressing wait -> later deadline (including nonzero `armedAt`), exact tie, and genuinely earlier re-arm.
    const progWait = made()
    progWait.at.mono = 10
    progWait.at.wall = 10
    progWait.clock.after(10.1, () => {})
    progWait.at.mono = 10.3
    progWait.at.wall = 10.3
    progWait.clock.until(20.2, () => {})
    progWait.clock.until(20.1, () => {})
    expect(progWait.at.set).toEqual([11])
    progWait.clock.until(20.0, () => {})
    expect(progWait.at.set).toEqual([11, 10])
    progWait.controller.close()

    // 3. Symmetric: progressing deadline -> later wait leaves the timer alone, genuinely earlier wait re-arms.
    const progDeadline = made()
    progDeadline.at.mono = 10
    progDeadline.at.wall = 10
    progDeadline.clock.until(20.1, () => {})
    progDeadline.at.mono = 10.3
    progDeadline.at.wall = 10.3
    progDeadline.clock.after(9.9, () => {})
    progDeadline.clock.after(9.8, () => {})
    expect(progDeadline.at.set).toEqual([11])
    progDeadline.clock.after(9.7, () => {})
    expect(progDeadline.at.set).toEqual([11, 10])
    progDeadline.controller.close()

    // 4. 1,000 progressing fractional deadlines behind an unchanged fractional wait cause zero timer replacements.
    const progLoop = made()
    progLoop.at.mono = 0
    progLoop.at.wall = 0
    progLoop.clock.after(10_000.1, () => {})
    for (let i = 1; i <= 1_000; i++) {
      const t = i + (0.9 - 0.0005 * i)
      progLoop.at.mono = t
      progLoop.at.wall = t
      progLoop.clock.until(10_000.8 - 0.0005 * i, () => {})
    }
    expect(progLoop.at.set).toEqual([10_001])
    expect(progLoop.controller.waiting()).toBe(1_001)
    progLoop.controller.close()

    // 5. An overdue armed timer does not swallow immediately-due work that requires a new turn.
    const overdue = made()
    overdue.at.mono = 0
    overdue.at.wall = 0
    overdue.clock.after(10, () => {})
    overdue.at.mono = 25
    overdue.at.wall = 25
    let dueWaitRan = false
    let dueDeadlineRan = false
    overdue.clock.after(0, () => { dueWaitRan = true })
    overdue.clock.until(25, () => { dueDeadlineRan = true })
    expect(overdue.at.turns).toBe(1)
    overdue.at.settle()
    expect(dueWaitRan).toBe(true)
    expect(dueDeadlineRan).toBe(true)
    overdue.controller.close()

    // When wall was set back, a new deadline head whose distance by wall exceeds armed.ms does not churn the timer.
    const setBack = made()
    setBack.clock.now()
    setBack.clock.after(100, () => {})
    setBack.at.wall = 500_000
    setBack.clock.until(1_000_050, () => {})
    expect(setBack.at.set).toEqual([100])

    // Asked the time while a deadline waits, it looks once, and sets no timer.
    monoReads = 0; wallReads = 0
    clock.now()
    expect([monoReads, wallReads]).toEqual([1, 1])
    expect(at.set).toEqual([100])

    // Head-changing until() that disarms an existing timer re-reads fresh monotonic() and wall() after external cancellation.
    monoReads = 0; wallReads = 0
    clock.until(1_000_050, () => {})
    expect([monoReads, wallReads]).toEqual([2, 2])

    // Early wake in next() -> arm() (no prior timer to disarm) reads each source at most once.
    monoReads = 0; wallReads = 0
    at.wake(-10)
    expect([monoReads, wallReads]).toEqual([1, 1])

    // Re-arming now() that disarms an existing timer re-reads wall() after external cancellation.
    monoReads = 0; wallReads = 0
    at.wall = 1_000_045
    clock.now()
    expect(wallReads).toBe(2)

    // Resume reads monotonic() once even with a wait queued.
    controller.suspend()
    monoReads = 0; wallReads = 0
    controller.resume()
    expect(monoReads).toBe(1)
    controller.close()
  })

  it('sets its timer by what the time of day reads once it is set back, and not by what it last said', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_100, note('a'))
    expect(at.timers.map((timer) => timer.ms)).toEqual([100])
    // Set back an hour. What `now` says stands still at 1 000 000, a hundred short, for the whole hour.
    at.wall = 1_000_000 - 3_600_000
    at.wake()
    expect(ran).toEqual([])
    expect(clock.now()).toBe(1_000_000)
    expect(at.timers.map((timer) => timer.ms)).toEqual([3_600_100])
    at.wall = 1_000_099
    at.wake()
    expect(ran).toEqual([])
    expect(at.timers.map((timer) => timer.ms)).toEqual([1])
    at.wall = 1_000_100
    at.wake()
    expect(ran).toEqual(['a'])
  })

  it('takes a deadline at or before what it last said to be due as it is asked, however far the time of day was set back', () => {
    const { at, ran, clock, note } = made()
    expect(clock.now()).toBe(1_000_000)
    at.wall = 400_000
    clock.until(1_000_000, note('at'))
    clock.until(900_000, note('before'))
    expect(at.timers).toEqual([])
    expect(at.turns).toBe(1)
    at.settle()
    expect(ran).toEqual(['at', 'before'])
    // One past what it said waits for the time of day to get there.
    clock.until(1_000_001, note('after'))
    expect(at.turns).toBe(0)
    expect(at.timers.map((timer) => timer.ms)).toEqual([600_001])
  })

  it('keeps a deadline waiting while the time of day reads as no time, by what it last said', () => {
    const { at, ran, controller, clock, note } = made()
    clock.until(1_000_100, note('a'))
    at.wall = Number.NaN
    at.wake()
    expect(ran).toEqual([])
    expect(at.timers.map((timer) => timer.ms)).toEqual([100])
    at.wall = Number.POSITIVE_INFINITY
    at.wake()
    expect(ran).toEqual([])
    expect(at.timers.map((timer) => timer.ms)).toEqual([100])
    expect(controller.waiting()).toBe(1)
    at.wall = 1_000_100
    at.wake()
    expect(ran).toEqual(['a'])
  })

  it('moves no wait when a deadline is seen to', () => {
    const { at, ran, clock, note } = made()
    clock.after(100, note('w'))
    clock.until(1_000_500, note('d'))
    at.wall += 3_600_000
    clock.now()
    at.settle()
    expect(ran).toEqual(['d'])
    expect(at.timers.map((timer) => timer.at)).toEqual([100])
    at.wall -= 7_200_000
    at.wake()
    expect(ran).toEqual(['d', 'w'])
  })
})

describe('calling off a deadline', () => {
  it('does not run what was called off, and sets its timer for what is then first', () => {
    const { at, ran, controller, clock, note } = made()
    const offA = clock.until(1_000_010, note('a'))
    clock.until(1_000_050, note('b'))
    clock.after(200, note('w'))
    offA()
    expect(controller.waiting()).toBe(2)
    expect(at.timers.map((timer) => timer.ms)).toEqual([50])
    at.wall = 1_000_050
    at.wake()
    expect(ran).toEqual(['b'])
    // What is left is the wait, a hundred and fifty of its two hundred to go.
    expect(at.timers.map((timer) => timer.ms)).toEqual([150])
  })

  it('leaves the timer as it is when what is called off was not first', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_010, note('a'))
    const offB = clock.until(1_000_030, note('b'))
    clock.until(1_000_020, note('c'))
    offB()
    expect(at.set).toEqual([10])
    at.wall = 1_000_030
    at.wake()
    at.settle()
    expect(ran).toEqual(['a', 'c'])
  })

  it('sets no timer once nothing waits, and does nothing called twice or after what it would call off has run', () => {
    const { at, ran, controller, clock, note } = made()
    const offA = clock.until(1_000_010, note('a'))
    offA()
    offA()
    expect(at.timers).toEqual([])
    expect(controller.waiting()).toBe(0)
    const offB = clock.until(1_000_010, note('b'))
    clock.until(1_000_010, note('c'))
    at.wall = 1_000_010
    at.wake()
    expect(ran).toEqual(['b'])
    // `b` has run, and what is first now is `c`: calling `b` off again must not take `c` with it.
    offB()
    expect(controller.waiting()).toBe(1)
    at.settle()
    expect(ran).toEqual(['b', 'c'])
  })

  it('does not run what is called off while it waits for its turn', () => {
    const { at, ran, clock, note } = made()
    const off = clock.until(999_999, note('a'))
    clock.until(999_999, note('b'))
    expect(at.turns).toBe(1)
    off()
    at.settle()
    expect(ran).toEqual(['b'])
  })

  it('does not run one called off after its time came, from the front of those that are due or from among them', () => {
    for (const [called, left] of [['a', ['b', 'c']], ['b', ['a', 'c']], ['c', ['a', 'b']]] as const) {
      const { at, ran, controller, clock, note } = made()
      const off = {
        a: clock.until(1_000_005, note('a')),
        b: clock.until(1_000_006, note('b')),
        c: clock.until(1_000_007, note('c')),
      }
      at.wall = 1_000_010
      clock.now()
      expect(at.turns).toBe(1)
      expect(at.timers).toEqual([])
      off[called]()
      expect(controller.waiting()).toBe(2)
      // Called off again, it takes nothing else with it.
      off[called]()
      expect(controller.waiting()).toBe(2)
      at.settle()
      expect(ran).toEqual(left)
    }
  })
})

describe('a deadline asked for as something runs', () => {
  it('takes what is asked for from inside what it runs, on a later turn and with one timer set', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_010, () => {
      ran.push('a')
      clock.until(1_000_000, note('past'))
      clock.until(1_000_400, note('later'))
      clock.until(1_000_300, note('sooner'))
      // It is ten past, and asking the time from inside what runs is not a turn of its own.
      expect(clock.now()).toBe(1_000_010)
    })
    at.wall = 1_000_010
    at.wake()
    expect(ran).toEqual(['a'])
    expect(at.set).toEqual([10])
    expect(at.turns).toBe(1)
    at.settle()
    expect(ran).toEqual(['a', 'past'])
    expect(at.set).toEqual([10, 290])
  })

  it('goes on to what waits after a deadline it ran threw, and hands on what was thrown', () => {
    const { at, ran, clock, note } = made()
    clock.until(1_000_010, () => { throw new Error('boom') })
    clock.until(1_000_010, note('b'))
    at.wall = 1_000_010
    expect(() => { at.wake() }).toThrow('boom')
    at.settle()
    expect(ran).toEqual(['b'])
  })
})

describe('a deadline and suspending the count', () => {
  it('does not hold a deadline back by a suspended span, and runs one whose time passed on resume', () => {
    const { at, ran, controller, clock, note } = made()
    clock.until(1_000_000 + 3_600_000, note('d'))
    clock.after(100, note('w'))
    at.mono = 40
    controller.suspend()
    expect(at.timers).toEqual([])
    // Nine hours asleep: the time of day went on, and the count did not.
    at.mono += 32_400_000
    at.wall += 32_400_000
    controller.resume()
    expect(at.timers).toEqual([])
    expect(at.turns).toBe(1)
    at.settle()
    expect(ran).toEqual(['d'])
    // Sixty are left of the wait's hundred.
    expect(at.timers.map((timer) => timer.ms)).toEqual([60])
    at.wake()
    expect(ran).toEqual(['d', 'w'])
  })

  it('runs nothing while suspended, whatever the time of day is and whoever asks it', () => {
    const { at, ran, controller, clock, note } = made()
    clock.until(1_000_010, note('a'))
    controller.suspend()
    at.wall = 1_000_500
    expect(clock.now()).toBe(1_000_500)
    clock.until(1_000_000, note('past'))
    expect(at.turns).toBe(0)
    expect(at.timers).toEqual([])
    expect(controller.waiting()).toBe(2)
    controller.resume()
    at.settle()
    // The time of `a` had come as the clock was asked the time, before `past` was asked for.
    expect(ran).toEqual(['a', 'past'])
  })

  it('takes a deadline whose time came while suspended to have become due as the count was suspended', () => {
    const { at, ran, controller, clock, note } = made()
    clock.until(1_000_000 + 3_600_000, note('d'))
    at.mono = 5
    clock.after(0, note('w'))
    at.mono = 7
    controller.suspend()
    // Two hours asleep. The wait was due before, and the deadline, asked first, became due meanwhile.
    at.mono += 7_200_000
    at.wall += 7_200_000
    controller.resume()
    at.settle()
    expect(ran).toEqual(['w', 'd'])

    // One asked for a time already come while suspended is due before one whose time comes later in the span,
    // and `after(0)` behaves identically — both before and during suspension, even at the same monotonic timestamp.
    const second = made()
    second.clock.until(1_000_010, second.note('d'))
    second.controller.suspend()
    second.clock.until(999_999, second.note('past'))
    second.at.mono = 100
    second.at.wall = 1_000_100
    second.controller.resume()
    second.at.settle()
    expect(second.ran).toEqual(['past', 'd'])

    const third = made()
    third.clock.until(1_000_010, third.note('d'))
    third.controller.suspend()
    third.clock.after(0, third.note('w'))
    third.at.mono = 100
    third.at.wall = 1_000_100
    third.controller.resume()
    third.at.settle()
    expect(third.ran).toEqual(['w', 'd'])

    const sameMono = made()
    sameMono.clock.until(1_000_010, sameMono.note('d'))
    sameMono.at.mono = 5
    sameMono.at.wall = 1_000_005
    sameMono.clock.after(0, sameMono.note('w'))
    sameMono.controller.suspend()
    sameMono.at.mono = 100
    sameMono.at.wall = 1_000_100
    sameMono.controller.resume()
    sameMono.at.settle()
    expect(sameMono.ran).toEqual(['w', 'd'])

    // `suspend()` takes a look when deadlines wait, so a deadline whose time comes while suspended cannot land earlier
    // than `suspend()` and overtake a wait that was already overdue before `suspend()`.
    const overdueBeforeSuspend = made()
    overdueBeforeSuspend.clock.until(1_000_000 + 3_600_000, overdueBeforeSuspend.note('d'))
    overdueBeforeSuspend.clock.after(8, overdueBeforeSuspend.note('w'))
    overdueBeforeSuspend.at.mono = 10
    overdueBeforeSuspend.at.wall = 1_000_010
    overdueBeforeSuspend.controller.suspend()
    overdueBeforeSuspend.at.mono += 7_200_000
    overdueBeforeSuspend.at.wall += 7_200_000
    overdueBeforeSuspend.controller.resume()
    overdueBeforeSuspend.at.settle()
    expect(overdueBeforeSuspend.ran).toEqual(['w', 'd'])
  })

  it('sets its timer on resume by the time of day as it is then', () => {
    const { at, ran, controller, clock, note } = made()
    clock.until(1_000_000 + 3_600_000, note('d'))
    controller.suspend()
    at.mono += 1_800_000
    at.wall += 1_800_000
    controller.resume()
    // Half an hour is left, though the count says none of it has passed.
    expect(at.timers.map((timer) => timer.ms)).toEqual([1_800_000])
    expect(clock.monotonic()).toBe(0)
    at.wall += 1_800_000
    at.wake()
    expect(ran).toEqual(['d'])
  })

  it('observes wall and admits reached deadlines on resume() even when a live or cancelled turn is already queued', () => {
    // 1. Dead turn left behind by a cancelled after(0): resume() still observes wall=200 and admits until(100).
    const deadTurn = made()
    deadTurn.at.wall = 0
    deadTurn.clock.until(100, deadTurn.note('d'))
    const cancelW = deadTurn.clock.after(0, deadTurn.note('w'))
    cancelW()
    deadTurn.controller.suspend()
    deadTurn.at.wall = 200
    deadTurn.controller.resume()
    deadTurn.at.wall = 0
    expect(deadTurn.at.turns).toBe(1)
    deadTurn.at.settle()
    expect(deadTurn.ran).toEqual(['d'])
    expect(deadTurn.clock.now()).toBe(200)
    expect(deadTurn.controller.waiting()).toBe(0)

    // 2. Live after(0) turn queued: resume() observes wall=200, queues no duplicate turn, and orders w before clamped d.
    const liveTurn = made()
    liveTurn.at.wall = 0
    liveTurn.clock.until(100, liveTurn.note('d'))
    liveTurn.clock.after(0, liveTurn.note('w'))
    liveTurn.controller.suspend()
    liveTurn.at.wall = 200
    liveTurn.controller.resume()
    liveTurn.at.wall = 0
    expect(liveTurn.at.turns).toBe(1)
    liveTurn.at.settle()
    expect(liveTurn.ran).toEqual(['w', 'd'])
    expect(liveTurn.clock.now()).toBe(200)
    expect(liveTurn.controller.waiting()).toBe(0)
  })
})

describe('a deadline and closing', () => {
  it('calls off every deadline on close, sets no timer, and throws ClockClosedError from until() before anything else', () => {
    const { at, ran, controller, clock, note } = made()
    const off = clock.until(1_000_010, note('a'))
    clock.until(999_000, note('past'))
    clock.after(5, note('w'))
    controller.close()
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
    off()
    expect(() => clock.until(1_000_020, note('late'))).toThrow(ClockClosedError)
    // Closed is said first, whatever the time of day reads.
    at.wall = Number.NaN
    expect(() => clock.until(1_000_020, note('late'))).toThrow(ClockClosedError)
    at.wall = 2_000_000
    expect(clock.now()).toBe(2_000_000)
    at.settle()
    expect(ran).toEqual([])
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
  })

  it('drops a deadline that was due when something it ran closed the clock', () => {
    const { at, ran, controller, clock, note } = made()
    clock.until(1_000_010, () => { ran.push('a'); controller.close() })
    clock.until(1_000_010, note('b'))
    at.wall = 1_000_010
    at.wake()
    at.settle()
    expect(ran).toEqual(['a'])
    expect(controller.waiting()).toBe(0)
  })
})

describe('suspending the count', () => {
  it('runs nothing while suspended, and counts nothing that passed until it resumes', () => {
    const { at, ran, controller, clock, note } = made()
    clock.after(100, note('a'))
    at.mono = 40
    controller.suspend()
    expect(at.timers).toEqual([])
    at.mono = 3_600_040
    controller.resume()
    // Sixty are left of its hundred.
    expect(at.timers.map((timer) => timer.ms)).toEqual([60])
    at.wake()
    expect(ran).toEqual(['a'])
  })

  it('counts what is asked for while suspended from when it resumes', () => {
    const { at, ran, controller, clock, note } = made()
    controller.suspend()
    at.mono = 500
    clock.after(100, note('a'))
    expect(at.timers).toEqual([])
    at.mono = 9_000
    controller.resume()
    expect(at.timers.map((timer) => timer.at)).toEqual([9_100])
    at.wake()
    expect(ran).toEqual(['a'])
  })

  it('does not run what was waiting for its turn when it suspended, until it resumes', () => {
    const { at, ran, controller, clock, note } = made()
    clock.after(0, note('a'))
    controller.suspend()
    at.settle()
    expect(ran).toEqual([])
    controller.resume()
    at.settle()
    expect(ran).toEqual(['a'])
  })

  it('does nothing suspended twice or resumed twice', () => {
    const { at, ran, controller, clock, note } = made()
    clock.after(100, note('a'))
    controller.resume()
    expect(at.set).toEqual([100])
    at.mono = 10
    controller.suspend()
    at.mono = 20
    controller.suspend()
    at.mono = 50
    controller.resume()
    controller.resume()
    // Forty passed while it was suspended, counted from the first suspend.
    expect(at.timers.map((timer) => timer.at)).toEqual([140])
    at.wake()
    expect(ran).toEqual(['a'])
  })

  it('keeps sub-ULP deadlines distinct and in exact order across large suspend spans without shifting the heap', () => {
    const { at, ran, controller, clock, note } = made()
    clock.after(2e-10, note('e0'))
    clock.after(1e-10, note('e1'))
    clock.after(3e-10, note('e2'))
    clock.after(1.5e-10, note('e3'))
    clock.after(0, note('e4'))
    controller.suspend()
    at.mono = 1e7
    controller.resume()
    // Deadlines stay on active monotonic time: only e4 (0 ms) is due immediately; the sub-ULP waits remain distinct.
    at.settle()
    expect(ran).toEqual(['e4'])
    expect(controller.waiting()).toBe(4)
    at.wake()
    at.settle()
    expect(ran).toEqual(['e4', 'e1', 'e3', 'e0', 'e2'])
    expect(controller.waiting()).toBe(0)
  })
})

describe('closing and controller separation', () => {
  it('clears pending work and timers on close, throws ClockClosedError from after(), ignores suspend/resume/turns, and is idempotent', () => {
    const { at, ran, controller, clock, note } = made()
    const offA = clock.after(10, note('a'))
    clock.after(0, note('zero'))
    controller.suspend()
    controller.close()
    controller.close()
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
    // Calling an old cancel handle or suspending/resuming after close are no-ops; scheduling throws ClockClosedError.
    offA()
    expect(() => clock.after(5, note('late'))).toThrow(ClockClosedError)
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
    controller.suspend()
    controller.resume()
    at.settle()
    expect(ran).toEqual([])
    expect(controller.waiting()).toBe(0)
    expect(at.timers).toEqual([])
  })

  it('rejects pending and later sleeps with ClockClosedError on close and removes their abort listeners', async () => {
    const { at, controller, clock } = made()
    const abort = new AbortController()
    const remove = vi.spyOn(abort.signal, 'removeEventListener')
    const waiting = clock.sleep(100, { signal: abort.signal })
    controller.close()
    await expect(waiting).rejects.toSatisfy((error: unknown) =>
      error instanceof ClockClosedError && error.name === 'ClockClosedError' && error.message === 'The clock is closed; nothing new may be asked of it',
    )
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    await expect(clock.sleep(10)).rejects.toBeInstanceOf(ClockClosedError)
    expect(at.timers).toEqual([])
  })

  it('separates ClockController from Clock both at compile time and at runtime', async () => {
    const { at, ran, controller, note } = made()
    const host: ClockController = controller
    const consumer: Clock = host.clock
    // Controller methods are bound so they can be passed directly as event listeners (e.g. powerMonitor.on).
    const { suspend, resume, close, waiting } = host
    expect(waiting()).toBe(0)
    suspend()
    resume()
    expect(Object.isFrozen(consumer)).toBe(true)
    expect(Object.keys(consumer).sort()).toEqual(['after', 'monotonic', 'now', 'sleep', 'until'])
    expect('close' in consumer).toBe(false)
    expect('suspend' in consumer).toBe(false)
    expect('resume' in consumer).toBe(false)
    expect('waiting' in consumer).toBe(false)
    expect('clock' in consumer).toBe(false)
    // A minimal consumer Clock fake requires no lifecycle methods.
    const fake: Clock = {
      now: () => 0,
      monotonic: () => 0,
      after: () => () => {},
      until: () => () => {},
      sleep: async () => {},
    }
    expect(fake.now()).toBe(0)
    expect(fake.monotonic()).toBe(0)
    // A ClockController cannot be passed where a Clock is expected.
    // @ts-expect-error ClockController is not a Clock; pass controller.clock instead.
    const leaked: Clock = host
    void leaked
    // @ts-expect-error Consumer Clock does not expose host lifecycle controls.
    void consumer.close
    // @ts-expect-error Consumer Clock does not expose host lifecycle controls.
    void consumer.suspend
    // @ts-expect-error Consumer Clock does not expose host lifecycle controls.
    void consumer.resume
    // @ts-expect-error Consumer Clock does not expose host inspection controls.
    void consumer.waiting
    expect(consumer.now()).toBe(1_000_000)
    consumer.after(10, note('via-clock'))
    const nap = consumer.sleep(20)
    at.wake()
    expect(ran).toEqual(['via-clock'])
    at.wake()
    await nap
    close()
    expect(() => consumer.after(1, note('after-close'))).toThrow(ClockClosedError)
    await expect(consumer.sleep(1)).rejects.toBeInstanceOf(ClockClosedError)
  })
})

describe('on the real time and timers', () => {
  it('runs what is due, in order, each in a turn of its own, and not what was called off', async () => {
    const controller = new ClockController()
    const { clock } = controller
    try {
      const ran: string[] = []
      let turnsOver = 0
      clock.after(0, () => { ran.push('at once'); void Promise.resolve().then(() => { turnsOver++ }) })
      clock.after(0, () => { ran.push(`after ${turnsOver}`) })
      clock.after(50, () => { ran.push('second') })
      clock.after(10, () => { ran.push('first') })
      clock.after(30, () => { ran.push('never') })()
      const before = clock.now()
      const beforeMono = clock.monotonic()
      await clock.sleep(80)
      expect(ran).toEqual(['at once', 'after 1', 'first', 'second'])
      expect(clock.now()).toBeGreaterThanOrEqual(before)
      expect(clock.monotonic() - beforeMono).toBeGreaterThanOrEqual(80)
      expect(Math.abs(clock.now() - Date.now())).toBeLessThan(5_000)
    } finally {
      controller.close()
    }
  })

  it('runs a deadline once the real time of day reaches it, one already reached on a later turn, and not one called off', async () => {
    const controller = new ClockController()
    const { clock } = controller
    try {
      const ran: string[] = []
      const start = clock.now()
      clock.until(start + 40, () => { ran.push(`later, and ${clock.now() >= start + 40 ? 'not early' : 'early'}`) })
      clock.until(start - 1_000, () => { ran.push('past') })
      clock.until(start + 20, () => { ran.push('never') })()
      clock.after(10, () => { ran.push('wait') })
      expect(ran).toEqual([])
      expect(controller.waiting()).toBe(3)
      await clock.sleep(80)
      expect(ran).toEqual(['past', 'wait', 'later, and not early'])
      expect(controller.waiting()).toBe(0)
    } finally {
      controller.close()
    }
  })

  it('runs a deadline for the time it is before a wait for no time asked after it, every time', async () => {
    for (let round = 0; round < 50; round++) {
      const controller = new ClockController()
      const { clock } = controller
      try {
        const ran: string[] = []
        await new Promise<void>((resolve) => {
          clock.until(clock.now(), () => { ran.push('d') })
          clock.after(0, () => { ran.push('w'); resolve() })
        })
        expect(ran).toEqual(['d', 'w'])
      } finally {
        controller.close()
      }
    }
  })

  it('leaves no timer set once what it was for is called off or the clock is closed', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const controller = new ClockController()
    const off = controller.clock.after(60_000, () => {})
    expect(vi.getTimerCount()).toBe(1)
    off()
    expect(vi.getTimerCount()).toBe(0)
    controller.clock.after(60_000, () => {})
    expect(vi.getTimerCount()).toBe(1)
    controller.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.skipIf(typeof setImmediate !== 'function')('takes its turns from setImmediate where there is one, and cancels pending immediates on close()', async () => {
    const realSet = setImmediate
    const realClear = clearImmediate
    let asked = 0
    let cleared = 0
    vi.stubGlobal('setImmediate', (run: () => void) => { asked++; return realSet(run) })
    vi.stubGlobal('clearImmediate', (handle: ReturnType<typeof setImmediate>) => { cleared++; return realClear(handle) })
    const controller = new ClockController()
    try {
      await controller.clock.sleep(0)
      expect(asked).toBe(1)
      expect(cleared).toBe(0)
      // A pending immediate queued when close() runs is cleared immediately.
      controller.clock.after(0, () => {})
      controller.close()
      expect(cleared).toBe(1)
      // Closing again does not double-clear.
      controller.close()
      expect(cleared).toBe(1)
    } finally {
      controller.close()
    }
  })

  it.skipIf(typeof setImmediate === 'function')('runs unstubbed in a real browser window via MessageChannel, performance.now(), setTimeout, and AbortSignal', async () => {
    expect(typeof setImmediate).toBe('undefined')
    const controller = new ClockController()
    const { clock } = controller
    try {
      const ran: string[] = []
      let microtasks = 0
      clock.after(0, () => { ran.push('zero-1'); void Promise.resolve().then(() => { microtasks++ }) })
      clock.after(0, () => { ran.push(`zero-2 after ${microtasks}`) })
      clock.after(15, () => { ran.push('delayed') })
      const abort = new AbortController()
      const aborted = clock.sleep(5_000, { signal: abort.signal })
      abort.abort(new Error('browser-abort'))
      await expect(aborted).rejects.toThrow('browser-abort')
      await clock.sleep(35)
      expect(ran).toEqual(['zero-1', 'zero-2 after 1', 'delayed'])
      expect(controller.waiting()).toBe(0)
    } finally {
      controller.close()
    }
  })

  it('takes its turns from a message channel where there is no setImmediate, refs around turns and unrefs when idle, reuses it, and closes it on close()', async () => {
    vi.stubGlobal('setImmediate', undefined)
    const RealMessageChannel = MessageChannel
    let created = 0
    let port1Closed = 0
    let port2Closed = 0
    let refCalled = 0
    let unrefCalled = 0
    let includeRefUnref = true
    let lastPort1: { onmessage: unknown } | undefined
    vi.stubGlobal('MessageChannel', class {
      port1: { onmessage: (() => void) | null; close: () => void; ref?: () => void; unref?: () => void }
      port2: InstanceType<typeof RealMessageChannel>['port2']
      constructor() {
        created++
        const real = new RealMessageChannel()
        const realPort1 = real.port1 as unknown as { onmessage: (() => void) | null; close: () => void; ref?: () => void; unref?: () => void }
        const close1 = real.port1.close.bind(real.port1)
        const close2 = real.port2.close.bind(real.port2)
        real.port2.close = () => { port2Closed++; close2() }
        const wrapped: { onmessage: (() => void) | null; close: () => void; ref?: () => void; unref?: () => void } = {
          get onmessage() { return realPort1.onmessage },
          set onmessage(fn) { realPort1.onmessage = fn },
          close: () => { port1Closed++; close1() },
        }
        if (includeRefUnref) {
          wrapped.ref = () => { refCalled++; realPort1.ref?.() }
          wrapped.unref = () => { unrefCalled++; realPort1.unref?.() }
        }
        this.port1 = wrapped
        this.port2 = real.port2
        lastPort1 = wrapped
      }
    })
    const controller = new ClockController()
    const ran: string[] = []
    let turnsOver = 0
    controller.clock.after(0, () => { ran.push('a'); void Promise.resolve().then(() => { turnsOver++ }) })
    controller.clock.after(0, () => { ran.push(`b after ${turnsOver}`) })
    controller.clock.after(0, () => { ran.push('c') })
    await controller.clock.sleep(20)
    expect(ran).toEqual(['a', 'b after 1', 'c'])
    expect(created).toBe(1)
    expect(refCalled).toBeGreaterThanOrEqual(3)
    expect(unrefCalled).toBe(refCalled)
    const refsAfterFirst = refCalled
    controller.close()
    expect(lastPort1?.onmessage).toBeNull()
    expect(port1Closed).toBe(1)
    expect(port2Closed).toBe(1)
    // Closing twice does not double-close ports; closing an unused clock creates no channel.
    controller.close()
    expect(port1Closed).toBe(1)
    const unused = new ClockController()
    unused.close()
    expect(created).toBe(1)
    // Browser MessagePort lacks ref()/unref(): the channel still works cleanly without them.
    includeRefUnref = false
    const browserLike = new ClockController()
    await browserLike.clock.sleep(0)
    browserLike.close()
    expect(created).toBe(2)
    expect(refCalled).toBe(refsAfterFirst)
    expect(unrefCalled).toBe(refsAfterFirst)
  })
})

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
