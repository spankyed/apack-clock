// A clock a program is handed in place of `setTimeout`, `Date.now()`, and `performance.now()`: something to run after
// this long, something to run at this time of day, elapsed monotonic time, and the time it is. What waits is in three
// heaps: the waits, ordered by when each is due; the deadlines whose time has not come, ordered by the time each is
// for; and the deadlines whose time has come, in the order it came. At most one timer is armed, for whichever is due
// first.
//
// Both `after` and `monotonic()` share one active monotonic timeline that excludes suspended spans, so setting the
// time of day moves nothing `after` waits for and `resume()` is O(1). The time it is comes from `wall`, and is never
// earlier than what `now` last said; a deadline is due once what `now` says has reached it, so it is held to the time
// of day, moves when that is set, and is not held back by a suspended span.
//
// Everything due runs in the order it became due. A wait became due at its moment on `monotonic()`. A deadline became
// due when the time of day reached its time, and the clock places that on `monotonic()` once, as it sees that it has.
//
// What it reads and what wakes it are handed in (`ClockSources`). A program hands in nothing and gets the real ones; a
// spec hands in its own and chooses when each thing happens.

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
 * Match by `error instanceof Error && error.name === 'ClockClosedError'` rather than `instanceof` across realms or
 * duplicate package copies.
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
   * Subtract two readings (`clock.monotonic() - start`) to measure elapsed duration on the same timeline as `after()`
   * and `sleep()`, unaffected by wall-clock jumps.
   */
  monotonic(): number
  /**
   * Runs `run` once when `ms` have passed on `monotonic()`, unless what it returns is called first. Never before it is
   * due (to IEEE-754 double precision), and never inline: on a turn of its own, alone. What is due runs in the order
   * it became due, an `until` among them, and of two that became due at the same moment, the one asked first runs
   * first. Less than nothing is nothing. Throws `RangeError` for a non-finite `ms` or overflowing deadline, and
   * `ClockClosedError` once closed.
   */
  after(ms: number, run: () => void): () => void
  /**
   * Runs `run` once when the time of day reaches `time`, in milliseconds since 1970, unless what it returns is called
   * first: once `now()` says `time` or later, and never before that. Never inline: on a turn of its own, alone.
   *
   * What is due runs in the order it became due, an `after` among them. This became due when the time of day reached
   * `time`, or as it was asked for where the time of day already had: so it runs behind what was due before it and
   * ahead of what is asked after it, as `after(0, run)` in its place would. Of two that became due at the same
   * moment, the one asked first runs first.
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

interface Entry {
  /**
   * When this entry may run: for a wait, the moment on `monotonic()` (active time, excluding suspended spans); for a
   * deadline, the time of day `now` is to have said. Once the clock has seen a deadline's time come, it is the
   * moment on `monotonic()` at which the deadline became due, as a wait's is.
   */
  due: number
  /** Which of a wait and a deadline that became due at the same moment was asked first: the lower. */
  readonly seq: number
  /**
   * Its place among entries of its heap with the same `due`: the lower is first. That is `seq`, until a deadline's
   * time has come, and from then its place in the line of those, which is the order their times came in.
   */
  order: number
  /** Callback to run when due; cleared on dispatch, cancel, or close so retained cancel handles do not retain it. */
  run: (() => void) | undefined
  /** The heap it is in, while it waits. */
  queue: Entry[]
  /** Slot in that heap while present. */
  index: number
}

/** Whether `a` is the lower of two numbers that are never the same, so that it is one of them alone. */
const lower = (a: number, b: number): boolean => Math.min(a, b) === a

/** Whether `a` is before `b` in the heap they share: no two there have both the same `due` and the same `order`. */
const before = (a: Entry, b: Entry): boolean => a.due < b.due || (a.due === b.due && lower(a.order, b.order))

/**
 * Whether `a` became due before `b`, one a wait and the other a deadline whose time has come: the one asked first,
 * of two that became due at the same moment. No two entries share a `seq`.
 */
