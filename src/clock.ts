// A clock a program is handed in place of `setTimeout`, `Date.now()`, and `performance.now()`: something to run after
// this long, something to run at this time of day, elapsed monotonic time, and the time it is. Two heaps of what
// waits, one of waits ordered by when each is due and one of deadlines ordered by the time each is for, and at most
// one armed timer for whichever is due first.
//
// Both `after` and `monotonic()` share one active monotonic timeline that excludes suspended spans, so setting the
// time of day moves nothing `after` waits for and `resume()` is O(1). The time it is comes from `wall`, and is never
// earlier than what `now` last said; a deadline is due once what `now` says has reached it, so it is held to the time
// of day, moves when that is set, and is not held back by a suspended span.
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
   * due (to IEEE-754 double precision), and never inline: on a turn of its own, alone. Of two due at the same moment,
   * the one asked first runs first. Less than nothing is nothing. Throws `RangeError` for a non-finite `ms` or
   * overflowing deadline, and `ClockClosedError` once closed.
   */
  after(ms: number, run: () => void): () => void
  /**
   * Runs `run` once when the time of day reaches `time`, in milliseconds since 1970, unless what it returns is called
   * first: once `now()` says `time` or later, so never before that, and at once where it does already. Never inline:
   * on a turn of its own, alone. Of two for the same time, the one asked first runs first.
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
   * deadline, the time of day `now` is to have said.
   */
  readonly due: number
  /** Tie-breaker among entries due at the same moment, of either kind: lower was asked first. */
  readonly seq: number
  /** Callback to run when due; cleared on dispatch, cancel, or close so retained cancel handles do not retain it. */
  run: (() => void) | undefined
  /** Slot in the heap of what waits while present. */
  index: number
}

/** Whether `a` was asked before `b`. No two entries share a `seq`, so the lower of the two is one of them alone. */
const askedFirst = (a: Entry, b: Entry): boolean => Math.min(a.seq, b.seq) === a.seq

