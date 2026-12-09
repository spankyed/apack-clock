// Bounded exhaustive state-space exploration directly over the real `ClockController` implementation.
//
// Unlike the seeded property suite (`model.spec.ts`), which samples long random trajectories, this BFS explores
// EVERY reachable interleaving of scheduling, cancellation, suspend/resume, early/on-time/late timer wakeups, stale
// cancelled wakeups, turns, close, multi-hop delays, and re-entrant callbacks up to a finite bound, and of deadlines
// with the time of day set forward, set back, read as no time, and asked for.
//
// At every reachable state it verifies:
//   - Safety: never early (a wait by the count, a deadline by what the clock has seen of the time of day), never
//     twice, never called off, never while suspended or closed, FIFO on ties, <= 1 timer, set for what is first,
//     exact waiting(), and ClockClosedError on after() and until() after close.
//   - Liveness: every reachable non-closed state drains to quiescence in finite steps with every waiting callback
//     executed in exact (due, seq) order.
//
// Numerical scope: these bounded generators use integer/half-integer samples and durations well below 2**53, so
// their Number reference arithmetic is exact on the explored lattice. This suite establishes control-flow
// properties within those bounds; the independent rational model and exact-contract suite cover fractional and
// coarse-origin arithmetic. It is not an exhaustive proof over binary64 values or unbounded scheduling histories.
import { describe, expect, it } from 'vitest'
import { ClockController, ClockClosedError, MAX_TIMER_MS, type ClockSources } from '../../src/exact-clock/index.ts'
import { world } from './support/world.ts'

type Effect = 'none' | 'ask0' | 'until0' | 'now' | 'cancelNext' | 'suspend' | 'close' | 'throw'

type Action =
  | { readonly kind: 'ask'; readonly ms: number; readonly effect?: Effect }
  /** A deadline for a time this far from what the clock says the time is. */
  | { readonly kind: 'until'; readonly from: number; readonly effect?: Effect }
  /** The time of day is set, this far from where it was. */
  | { readonly kind: 'wall'; readonly by: number }
  /** The time of day stops reading as a time, or reads as one again. */
  | { readonly kind: 'broken' }
  /** The clock is asked the time. */
  | { readonly kind: 'now' }
  | { readonly kind: 'cancel'; readonly slot: number }
  | { readonly kind: 'suspend' }
  | { readonly kind: 'resume'; readonly span: number }
  | { readonly kind: 'wake'; readonly late: number }
  /** Advances monotonic time partway through an armed timer without firing it, exercising `armedLeft(raw) < armed.ms`. */
  | { readonly kind: 'tick'; readonly by: number }
  | { readonly kind: 'stale' }
  | { readonly kind: 'turn' }
  | { readonly kind: 'close' }

interface Thing {
  readonly id: number
  /** A wait, due at a moment on the count, or a deadline, due at a time of day. */
  readonly kind: 'wait' | 'deadline'
  readonly effect: Effect
  readonly waitMs: number
  readonly scheduledMono: number
  due: number
  /** Unique position in the single `(dueAt, order)` strict total order. */
  order: number
  /** For a deadline, what the clock had seen of the time of day once it was asked for. */
  known?: number
  /** For a deadline whose time the clock has seen come: the moment on the count it became due. */
  since?: number
  state: 'waits' | 'ran' | 'off'
  off: () => void
}

interface ReplayState {
  readonly key: string
  readonly closed: boolean
  readonly suspended: boolean
  readonly asked: number
  readonly waitingSlots: readonly number[]
  readonly hasTimer: boolean
  readonly timerLeft: number
  readonly hasTurn: boolean
  readonly hasStale: boolean
  /** How far the time of day is from what the clock has seen of it: ahead where it has not looked, behind where it was set back. */
  readonly wallAhead: number
  /** How far the time of day is past the earliest deadline that waits, or short of it where less than nothing. */
  readonly wallPast: number
}

