# @apackdev/clock

**Time as a dependency, not a global.**

JavaScript treats `setTimeout` and `Date.now()` as globals, which makes asynchronous code hard to coordinate, shut down
cleanly, and test deterministically. `@apackdev/clock` gives the host one controllable clock (`ClockController`) and
hands subsystems a five-method `Clock` (`now`, `monotonic`, `after`, `until`, `sleep`)—with zero dependencies and the
same shape in production and deterministic tests. The surface is intentionally small; additions require a real caller
that cannot be served without them.

```ts
import { ClockController, type Clock } from '@apackdev/clock'

async function run(clock: Clock) {
  const ran: string[] = []
  clock.after(20, () => { ran.push('second') })
  clock.after(10, () => { ran.push('first') })
  // What `after` returns calls it off.
  clock.after(15, () => { ran.push('never') })()
  await clock.sleep(40)
  console.log(ran.join(', '))
}

const controller = new ClockController()
try {
  await run(controller.clock)
} finally {
  controller.close()
}
```

```text
first, second
```

## Wiring the host

The host constructs one `ClockController`, hands `controller.clock` to subsystems, wires OS sleep notifications if it
receives them, and closes the controller on shutdown. The sleep notifications are what run an `until` whose time passed
in the night as the machine wakes, where its timer would otherwise run as late as the machine slept. Shut down
subsystems before calling `controller.close()` (calling `close()` or a previously returned cancel function more than
once is a no-op). Every controller method is bound, so it can be passed directly as a listener:

```ts
const controller = new ClockController()
powerMonitor.on('suspend', controller.suspend)
powerMonitor.on('resume', controller.resume)
// Pass `controller.clock` to subsystems; call `controller.close()` on shutdown.
```

## In a test

For manual deterministic stepping (backoff, debounce, heartbeats, TTL, or wall-clock jumps), import `TestClock` from
`@apackdev/clock/testing`. It wraps the real `ClockController` via `ClockSources` rather than reimplementing a second
clock, flushes microtasks after every step, and guards against runaway loops:

```ts
import { TestClock } from '@apackdev/clock/testing'

const testClock = new TestClock({ wall: 1_000 })
const done = run(testClock.clock)
await testClock.advance(40)
await done
testClock.close()
```