const before = (a: Entry, b: Entry): boolean => a.due < b.due || (a.due === b.due && askedFirst(a, b))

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
  /** Exact active monotonic moment the earliest wait is due, where one waits. */
  readonly nextDue: () => number | undefined
  /** The time of day the earliest deadline is for, where one waits. */
  readonly nextDeadline: () => number | undefined
  /** Active monotonic time accumulated up to the most recent resume. */
  readonly activeBase: () => number
  /** Raw `from.monotonic()` reading at the most recent resume. */
  readonly resumeAnchor: () => number
  /** The latest finite time of day the clock has read, which is what a deadline is due by, where it has read one. */
  readonly said: () => number | undefined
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
    /** Indexed min-heap of the deadlines: earliest time of day first, then lowest `seq`. */
    const deadlines: Entry[] = []
    /** One count for both heaps, so which of a wait and a deadline was asked first can be told. */
    let nextSeq = 0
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

    const waiting = (): number => heap.length + deadlines.length

    const disarm = (): void => {
      if (!armed) return
      const { cancel } = armed
      armed = undefined
      cancel()
    }

    const monotonicAt = (raw: number): number => activeBase + (raw - resumeAnchor)
    const monotonic: Clock['monotonic'] = () => monotonicAt(suspended ?? from.monotonic())

    const finishSuspend = (since: number, at: number): void => {
      activeBase += since - resumeAnchor
      resumeAnchor = at
      suspended = undefined
    }

    /** What `now` says having read `wall` as this: the latest finite reading seen, where any has been. */
    const see = (wall: number): number | undefined => {
      if (Number.isFinite(wall)) said = said === undefined ? wall : Math.max(said, wall)
      return said
    }

    /**
     * How long until the first deadline is due: nothing or less once what `now` says has reached it, and without end
     * where none waits. Until it is due, that is counted from what `wall` reads, where it reads a time at all: set
     * back, `wall` has further to go than what `now` says, which stands still until `wall` passes it, and a timer set
     * by that would wake the clock again and again with nothing to run.
     */
    const deadlineLeft = (rawWall?: number): number => {
      const first = deadlines[0]
      if (!first) return Number.POSITIVE_INFINITY
      const wall = rawWall ?? from.wall()
      // A deadline waits only once `wall` has read finite (`until`), so something has been said.
      const left = first.due - see(wall)!
      return left > 0 && Number.isFinite(wall) ? first.due - wall : left
    }

    /** How much of the armed timer's wait has yet to run on `from.monotonic()`, keeping differences small at any origin. */
    const armedLeft = (rawMono: number): number => armed!.ms - (rawMono - armed!.armedAt)

    /** Sees to what is due first: asks for a turn if it is due now, or arms one hop if it is not. */
    const arm = (rawMono?: number, rawWall?: number): void => {
      if (running || closed || turning || suspended !== undefined) return
      disarm()
      if (waiting() === 0) return
      const mono = rawMono ?? from.monotonic()
      const wait = heap[0] ? heap[0].due - monotonicAt(mono) : Number.POSITIVE_INFINITY
      const deadline = deadlineLeft(rawWall)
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
      // Of a wait and a deadline as far off, the timer is for both, and is kept as the wait's.
      armed = {
        token,
        cancel,
        ms,
        armedAt: mono,
        queue: heap.length > 0 && wait <= deadline ? heap : deadlines,
      }
    }

    /**
     * Runs what is due first if its moment has arrived, and only it: each entry runs on a turn of its own. Of a wait
     * and a deadline both due, the one that has been due longer was due first, each by its own clock, and of two due
     * as long, the one asked first.
     */
    const next = (): void => {
      if (closed || suspended !== undefined) return
      const mono = from.monotonic()
      const wall = deadlines.length > 0 ? from.wall() : undefined
      const wait = heap[0] ? heap[0].due - monotonicAt(mono) : Number.POSITIVE_INFINITY
      const deadline = deadlineLeft(wall)
      if (wait > 0 && deadline > 0) { arm(mono, wall); return }
      const queue = deadline < wait || (deadline === wait && askedFirst(deadlines[0]!, heap[0]!)) ? deadlines : heap
      const first = queue[0]!
      const run = first.run!
      first.run = undefined
      removeAt(queue, 0)
      dispatched++
      // Whatever it throws is handed on, and what still waits is seen to either way.
      running = true
      try { run() } finally { running = false; arm() }
    }

    /** Whether the timer that is set already wakes in time for an entry `left` from being due. */
    const covered = (left: number, rawMono?: number): boolean =>
      armed !== undefined && left > 0 && (left >= armed.ms || left >= armedLeft(rawMono ?? from.monotonic()))

    /**
     * Sees to the first deadline after reading `wall`: asks for a turn where it is due, or re-arms where the timer
     * would wake `SET_AFTER_MS` or more after it is due by a finite `wall` (or where a new head is sooner than what
     * remains on the armed timer). Reads `from.monotonic()` at most once across the check and any re-arm.
     */
    const seeDeadline = (wall: number, at: number, headChanged: boolean): void => {
      const first = deadlines[0]
      if (!first) return
      const left = first.due <= at || !Number.isFinite(wall) ? first.due - at : first.due - wall
      if (left <= 0) { arm(undefined, wall); return }
      let rawMono: number | undefined
      const late = Number.isFinite(wall) && armed !== undefined && armed.ms - left >= SET_AFTER_MS
        && armedLeft(rawMono = from.monotonic()) - left >= SET_AFTER_MS
      if (late || (headChanged && !covered(left, rawMono))) arm(rawMono, wall)
    }

    const now: Clock['now'] = () => {
      const wall = from.wall()
      const at = see(wall)
      if (at === undefined) throw new RangeError(`A clock expects a finite wall time, and was given ${String(wall)}`)
      seeDeadline(wall, at, false)
      return at
    }

    /** Puts an entry in a heap, and returns what calls it off. Cancelling re-arms only where the timer was for this heap's first. */
    const enqueue = (queue: Entry[], due: number, run: () => void): (() => void) => {
      const entry: Entry = { due, seq: nextSeq++, run, index: queue.length }
      queue.push(entry)
      siftUp(queue, entry.index)
      return () => {
        if (queue[entry.index] !== entry) return
        const wasHead = entry.index === 0
        entry.run = undefined
        removeAt(queue, entry.index)
        if (wasHead && armed?.queue === queue) arm()
      }
    }

    const after: Clock['after'] = (ms, run) => {
      assertFinite(ms)
      if (closed) throw new ClockClosedError()
      const left = Math.max(0, ms)
      const raw = suspended ?? from.monotonic()
      const due = monotonicAt(raw) + left
      if (!Number.isFinite(due)) {
        throw new RangeError(`A clock wait of ${String(ms)} ms overflows the monotonic deadline`)
      }
      const wasHead = heap[0]
      const cancel = enqueue(heap, due, run)
      if (heap[0] !== wasHead && !covered(left, raw)) arm(raw)
      return cancel
    }

    const until: Clock['until'] = (time, run) => {
      if (!Number.isFinite(time)) {
        throw new RangeError(`A clock expects a finite time of day in milliseconds since 1970, and was given ${String(time)}`)
      }
      if (closed) throw new ClockClosedError()
      const wall = from.wall()
      const at = see(wall)
      // Throws until `wall` has read finite: there is nothing yet to hold a deadline to.
      if (at === undefined) throw new RangeError(`A clock expects a finite wall time, and was given ${String(wall)}`)
      const wasHead = deadlines[0]
      const cancel = enqueue(deadlines, time, run)
      seeDeadline(wall, at, deadlines[0] !== wasHead)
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
      for (const queue of [heap, deadlines]) {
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
      nextDue: () => heap[0]?.due,
      nextDeadline: () => deadlines[0]?.due,
      activeBase: () => activeBase,
      resumeAnchor: () => resumeAnchor,
      said: () => said,
      dispatched: () => dispatched,
      suspended: () => suspended !== undefined,
    })
  }
}
