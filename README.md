# @apackdev/clock

**Time as a dependency, not a global.**

JavaScript treats `setTimeout` and `Date.now()` as globals, which makes asynchronous code hard to coordinate, shut
down cleanly, and test deterministically. `@apackdev/clock` gives the host one controllable clock (`ClockController`)
and hands subsystems a small `Clock` interface—with zero dependencies and the same shape in production and deterministic
tests. See [docs/temporal-contract.md](docs/temporal-contract.md) for the canonical formal contract.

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

## Entry points

| Entry point | Consumer capabilities | Contract summary |
|---|---|---|
| `@apackdev/clock` | `now`, `monotonic`, `after`, `sleep` | Duration scheduling on one indexed heap, active monotonic timeline excluding suspended spans, monotonic wall clamping |
| `@apackdev/clock/testing` | `TestClock` for `@apackdev/clock` | Exact `BigInt` (`2^-1074` ms) virtual coordinate with `floor_f64` projections; active `advance(ms)` progresses by at least `ms` to the active duration target |
| `@apackdev/clock/deadline-clock` | Above plus `until` | Conservative extension with two indexed heaps (`heap` and `deadlines`), wall-time eligibility, unified `(due, order)` arbitration, `O(1)` active-time accounting plus `O(k log n)` synchronous promotion |
| `@apackdev/clock/deadline-clock/testing` | `TestClock` for `@apackdev/clock/deadline-clock` | Same exact `BigInt` virtual coordinate and active-target `advance(ms)` policy, plus exact wall-deadline reachability |
| `@apackdev/clock/exact-clock` *(experimental)* | `now`, `monotonic`, `after`, `until`, `sleep` | Exact `BigInt` (`2^-1074` ms) scheduling priorities, active-time accounting, and duration construction; `monotonic()` is a nearest-even projection |
| `@apackdev/clock/exact-clock/testing` *(experimental)* | `TestClock` for `@apackdev/clock/exact-clock` | Exact-increment `advance(ms)` without endpoint extension; positive sub-ULP waits preserved and partition-independent |

Each public runtime entry (`@apackdev/clock`, `@apackdev/clock/deadline-clock`, and `@apackdev/clock/exact-clock`)
exports only `ClockController`, `ClockClosedError`, and `MAX_TIMER_MS` (plus their TypeScript types). Internal testing
hooks stay package-private.

> **Use the matching testing entrypoint for your production profile:** `@apackdev/clock` → `@apackdev/clock/testing`,
> `@apackdev/clock/deadline-clock` → `@apackdev/clock/deadline-clock/testing`, and `@apackdev/clock/exact-clock` →
> `@apackdev/clock/exact-clock/testing`. `@apackdev/clock/exact-clock/testing` implements a different temporal contract
> (exact-increment `advance()`, preserved positive sub-ULP waits), not a higher-precision substitute for either `Number`
> testing driver.

## Wiring the host

The host constructs one `ClockController`, hands `controller.clock` to subsystems, wires OS sleep notifications if it
receives them, and closes the controller on shutdown. Shut down subsystems before calling `controller.close()`
(calling `close()` or a previously returned cancel function more than once is a no-op). Every controller method is
bound, so it can be passed directly as a listener:

```ts
const controller = new ClockController()
powerMonitor.on('suspend', controller.suspend)
powerMonitor.on('resume', controller.resume)
// Pass `controller.clock` to subsystems; call `controller.close()` on shutdown.
```

## In a test

For manual deterministic stepping (backoff, debounce, heartbeats, TTL, or wall-clock jumps), import `TestClock` from
`@apackdev/clock/testing` (or `@apackdev/clock/deadline-clock/testing` when testing `until()`). It wraps the real
`ClockController` via `ClockSources` rather than reimplementing a second clock, flushes microtasks after every step, and
guards against runaway loops:

```ts
import { TestClock } from '@apackdev/clock/testing'

const testClock = new TestClock({ wall: 1_000 })
const done = run(testClock.clock)
await testClock.advance(40)
await done
testClock.close()
```

