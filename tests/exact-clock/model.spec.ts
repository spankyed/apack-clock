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
import { ClockController, ClockClosedError, MAX_TIMER_MS, type ClockSources } from '../../src/exact-clock/index.ts'
import { world } from './support/world.ts'
/**
 * Independent exact arithmetic for this oracle. Numbers are decoded through their finite base-2 strings into
 * reduced rational pairs, rather than through the implementation's binary64 bit codec or fixed-point units.
 * The generator below stays far inside finite Number range, so Number(numerator) / Number(denominator), whose
 * denominator is a power of two, is a valid nearest-even projection without intermediate overflow/underflow.
 */
interface Rational { readonly n: bigint; readonly d: bigint }
const ratio = (n: bigint, d = 1n): Rational => {
  let a = n < 0n ? -n : n
  let b = d
  while (b !== 0n) { const next = a % b; a = b; b = next }
  return { n: n / a, d: d / a }
}
const exact = (value: number): Rational => {
  if (!Number.isFinite(value)) throw new Error('The reference model expects a finite sample')
  const [whole, fraction = ''] = Math.abs(value).toString(2).split('.')
  const magnitude = BigInt(`0b${whole!}${fraction}`)
  return ratio(value < 0 ? -magnitude : magnitude, 1n << BigInt(fraction.length))
}
const plus = (a: Rational, b: Rational): Rational => ratio(a.n * b.d + b.n * a.d, a.d * b.d)
const minus = (a: Rational, b: Rational): Rational => ratio(a.n * b.d - b.n * a.d, a.d * b.d)
const compare = (a: Rational, b: Rational): number => {
  const difference = a.n * b.d - b.n * a.d
  return difference < 0n ? -1 : difference > 0n ? 1 : 0
}
const project = (value: Rational): number => Number(value.n) / Number(value.d)
const ceiling = (value: Rational): bigint => value.n / value.d + (value.n > 0n && value.n % value.d !== 0n ? 1n : 0n)
const zero = ratio(0n)
const timerCeiling = (value: Rational): number => {
  const ms = ceiling(value)
  return Number(ms < BigInt(MAX_TIMER_MS) ? ms : BigInt(MAX_TIMER_MS))
}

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
  readonly due: Rational
  /** Unique position in the single `(dueAt, order)` strict total order. */
  order: number
  /** For a deadline, what the clock had seen of the time of day once it was asked for. */
  known?: number
  /** For a deadline whose time the clock has seen come: the moment on the count it became due. */
  since?: Rational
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
   * What the clock read of the time of day last, what it had read and seen, independently modeled active time,
   * the raw host sample, and how many things had been asked for, when it set the timer that is set.
   */
  let read = Number.NaN
  let armed = { read: Number.NaN, seen: undefined as number | undefined, mono: zero, raw: 0, asked: 0 }
  const sources: ClockSources = {
    ...at.sources,
    wall: () => {
      const mono = active()
      read = at.sources.wall()
      if (Number.isFinite(read)) seen = seen === undefined ? read : Math.max(seen, read)
      // The clock has looked. Every deadline whose time has come by what it has seen gets a fixed active-monotonic
      // due moment; clamped deadlines receive fresh orders in wall-time order behind entries already due at `looked`.
      const come = waits()
        .filter((thing) => thing.kind === 'deadline' && thing.known !== undefined && thing.since === undefined && compare(thing.due, exact(seen!)) <= 0)
        .sort((a, b) => compare(a.due, b.due) || a.order - b.order)
      for (const thing of come) {
        const projected = minus(mono, minus(exact(seen!), thing.due))
        if (compare(projected, looked) <= 0) {
          thing.since = looked
          thing.order = orders++
        } else {
          thing.since = projected
        }
      }
      looked = mono
      return read
    },
    timer: (ms, run) => {
      armed = { read, seen, mono: active(), raw: at.mono, asked: things.length }
      return at.sources.timer(ms, run)
    },
  }
  const things: Thing[] = []
  /** The count as the clock last looked at the time of day, and the single monotonic order counter. */
  let looked = zero
  let orders = 0
  const controller = new ClockController(sources)
  const { clock } = controller
  const did: string[] = []
  /** The time of day where it reads as one; `at.wall` is this, or no time at all while `broken`. */
  let wall = at.wall
  let broken = false
  let stopped: number | undefined
  let suspendedTotal = zero
  const active = (): Rational => minus(exact(stopped ?? at.mono), suspendedTotal)
  const armedRemaining = (): Rational => minus(plus(exact(armed.raw), exact(at.timers[0]!.ms)), exact(at.mono))
  let lastMono = Number.NEGATIVE_INFINITY
  /** What ran in the turn under way. */
  let inTurn = 0
  let lastSaid = Number.NEGATIVE_INFINITY
  const holds = (held: boolean, what: string): void => { if (!held) throw new Error(`${what}\nseed ${seed}, after:\n  ${did.slice(-12).join('\n  ')}`) }
  const waits = (): Thing[] => things.filter((thing) => thing.state === 'waits')
  /** The first of a kind: the earliest due, and of those the lowest `order`. A deadline whose time has come is not one of its kind any more. */
  const firstOf = (kind: Thing['kind']): Thing | undefined => waits().reduce<Thing | undefined>((best, thing) => (thing.kind === kind && thing.since === undefined && (!best || compare(thing.due, best.due) < 0 || (compare(thing.due, best.due) === 0 && thing.order < best.order)) ? thing : best), undefined)
  const dueAt = (thing: Thing): Rational => thing.since ?? thing.due
  /**
   * Declarative strict total order over all eligible entries: waits whose due has been reached and deadlines whose
   * time the clock has seen come, ordered by `(dueAt, order)`.
   */
  const next = (): Thing | undefined => {
    const mono = active()
    return waits()
      .filter((thing) => (thing.kind === 'wait' ? compare(thing.due, mono) <= 0 : thing.since !== undefined))
      .sort((a, b) => compare(dueAt(a), dueAt(b)) || a.order - b.order)[0]
  }

  /** What a thing does as it runs, having checked that it may: re-entrant asks, cancels, suspends, and throws. */
  const ran = (thing: Thing) => (): void => {
    holds(thing.state === 'waits', `${thing.id} ran, and it had ${thing.state === 'ran' ? 'run already' : 'been called off'}`)
    holds(stopped === undefined, `${thing.id} ran while suspended`)
    if (thing.kind === 'wait') holds(compare(active(), thing.due) >= 0, `${thing.id} ran at ${clock.monotonic()}, before it was due at ${project(thing.due)}`)
    else holds(compare(exact(seen!), thing.due) >= 0, `${thing.id} ran with the time of day seen to be ${seen}, before its time of ${project(thing.due)}`)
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
    const thing: Thing = { id: things.length, kind: 'wait', due: plus(active(), exact(Math.max(0, ms))), order: orders++, state: 'waits', off: () => {} }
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
    const target = (broken ? seen! : Math.max(seen ?? wall, wall)) + from
    const thing: Thing = { id: things.length, kind: 'deadline', due: exact(target), order: -1, state: 'waits', off: () => {} }
    things.push(thing)
    thing.off = clock.until(target, ran(thing))
    thing.order = orders++
    thing.known = Number.isFinite(read) ? read : seen!
    // One for a time that had come already is due from this look, identically to `after(0)`.
    if (compare(thing.due, exact(seen!)) <= 0) {
      thing.since = active()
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
    const mono = active()
    const observed = clock.monotonic()
    const expectedMono = project(mono)
    holds(observed >= lastMono, `monotonic() went back from ${lastMono} to ${observed}`)
    // The reference trajectory is independently exact; projection equality needs no tolerance.
    holds(observed === expectedMono, `monotonic() is ${observed}, expected ${expectedMono}`)
    lastMono = observed
    const due = next()
    if (stopped !== undefined) {
      holds(at.timers.length === 0, 'a timer is armed while suspended')
    } else if (at.turns === 0) {
      // At rest: nothing the clock could know to be due is left waiting, and the timer is for the first of what is
      // not, or as far as one goes. A deadline's share of it is counted from what the time of day read as the timer
      // was set, where it read as a time, and from what the clock had seen where it did not; and for a deadline
      // asked for since, with the timer left as it was, from what the clock had seen as it was asked.
      holds(!due, `${due?.id} was due at ${due ? project(due.due) : '-'} and is left waiting at ${observed}, the time of day seen to be ${seen}`)
      holds(at.timers.length === (live.length ? 1 : 0), `${at.timers.length} timers are set with ${live.length} things waiting`)
      const timer = at.timers[0]
      if (timer) {
        // The first of each kind is all the timer is for: what is behind it is due no sooner. Where monotonic time
        // ticked without firing the timer, the timer's original `ms` was computed against `armed.mono`.
        const firsts = [firstOf('wait'), firstOf('deadline')].filter((thing) => thing !== undefined)
        const lefts = firsts.map((thing) => thing.kind === 'wait'
          ? minus(thing.due, armed.mono)
          : minus(thing.due, exact(thing.id >= armed.asked ? thing.known! : Number.isFinite(armed.read) ? armed.read : armed.seen!)))
        const expectedDelay = timerCeiling(lefts.reduce((a, b) => compare(a, b) <= 0 ? a : b))
        const coveredNewHead = firsts.some((thing) => thing.id >= armed.asked)
        if (compare(mono, armed.mono) === 0 && !coveredNewHead) {
          holds(timer.ms === expectedDelay, `the timer is for ${timer.ms}, expected ${expectedDelay}`)
        } else if (compare(mono, armed.mono) === 0) {
          holds(timer.ms <= expectedDelay, `the timer is for ${timer.ms}, late for ${expectedDelay}`)
        } else {
          const wait = firstOf('wait')
          // Retaining an earlier fractional timer plan preserves its original (< 1ms) host-rounding slack.
          // Its remaining budget need not equal ceil(the newly observed remainder) after a ceiling boundary.
          if (wait) holds(compare(minus(armedRemaining(), minus(wait.due, mono)), exact(1)) < 0, `timer remaining ${project(armedRemaining())} exceeds wait ${project(minus(wait.due, mono))} by a full millisecond`)
          const deadline = firstOf('deadline')
          if (deadline && deadline.id >= armed.asked) {
            const deadlineLeft = minus(deadline.due, exact(deadline.known!))
            holds(compare(minus(armedRemaining(), deadlineLeft), exact(1)) < 0, `timer remaining ${project(armedRemaining())} exceeds new deadline ${project(deadlineLeft)} by a full millisecond`)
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
      const late = minus(armedRemaining(), minus(deadline.due, exact(at.wall)))
      holds(compare(late, exact(2)) < 0, `asked the time, the timer is left to wake ${project(late)} after ${deadline.id} is due`)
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
        suspendedTotal = plus(suspendedTotal, minus(exact(at.mono), exact(stopped!)))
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
        suspendedTotal = plus(suspendedTotal, minus(exact(at.mono), exact(stopped)))
        stopped = undefined
      }
      controller.close()
    })
    holds(clock.monotonic() >= lastMono, `monotonic() went back on close from ${lastMono} to ${clock.monotonic()}`)
    holds(clock.monotonic() === project(active()), `monotonic() mismatch after close`)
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
        suspendedTotal = plus(suspendedTotal, minus(exact(at.mono), exact(stopped!)))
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
  it('decodes fractional samples and ceilings with an independent reduced-rational oracle', () => {
    expect(exact(0.1)).toEqual({ n: 3_602_879_701_896_397n, d: 36_028_797_018_963_968n })
    expect(exact(-0.1)).toEqual({ n: -3_602_879_701_896_397n, d: 36_028_797_018_963_968n })
    const difference = minus(plus(exact(0.1), exact(0.2)), exact(0.3))
    expect(difference).toEqual({ n: 1n, d: 36_028_797_018_963_968n })
    expect(ceiling(difference)).toBe(1n)
    expect(ceiling(minus(zero, difference))).toBe(0n)
    expect(project(plus(exact(0.1), exact(0.2)))).toBe(0.30000000000000004)
  })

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