const dueFirst = (a: Entry, b: Entry): boolean => a.due < b.due || (a.due === b.due && lower(a.seq, b.seq))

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
  let port1: { onmessage: (() => void) | null; unref?: () => void } | undefined
  return {
    turn: (run) => {
      if (!channel) {
        channel = new MessageChannel()
        // Node's types omit `onmessage` on MessagePort, and both Node and browsers provide it.
        port1 = channel.port1 as unknown as { onmessage: (() => void) | null; unref?: () => void }
        port1.onmessage = () => { asked.shift()!() }
        port1.unref?.()
      }
      asked.push(run)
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

/** Package-internal hooks used by `@apackdev/clock/testing`; never re-exported from `@apackdev/clock`. */
export interface ClockInternal {
  /**
   * Exact active monotonic moment the next thing is due on the count, where one waits: a deadline whose time has
   * come, which is due already, and otherwise the earliest wait.
   */
  readonly nextDue: () => number | undefined
  /** The time of day the earliest deadline whose time has not come is for, where one waits. */
  readonly nextDeadline: () => number | undefined
  /** Active monotonic time accumulated up to the most recent resume. */
  readonly activeBase: () => number
  /** Raw `from.monotonic()` reading at the most recent resume. */
  readonly resumeAnchor: () => number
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
   * Resumes counting from here; time spent suspended is excluded from what a wait counts and from `monotonic()`, and
   * a deadline whose time has passed is due.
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

    /** Indexed min-heap of the waits: earliest due on `monotonic()` first, then lowest `seq`. */
    const heap: Entry[] = []
    /** Indexed min-heap of the deadlines whose time has not come: earliest time of day first, then lowest `seq`. */
    const deadlines: Entry[] = []
    /**
     * The deadlines whose time has come, in the order it came, each due from the moment on `monotonic()` it became
     * due. Each joins at the end, behind every one already there, so this is a heap as it stands, and one can be
     * called off from the middle of it as from the others.
     */
    const reached: Entry[] = []
    /** One count for all of them, so which of a wait and a deadline was asked first can be told. */
    let nextSeq = 0
    /**
     * The moment on `monotonic()` at which the clock last looked at the time of day. No deadline still held for its
     * time was due then, so none became due before it. Set by the look `until` takes, before any deadline is held.
     */
    let clear = 0
    /**
     * The one armed timer, tagged by identity so a stale wakeup cannot disarm a newer one: how long it was set for,
     * the reading of `from.monotonic()` when it was set, and the heap whose first it was set for.
     */
    let armed: {
      readonly token: object
      readonly cancel: () => void
      readonly ms: number
      readonly armedAt: number
      readonly queue: Entry[]
    } | undefined
    /** Whether a turn has already been asked for to run what is due. */
    let turning = false
    /** Whether a due callback is running now: delays re-arming until `finally` so edits inside it arm once. */
    let running = false
    /** Reading of `monotonic` when counting suspended, while suspended. */
    let suspended: number | undefined
    // Two anchors instead of one `suspendedTotal` offset: `raw - offset` can round below the prior reading after a large suspend.
    let activeBase = 0
    let resumeAnchor = 0
    let closed = false
    /** Latest finite reading of `wall` the clock has seen, which is what `now` says, if any has been seen yet. */
    let said: number | undefined
    /** Pending sleeps rejected with `ClockClosedError` if the clock closes first. */
    const sleepers = new Set<() => void>()
    /** Count of due entries actually dispatched to user callbacks. */
    let dispatched = 0

    const waiting = (): number => heap.length + deadlines.length + reached.length

    const disarm = (): void => {
      if (!armed) return
      const { cancel } = armed
      armed = undefined
      cancel()
    }

    /** The reading of `from.monotonic()` the count stands at: where it stopped, while suspended. */
    const rawNow = (): number => suspended ?? from.monotonic()
    const monotonicAt = (raw: number): number => activeBase + (raw - resumeAnchor)
    const monotonic: Clock['monotonic'] = () => monotonicAt(rawNow())

    const finishSuspend = (since: number, at: number): void => {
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
      if (Number.isFinite(wall)) said = said === undefined ? wall : Math.max(said, wall)
      if (said === undefined) throw new RangeError(`A clock expects a finite wall time, and was given ${String(wall)}`)
      return wall
    }

    /**
     * Looks at the time of day, `monotonic` having just read `raw`, and returns what `wall` read. Every deadline whose
     * time has come by what `now` says joins those that are due, in the order of their times, each from the moment it
     * became due: as long before this look as the time of day is past its time, and no earlier than the look before,
     * when it was not yet due. The time of day set forward, or gone on through a suspended span, is past a deadline
     * by more than the count has gone on, and the look before is all that is known of when.
     */
    const look = (raw: number): number => {
      const wall = read()
      const at = monotonicAt(raw)
      for (let first = deadlines[0]; first !== undefined && first.due <= said!; first = deadlines[0]) {
        removeAt(deadlines, 0)
        first.due = Math.max(clear, at - (said! - first.due))
        first.order = nextSeq++
        first.queue = reached
        place(reached, reached.length, first)
      }
      clear = at
      return wall
    }

    /** How long until the first wait is due, `monotonic` reading `raw`: nothing or less once it is, and without end where none waits. */
    const waitLeft = (raw: number): number => {
      const first = heap[0]
      return first ? first.due - monotonicAt(raw) : Number.POSITIVE_INFINITY
    }

    /**
     * How long until the first deadline whose time has not come is due, the clock having looked and `wall` read this:
     * more than nothing, and without end where none waits. It is counted from what `wall` read, where that is a time
     * at all: set back, `wall` has further to go than what `now` says, which stands still until `wall` passes it, and
     * a timer set by that would wake the clock again and again with nothing to run.
     */
    const deadlineLeft = (wall: number): number => {
      const first = deadlines[0]
      if (first === undefined) return Number.POSITIVE_INFINITY
      return Number.isFinite(wall) ? first.due - wall : first.due - said!
    }

    /** How much of the armed timer's wait has yet to run, `from.monotonic()` reading `raw`: a difference, which stays exact from any start. */
    const armedLeft = (raw: number): number => armed!.ms - (raw - armed!.armedAt)

    /**
     * Sees to what is due first: asks for a turn if it is due now, or arms one hop if it is not. Reads each source
     * once at most, and not at all what it is handed: `monotonic` as `rawMono`, and `wall` as `rawWall` where the
     * clock has looked already.
     */
    const arm = (rawMono?: number, rawWall?: number): void => {
      if (running || closed || turning || suspended !== undefined) return
      disarm()
      if (waiting() === 0) return
      const raw = rawMono ?? from.monotonic()
      // The deadlines first: looking at the time of day may find one whose time has come, which is due at once.
      const deadline = deadlineLeft(rawWall ?? (deadlines.length > 0 ? look(raw) : Number.NaN))
      const wait = reached.length > 0 ? 0 : waitLeft(raw)
      const left = Math.min(wait, deadline)
      if (left <= 0) {
        turning = true
        from.turn(() => { turning = false; next() })
        return
      }
      const token = {}
      const ms = Math.min(Math.ceil(left), MAX_TIMER_MS)
      const cancel = from.timer(ms, () => {
        if (armed?.token !== token) return
        armed = undefined
        next()
      })
      // Of a wait and a deadline as far off, the timer is for both, and is kept as the wait's. With no wait, it is
      // the deadline's however far off that is: further than a number holds, it is as far as no wait at all.
      armed = { token, cancel, ms, armedAt: raw, queue: heap.length > 0 && wait <= deadline ? heap : deadlines }
    }

    /**
     * Runs what became due first if anything is due, and only it: each entry runs on a turn of its own. The first
     * wait and the first deadline whose time has come are each the first of their kind, and of the two, the one that
     * became due first runs, or the one asked first where that was at the same moment.
     */
    const next = (): void => {
      if (closed || suspended !== undefined) return
      const raw = from.monotonic()
      const wall = deadlines.length > 0 ? look(raw) : undefined
      const wait = waitLeft(raw)
      const deadline = reached[0]
      if (wait > 0 && deadline === undefined) { arm(raw, wall); return }
      const queue = deadline !== undefined && (wait > 0 || dueFirst(deadline, heap[0]!)) ? reached : heap
      const first = queue[0]!
      const run = first.run!
      first.run = undefined
      removeAt(queue, 0)
      dispatched++
      // Whatever it throws is handed on, and what still waits is seen to either way.
      running = true
      try { run() } finally { running = false; arm() }
    }

    /** Whether the timer that is set wakes in time anyway for what is `left` from being due, where that is not now. */
    const covered = (left: number, raw: number): boolean => armed !== undefined && left > 0 && left >= armedLeft(raw)

    /**
     * Sees to the timer for the deadlines' sake, the clock having looked. The clock is not told when the time of day
     * is set, so where it looks is where it finds out: it asks for a turn where a deadline's time has come, and sets
     * the timer again where it would wake `SET_AFTER_MS` or more after the first deadline is due by `wall`, or where
     * that deadline is a new first and due sooner than the timer wakes. Otherwise the timer is left alone, so asking
     * the time sets none while the time of day goes on as the count does.
     */
    const seeToDeadlines = (raw: number, wall: number, newFirst: boolean): void => {
      const left = deadlineLeft(wall)
      const late = Number.isFinite(wall) && armed !== undefined && armedLeft(raw) - left >= SET_AFTER_MS
      if (reached.length > 0 || late || (newFirst && !covered(left, raw))) arm(raw, wall)
    }

    const now: Clock['now'] = () => {
      if (deadlines.length > 0) {
        const raw = rawNow()
        seeToDeadlines(raw, look(raw), false)
      } else {
        read()
      }
      return said!
    }

    /** Puts an entry in a heap, and returns what calls it off, which sets the timer again only where it was set for the first of that heap. */
    const enqueue = (queue: Entry[], due: number, run: () => void): (() => void) => {
      const seq = nextSeq++
      const entry: Entry = { due, seq, order: seq, run, queue, index: queue.length }
      queue.push(entry)
      siftUp(queue, entry.index)
      return () => {
        // A deadline is in another heap once its time has come.
        const held = entry.queue
        if (held[entry.index] !== entry) return
        const wasHead = entry.index === 0
        entry.run = undefined
        removeAt(held, entry.index)
        if (wasHead && armed?.queue === held) arm()
      }
    }

    const after: Clock['after'] = (ms, run) => {
      assertFinite(ms)
      if (closed) throw new ClockClosedError()
      const left = Math.max(0, ms)
      const raw = rawNow()
      const due = monotonicAt(raw) + left
      if (!Number.isFinite(due)) {
        throw new RangeError(`A clock wait of ${String(ms)} ms overflows the monotonic deadline`)
      }
      const wasFirst = heap[0]
      const cancel = enqueue(heap, due, run)
      if (heap[0] !== wasFirst && !covered(left, raw)) arm(raw)
      return cancel
    }

    const until: Clock['until'] = (time, run) => {
      if (!Number.isFinite(time)) {
        throw new RangeError(`A clock expects a finite time of day in milliseconds since 1970, and was given ${String(time)}`)
      }
      if (closed) throw new ClockClosedError()
      const raw = rawNow()
      // Throws until `wall` has read finite: there is nothing yet to hold a deadline to.
      const wall = look(raw)
      const wasFirst = deadlines[0]
      // One whose time has come already is due from this look, behind every deadline that was due before it.
      const cancel = time > said! ? enqueue(deadlines, time, run) : enqueue(reached, clear, run)
      seeToDeadlines(raw, wall, deadlines[0] !== wasFirst)
      return cancel
    }

    const sleep: Clock['sleep'] = (ms, options) => new Promise((resolve, reject) => {
      assertFinite(ms)
      const signal = options?.signal
      if (signal?.aborted) { reject(signal.reason); return }

      let cancel: () => void
      const cleanup = (): void => {
        sleepers.delete(onClose)
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = (): void => {
        if (!signal!.aborted) return
        cleanup()
        cancel()
        reject(signal!.reason)
      }
      const onClose = (): void => {
        cleanup()
        reject(new ClockClosedError())
      }

      cancel = after(ms, () => {
        cleanup()
        if (signal?.aborted) { reject(signal.reason); return }
        resolve()
      })
      sleepers.add(onClose)
      signal?.addEventListener('abort', onAbort)
    })

    const close = (): void => {
      if (suspended !== undefined) finishSuspend(suspended, from.monotonic())
      closed = true
      disarm()
      for (const queue of [heap, deadlines, reached]) {
        for (const entry of queue) entry.run = undefined
        queue.length = 0
      }
      ownedTurns?.close()
      for (const onClose of [...sleepers]) onClose()
    }

    this.clock = Object.freeze({ now, monotonic, after, until, sleep })
    this.waiting = waiting
    this.suspend = () => {
      if (closed || suspended !== undefined) return
      suspended = from.monotonic()
      // A deadline whose time comes while suspended became due no earlier than this.
      if (deadlines.length > 0) look(suspended)
      disarm()
    }
    this.resume = () => {
      if (suspended === undefined) return
      const raw = from.monotonic()
      finishSuspend(suspended, raw)
      arm(raw)
    }
    this.close = close
    clockInternals.set(this, {
      nextDue: () => (reached[0] ?? heap[0])?.due,
      nextDeadline: () => deadlines[0]?.due,
      activeBase: () => activeBase,
      resumeAnchor: () => resumeAnchor,
      dispatched: () => dispatched,
      suspended: () => suspended !== undefined,
    })
  }
}
