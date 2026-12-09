// A clock a program is handed in place of `setTimeout`, `Date.now()`, and `performance.now()`: something to run after
// this long, something to run at this time of day, elapsed monotonic time, and the time it is. What waits is in two
// indexed binary min-heaps: `heap` (duration waits and promoted wall deadlines, under one strict `(due, order)` total
// order on active `monotonic()`) and `deadlines` (future wall deadlines whose time has not yet come, ordered by
// `(wallTarget, order)`). At most one timer is armed, for whichever is due first.
//
// Both `after` and `monotonic()` share one active monotonic timeline that excludes suspended spans, so setting the
// time of day moves nothing `after` waits for and `resume()` does O(1) active-time accounting (plus O(k log n)
// synchronous promotion when `k` wall deadlines became eligible during suspension). The time it is comes from `wall`,
// and is never earlier than what `now` last said; a deadline is eligible once what `now` says has reached it, so it is
// held to the time of day, moves when that is set, and is not held back by a suspended span.
//
// Eligible entries run under one strict total order `(due, order)`. A wait uses its active-time `due` and registration
// `order`. A future deadline promoted at an observation receives an arbitration projection `at - (now - target)`
// computed exactly from available observations and bounded below by the preceding observation boundary `clear`:
// strictly after `clear` it retains its registration `order`; at or before `clear` it receives a fresh `order` in
// target-time order behind entries already assigned `clear`. Exact arithmetic makes that arbitration policy exact over
// observed samples; it does not recover unobserved historical wall crossings.
//
// What it reads and what wakes it are handed in (`ClockSources`). A program hands in nothing and gets the real ones; a
// spec hands in its own and chooses when each thing happens. Internally, every finite binary64 sample and duration
// is embedded in integer units of 2^-1074 ms. Addition, suspension accounting, and arbitration keys are exact;
// `monotonic()` projects that active coordinate to Number only for observation, never to determine eligibility.

import { exactMonotonicSources, exactToFloat, floatToExact, MAX_EXACT, MS_UNIT } from './exact.ts'

/** What a clock reads and is woken by. Each is the real one unless given. */
export interface ClockSources {
  /** Milliseconds on a clock that only goes forward, from any start: `performance.now()`. Must stay finite with finite differences and never decrease. */
  monotonic(): number
  /** The time of day, in milliseconds since 1970: `Date.now()`. May go back or read non-finite; `now` throws `RangeError` until a finite reading has been seen, and never follows it back after. */
  wall(): number
  /**
   * Calls `run` once, about `ms` from now, unless what it returns is called first: `setTimeout`. Must not invoke `run`
   * inline, and must return a cancel function. May wake early, late, or stale. `ms` is always finite in `(0, MAX_TIMER_MS]`.
   */
  timer(ms: number, run: () => void): () => void
  /** Calls `run` on a later turn of the event loop, in the order asked. Must not invoke `run` inline. */
  turn(run: () => void): void
}

export interface ClockSleepOptions {
  /** Aborts the sleep, calling off what waits and rejecting with `signal.reason`. */
  readonly signal?: AbortSignal
}

/**
 * Thrown by `after` and `until`, or rejected from `sleep`, once the clock is closed.
 * Match structurally by name (`typeof error === 'object' && error !== null && 'name' in error && error.name === 'ClockClosedError'`)
 * rather than `instanceof`, so checks work across realms and duplicate package copies.
 */
export class ClockClosedError extends Error {
  constructor() {
    super('The clock is closed; nothing new may be asked of it')
    this.name = 'ClockClosedError'
  }
}

