// A clock held to what a clock is with nothing about how: a list of things, each with the moment it is due, a wait
// on the count and a deadline on the time of day. Runs drawn from a seed ask for both, call them off (including
// re-entrantly), suspend and resume the count, throw from callbacks, set the time of day forward and back and to no
// time at all, wake the clock on time, late, very late and early (including sub-ms jitter), fire stale cancelled
// timers, and close the clock — checking every invariant after every step.
//
// What the clock has seen of the time of day is watched from outside it, at the source it reads: a deadline is held to
// what the clock itself could know. The spec asks the clock the time only as one of the things done, so the time of
// day is often set with the clock not having looked, and a deadline is asked for with nothing having looked first.
import { describe, expect, it } from 'vitest'
import { ClockController, ClockClosedError, MAX_TIMER_MS, type ClockSources } from '../src/index.ts'
import { world } from './support/world.ts'

/** Numbers drawn from a seed: the same seed, the same draws. */
const seeded = (seed: number) => {
  let state = seed >>> 0
  const next = (): number => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  return { int: (below: number): number => Math.floor(next() * below), pick: <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]! }
}

/** A wait, due at a moment on the count, or a deadline, due at a time of day. */
type Thing = {
  readonly id: number
  readonly kind: 'wait' | 'deadline'
  readonly due: number
  /** For a deadline, what the clock had seen of the time of day once it was asked for. */
  known?: number
  /** For a deadline whose time the clock has seen come: the moment on the count it became due, and its place among those. */
  since?: number
  place?: number
  state: 'waits' | 'ran' | 'off'
  off(): void
}