const replay = (actions: readonly Action[]): ReplayState => {
  const at = world()
  /** The latest finite time of day the clock has read: what it says the time is, and what a deadline is due by. */
  let seen: number | undefined
  /**
   * What the clock read of the time of day last, and as it set the timer that is set: what it had read and seen,
   * what `monotonic()` read, how many things had been asked for, and which kind was first, a wait where both were as far off.
   */
  let read = Number.NaN
  let armed = { read: Number.NaN, seen: undefined as number | undefined, mono: 0, asked: 0, first: 'wait' as Thing['kind'] }
  const sources: ClockSources = {
    ...at.sources,
    wall: () => {
      const mono = clock.monotonic()
      read = at.sources.wall()
      if (Number.isFinite(read)) seen = seen === undefined ? read : Math.max(seen, read)
      // The clock has looked. Every deadline whose time has come by what it has seen gets a fixed active-monotonic
      // due moment; clamped deadlines receive fresh orders in wall-time order behind entries already due at `looked`.
      const come = waits()
        .filter((thing) => thing.kind === 'deadline' && thing.known !== undefined && thing.since === undefined && thing.due <= seen!)
        .sort((a, b) => a.due - b.due || a.order - b.order)
      for (const thing of come) {
        const projected = mono - (seen! - thing.due)
        if (projected <= looked) {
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
      const wait = firstOf('wait')
      const deadline = firstOf('deadline')
      const byWall = Number.isFinite(read) ? read : seen!
      const first = deadline && (!wait || deadline.due - byWall < wait.due - clock.monotonic()) ? 'deadline' : 'wait'
      armed = { read, seen, mono: clock.monotonic(), asked: things.length, first }
      return at.sources.timer(ms, run)
    },
  }
  const things: Thing[] = []
  /** The count as the clock last looked at the time of day, and the single monotonic order counter. */
  let looked = 0
  let orders = 0
  const controller = new ClockController(sources)
  const { clock } = controller
  /** The time of day where it reads as one; `at.wall` is this, or no time at all while `broken`. */
  let wall = at.wall
  let broken = false
  const setWall = (to: number, isBroken: boolean): void => {
    wall = to
    broken = isBroken
    at.wall = broken ? Number.NaN : wall
  }
  let stopped: number | undefined
  let suspendedTotal = 0
  let lastMono = Number.NEGATIVE_INFINITY
  let closed = false
  let inTurn = 0

  const holds = (cond: boolean, message: string): void => {
    if (!cond) throw new Error(`${message}\ntrace: ${JSON.stringify(actions)}`)
  }
  const waits = (): Thing[] => things.filter((thing) => thing.state === 'waits')
  /**
   * How long until a thing is due: a wait on the count, a deadline on what the clock has seen of the time of day,
   * and a deadline whose time has come on the count again, from when it became due.
   */
  const left = (thing: Thing): number => thing.since !== undefined ? thing.since - clock.monotonic() : thing.due - (thing.kind === 'wait' ? clock.monotonic() : seen!)
  /** The first of a kind: the earliest due, and of those the lowest `order`. A deadline whose time has come is not one of its kind any more. */
  const firstOf = (kind: Thing['kind']): Thing | undefined => waits().reduce<Thing | undefined>((best, thing) => (thing.kind === kind && thing.since === undefined && (!best || thing.due < best.due || (thing.due === best.due && thing.order < best.order)) ? thing : best), undefined)
  const dueAt = (thing: Thing): number => thing.since ?? thing.due
  /**
   * Declarative strict total order over all eligible entries: waits whose due has been reached and deadlines whose
   * time the clock has seen come, ordered by `(dueAt, order)`.
   */
  const next = (): Thing | undefined => {
    const mono = clock.monotonic()
    return waits()
      .filter((thing) => (thing.kind === 'wait' ? thing.due <= mono : thing.since !== undefined))
      .sort((a, b) => dueAt(a) - dueAt(b) || a.order - b.order)[0]
  }
  /** What is to run next, or where nothing is due, what is nearest to being: a wait before a deadline as near. */
  const ahead = (): Thing | undefined => {
    const due = next()
    if (due) return due
    const wait = firstOf('wait')
    const deadline = firstOf('deadline')
    if (!wait || !deadline) return wait ?? deadline
    return left(deadline) < left(wait) ? deadline : wait
  }

  const ask = (kind: Thing['kind'], by: number, effect: Effect = 'none'): void => {
    const waitMs = kind === 'wait' ? Math.max(0, by) : 0
    const scheduledMono = clock.monotonic()
    const thing: Thing = {
      id: things.length,
      kind,
      effect,
      waitMs,
      scheduledMono,
      // A deadline is for a time this far from what the clock will say once it looks. It is `until` that looks.
      due: kind === 'wait' ? scheduledMono + waitMs : (broken ? seen! : Math.max(seen ?? wall, wall)) + by,
      order: kind === 'wait' ? orders++ : -1,
      state: 'waits',
      off: () => {},
    }
    things.push(thing)
    const run = (): void => {
      holds(!closed, `${thing.id} ran after close`)
      holds(stopped === undefined, `${thing.id} ran while suspended`)
      holds(thing.state === 'waits', `${thing.id} ran when ${thing.state}`)
      if (kind === 'wait') {
        holds(clock.monotonic() >= thing.due, `${thing.id} ran early at ${clock.monotonic()} < ${thing.due}`)
        holds(clock.monotonic() - thing.scheduledMono >= thing.waitMs, `${thing.id} elapsed ${clock.monotonic() - thing.scheduledMono} < ${thing.waitMs}`)
      } else {
        holds(seen! >= thing.due, `${thing.id} ran early, the time of day seen to be ${seen} < ${thing.due}`)
      }
      holds(next() === thing, `${thing.id} ran ahead of ${next()?.id}`)
      holds(++inTurn === 1, `${thing.id} shared a turn`)
      thing.state = 'ran'
      if (effect === 'ask0') {
        ask('wait', 0, 'none')
      } else if (effect === 'until0') {
        ask('deadline', 0, 'none')
      } else if (effect === 'now') {
        clock.now()
      } else if (effect === 'cancelNext') {
        const other = ahead()
        if (other) { other.off(); other.state = 'off' }
      } else if (effect === 'suspend') {
        controller.suspend()
        stopped = at.mono
      } else if (effect === 'close') {
        controller.close()
        closed = true
        stopped = undefined
        for (const w of waits()) w.state = 'off'
      } else if (effect === 'throw') {
        throw new Error('reentrant-boom')
      }
    }
    thing.off = kind === 'wait' ? clock.after(by, run) : clock.until(thing.due, run)
    if (kind === 'deadline') thing.order = orders++
    thing.known = Number.isFinite(read) ? read : seen
    // A deadline for a time that had come already is due from this look, identically to `after(0)`.
    if (kind === 'deadline' && thing.due <= seen!) {
      thing.since = clock.monotonic()
    }
  }

  const checkInvariants = (): void => {
    const live = waits()
    holds(controller.waiting() === live.length, `waiting() ${controller.waiting()} !== ${live.length}`)
    holds(at.timers.length <= 1, `timers.length = ${at.timers.length}`)
    const mono = clock.monotonic()
    const expectedMono = (stopped ?? at.mono) - suspendedTotal
    holds(mono >= lastMono, `monotonic() went backward from ${lastMono} to ${mono}`)
    holds(mono === expectedMono, `monotonic() ${mono} !== expected ${expectedMono}`)
    lastMono = mono
    const due = next()
    if (closed) {
      holds(live.length === 0, 'closed clock has live items')
      holds(at.timers.length === 0, 'closed clock has an active timer')
    } else if (stopped !== undefined) {
      holds(at.timers.length === 0, 'suspended clock has an active timer')
    } else if (at.turns === 0) {
      // At rest: nothing the clock could know to be due is left waiting, and the timer is for the first of what is
      // not. A deadline's share of it is counted from what the time of day read as the timer was set, where it read
      // as a time, and from what the clock had seen where it did not; and for a deadline asked for since, with the
      // timer left as it was, from what the clock had seen as it was asked.
      holds(!due, `due item ${due?.id} left waiting with no turn`)
      holds(at.timers.length === (live.length ? 1 : 0), `timer count ${at.timers.length} disagrees with waits ${live.length}`)
      const timer = at.timers[0]
      if (timer) {
        // The first of each kind is all the timer is for: what is behind it is due no sooner. Where monotonic time
        // ticked without firing the timer, the timer's original `ms` was computed against `armed.mono`.
        const firsts = [firstOf('wait'), firstOf('deadline')].filter((thing) => thing !== undefined)
        const lefts = firsts.map((thing) => thing.kind === 'wait' ? thing.due - armed.mono : thing.due - (thing.id >= armed.asked ? thing.known! : Number.isFinite(armed.read) ? armed.read : armed.seen!))
        const expected = Math.min(Math.ceil(Math.min(...lefts)), MAX_TIMER_MS)
        const coveredNewHead = firsts.some((thing) => thing.id >= armed.asked)
        if (mono === armed.mono && !coveredNewHead) holds(timer.ms === expected, `the timer is for ${timer.ms}, expected ${expected}`)
        else if (mono === armed.mono) holds(timer.ms <= expected, `the timer is for ${timer.ms}, late for ${expected}`)
        else {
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
      holds(at.timers.length === 0, 'timer armed while turn is pending')
    }
  }

  const step = (go: () => void): void => {
    inTurn = 0
    try {
      go()
    } catch (error) {
      if (!(error instanceof Error && error.message === 'reentrant-boom')) throw error
    }
    checkInvariants()
  }

  for (const action of actions) {
    if (action.kind === 'ask') {
      step(() => { ask('wait', action.ms, action.effect) })
    } else if (action.kind === 'until' && seen === undefined && broken) {
      // The clock has read no time of day yet, and there is none to read: there is nothing to hold a deadline to.
      let threwRange = false
      try { clock.until(0, () => {}) } catch (error) { threwRange = error instanceof RangeError }
      holds(threwRange, 'until() with no time of day read yet must throw RangeError')
      step(() => {})
    } else if (action.kind === 'until') {
      step(() => { ask('deadline', action.from, action.effect) })
    } else if (action.kind === 'wall') {
      step(() => { setWall(wall + action.by, broken) })
    } else if (action.kind === 'broken') {
      step(() => { setWall(wall, !broken) })
    } else if (action.kind === 'now') {
      step(() => {
        let said: number | undefined
        let threwRange = false
        try { said = clock.now() } catch (error) { holds(error instanceof RangeError, 'now() threw what is not a RangeError'); threwRange = true }
        if (seen === undefined && broken) holds(threwRange, 'now() with no time of day read yet must throw RangeError')
        holds(said === seen, `the time is said to be ${said}, and the clock has seen ${seen}`)
        // Asked the time, the clock is told all there is to tell of the time of day being set: its timer is not left
        // to wake two milliseconds or more after the first deadline is due, as the time of day reads.
        const timer = at.timers[0]
        const deadline = firstOf('deadline')
        if (timer && deadline && !broken) {
          const late = timer.at - at.mono - (deadline.due - at.wall)
          holds(late < 2, `asked the time, the timer is left to wake ${late} after ${deadline.id} is due`)
        }
      })
    } else if (action.kind === 'cancel') {
      const target = things[action.slot]!
      step(() => { target.off(); if (target.state === 'waits') target.state = 'off' })
    } else if (action.kind === 'suspend') {
      step(() => { controller.suspend(); stopped = at.mono })
    } else if (action.kind === 'resume') {
      step(() => {
        at.mono += action.span
        suspendedTotal += at.mono - stopped!
        stopped = undefined
        controller.resume()
      })
    } else if (action.kind === 'wake') {
      step(() => { at.wake(action.late) })
    } else if (action.kind === 'tick') {
      step(() => { at.mono += action.by })
    } else if (action.kind === 'stale') {
      step(() => { at.cancelled[at.cancelled.length - 1]!() })
    } else if (action.kind === 'turn') {
      step(() => { at.turn() })
    } else {
      step(() => {
        if (stopped !== undefined) {
          suspendedTotal += at.mono - stopped
          stopped = undefined
        }
        controller.close()
        closed = true
        for (const w of waits()) w.state = 'off'
      })
      let threwClosed = false
      try { clock.after(0, () => {}) } catch (error) { threwClosed = error instanceof ClockClosedError }
      holds(threwClosed, 'after() on closed clock must throw ClockClosedError')
      threwClosed = false
      try { clock.until(0, () => {}) } catch (error) { threwClosed = error instanceof ClockClosedError }
      holds(threwClosed, 'until() on closed clock must throw ClockClosedError')
      step(() => { at.settle() })
    }
  }

  // Build canonical relative-time abstract state snapshot BEFORE running the liveness drain.
  const waiting = waits()
  // Canonicalize each entry's unique `order` by its rank among currently waiting entries so distinct relative orders
  // never collide in the BFS state key.
  const byOrder = [...waiting].sort((a, b) => a.order - b.order)
  const rankOf = (thing: Thing): number => byOrder.indexOf(thing)
  // A wait is where it is from the count, and a deadline from what the clock has seen of the time of day: what the
  // clock does next is the same wherever on either the whole of it sits.
  const kindOf = (thing: Thing): string => thing.kind === 'wait' ? `w${rankOf(thing)}@` : thing.since === undefined ? `d${rankOf(thing)}@` : `r${rankOf(thing)}@`
  const rel = waiting.map((thing) => `${kindOf(thing)}${Math.round(left(thing) * 100) / 100}:${thing.effect}`).join(',')
  const deadline = firstOf('deadline')
  const timerLeft = at.timers[0] ? Math.round((at.timers[0].at - at.mono) * 100) / 100 : -1
  const snapshot: ReplayState = {
    key: [
      closed ? 'C' : stopped !== undefined ? 'S' : 'R',
      `n=${things.length}`,
      `w=[${rel}]`,
      // Remaining delay and queue of the armed timer: calling off the first of the other kind leaves it.
      `t=${at.timers[0] ? `${timerLeft}${armed.first[0]}` : -1}`,
      `u=${at.turns}`,
      `s=${at.cancelled.length > 0 ? 1 : 0}`,
      `g=${seen === undefined ? '-' : wall - seen}`,
      // How long ago the clock last looked, which is as early as a deadline it still holds can have become due.
      `c=${deadline ? clock.monotonic() - looked : '-'}`,
      `b=${broken ? 1 : 0}`,
    ].join('|'),
    wallAhead: seen === undefined ? 0 : wall - seen,
    wallPast: deadline ? wall - deadline.due : Number.NEGATIVE_INFINITY,
    closed,
    suspended: stopped !== undefined,
    asked: things.length,
    waitingSlots: waiting.map((thing) => thing.id),
    hasTimer: at.timers.length === 1,
    timerLeft,
    hasTurn: at.turns > 0,
    hasStale: at.cancelled.length > 0,
  }

  // Liveness proof from this reachable state: draining must execute every waiting item in finite steps, the time of
  // day reading as a time and going on as the count does.
  if (!closed) {
    step(() => { setWall(wall, false) })
    let hops = 0
    for (;;) {
      if (stopped !== undefined) {
        step(() => {
          suspendedTotal += at.mono - stopped!
          stopped = undefined
          controller.resume()
        })
      }
      while (at.turns > 0 && !closed && stopped === undefined) {
        hops++
        holds(hops < 200, 'liveness failed: non-terminating turn loop')
        step(() => { at.turn() })
      }
      if (closed) break
      if (stopped !== undefined) continue
      if (at.timers.length === 0) break
      hops++
      holds(hops < 200, 'liveness failed: non-terminating timer loop')
      step(() => { setWall(wall + at.timers[0]!.ms, false); at.wake(0) })
    }
    holds(waits().length === 0, `liveness failed: ${waits().length} waiting items never ran`)
    holds(controller.waiting() === 0, `liveness failed: waiting()=${controller.waiting()} after drain`)
  }

  return snapshot
}

const explore = (
  nextActions: (state: ReplayState) => Action[],
): { readonly states: number; readonly transitions: number } => {
  const start = replay([])
  const seen = new Set<string>([start.key])
  const queue: Array<{ readonly actions: readonly Action[]; readonly state: ReplayState }> = [{ actions: [], state: start }]
  let transitions = 0

  while (queue.length > 0) {
    const current = queue.shift()!
    for (const action of nextActions(current.state)) {
      transitions++
      const nextTrace = [...current.actions, action]
      const nextState = replay(nextTrace)
      if (!seen.has(nextState.key)) {
        seen.add(nextState.key)
        queue.push({ actions: nextTrace, state: nextState })
      }
    }
  }
  return { states: seen.size, transitions }
}

describe('exhaustive bounded state-space proof', () => {
  it('reaches fixpoint verifying safety and liveness across every reachable state (up to 3 items, suspend/resume, early/late/stale wakeups, cancel, close)', () => {
    const result = explore((state) => {
      if (state.closed) return []
      const actions: Action[] = []
      if (state.asked < 3) {
        actions.push({ kind: 'ask', ms: 0 }, { kind: 'ask', ms: 1 }, { kind: 'ask', ms: 2 })
      }
      for (const slot of state.waitingSlots) actions.push({ kind: 'cancel', slot })
      if (!state.suspended) {
        actions.push({ kind: 'suspend' })
      } else {
        actions.push({ kind: 'resume', span: 0 }, { kind: 'resume', span: 1 })
      }
      if (state.hasTimer) {
        actions.push({ kind: 'wake', late: -0.5 }, { kind: 'wake', late: 0 }, { kind: 'wake', late: 1 })
        if (state.timerLeft > 1) actions.push({ kind: 'tick', by: 1 })
      }
      if (state.hasStale) actions.push({ kind: 'stale' })
      if (state.hasTurn) actions.push({ kind: 'turn' })
      actions.push({ kind: 'close' })
      return actions
    })
    expect(result.states).toBeGreaterThan(500)
    expect(result.transitions).toBeGreaterThan(4_000)
  })

  it('reaches fixpoint verifying safety and liveness across every reachable multi-hop and re-entrant callback interleaving', () => {
    const result = explore((state) => {
      if (state.closed) return []
      const actions: Action[] = []
      if (state.asked < 2) {
        actions.push(
          { kind: 'ask', ms: MAX_TIMER_MS + 1, effect: 'none' },
          { kind: 'ask', ms: 0, effect: 'ask0' },
          { kind: 'ask', ms: 1, effect: 'cancelNext' },
          { kind: 'ask', ms: 1, effect: 'suspend' },
          { kind: 'ask', ms: 1, effect: 'close' },
          { kind: 'ask', ms: 1, effect: 'throw' },
        )
      }
      for (const slot of state.waitingSlots) actions.push({ kind: 'cancel', slot })
      if (!state.suspended) actions.push({ kind: 'suspend' })
      else actions.push({ kind: 'resume', span: 1 })
      if (state.hasTimer) actions.push({ kind: 'wake', late: -0.5 }, { kind: 'wake', late: 0 })
      if (state.hasTurn) actions.push({ kind: 'turn' })
      return actions
    })
    expect(result.states).toBeGreaterThan(200)
    expect(result.transitions).toBeGreaterThan(1_000)
  })

  it('reaches fixpoint verifying safety and liveness across every reachable state of deadlines and waits together (up to 3 items, the time of day set forward and back, read as no time, and asked for)', () => {
    const result = explore((state) => {
      if (state.closed) return []
      const actions: Action[] = []
      if (state.asked < 3) {
        actions.push({ kind: 'until', from: -1 }, { kind: 'until', from: 0 }, { kind: 'until', from: 1 }, { kind: 'until', from: 2 }, { kind: 'ask', ms: 0 }, { kind: 'ask', ms: 1 })
      }
      for (const slot of state.waitingSlots) actions.push({ kind: 'cancel', slot })
      if (!state.suspended) actions.push({ kind: 'suspend' })
      else actions.push({ kind: 'resume', span: 0 }, { kind: 'resume', span: 1 })
      if (state.hasTimer) actions.push({ kind: 'wake', late: -0.5 }, { kind: 'wake', late: 0 }, { kind: 'wake', late: 1 })
      if (state.hasStale) actions.push({ kind: 'stale' })
      if (state.hasTurn) actions.push({ kind: 'turn' })
      // The time of day goes no further than two from what the clock has seen of it, either way, and no further
      // than two past a deadline that waits: past that, every state is one already seen, only further along.
      if (state.wallAhead < 2 && state.wallPast < 2) actions.push({ kind: 'wall', by: 1 })
      if (state.wallAhead > -2) actions.push({ kind: 'wall', by: -1 })
      actions.push({ kind: 'broken' }, { kind: 'now' }, { kind: 'close' })
      return actions
    })
    expect(result.states).toBeGreaterThan(19_000)
    expect(result.transitions).toBeGreaterThan(200_000)
  })

  it('reaches fixpoint verifying safety and liveness across every reachable multi-hop and re-entrant deadline interleaving', () => {
    const result = explore((state) => {
      if (state.closed) return []
      const actions: Action[] = []
      if (state.asked < 2) {
        actions.push(
          { kind: 'until', from: MAX_TIMER_MS + 1, effect: 'none' },
          { kind: 'until', from: 0, effect: 'until0' },
          { kind: 'until', from: 1, effect: 'ask0' },
          { kind: 'until', from: 1, effect: 'now' },
          { kind: 'until', from: 1, effect: 'cancelNext' },
          { kind: 'until', from: 1, effect: 'suspend' },
          { kind: 'until', from: 1, effect: 'close' },
          { kind: 'until', from: 1, effect: 'throw' },
          { kind: 'ask', ms: 1, effect: 'until0' },
        )
      }
      for (const slot of state.waitingSlots) actions.push({ kind: 'cancel', slot })
      if (!state.suspended) actions.push({ kind: 'suspend' })
      else actions.push({ kind: 'resume', span: 1 })
      if (state.hasTimer) {
        actions.push({ kind: 'wake', late: -0.5 }, { kind: 'wake', late: 0 })
        if (state.timerLeft > 1 && state.timerLeft <= 2) actions.push({ kind: 'tick', by: 1 })
      }
      if (state.hasTurn) actions.push({ kind: 'turn' })
      // A deadline that is far off is got near to a hop at a time, and one that is near, a millisecond at a time.
      if (Number.isFinite(state.wallPast) && state.wallPast < -2) actions.push({ kind: 'wall', by: Math.min(MAX_TIMER_MS, -state.wallPast - 1) })
      else if (state.wallAhead < 1 && state.wallPast < 1) actions.push({ kind: 'wall', by: 1 })
      actions.push({ kind: 'now' })
      return actions
    })
    expect(result.states).toBeGreaterThan(4_000)
    expect(result.transitions).toBeGreaterThan(19_000)
  })
})