For concurrency interleaving proofs under the common ideal-clock profile (`now`, `monotonic`, `after`, `sleep` with
zero host jitter, single-callback-per-turn dispatch, and FIFO tie-breaking), `Clock` matches the shape that
[`@apackdev/link`](https://github.com/spankyed/apack-link) accepts (`after`) and that
[`@apackdev/orderings`](https://github.com/spankyed/apack-orderings) provides on a schedule, so code written against
`Clock` runs unchanged under deterministic schedules (`await run(schedule.clock)`).

## API (`@apackdev/clock` & `@apackdev/clock/testing`)

Like `AbortController` and `AbortSignal`, `ClockController` is not a `Clock` — passing `controller` where a `Clock` is
expected is a compile error, so host controls cannot leak to consumers by mistake.

### What code is handed (`Clock`)

| | |
|---|---|
| `clock.after(ms, run)` | Runs `run` once when `ms` have passed, unless what it returns is called first |
| `clock.sleep(ms, options?)` | Resolves when `ms` have passed; accepts `{ signal?: AbortSignal }` |
| `clock.monotonic()` | Monotonic time in milliseconds from an arbitrary origin, never decreasing, bounded above by raw `monotonic()`, and excluding suspended spans. Subtract two readings (`clock.monotonic() - start`) to measure elapsed durations on the same timeline as `after` / `sleep` |
| `clock.now()` | The time of day in milliseconds since 1970, never earlier than what this clock last said. Note: `now()` is wall time (`Date.now()`), not monotonic time, so `now() + ms` is **not** when `after(ms)` fires; use `monotonic()` rather than subtracting `now()` readings to measure elapsed durations |

### What the host holds (`ClockController`)

| | |
|---|---|
| `new ClockController(sources?)` | Creates a controller on the real sources, or on custom `ClockSources` |
| `controller.clock` | Frozen `Clock` exposing only `now`, `monotonic`, `after`, and `sleep` |
| `controller.waiting()` | Count of entries currently waiting to run |
| `controller.suspend()` / `resume()` | Suspends and resumes counting; time elapsed while suspended is not counted against what waits |
| `controller.close()` | Calls off everything waiting, clears any timer, rejects pending sleeps, and refuses later asks |

### Testing driver (`@apackdev/clock/testing`)

| | |
|---|---|
| `new TestClock(options?)` | Wraps `ClockController` on virtual `ClockSources` (`{ wall?: number \| Date; maxSteps?: number }`) |
| `testClock.clock` | Frozen `Clock` to pass to code under test |
| `testClock.elapsed()` | Total virtual monotonic time elapsed in milliseconds (starts at `0`, independent of `setWall()`; unlike `clock.monotonic()`, includes time advanced while suspended) |
| `testClock.advance(ms)` | Advances virtual time by at least finite `ms >= 0`, reaching the active duration target (`monotonic() + ms`) while running, jumping event-by-event across due callbacks and flushing microtasks after each |
| `testClock.next()` | Runs the next due callback (advancing virtual monotonic and wall time to its first eligible instant and skipping cancelled turns transparently) and flushes microtasks; returns `false` when idle, suspended, or closed |
| `testClock.drain()` | Runs all runnable callbacks in order (advancing virtual monotonic and wall time across each first eligible instant, bounded by `maxSteps`), flushing microtasks after each |
| `testClock.setWall(wall)` | Jumps virtual wall time (`number` or `Date`, forward, backward, or non-finite) without moving monotonic time |
| `testClock.waiting()` / `suspend()` / `resume()` / `close()` | Host lifecycle controls forwarded to the underlying `ClockController` |

Notes on `TestClock` semantics (shared by `@apackdev/clock/testing` and `@apackdev/clock/deadline-clock/testing`; full
formal rules in [docs/temporal-contract.md](docs/temporal-contract.md)):
- **Scope of isolation:** `TestClock` controls code wired to `Clock`, not the wider JS environment — unrelated I/O or raw global `setTimeout` callbacks may still run while awaiting the `MessageChannel` microtask barrier.
- **Exact virtual coordinate & first eligible instant:** Virtual monotonic time (`floor_f64(nowT)`) and virtual wall time (`floor_f64(wallBase + (nowT - wallAnchorT))`) are downward-rounded projections of one exact `BigInt` coordinate `nowT` in `2^-1074` ms units. Because `nowT` is never rebased on internal dispatch, `next()`, `drain()`, or `setWall()`, side-effect-free callbacks never perturb virtual monotonic or wall trajectories. `TestClock` jumps directly in `O(1)` (at most 65 monotone predicate probes for duration waits) to the first eligible representable `Number` reading (or first eligible exact virtual coordinate for wall deadlines), whereas real runtimes wake at OS timer resolution (`>= Math.ceil(left)`).
- **Active-target `advance(ms)` policy:** While running, `advance(ms)` freezes its endpoint before dispatch as `max(nowT + exact(ms), firstEligible(monotonic() + ms))`, independent of queued callbacks. Any fresh `after(ms)` or `sleep(ms)` registered immediately before `advance(ms)` becomes due while the clock remains active, though binary64 resolution may require advancing slightly past exact `ms` — consequently, splitting an active `advance(a + b)` into `advance(a); advance(b)` need not land on the same combined endpoint. While suspended, `advance(ms)` adds exact `ms` to `nowT`.
- **Overflow policy:** Downward projection maps `[-Number.MAX_VALUE, Number.MAX_VALUE]` to exact `floor_f64`, saturates `(Number.MAX_VALUE, 2^1024)` to `Number.MAX_VALUE`, and maps `>= 2^1024` to `+Infinity` (`< -Number.MAX_VALUE` to `-Infinity`). An `advance(ms)` whose endpoint reaches `>= 2^1024` rejects with `RangeError` before mutating state; `next()`/`drain()` reject with `RangeError` if the next wait or deadline lies past `Number.MAX_VALUE`.
- **Initial wall time:** `new TestClock({ wall })` rejects a non-finite `wall` (such as an invalid `Date`) with `RangeError`. Calling `setWall()` with a non-finite value before the first `clock.now()` causes `now()` to throw `RangeError` until a finite wall time is set.
- **Serial stepping & throws:** `advance`, `next`, and `drain` must be awaited one at a time (concurrent calls reject). If a callback throws, stepping stops at that callback's timestamp and the error rejects the step promise.

## Deadline clock (`@apackdev/clock/deadline-clock` & `/deadline-clock/testing`)

Import from `@apackdev/clock/deadline-clock` (and `@apackdev/clock/deadline-clock/testing`) when code also needs
wall-clock deadlines (`clock.until(time, run)`):

| | |
|---|---|
| `clock.until(time, run)` | Runs `run` once when `now()` reaches `time` (milliseconds since 1970), unless what it returns is called first. Held to wall time: moves when wall time jumps and is not held back by suspended spans |

Deadline-clock contract summary (see [docs/temporal-contract.md](docs/temporal-contract.md) for the complete spec):
- **Shared duration laws & ideal-driver parity:** On code using only `now`, `monotonic`, `after`, and `sleep`, `@apackdev/clock/deadline-clock` satisfies the same abstract duration eligibility, ordering, suspension, and lifecycle laws as `@apackdev/clock`, and matches it identically under ideal virtual driving (`TestClock`) and controlled-turn execution. Under arbitrary injected host timer deliveries, concrete timer plans may legitimately differ because `deadline-clock` retains an already-covering timer (`covered()`) whereas `@apackdev/clock` re-arms on a new heap head.
- **Eligibility vs. arbitration:** Duration waits (`after` / `sleep`) become eligible on active `monotonic()` (`monotonic() >= due`); wall deadlines (`until`) become eligible on clamped wall time (`now() >= time`). All eligible entries are arbitrated in one strict total `(due, order)` priority queue (`heap`), while unreached wall deadlines wait in a second indexed min-heap (`deadlines`) ordered by `(wallTarget, order)`.
- **Promotion & scheduling ticket (`order`) reassignment:** A deadline already reached at registration (`time <= said`) enters `heap` immediately with the same placement as `after(0)` (and observes `wall`). A future deadline promoted at an observation `(raw, said)` receives a fixed active-time projection `projected = at - (said - time)` clamped below by the previous observation boundary `clear`:
  - If `projected > clear`, it keeps its registration ticket `order` (preserving ask-time tie-breaking with waits due at the same active moment).
  - If `projected <= clear`, it is clamped to `due = clear` and reassigned a fresh monotonically increasing `order` in wall-target order so it runs behind entries already assigned `clear` and in target-time order among clamped deadlines.
- **Cancellation & no-op invariance qualifications:** Cancelling a wait or an unreached deadline before observation leaves no state behind. Note that calling `until()` itself observes `wall()` (updating `said` and promoting any deadlines reached at that observation), so adding or removing a wall-observing `until()` can legitimately advance observation boundaries when wall time has jumped between observations.
- **Suspension, resumption observation, & complexity:** Active-time accounting on `suspend()`/`resume()` is `O(1)` (`Math.min(activeBase + (raw - resumeAnchor), raw)` on `deadline-clock`; exact `BigInt` addition on `exact-clock`), plus `O(k log n)` synchronous promotion when `k` wall deadlines become eligible. Across both `@apackdev/clock/deadline-clock` and `@apackdev/clock/exact-clock`, when an open controller actually resumes with unresolved wall deadlines, it observes wall time and admits deadlines reached by that observation before returning, even when a turn is queued or a callback is running. Callback dispatch remains deferred.
- **Timer stability:** At most one underlying timer is armed for the controlling queue (`heap` or `deadlines`), tracking its remaining span so later non-head insertions in either queue do not churn the armed timer.
- **Errors:** `until(time, run)` throws `RangeError` for non-finite `time` or when `wall()` has never returned a finite reading yet, and throws `ClockClosedError` once closed.

## Exact clock (`@apackdev/clock/exact-clock` & `/exact-clock/testing`, experimental)

Research reference and experimental third profile implementing the exact-core contract: preserve exact binary64
temporal information in $2^{-1074}$ ms `BigInt` units throughout scheduling, suspension accounting, and virtual
progression, rounding only at observation (`monotonic()` nearest-even, `now()` downward) and host timer delivery
boundaries.

- **Exact duration construction & sub-ULP preservation:** `after(ms, run)` stores `at + floatToExact(Math.max(0, ms))`
  without binary64 rounding, so positive sub-ULP waits never collapse to `0` and `advance(ms)` adds the exact dyadic
  value $E(\text{ms})$ without endpoint extension. Repartitioning `advance()` calls preserves the exact endpoint
  whenever the sums of the embedded binary64 inputs agree ($E(a) + E(b) = E(c)$); it does not promise equality across
  pre-rounded JavaScript additions such as `0.1 + 0.2` where $E(0.1) + E(0.2) \ne E(0.1 + 0.2)$. Whole-program trace
  equivalence additionally requires compatible observations, callback effects, and lifecycle operations.
- **Exact suspension accounting:** `activeBase` and `resumeAnchor` are exact `BigInt` coordinates, eliminating
  intermediate float rounding and suspension-boundary overflow.
- **Source authority & embedding:** Ordinary `Number` `ClockSources` readings are embedded into $2^{-1074}$ ms `BigInt`
  units exactly, while the companion virtual driver (`@apackdev/clock/exact-clock/testing`) can supply finer exact
  coordinates through the package-private exact adapter. Exact arithmetic preserves what a source supplies; it does not
  create precision or historical information absent from a source.
- **Observation vs. eligibility:** `clock.monotonic()` returns a nearest-even `Number` projection for observation;
  duration eligibility uses the underlying exact coordinate.
- **Wall-deadline arbitration & resumption:** Shares `@apackdev/clock/deadline-clock`'s unconditional wall observation on `resume()` when unresolved wall deadlines exist (with callback dispatch remaining deferred), and computes `at - (saidExact - target)` exactly from observed samples (an exact arbitration policy over observations; it does not recover unobserved historical wall crossings).
- **Status:** Experimental reference implementation; the full-width `BigInt` internal representation carries higher CPU
  and pending-entry memory overhead than the `Number`-based `@apackdev/clock` and `@apackdev/clock/deadline-clock`
  variants.

### Errors

- **Non-finite `ms` (`NaN`, `±Infinity`), or overflowing stored deadline:** `after` throws `RangeError` and `sleep` rejects with `RangeError` when `ms` is non-finite or the admitted deadline exceeds the profile's upper bound (`monotonic() + ms` overflows to `Infinity` on the two `Number` profiles; the exact `BigInt` sum exceeds `Number.MAX_VALUE` exact units on `@apackdev/clock/exact-clock`).
- **Initially non-finite `wall()`:** `now()` (and `until()` in `@apackdev/clock/deadline-clock` and `@apackdev/clock/exact-clock`) throws `RangeError` if `wall()` has never returned a finite reading yet. Once a finite reading has been seen, later non-finite or backward readings keep what `now()` last said.
- **Aborted `signal`:** `sleep` cancels its wait and rejects with `signal.reason`. (If an earlier listener on `signal` suppresses the abort event via `stopImmediatePropagation()`, `sleep` rejects with `signal.reason` when it would have resolved instead of resolving.)
- **Closed clock:** `after` (and `until` in `deadline-clock` and `exact-clock`) throws and `sleep` rejects with `ClockClosedError`. Match it structurally by name rather than `instanceof`, so cross-realm and duplicate package loads still match:

```ts
const isClockClosed = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'name' in error && error.name === 'ClockClosedError'
```

## Source contracts (`ClockSources`)

`new ClockController(sources)` accepts any subset of four sources (`monotonic`, `wall`, `timer`, `turn`). Soundness
relies on these four contracts:

- **`monotonic()`** returns a finite number in milliseconds that never decreases, with a finite difference between any two readings (default: `performance.now()`).
- **`wall()`** returns milliseconds since 1970; it may jump, go back, or read non-finite (`now()` throws `RangeError` until a finite reading has been seen, and never follows it back after; default: `Date.now()`).
- **`timer(ms, run)`** never invokes `run` inline and returns a cancel function; it may wake early, late, or stale. In return, the clock only passes finite `ms` in `(0, MAX_TIMER_MS]` (`0x7fffffff`) and keeps at most one timer set (default: `setTimeout` / `clearTimeout`).
- **`turn(run)`** never invokes `run` inline and runs callbacks in the order asked (default: `setImmediate`, or a reused `MessageChannel` in browsers and Web Workers).
- **Reentrancy boundary:** Controllers safely handle synchronous `abort`, `close()`, `suspend()`, `resume()`, and head cancellation triggered during `timer()` or `turn()` registration; arbitrary controller mutations inside `monotonic()` or `wall()` readers are outside the supported contract.

## What holds

- **Nothing runs early (relative to the profile's authoritative deadline).** Duration is measured on the active monotonic timeline, and eligibility is checked again on every wake; an early timer runs nothing, and sub-millisecond host remainders round up so OS jitter never spins at `0 ms`. On the two `Number` profiles (`@apackdev/clock` and `@apackdev/clock/deadline-clock`), deadlines use ordinary IEEE-754 float64 addition `monotonic() + ms`, so positive delays smaller than half a ULP at the current monotonic timestamp collapse to `0`; on `@apackdev/clock/exact-clock`, positive sub-ULP waits are preserved in exact $2^{-1074}$ ms units.
- **Setting the time of day moves nothing `after` waits for.** Wall readings never construct or move stored duration deadlines (even when timer reconciliation in `deadline-clock` or `exact-clock` observes pending wall deadlines).
- **`monotonic()` stays finite, never goes back, never exceeds raw `monotonic()`, and excludes suspended spans.** Measuring `clock.monotonic() - start` tracks the same active monotonic timeline as `after()` and `sleep()` across `suspend()`/`resume()` and `close()` (exact binary64 active time on the two `Number` profiles; nearest-even `Number` projection of the exact active coordinate on `exact-clock`).
- **What `now()` says never goes back.** If `wall` moves backward or reads non-finite, `now()` keeps its last reading until `wall` passes it.
- **At most one underlying timer**, for what is due first, and none once nothing waits, while suspended, or once closed.
- **Any finite wait works.** Waits longer than `MAX_TIMER_MS` (2 147 483 647 ms, about 24.8 days) wake in steps and run when due. Negative finite waits are treated as `0`.
- **Each callback gets a turn of its own**, and nothing runs inline: `after(0, run)` runs on a later turn. Of two waits due at the same authoritative deadline, the one asked first runs first (on the two `Number` profiles, waits whose `monotonic() + ms` sums round to the same stored `Number` tie by registration order).
- **Woken late, everything due runs**, in order, one turn each, and what is not yet due keeps waiting.
- **What a callback throws is its own.** The error propagates to whatever woke the clock, and remaining waits still run.
- **Zero runtime dependencies.** Runs in Node, Chromium, Firefox, WebKit, and dedicated Web Workers from one source.

## How it is checked

- **Cross-runtime specs:** unit, testing driver, conformance, failure stopping-state matrix, independent numerical boundary oracle, rational-certified multi-suspend/continuation/competing-candidate numerical corpus ([tests/support/numerical-corpus.ts](https://github.com/spankyed/apack-clock/blob/master/tests/support/numerical-corpus.ts)), pinned `@apackdev/orderings` fixture, cross-variant differential parity ([tests/deadline-clock/differential.spec.ts](https://github.com/spankyed/apack-clock/blob/master/tests/deadline-clock/differential.spec.ts)), and dedicated Web Worker specs run across all three variants (`tests/`, `tests/deadline-clock/`, `tests/exact-clock/`) in Node on Linux, macOS, and Windows, and in Chromium, Firefox, and WebKit.
- **Bounded exhaustive exploration:** [tests/proof.spec.ts](https://github.com/spankyed/apack-clock/blob/master/tests/proof.spec.ts) (and its `deadline-clock` and `exact-clock` counterparts) drives `ClockController` directly through every reachable state within finite bounds — up to 3 waits across scheduling, cancelling, suspend/resume, early/late/stale wakeups, and close, and up to 2 waits across multi-step waits and re-entrant callbacks — checking safety at every state and verifying that every non-closed state drains to completion.
- **Randomized traces with checked sources:** [tests/model.spec.ts](https://github.com/spankyed/apack-clock/blob/master/tests/model.spec.ts) (plus the `deadline-clock` and `exact-clock` model suites) runs seeded traces while [tests/contracts.spec.ts](https://github.com/spankyed/apack-clock/blob/master/tests/contracts.spec.ts) checks all four source contracts on every call.
- **Executable complexity & build checks:** [scripts/package-check.mjs](https://github.com/spankyed/apack-clock/blob/master/scripts/package-check.mjs) verifies byte-for-byte build reproducibility, emitted size ceilings, `<= 1` armed timer, zero bidirectional cross-queue churn, tombstone-free cancellation, and ordered bulk promotion on `resume()` across compiled variants.
- **Source-bound mutation testing:** `npm run mutants` mutates `src/` with no blanket suppressions, preserves raw Stryker scores, and runs [scripts/mutation-gate.mjs](https://github.com/spankyed/apack-clock/blob/master/scripts/mutation-gate.mjs) against [mutation-equivalents.json](https://github.com/spankyed/apack-clock/blob/master/mutation-equivalents.json) to fail CI on any unknown survivor, ignored mutant, incomplete run, or source/ledger drift.
- **Technical report & experiments:** [docs/technical-report/](https://github.com/spankyed/apack-clock/tree/master/docs/technical-report) holds the v3.5 report (*What a Virtual Clock Must Preserve*), its editable source, build entry point, evidence ledger, and executable study harnesses (with the complete immutable evidence archive on GitHub Release [`report-v3.5`](https://github.com/spankyed/apack-clock/releases/tag/report-v3.5)).

## What it does not do

- **It does not know the machine slept.** A late timer does not distinguish sleep from throttling, so nothing here guesses. Where `monotonic` pauses during sleep, sleep is not counted; where `monotonic` ticks through sleep, waits fire on wake just as `setTimeout` does, unless the host calls `suspend()` and `resume()`.
- **The root entry (`@apackdev/clock`) does not schedule by time of day.** `after` is for durations; opt into `@apackdev/clock/deadline-clock` for wall-clock `until()` deadlines ([temporal-contract.md](docs/temporal-contract.md)).
- **Hidden browser tabs wake seldom.** Browsers throttle hidden-tab timers (often to once per minute), so waits there may run late, and never early.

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