/** What a consumer is handed: read what is said and wait, with no authority to suspend or close the clock. */
export interface Clock {
  /**
   * The time of day, in milliseconds since 1970, and never earlier than what this clock last said: where `wall` goes
   * back or reads non-finite, it keeps what it last said until `wall` passes that. Throws `RangeError` if `wall` has
   * never returned a finite reading yet.
   *
   * Note: `now()` is wall time (`Date.now()`), not monotonic time; `now() + ms` is not when `after(ms)` fires.
   * Use `monotonic()` to measure elapsed durations.
   */
  now(): number
  /**
   * Monotonic time in milliseconds from an arbitrary origin, never decreasing and excluding suspended spans.
   * A nearest-even Number projection of the exact active timeline. Subtracting readings gives an approximate elapsed
   * duration; duration eligibility uses the underlying exact coordinates, unaffected by wall-clock jumps.
   */
  monotonic(): number
  /**
   * Runs `run` once when `ms` have passed on `monotonic()`, unless what it returns is called first. Never before it is
   * due in the exact sum of the source coordinate and the supplied binary64 duration, and never inline: on a turn of
   * its own, alone. In particular, positive sub-ULP durations do not collapse to zero. Eligible waits and reached
   * deadlines share one strict total `(due, order)` priority queue, with registration `order` breaking ordinary ties.
   * Less than nothing is nothing. Throws `RangeError` for a non-finite `ms` or overflowing deadline, and
   * `ClockClosedError` once closed.
   */
  after(ms: number, run: () => void): () => void
  /**
   * Runs `run` once when the time of day reaches `time`, in milliseconds since 1970, unless what it returns is called
   * first: once `now()` says `time` or later, and never before that. Never inline: on a turn of its own, alone.
   *
   * Eligible waits and reached deadlines share one strict total `(due, order)` priority queue. A deadline already
   * reached when requested receives the same immediate placement as `after(0)` (and also observes `wall`). A future
   * deadline promoted at an observation gets a fixed active-time projection bounded below by the preceding observation
   * boundary `clear`: strictly after `clear` it retains its registration `order`; at or before `clear` it receives a
   * fresh `order` in target-time order behind entries already assigned `clear`.
   *
   * It is held to the time of day and not to `monotonic()`: setting the time of day moves it, and a suspended span
   * does not hold it back, so one whose time passed while suspended runs on `resume()`. Throws `RangeError` for a
   * non-finite `time` or where `wall` has not yet read finite, and `ClockClosedError` once closed.
   */
  until(time: number, run: () => void): () => void
  /**
   * Resolves when `ms` have passed, as `after` runs. Rejects with `RangeError` for a non-finite `ms` or overflowing
   * deadline, with `signal.reason` if `options.signal` aborts, or with `ClockClosedError` if the clock is closed.
   */
  sleep(ms: number, options?: ClockSleepOptions): Promise<void>
}

/** The longest a timer is set for, in milliseconds: a longer wait wakes in hops of at most `MAX_TIMER_MS`. */
export const MAX_TIMER_MS = 0x7fffffff

/**
 * How long after a deadline's time its timer may wake before the time of day is taken to have been set, in
 * milliseconds. A timer is set in whole milliseconds, rounded up, and the real time of day reads in whole
 * milliseconds, rounded down: with the time of day never set, a timer set by it wakes less than this after the
 * deadline is due, however the two readings fall.
 */
const SET_AFTER_MS = 2
const MAX_TIMER_EXACT = BigInt(MAX_TIMER_MS) * MS_UNIT
const SET_AFTER_EXACT = BigInt(SET_AFTER_MS) * MS_UNIT

/** Positive exact duration rounded up to whole host milliseconds, before any Number conversion. */
const ceilMilliseconds = (left: bigint): bigint => (left + MS_UNIT - 1n) / MS_UNIT

interface Entry {
  /**
   * When this entry may run: for an entry in `heap` (a wait, or a deadline whose time has come), a moment on
   * `monotonic()` (active time, excluding suspended spans); for an entry in `deadlines`, the time of day `now` is to
   * have said. Both domains use exact integer units of 2^-1074 ms, without intermediate Number rounding.
   */
  due: bigint
  /**
   * Unique tie-breaker among entries with the same `due`: the lower runs first. Set from `nextSeq` when asked, and
   * reassigned in wall-time order when a deadline is clamped to the previous look (`clear`).
   */
  order: number
  /** Callback to run when due; cleared on dispatch, cancel, or close so retained cancel handles do not retain it. */
  run: (() => void) | undefined
  /** The heap it is in, while it waits (`heap` or `deadlines`). */
  queue: Entry[]
  /** Slot in that heap while present. */
  index: number
}

/** Strict total order on a heap: earliest `due` first, then lowest unique `order`. */
const before = (a: Entry, b: Entry): boolean =>
  a.due < b.due || (a.due === b.due && a.order < b.order)