/** One run: `steps` things done, drawn from `seed`, and then everything left let run. Throws for the first thing that does not hold. */
const run = (seed: number, steps: number): { ran: number; deadlines: number; hops: number } => {
  const random = seeded(seed)
  const at = world()
  /** The latest finite time of day the clock has read: what it says the time is, and what a deadline is due by. */
  let seen: number | undefined
  /**
   * What the clock read of the time of day last, and what it had read and seen, what `monotonic()` read, and how many
   * things had been asked for, when it set the timer that is set.
   */
  let read = Number.NaN
  let armed = { read: Number.NaN, seen: undefined as number | undefined, mono: 0, asked: 0 }
  const sources: ClockSources = {
    ...at.sources,
    wall: () => {
      const mono = clock.monotonic()
      read = at.sources.wall()
      if (Number.isFinite(read)) seen = seen === undefined ? read : Math.max(seen, read)
      // The clock has looked. Every deadline whose time has come by what it has seen became due as long before this
      // look as the time of day is past its time, and no earlier than the look before, when it was not yet due.
      // They are due in the order of their times, behind those whose time had come already.
      const come = waits()
        .filter((thing) => thing.kind === 'deadline' && thing.known !== undefined && thing.since === undefined && thing.due <= seen!)
        .sort((a, b) => a.due - b.due || a.id - b.id)
      for (const thing of come) {
        thing.since = Math.max(looked, mono - (seen! - thing.due))
        thing.place = places++
      }
      looked = mono
      return read
    },
    timer: (ms, run) => {
      armed = { read, seen, mono: clock.monotonic(), asked: things.length }
      return at.sources.timer(ms, run)
    },
  }
  const things: Thing[] = []
  /** The count as the clock last looked at the time of day, and how many deadlines it has seen the time of come. */
  let looked = 0
  let places = 0
  const controller = new ClockController(sources)
  const { clock } = controller
  const did: string[] = []
  /** The time of day where it reads as one; `at.wall` is this, or no time at all while `broken`. */
  let wall = at.wall
  let broken = false
  let stopped: number | undefined
  let suspendedTotal = 0
  let lastMono = Number.NEGATIVE_INFINITY
  /** What ran in the turn under way. */
  let inTurn = 0
  let lastSaid = Number.NEGATIVE_INFINITY
  const holds = (held: boolean, what: string): void => { if (!held) throw new Error(`${what}\nseed ${seed}, after:\n  ${did.slice(-12).join('\n  ')}`) }
  const waits = (): Thing[] => things.filter((thing) => thing.state === 'waits')
  /** The first of a kind: the earliest due, and of those the one asked for first. A deadline whose time has come is not one of its kind any more. */
  const firstOf = (kind: Thing['kind']): Thing | undefined => waits().reduce<Thing | undefined>((best, thing) => (thing.kind === kind && thing.since === undefined && (!best || thing.due < best.due) ? thing : best), undefined)
  /**
   * The one that is to run next, where anything is due. The first wait is due once the count reaches it. The deadlines
   * whose time has come are due in the order it came. Of the first of each, the one that became due first runs, and
   * of two that became due at the same moment, the one asked for first.
   */
  const next = (): Thing | undefined => {
    const wait = firstOf('wait')
    const deadline = waits().filter((thing) => thing.since !== undefined).sort((a, b) => a.place! - b.place!)[0]
    const waitDue = wait !== undefined && wait.due <= clock.monotonic()
    if (!deadline) return waitDue ? wait : undefined
    if (!waitDue) return deadline
    return deadline.since! < wait.due || (deadline.since === wait.due && deadline.id < wait.id) ? deadline : wait
  }

  /** What a thing does as it runs, having checked that it may: re-entrant asks, cancels, suspends, and throws. */
  const ran = (thing: Thing) => (): void => {
    holds(thing.state === 'waits', `${thing.id} ran, and it had ${thing.state === 'ran' ? 'run already' : 'been called off'}`)
    holds(stopped === undefined, `${thing.id} ran while suspended`)
    if (thing.kind === 'wait') holds(clock.monotonic() >= thing.due, `${thing.id} ran at ${clock.monotonic()}, before it was due at ${thing.due}`)
    else holds(seen! >= thing.due, `${thing.id} ran with the time of day seen to be ${seen}, before its time of ${thing.due}`)
    holds(next() === thing, `${thing.id} ran ahead of ${next()?.id}, which became due first`)
    holds(++inTurn === 1, `${thing.id} ran in a turn something else had run in`)
    thing.state = 'ran'
    const action = random.int(12)
    if (action < 2) {
      ask(random.pick([0, 0, 3, 40]))
    } else if (action === 2) {
      const other = random.pick(waits().length ? waits() : [undefined])
      if (other) { other.off(); other.state = 'off' }
    } else if (action === 3) {
      controller.suspend()
      stopped = at.mono
    } else if (action === 4) {
      throw new Error(`boom-${thing.id}`)
    } else if (action < 7) {
      askUntil(random.pick([-5, 0, 0, 3, 40]))
    }
  }

  const ask = (ms: number): void => {
    const thing: Thing = { id: things.length, kind: 'wait', due: clock.monotonic() + Math.max(0, ms), state: 'waits', off: () => {} }
    things.push(thing)
    thing.off = clock.after(ms, ran(thing))
  }
  /**
   * A deadline, for a time this far from what the clock will say the time is once it looks: before it, at it, or
   * after. The clock is not asked: it is `until` that looks.
   */
  const askUntil = (from: number): void => {
    if (seen === undefined && broken) {
      let threwRange = false
      try { clock.until(0, () => {}) } catch (error) { threwRange = error instanceof RangeError }
      holds(threwRange, 'until() with no time of day read yet must throw RangeError')
      return
    }
    const thing: Thing = { id: things.length, kind: 'deadline', due: (broken ? seen! : Math.max(seen ?? wall, wall)) + from, state: 'waits', off: () => {} }
    things.push(thing)
    thing.off = clock.until(thing.due, ran(thing))
    thing.known = Number.isFinite(read) ? read : seen!
    // One for a time that had come already is due from where it was asked, behind those whose time had come before.
    if (thing.due <= seen!) {
      thing.since = clock.monotonic()
      thing.place = places++
    }
  }
  /** A turn of the spec's own: what it does is not what a clock ran. */
  const turn = (what: string, go: () => void): void => {
    did.push(`${what} (at ${at.mono}${stopped === undefined ? '' : ', suspended'})`)
    inTurn = 0
    try { go() } catch (error) {
      if (!(error instanceof Error && error.message.startsWith('boom-'))) throw error
    }
  }
  const check = (): void => {
    const live = waits()
    holds(controller.waiting() === live.length, `waiting() is ${controller.waiting()}, expected ${live.length}`)
    holds(at.timers.length <= 1, `${at.timers.length} timers are set`)
    for (const ms of at.set) holds(ms > 0 && ms <= MAX_TIMER_MS, `a timer was set for ${ms}`)
    const mono = clock.monotonic()
    const expectedMono = (stopped ?? at.mono) - suspendedTotal
    holds(mono >= lastMono, `monotonic() went back from ${lastMono} to ${mono}`)
    // Tolerance is for this oracle's `raw - suspendedTotal` rounding, not slack in the clock.
    holds(Math.abs(mono - expectedMono) <= 1e-6, `monotonic() is ${mono}, expected ${expectedMono}`)
    lastMono = mono
    const due = next()
    if (stopped !== undefined) {
      holds(at.timers.length === 0, 'a timer is armed while suspended')
    } else if (at.turns === 0) {
      // At rest: nothing the clock could know to be due is left waiting, and the timer is for the first of what is
      // not, or as far as one goes. A deadline's share of it is counted from what the time of day read as the timer
      // was set, where it read as a time, and from what the clock had seen where it did not; and for a deadline
      // asked for since, with the timer left as it was, from what the clock had seen as it was asked.
      holds(!due, `${due?.id} was due at ${due?.due} and is left waiting at ${mono}, the time of day seen to be ${seen}`)
      holds(at.timers.length === (live.length ? 1 : 0), `${at.timers.length} timers are set with ${live.length} things waiting`)
      const timer = at.timers[0]
      if (timer) {
        // The first of each kind is all the timer is for: what is behind it is due no sooner. Where monotonic time
        // ticked without firing the timer, the timer's original `ms` was computed against `armed.mono`.
        const firsts = [firstOf('wait'), firstOf('deadline')].filter((thing) => thing !== undefined)
        const lefts = firsts.map((thing) => thing.kind === 'wait'
          ? thing.due - armed.mono
          : thing.due - (thing.id >= armed.asked ? thing.known! : Number.isFinite(armed.read) ? armed.read : armed.seen!))
        const expectedDelay = Math.min(Math.ceil(Math.min(...lefts)), MAX_TIMER_MS)
        const coveredNewHead = firsts.some((thing) => thing.id >= armed.asked)
        if (mono === armed.mono && !coveredNewHead) {
          holds(timer.ms === expectedDelay, `the timer is for ${timer.ms}, expected ${expectedDelay}`)
        } else if (mono === armed.mono) {
          holds(timer.ms <= expectedDelay, `the timer is for ${timer.ms}, late for ${expectedDelay}`)
        } else {
          const wait = firstOf('wait')
          if (wait) holds(timer.at - at.mono <= Math.ceil(wait.due - mono), `timer remaining ${timer.at - at.mono} exceeds wait ${wait.due - mono}`)
          const deadline = firstOf('deadline')
          if (deadline && deadline.id >= armed.asked) {
            const deadlineBound = Math.min(Math.ceil(deadline.due - deadline.known!), MAX_TIMER_MS)
            holds(timer.at - at.mono <= deadlineBound, `timer remaining ${timer.at - at.mono} exceeds deadline ${deadlineBound}`)
          }
        }
      }
    } else {
      holds(at.timers.length === 0, 'a timer is set while something due waits for its turn')
    }
  }
  /** Asks the clock the time: it says the latest it has been, and that is all it has seen of it. */
  const askTime = (): void => {
    if (seen === undefined && broken) {
      let threwRange = false
      try { clock.now() } catch (error) { threwRange = error instanceof RangeError }
      holds(threwRange, 'now() with no time of day read yet must throw RangeError')
      return
    }
    const said = clock.now()
    holds(said === seen, `the time is said to be ${said}, and the clock has seen ${seen}`)
    holds(said >= lastSaid, `the time went back from ${lastSaid} to ${said}`)
    lastSaid = said
    // Asked the time, the clock is told all there is to tell of the time of day being set: its timer is not left to
    // wake two milliseconds or more after the first deadline is due, as the time of day reads.
    const timer = at.timers[0]
    const deadline = firstOf('deadline')
    if (timer && deadline && !broken) {
      const late = timer.at - at.mono - (deadline.due - at.wall)
      holds(late < 2, `asked the time, the timer is left to wake ${late} after ${deadline.id} is due`)
    }
  }

  /** Sets the time of day, as a time or as none. */
  const setWall = (to: number, isBroken: boolean): void => {
    wall = to
    broken = isBroken
    at.wall = broken ? random.pick([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) : wall
  }

  // As it starts: nothing waits, and the clock has not read the time of day yet (so `until` may be first to look).
  check()
  for (let step = 0; step < steps; step++) {
    const what = random.int(20)
    if (what === 19) {
      // Advance monotonic time partway through an armed timer without firing it, exercising remaining-budget checks.
      const timer = at.timers[0]
      if (timer && timer.at - at.mono > 1) {
        const dt = Math.min(Math.floor((timer.at - at.mono) / 2), 1_000)
        if (dt > 0) turn(`ticked ${dt} without waking`, () => { at.mono += dt; if (random.int(2)) setWall(wall + dt, broken) })
      }
    } else if (what >= 17) {
      turn('asked the time', () => { askTime() })
    } else if (what >= 13) {
      if (what < 16) {
        const from = random.pick([-5, 0, 0, 0.4, 1, 5, 20, 100, 1_000, 3_600_000, MAX_TIMER_MS + 7])
        turn(`asked for the time of day ${from} from now`, () => { askUntil(from) })
      } else {
        turn(broken ? 'the time of day reads as a time again' : 'the time of day reads as no time', () => { setWall(wall, !broken) })
      }
    } else if (what < 4) {
      const ms = random.pick([0, 0, 0.4, 1, 5, 5, 20, 100, 1_000, -3, MAX_TIMER_MS + 7, MAX_TIMER_MS * 3])
      turn(`asked for ${ms}`, () => { ask(ms) })
    } else if (what < 6) {
      const thing = random.pick(things.length ? things : [undefined])
      if (thing) turn(`called off ${thing.id}`, () => { thing.off(); if (thing.state === 'waits') thing.state = 'off' })
    } else if (what < 9) {
      if (at.timers.length === 1) {
        const late = random.pick([0, 0, 0, 0.3, 1, 7, 60_000, MAX_TIMER_MS, -0.4, -1, -4])
        turn(`woke ${late} late`, () => { at.wake(late) })
      }
    } else if (what < 10) {
      turn('a turn', () => { at.turn() })
    } else if (what < 11) {
      turn('the time of day was set', () => { setWall(wall + random.pick([1, 5, 500, -500, -86_400_000, 3_600_000]), broken) })
    } else if (what < 12) {
      if (at.cancelled.length > 0) {
        const stale = random.pick(at.cancelled)
        turn('spurious stale wakeup', () => { stale() })
      }
    } else if (stopped === undefined) {
      turn('suspended', () => { controller.suspend(); stopped = at.mono })
    } else {
      turn('resumed', () => {
        at.mono += random.pick([0, 1, 30_000, 3_600_000])
        suspendedTotal += at.mono - stopped!
        stopped = undefined
        controller.resume()
      })
    }
    check()
    // Mostly, everything due is let run before the next thing is done; sometimes it is left waiting for its turn.
    if (random.int(3)) while (at.turns) { turn('a turn', () => { at.turn() }); check() }
  }

  // Every 10th run closes mid-flight and verifies nothing fires and after() throws ClockClosedError; the rest drain to completion.
  if (seed % 10 === 0) {
    turn('closed', () => {
      if (stopped !== undefined) {
        suspendedTotal += at.mono - stopped
        stopped = undefined
      }
      controller.close()
    })
    holds(clock.monotonic() >= lastMono, `monotonic() went back on close from ${lastMono} to ${clock.monotonic()}`)
    holds(Math.abs(clock.monotonic() - (at.mono - suspendedTotal)) <= 1e-6, `monotonic() mismatch after close`)
    holds(controller.waiting() === 0, `waiting() after close is ${controller.waiting()}`)
    holds(at.timers.length === 0, `timers after close: ${at.timers.length}`)
    let threwClosed = false
    try { clock.after(1, () => {}) } catch (error) { threwClosed = error instanceof ClockClosedError }
    holds(threwClosed, 'after() on a closed clock did not throw ClockClosedError')
    threwClosed = false
    try { clock.until(1, () => {}) } catch (error) { threwClosed = error instanceof ClockClosedError }
    holds(threwClosed, 'until() on a closed clock did not throw ClockClosedError')
    const ranBefore = things.filter((thing) => thing.state === 'ran').length
    at.settle()
    holds(things.filter((thing) => thing.state === 'ran').length === ranBefore, 'something ran after close')
    return { ran: ranBefore, deadlines: 0, hops: 0 }
  }

  // Everything left runs, in the end, however far off it is: the time of day reads as a time, and goes on as the count does.
  turn('the time of day reads as a time', () => { setWall(wall, false) })
  check()
  let hops = 0
  for (;;) {
    if (stopped !== undefined) {
      turn('resumed', () => {
        suspendedTotal += at.mono - stopped!
        stopped = undefined
        controller.resume()
      })
      check()
    }
    while (at.turns) { turn('a turn', () => { at.turn() }); check() }
    if (stopped !== undefined) continue
    if (!at.timers.length) break
    hops++
    holds(hops < 10_000, 'still waking after 10 000 timers')
    turn('woke on time', () => { setWall(wall + at.timers[0]!.ms, false); at.wake() })
    check()
  }
  holds(waits().length === 0, `${waits().map((thing) => thing.id).join(', ')} never ran`)
  holds(controller.waiting() === 0, `waiting() at end is ${controller.waiting()}`)
  const done = things.filter((thing) => thing.state === 'ran')
  return { ran: done.length, deadlines: done.filter((thing) => thing.kind === 'deadline').length, hops }
}

describe('a clock, under runs drawn from a seed', () => {
  it('runs nothing early, twice, out of turn, called off, while suspended, or after close, runs everything in the end, and keeps one timer for what is first', () => {
    let ran = 0
    let deadlines = 0
    for (let seed = 1; seed <= 400; seed++) {
      const did = run(seed, 80)
      ran += did.ran
      deadlines += did.deadlines
    }
    // The runs do something: thousands of things ran across them, and of those, well over a thousand deadlines.
    expect(ran).toBeGreaterThan(4_000)
    expect(deadlines).toBeGreaterThan(1_000)
  })
})