For concurrency interleaving proofs, `Clock` has what [`@apackdev/link`](https://github.com/spankyed/apack-link)
accepts (`after`) and what [`@apackdev/orderings`](https://github.com/spankyed/apack-orderings) provides on a schedule
(`now`, `monotonic`, `after`, `until`, `sleep`), so code written against `Clock` runs unchanged under deterministic
schedules (`await run(schedule.clock)`). A schedule has no time of day to set: its `now()` is its `monotonic()`, the
time since the scenario began, and that is the time an `until` is held to there.

## API

Like `AbortController` and `AbortSignal`, `ClockController` is not a `Clock` — passing `controller` where a `Clock` is
expected is a compile error, so host controls cannot leak to consumers by mistake.

### What code is handed (`Clock`)

| | |
|---|---|
| `clock.after(ms, run)` | Runs `run` once when `ms` have passed, unless what it returns is called first |
| `clock.until(time, run)` | Runs `run` once when the time of day reaches `time` (milliseconds since 1970), unless what it returns is called first: once `now()` says `time` or later, and at once where it does already. Held to the time of day and not to `monotonic()`, so setting the time of day moves it and a suspended span does not hold it back |
| `clock.sleep(ms, options?)` | Resolves when `ms` have passed; accepts `{ signal?: AbortSignal }` |
| `clock.monotonic()` | Monotonic time in milliseconds from an arbitrary origin, never decreasing and excluding suspended spans. Subtract two readings (`clock.monotonic() - start`) to measure elapsed durations on the same timeline as `after` / `sleep` |
| `clock.now()` | The time of day in milliseconds since 1970, never earlier than what this clock last said. Note: `now()` is wall time (`Date.now()`), not monotonic time, so `now() + ms` is **not** when `after(ms)` fires; use `monotonic()` rather than subtracting `now()` readings to measure elapsed durations |

### What the host holds (`ClockController`)

| | |
|---|---|
| `new ClockController(sources?)` | Creates a controller on the real sources, or on custom `ClockSources` |
| `controller.clock` | Frozen `Clock` exposing only `now`, `monotonic`, `after`, `until`, and `sleep` |
| `controller.waiting()` | Count of entries currently waiting to run, `after` and `until` together |
| `controller.suspend()` / `resume()` | Suspends and resumes counting; nothing runs while suspended, time elapsed while suspended is not counted against what `after` waits for, and an `until` whose time passed meanwhile runs on `resume()` |
| `controller.close()` | Calls off everything waiting, clears any timer, rejects pending sleeps, and refuses later asks |

### Testing driver (`@apackdev/clock/testing`)

| | |
|---|---|
| `new TestClock(options?)` | Wraps `ClockController` on virtual `ClockSources` (`{ wall?: number \| Date; maxSteps?: number }`) |
| `testClock.clock` | Frozen `Clock` to pass to code under test |
| `testClock.elapsed()` | Total virtual monotonic time elapsed in milliseconds (starts at `0`, independent of `setWall()`; unlike `clock.monotonic()`, includes time advanced while suspended) |
| `testClock.advance(ms)` | Advances both virtual monotonic and wall time by finite `ms >= 0` event-by-event (including fractional and multi-decade waits, and each `until` as the wall time reaches it), flushing microtasks after each callback. Once it resolves, no `until` the wall time has reached is left waiting |
| `testClock.next()` | Runs the next due callback (advancing virtual monotonic and wall time to its deadline and skipping cancelled turns transparently) and flushes microtasks; returns `false` when idle, suspended, or closed |
| `testClock.drain()` | Runs all runnable callbacks in order (advancing virtual monotonic and wall time across each deadline, bounded by `maxSteps`), flushing microtasks after each |
| `testClock.setWall(wall)` | Jumps virtual wall time (`number` or `Date`, forward, backward, or non-finite) without moving monotonic time. An `until` it is set past runs on the next `advance`, `next`, or `drain`, with no time passing |
| `testClock.waiting()` / `suspend()` / `resume()` / `close()` | Host lifecycle controls forwarded to the underlying `ClockController` |

Notes on `TestClock` semantics:
- **Scope of isolation:** `TestClock` controls code wired to `Clock`, not the wider JS environment — unrelated I/O or raw global `setTimeout` callbacks may still run while awaiting the `MessageChannel` microtask barrier.
- **Exact deadlines:** `TestClock` jumps directly to each entry's exact first eligible instant (in `O(1)` time with respect to queue size `n`, over fixed-width `<= 2,099`-bit coordinates), whereas real runtimes wake at OS timer resolution (`>= Math.ceil(left)`).
- **Initial wall time:** `new TestClock({ wall })` rejects a non-finite `wall` (such as an invalid `Date`) with `RangeError`. Calling `setWall()` with a non-finite value before the first `clock.now()` causes `now()` to throw `RangeError` until a finite wall time is set.
- **Wall time & progression model:** virtual time follows explicit `advance()` and `setWall()` calls only — registering or dispatching side-effect-free work never alters the simulated monotonic or wall trajectory, and `advance()`, `drain()`, and repeated `next()` follow the same underlying timeline (under controlled observations). Monotonic time (`elapsed()`) is completely decoupled from `setWall()`. Both virtual sources are downward-rounded (`floor_f64`) projections of one exact `BigInt` progression coordinate `nowT` in `2^-1074` ms units, accumulating the exact binary64 values of supplied `advance(ms)` increments without additional summation rounding error (this is exact binary64 accumulation, not decimal arithmetic: e.g., `advance(0.1); advance(0.2)` and `advance(0.1 + 0.2)` advance by different exact totals, and `2,000 × advance(0.1)` exceeds `200` by `25 / 2^51` ms even though both display `200`). Projection maps `[-Number.MAX_VALUE, Number.MAX_VALUE]` to exact `floor_f64`, `(Number.MAX_VALUE, 2^1024)` to `Number.MAX_VALUE`, `>= 2^1024` to `+Infinity` (explicit overflow policy), and `< -Number.MAX_VALUE` to `-Infinity`. `advance(ms)` advances `nowT` by exact `floatToExact(ms)` (never advancing the exact coordinate beyond `nowT + ms`) and rejects `targetT >= 2^1024` with `RangeError` before mutating state; overflowing wall sums are clamped via `said` by `ClockController`, while finite `until()` targets (`<= Number.MAX_VALUE`) never select an overflowing wall instant.
- **Fractional duration contract (explicit floor policy):** because `ClockController.after(ms)` stores `due = monotonic() + ms` using ordinary IEEE-754 round-to-nearest addition while `TestClock` projects `nowT` downward, a fractional wait whose rounded `due` exceeds exact `nowT + ms` stays honestly pending after `advance(ms)` (for example, `await t.advance(1); t.clock.after(0.1, cb); await t.advance(0.1)` ends at `elapsed() === 1.0999999999999999 < 1.1`, leaving `cb` pending until `next()` or further advancement, matching `until(now() + 0.1)` at epoch scale). Exact-sum binary durations (integers, `.5`, `.25`, `.125`, etc.) complete at the advance boundary.
- **Deadlines:** an `until` runs at the exact first instant on the `2^-1074` ms timeline where the virtual wall reading reaches its target or later, in order with the waits around it. While the wall time is non-finite, advancing reaches no time of day: an `until` not yet due stays waiting (`next()` returns `false` and `drain()` resolves with it there), and waits go on running. One already due by what `now()` last said runs all the same, and counts against `maxSteps` where it keeps asking for another (`maxSteps` bounds counted callback dispatches, not an infinite synchronous callback or microtask loop).
- **Serial stepping & throws:** `advance`, `next`, and `drain` must be awaited one at a time (concurrent calls reject). If a callback throws, stepping stops at that callback's timestamp and the error rejects the step promise.

### Errors

- **Non-finite `ms` (`NaN`, `±Infinity`) or overflowing deadline (`monotonic + ms` overflows to `Infinity`):** `after` throws `RangeError`; `sleep` rejects with `RangeError`.
- **Non-finite `time`:** `until` throws `RangeError`. Any finite `time` is taken, past ones included.
- **Initially non-finite `wall()`:** `now()` and `until` throw `RangeError` if `wall()` has never returned a finite reading yet. Once a finite reading has been seen, later non-finite or backward readings keep what `now()` last said, and an `until` waits by that.
- **Aborted `signal`:** `sleep` cancels its wait and rejects with `signal.reason`. (If an earlier listener on `signal` suppresses the abort event via `stopImmediatePropagation()`, `sleep` rejects with `signal.reason` when it would have resolved instead of resolving.)
- **Closed clock:** `after` and `until` throw and `sleep` rejects with `ClockClosedError`. Match it by name
  (`error instanceof Error && error.name === 'ClockClosedError'`) rather than `instanceof`, so cross-realm or duplicate
  package loads still match.

## Source contracts (`ClockSources`)

`new ClockController(sources)` accepts any subset of four sources (`monotonic`, `wall`, `timer`, `turn`). Soundness
relies on these four contracts:

- **`monotonic()`** returns a finite number in milliseconds that never decreases, with a finite difference between any two readings (default: `performance.now()`).
- **`wall()`** returns milliseconds since 1970; it may jump, go back, or read non-finite (`now()` throws `RangeError` until a finite reading has been seen, and never follows it back after; default: `Date.now()`).
- **`timer(ms, run)`** never invokes `run` inline and returns a cancel function; it may wake early, late, or stale. In return, the clock only passes finite `ms` in `(0, MAX_TIMER_MS]` (`0x7fffffff`) and keeps at most one timer set (default: `setTimeout` / `clearTimeout`).
- **`turn(run)`** never invokes `run` inline and runs callbacks in the order asked (default: `setImmediate`, or a reused `MessageChannel` in browsers and Web Workers).

## What holds

- **Nothing runs early (to IEEE-754 double precision).** Duration is measured on `monotonic`, and what is due is checked again on every wake; an early
  timer runs nothing, and sub-millisecond remainders round up so OS jitter never spins at `0 ms`. (Standard float64 addition `monotonic() + ms` applies; positive delays smaller than half a ULP at the current monotonic timestamp round to `0`.)
  An `until` runs once `now()` says its time or later, which is read again on every wake and never taken from a timer
  having run.
- **Setting the time of day moves nothing `after` waits for.** When a wait is due is counted on `monotonic` alone, and
  `monotonic()` never reads `wall`. (`wall` is read to set the one timer wherever an `until` waits too, whichever of
  the two was asked for.)
- **An `until` is held to the time of day.** Set forward past its time, it is due; set back, it waits until the time
  of day is there again, with one timer for as long as that is. It is due by what `now()` says, so a time at or before
  what `now()` last said is due as it is asked for, however far back the time of day was set since.
- **A suspended span does not hold an `until` back.** Nothing runs while suspended, and an `until` whose time passed
  meanwhile is due on `resume()`; what `after` waits for counts none of the span.
- **`monotonic()` never goes back and excludes suspended spans.** Measuring `clock.monotonic() - start` matches `after()` and `sleep()` across `suspend()`/`resume()` and `close()`.
- **What `now()` says never goes back.** If `wall` moves backward or reads non-finite, `now()` keeps its last reading
  until `wall` passes it.
- **At most one underlying timer**, for what is due first of everything `after` and `until` wait for, and none once
  nothing waits, while suspended, or once closed.
- **Any finite wait works, and any finite time.** Waits longer than `MAX_TIMER_MS` (2 147 483 647 ms, about 24.8 days)
  wake in steps and run when due. Negative finite waits are treated as `0`, and a time already reached is due at once.
- **Each callback gets a turn of its own**, and nothing runs inline: `after(0, run)` and an `until` for a time already
  reached run on a later turn.
- **Eligibility and deterministic total-order arbitration:** a wait is eligible once active `monotonic()` reaches its
  `due`; a deadline is eligible once observed `now()` reaches its `time`. Duration waits and reached wall deadlines
  share one active-time priority queue under a single strict total order `(due, order)`, where each entry has a fixed
  active-time `due` and a unique scheduling `order`. Once entries are in that queue, cancelling an unrelated entry
  removes it without changing the relative order of surviving entries:
  - A wait uses its active-time `due` and its registration `order`.
  - An `until` whose target is already reached when requested receives the same immediate placement as `after(0)` —
    `due` at the current look's active time and a fresh `order` behind entries already due and ahead of later asks —
    so repeated `until(past)` calls never starve existing work. (Unlike `after(0)`, `until()` also observes `wall` and
    may promote other waiting deadlines during that look.)
  - When a future `until` becomes eligible at an observation, it receives a fixed active-time position derived from
    that observation: `at - (now - time)`, bounded below by the preceding observation boundary `clear` (including the
    look taken on `suspend()`). If projected strictly after `clear`, it retains its registration `order` so
    exact-moment ties with waits run in registration order. If the projection reaches or crosses the observation
    boundary (`<= clear`, e.g. across a wall jump, suspension, sampling coarseness, or rounding), it is placed at
    `clear` with a fresh `order` — behind entries already assigned `clear`, and ordered among deadlines admitted there
    together by wall target then registration `order`. (Because a boundary-admitted deadline is placed at `clear`, it
    may still precede a wait whose `due` lies strictly between `clear` and `at`.) This ordering is determined by
    observed clock samples; it does not recover the exact history of unobserved wall-clock changes.
- **Woken late, everything due runs**, in order, one turn each, and what is not yet due keeps waiting.
- **What a callback throws is its own.** The error propagates to whatever woke the clock, and remaining waits still run.
- **Zero runtime dependencies.** Runs in Node, Chromium, Firefox, WebKit, and dedicated Web Workers from one source.

## How it is checked

- **Cross-runtime specs:** unit specs ([tests/clock.spec.ts](tests/clock.spec.ts)), testing driver specs
  ([tests/testing.spec.ts](tests/testing.spec.ts)), and dedicated Web Worker specs
  ([tests/worker.spec.ts](tests/worker.spec.ts)) run in Node on Linux, macOS, and Windows, and in Chromium, Firefox,
  and WebKit.
- **Bounded exhaustive exploration:** [tests/proof.spec.ts](tests/proof.spec.ts) drives `ClockController` directly
  through every reachable state within finite bounds — up to 3 waits across scheduling, cancelling, suspend/resume,
  early/late/stale wakeups, and close; up to 2 waits across multi-step waits and re-entrant callbacks; up to 3 waits
  and deadlines together with the time of day set forward, set back, read as no time, and asked for; and up to 2
  across multi-step and re-entrant deadlines — checking safety at every state and verifying that every non-closed
  state drains to completion. What the clock has seen of the time of day is watched at the source it reads, so a
  deadline is held to what the clock could know.
- **Randomized traces with checked sources:** [tests/model.spec.ts](tests/model.spec.ts) runs 400 seeded traces of
  waits and deadlines while [tests/contracts.spec.ts](tests/contracts.spec.ts) checks all four source contracts on
  every call.
- **Every mutant is caught:** `npm run mutants` mutates `src/` and fails CI if a single mutant survives.

## What it does not do

- **It does not know the machine slept.** A late timer does not distinguish sleep from throttling, so nothing here
  guesses. Where `monotonic` pauses during sleep, sleep is not counted; where `monotonic` ticks through sleep, waits
  fire on wake just as `setTimeout` does, unless the host calls `suspend()` and `resume()`. An `until` whose time
  passed while the machine slept runs when the clock is next woken: on `resume()` where the host calls it, and
  otherwise when its timer runs, which where timers pause through sleep is as late as the machine slept.
- **It is not told when the time of day is set.** An `until` the time of day is set past, or set nearer to, is seen
  to when the clock next reads the time of day: on its next wake, on `resume()`, or when anything asks `now()` or for
  another `until`. Until then its timer has the wait it was set for still to run. Whoever learns that the time of day
  was set asks the clock the time, and that is all the telling it takes: an `until` set past runs, and a timer that
  would wake 2 ms or more after the first `until` is due is set again for when it is. Asking the time sets no timer
  otherwise.
- **It cannot wait out a `wall` that reads no time.** While `wall()` reads non-finite and an `until` waits that is not
  yet due, there is no time of day to set a timer by. The timer is set by what `now()` last said, and each time it
  wakes to find no time of day still, it is set again for as long: for an `until` 1 ms on from what `now()` last said,
  that is a wake every millisecond until `wall()` reads a time again. `Date.now()` always reads one.
- **It keeps nothing across a restart.** An `until` waits in memory, as everything here does: whoever keeps the time
  it is for asks for it again when the program starts, and one already passed runs at once.
- **Hidden browser tabs wake seldom.** Browsers throttle hidden-tab timers (often to once per minute), so waits there
  may run late, and never early.

## Requirements & installing

- **Runtime:** Node `>= 24.12.0`, or any browser / Web Worker with `performance.now`, `MessageChannel`, and `AbortSignal`.
- **Types:** TypeScript `>= 5.7` (tested against `ES2023` consumers with `skipLibCheck: false` and no `ESNext.Disposable`).

This package is not published to npm. Each `master` commit whose CI passed gets a GitHub prerelease, `pkg-<commit>`,
holding the packed tarball and its `SHA256SUMS`:

```json
"@apackdev/clock": "https://github.com/spankyed/apack-clock/releases/download/pkg-<commit>/apackdev-clock-0.1.0.tgz"
```

## License

MIT or Apache-2.0, at your option.