const assertFinite = (ms: number): void => {
  if (!Number.isFinite(ms)) throw new RangeError(`A clock expects a finite wait in milliseconds, and was given ${String(ms)}`)
}

const place = (heap: Entry[], index: number, entry: Entry): void => {
  heap[index] = entry
  entry.index = index
}

const siftUp = (heap: Entry[], index: number): void => {
  const entry = heap[index]!
  while (index > 0) {
    const parent = (index - 1) >> 1
    const parentEntry = heap[parent]!
    if (!before(entry, parentEntry)) break
    place(heap, index, parentEntry)
    index = parent
  }
  place(heap, index, entry)
}

const siftDown = (heap: Entry[], index: number): void => {
  const entry = heap[index]!
  const length = heap.length
  const half = length >> 1
  while (index < half) {
    let child = (index << 1) + 1
    let best = heap[child]!
    const right = child + 1
    if (right < length) {
      const rightEntry = heap[right]!
      if (before(rightEntry, best)) {
        child = right
        best = rightEntry
      }
    }
    if (!before(best, entry)) break
    place(heap, index, best)
    index = child
  }
  place(heap, index, entry)
}

const removeAt = (heap: Entry[], index: number): void => {
  const last = heap.pop()!
  if (index < heap.length) {
    place(heap, index, last)
    if (index > 0 && before(last, heap[(index - 1) >> 1]!)) siftUp(heap, index)
    else siftDown(heap, index)
  }
}

/** Turns of the event loop, using `setImmediate` where present and a reused `MessageChannel` otherwise. */
const makeTurns = (): { readonly turn: ClockSources['turn']; close(): void } => {
  if (typeof setImmediate === 'function') {
    const handles = new Set<ReturnType<typeof setImmediate>>()
    return {
      turn: (run) => {
        const handle = setImmediate(() => {
          handles.delete(handle)
          run()
        })
        handles.add(handle)
      },
      close: () => {
        for (const handle of handles) clearImmediate(handle)
        handles.clear()
      },
    }
  }
  const asked: Array<() => void> = []
  let channel: InstanceType<typeof MessageChannel> | undefined
  let port1: { onmessage: (() => void) | null; ref?: () => void; unref?: () => void } | undefined
  return {
    turn: (run) => {
      if (!channel) {
        channel = new MessageChannel()
        // Node's types omit `onmessage` on MessagePort, and both Node and browsers provide it.
        port1 = channel.port1 as unknown as { onmessage: (() => void) | null; ref?: () => void; unref?: () => void }
        port1.onmessage = () => {
          port1!.unref?.()
          asked.shift()!()
        }
      }
      asked.push(run)
      port1!.ref?.()
      channel.port2.postMessage(0)
    },
    close: () => {
      if (!channel) return
      port1!.onmessage = null
      channel.port1.close()
      channel.port2.close()
      channel = undefined
      port1 = undefined
      asked.length = 0
    },
  }
}

/** Package-internal hooks used by `@apackdev/clock/exact-clock/testing`; never re-exported from `@apackdev/clock/exact-clock`. */
export interface ClockInternal {
  /**
   * Exact active monotonic moment the next thing is due on the count, where one waits: a deadline whose time has
   * come, which is due already, and otherwise the earliest wait.
   */
  readonly nextDue: () => bigint | undefined
  /** The time of day the earliest deadline whose time has not come is for, where one waits. */
  readonly nextDeadline: () => bigint | undefined
  /** Active monotonic time accumulated up to the most recent resume. */
  readonly activeBase: () => bigint
  /** Raw `from.monotonic()` reading at the most recent resume. */
  readonly resumeAnchor: () => bigint
  /** Count of due user callbacks dispatched so far (never incremented by internal hops or cancelled/suspended wakes). */
  readonly dispatched: () => number
  /** Whether counting is currently suspended. */
  readonly suspended: () => boolean
}

/** Package-internal registry mapping each `ClockController` to its inspection hooks. */
export const clockInternals = new WeakMap<ClockController, ClockInternal>()

/**
 * Host-owned controller for a clock, separate from `Clock` itself (as `AbortController` is separate from `AbortSignal`):
 * hand `controller.clock` to consumers so host lifecycle controls cannot leak by mistake.
 */
export class ClockController {
  /** Frozen consumer `Clock` exposing only `now`, `monotonic`, `after`, `until`, and `sleep`. */
  readonly clock: Clock
  /** How many entries currently wait to run, waits and deadlines together. */
  readonly waiting: () => number
  /**
   * Suspends counting: nothing runs, no timer stays armed, and what passes until `resume` is not counted against a
   * wait. The time of day goes on, so a deadline is not held back. For whoever receives OS power events
   * (`powerMonitor` `suspend` / `resume`): where `monotonic` ticks through sleep it keeps a wait from running the
   * moment the machine wakes, and everywhere it is what runs a deadline whose time passed in the night.
   */
  readonly suspend: () => void
  /**
   * Resumes counting from here; time spent suspended is excluded from what a wait counts and from `monotonic()`.
   * When an open controller actually resumes with unresolved wall deadlines, it observes wall time and admits
   * deadlines reached by that observation before returning, even when a turn is queued or a callback is running;
   * callback dispatch remains deferred.
   */
  readonly resume: () => void
  /** Closes the clock: calls off everything that waits, disarms any timer, rejects pending sleeps, and refuses later asks. */
  readonly close: () => void

  /** Creates a clock controller on the real sources, or on what is given in place of any of them. */
  constructor(given: Partial<ClockSources> = {}) {
    const ownedTurns = given.turn ? undefined : makeTurns()
    const from: ClockSources = {
      monotonic: given.monotonic ?? (() => performance.now()),
      wall: given.wall ?? (() => Date.now()),
      timer: given.timer ?? ((ms, run) => { const timer = setTimeout(run, ms); return () => { clearTimeout(timer) } }),
      turn: given.turn ?? ownedTurns!.turn,
    }
    // One scheduler for both adapters. Ordinary sources contribute their exact binary64 samples; an exact source
    // supplies its authoritative coordinate directly, before its public Number projection loses information.
    const readMono = exactMonotonicSources.get(from.monotonic) ?? (() => floatToExact(from.monotonic()))

    /** Indexed min-heap of waits and reached deadlines: earliest `due` on `monotonic()` first, then lowest `order`. */
    const heap: Entry[] = []
    /** Indexed min-heap of deadlines whose time has not come: earliest time of day first, then lowest `order`. */
    const deadlines: Entry[] = []
    /** Strictly increasing sequence counter shared across all entries so every entry has a unique `order`. */
    let nextSeq = 0
    /**
     * The moment on `monotonic()` at which the clock last looked at the time of day. No deadline still held for its
     * time was due then, so none became due before it. Set by the look `until` takes, before any deadline is held.
     */
    let clear = 0n
    /**
     * The one armed timer, tagged by identity so a stale wakeup cannot disarm a newer one: how long it was set for,
     * the reading of `from.monotonic()` when it was set, and the heap whose first it was set for.
     */
    let armed: {
      readonly token: object
      readonly cancel: () => void
      readonly ms: bigint
      /** Original exact delay: its nominal fractional horizon is retained independently of rounded host milliseconds. */
      readonly left: bigint
      readonly armedAt: bigint
      readonly queue: Entry[]
    } | undefined
    /** Whether a turn has already been asked for to run what is due. */
    let turning = false
    /** Whether a due callback is running now: delays re-arming until `finally` so edits inside it arm once. */
    let running = false
    /** Whether `from.timer()` is currently executing: defers nested `arm()` calls so at most one timer is ever live. */
    let arming = false
    /** Whether a nested `arm()` requested reconciliation while `from.timer()` was executing. */
    let rearm = false
    /** Reading of `monotonic` when counting suspended, while suspended. */
    let suspended: bigint | undefined
    // Exact anchors preserve active time through arbitrary legal suspension partitions without accumulated rounding.
    let activeBase = 0n
    let resumeAnchor = 0n
    let closed = false
    /** Latest finite reading of `wall` the clock has seen, which is what `now` says, if any has been seen yet. */
    let said: number | undefined
    /** Exact embedding of `said`; wall observations and public `now()` keep their existing Number semantics. */
    let saidExact: bigint | undefined
    /** Pending sleeps rejected with `ClockClosedError` if the clock closes first. */
    const sleepers = new Set<() => void>()
    /** Count of due entries actually dispatched to user callbacks. */
    let dispatched = 0

    const waiting = (): number => heap.length + deadlines.length

    const disarm = (): boolean => {
      if (!armed) return false
      const { cancel } = armed
      armed = undefined
      cancel()
      return true
    }

    /** The reading of `from.monotonic()` the count stands at: where it stopped, while suspended. */
    const rawNow = (): bigint => suspended ?? readMono()
    const monotonicAt = (raw: bigint): bigint => activeBase + (raw - resumeAnchor)
    const monotonic: Clock['monotonic'] = () => exactToFloat(monotonicAt(rawNow()))

    const finishSuspend = (since: bigint, at: bigint): void => {
      activeBase += since - resumeAnchor
      resumeAnchor = at
      suspended = undefined
    }

    /**
     * Reads the time of day, and returns what `wall` read. What `now` says is `said` from here: the latest finite
     * reading seen. Throws until one has been.
     */
    const read = (): number => {
      const wall = from.wall()
      if (Number.isFinite(wall)) {
        const latest = said === undefined ? wall : Math.max(said, wall)
        if (latest !== said) {
          saidExact = floatToExact(latest)
        }
        said = latest
      }
      if (said === undefined) throw new RangeError(`A clock expects a finite wall time, and was given ${String(wall)}`)
      return wall
    }

    /**
     * Looks at the time of day, `monotonic` having just read `raw`, and returns what `wall` read. Every deadline whose
     * time has come by what `now` says is promoted into `heap` with an arbitration projection `at - (saidExact - target)`
     * computed exactly from the observed samples (without claiming to recover unobserved historical wall crossings),
     * clamped below by `clear` (the previous look). Clamped deadlines receive fresh `order` values in wall-time order
     * so they run behind entries already due at `clear` and in target-time order among themselves; unclamped deadlines
     * keep their ask-time `order` for ties with waits.
     */
    const look = (raw: bigint): number => {
      const wall = read()
      const at = monotonicAt(raw)
      for (let first = deadlines[0]; first !== undefined && first.due <= saidExact!; first = deadlines[0]) {
        removeAt(deadlines, 0)
        const projected = at - (saidExact! - first.due)
        if (projected <= clear) {
          first.due = clear
          first.order = nextSeq++
        } else {
          first.due = projected
        }
        first.queue = heap
        place(heap, heap.length, first)
        siftUp(heap, first.index)
      }
      clear = at
      return wall
    }

    /** Exact delay until the first admitted entry is due, non-positive once eligible, or absent when none waits. */
    const waitLeft = (raw: bigint): bigint | undefined => {
      const first = heap[0]
      return first ? first.due - monotonicAt(raw) : undefined
    }

    /**
     * How long until the first deadline whose time has not come is due, the clock having looked and `wall` read this:
     * more than nothing, and without end where none waits. It is counted from what `wall` read, where that is a time
     * at all: set back, `wall` has further to go than what `now` says, which stands still until `wall` passes it, and
     * a timer set by that would wake the clock again and again with nothing to run.
     */
    const deadlineLeft = (wall: number): bigint | undefined => {
      const first = deadlines[0]
      if (first === undefined) return undefined
      return first.due - (Number.isFinite(wall) ? floatToExact(wall) : saidExact!)
    }

    /** How much of the armed timer's wait has yet to run, `from.monotonic()` reading `raw`: a difference, which stays exact from any start. */
    const armedLeft = (raw: bigint): bigint => armed!.ms - (raw - armed!.armedAt)

    /**
     * Sees to what is due first: asks for a turn if it is due now, or arms one hop if it is not. Reuses handed
     * `rawMono` / `rawWall` when no external `disarm()` cancellation or retry ran, and re-reads fresh sources after
     * any cancellation or retry.
     */
    const arm = (rawMono?: bigint, rawWall?: number): void => {
      if (arming) { rearm = true; return }
      if (running || closed || turning || suspended !== undefined) return
      arming = true
      try {
        while (true) {
          if (disarm() || rearm) {
            rawMono = undefined
            rawWall = undefined
            rearm = false
          }
          if (closed || suspended !== undefined) break
          if (waiting() === 0) break
          const raw = rawMono ?? readMono()
          // The deadlines first: looking at the time of day may promote one into `heap`, where it is due at once.
          const deadline = deadlineLeft(rawWall ?? (deadlines.length > 0 ? look(raw) : Number.NaN))
          const wait = waitLeft(raw)
          const waitsFirst = wait !== undefined && (deadline === undefined || wait <= deadline)
          const left = (waitsFirst ? wait : deadline)!
          if (left <= 0n) {
            turning = true
            try {
              from.turn(() => { turning = false; next() })
            } catch (error) {
              turning = false
              throw error
            }
            break
          }
          const token = {}
          const ms = left > MAX_TIMER_EXACT ? MAX_TIMER_MS : Number(ceilMilliseconds(left))
          const cancel = from.timer(ms, () => {
            if (armed?.token !== token) return
            armed = undefined
            next()
          })
          if (closed || suspended !== undefined || rearm) {
            cancel()
            continue
          }
          // Equal delays retain the wait's ownership. Exact delays distinguish a distant deadline from an empty heap.
          armed = { token, cancel, ms: BigInt(ms) * MS_UNIT, left, armedAt: raw, queue: waitsFirst ? heap : deadlines }
          break
        }
      } finally {
        rearm = false
        arming = false
      }
    }

    /** Runs the first due entry under the single `(due, order)` total order on `heap`, one entry per turn. */
    const next = (): void => {
      if (closed || suspended !== undefined) return
      const raw = readMono()
      const wall = deadlines.length > 0 ? look(raw) : undefined
      const left = waitLeft(raw)
      if (left === undefined || left > 0n) { arm(raw, wall); return }
      const first = heap[0]!
      const run = first.run!
      first.run = undefined
      removeAt(heap, 0)
      dispatched++
      // Whatever it throws is handed on, and what still waits is seen to either way.
      running = true
      try { run() } finally { running = false; arm() }
    }

    /** Keep a timer when its delivery or its original exact plan already covers the new positive delay. */
    const covered = (left: bigint, raw: bigint): boolean =>
      armed !== undefined && left > 0n && (
        ceilMilliseconds(left) * MS_UNIT >= armedLeft(raw) ||
        left >= armed.left - (raw - armed.armedAt)
      )

    /**
     * Sees to the timer for the deadlines' sake, the clock having looked. The clock is not told when the time of day
     * is set, so where it looks is where it finds out: it asks for a turn where a deadline's time has come, and sets
     * the timer again where it would wake `SET_AFTER_MS` or more after the first deadline is due by `wall`, or where
     * that deadline is a new first and due sooner than the timer wakes. Otherwise the timer is left alone, so asking
     * the time sets none while the time of day goes on as the count does.
     */
    const seeToDeadlines = (raw: bigint, wall: number, newFirst: boolean, dueNow: boolean): void => {
      const left = deadlineLeft(wall)
      const late = Number.isFinite(wall) && armed !== undefined && left !== undefined && armedLeft(raw) - left >= SET_AFTER_EXACT
      if (dueNow || late || (newFirst && !covered(left!, raw))) arm(raw, wall)
    }

    const now: Clock['now'] = () => {
      if (deadlines.length > 0) {
        const raw = rawNow()
        const beforeCount = deadlines.length
        const wall = look(raw)
        seeToDeadlines(raw, wall, false, deadlines.length < beforeCount)
      } else {
        read()
      }
      return said!
    }

    const drop = (entry: Entry): void => {
      entry.run = undefined
      removeAt(entry.queue, entry.index)
    }

    /** Puts an entry in a heap, and returns it with what calls it off (re-arming only when removing the armed heap's head). */
    const enqueue = (queue: Entry[], due: bigint, run: () => void): { readonly entry: Entry; readonly cancel: () => void } => {
      const entry: Entry = { due, order: nextSeq++, run, queue, index: queue.length }
      queue.push(entry)
      siftUp(queue, entry.index)
      return {
        entry,
        cancel: () => {
          // A deadline moves from `deadlines` to `heap` once its time has come.
          const held = entry.queue
          if (held[entry.index] !== entry) return
          const wasHead = entry.index === 0
          entry.run = undefined
          removeAt(held, entry.index)
          if (wasHead && (armed?.queue === held || arming)) arm()
        },
      }
    }

    const after: Clock['after'] = (ms, run) => {
      assertFinite(ms)
      if (closed) throw new ClockClosedError()
      const left = floatToExact(Math.max(0, ms))
      const raw = rawNow()
      const at = monotonicAt(raw)
      const due = at + left
      if (due > MAX_EXACT) {
        throw new RangeError(`A clock wait of ${String(ms)} ms overflows the monotonic deadline`)
      }
      const wasFirst = heap[0]
      const { entry, cancel } = enqueue(heap, due, run)
      if (heap[0] !== wasFirst && !covered(due - at, raw)) {
        try {
          arm(raw)
        } catch (error) {
          drop(entry)
          throw error
        }
      }
      return cancel
    }

    const until: Clock['until'] = (time, run) => {
      if (!Number.isFinite(time)) {
        throw new RangeError(`A clock expects a finite time of day in milliseconds since 1970, and was given ${String(time)}`)
      }
      if (closed) throw new ClockClosedError()
      const raw = rawNow()
      const beforeCount = deadlines.length
      // Throws until `wall` has read finite: there is nothing yet to hold a deadline to.
      const wall = look(raw)
      const dueNow = time <= said! || deadlines.length < beforeCount
      const wasFirst = deadlines[0]
      // One whose time has come already joins `heap` at this look, identically to `after(0)`.
      const { entry, cancel } = time > said! ? enqueue(deadlines, floatToExact(time), run) : enqueue(heap, clear, run)
      try {
        seeToDeadlines(raw, wall, deadlines[0] !== wasFirst, dueNow)
      } catch (error) {
        drop(entry)
        throw error
      }
      return cancel
    }

    const sleep: Clock['sleep'] = (ms, options) => new Promise((resolve, reject) => {
      assertFinite(ms)
      const signal = options?.signal
      if (signal?.aborted) { reject(signal.reason); return }

      let settled = false
      let cancel: (() => void) | undefined
      const cleanup = (): void => {
        settled = true
        sleepers.delete(onClose)
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = (): void => {
        if (!signal!.aborted) return
        cleanup()
        cancel?.()
        reject(signal!.reason)
      }
      const onClose = (): void => {
        cleanup()
        reject(new ClockClosedError())
      }

      sleepers.add(onClose)
      signal?.addEventListener('abort', onAbort)
      try {
        cancel = after(ms, () => {
          cleanup()
          if (signal?.aborted) { reject(signal.reason); return }
          resolve()
        })
      } catch (error) {
        cleanup()
        reject(error)
        return
      }
      if (settled) cancel()
      else if (signal?.aborted) onAbort()
    })

    const close = (): void => {
      if (suspended !== undefined) finishSuspend(suspended, readMono())
      closed = true
      for (const queue of [heap, deadlines]) {
        for (const entry of queue) entry.run = undefined
        queue.length = 0
      }
      ownedTurns?.close()
      try {
        disarm()
      } finally {
        for (const onClose of [...sleepers]) onClose()
      }
    }

    this.clock = Object.freeze({ now, monotonic, after, until, sleep })
    this.waiting = waiting
    this.suspend = () => {
      if (closed || suspended !== undefined) return
      const raw = readMono()
      suspended = raw
      try {
        // A deadline whose time comes while suspended became due no earlier than this.
        if (deadlines.length > 0) look(raw)
      } finally {
        if (!arming) {
          arming = true
          try { disarm() } finally { rearm = false; arming = false }
          arm()
        }
      }
    }
    this.resume = () => {
      if (suspended === undefined) return
      const raw = readMono()
      finishSuspend(suspended, raw)
      // Resumption checkpoint: observe wall and admit reached deadlines when unresolved deadlines exist, independent of queued turns or running callbacks.
      const wall = deadlines.length > 0 ? look(raw) : undefined
      arm(raw, wall)
    }
    this.close = close
    clockInternals.set(this, {
      nextDue: () => heap[0]?.due,
      nextDeadline: () => deadlines[0]?.due,
      activeBase: () => activeBase,
      resumeAnchor: () => resumeAnchor,
      dispatched: () => dispatched,
      suspended: () => suspended !== undefined,
    })
  }
}
