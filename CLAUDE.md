# apack-clock

A clock a program is handed in place of `setTimeout`, `Date.now()`, and `performance.now()`. `README.md` holds the
public contract; this file holds internal design details, vocabulary, and contributor rules.

## Layout

- `src/clock.ts` implements `ClockController` (`clock`, `waiting()`, `suspend()`, `resume()`, `close()`), the two
  indexed binary min-heaps of what waits (`O(log n)` insert, pop, and remove-on-cancel with no dead entries left
  behind): `heap` (waits and deadlines whose time has come, under one strict `(due, order)` total order on active
  `monotonic()`) and `deadlines` (future `until` entries whose time has not come, ordered on wall time). Beside them,
  the one armed timer for whichever is due first, and the real sources it reads unless given others. `src/index.ts`
  re-exports only the public `@apackdev/clock` contract.
- `src/testing.ts` is the deterministic testing driver (`@apackdev/clock/testing`): `TestClock`, wrapping
  `ClockController` via `ClockSources` (plus package-internal `clockInternals` for exact `O(1)` jumps to the next wait
  or deadline and `maxSteps` dispatch counting) with `O(1)` driver state, async
  microtask-flushing `advance()`/`next()`/`drain()`, `elapsed()`, `setWall()`, and `maxSteps` runaway protection.
- `tests/clock.spec.ts` holds each guarantee in the README as a case. `tests/testing.spec.ts` covers `TestClock`
  stepping, sub-ms accuracy, direct `O(1)` jumps across multi-decade waits, deadlines reached at their exact wall time
  (and moved by `setWall`), microtask flushing, lifecycle forwarding, `maxSteps`, re-entrancy guards, `MessageChannel`
  ref/unref/close, and 40 randomized traces. `tests/proof.spec.ts` explores every reachable state of `ClockController`
  within finite bounds (up to 3 waits for core scheduling/suspend/resume/wake/cancel/close, up to 2 waits for multi-hop
  and re-entrant callbacks, up to 3 waits and deadlines together with the time of day set, and up to 2 for multi-hop and
  re-entrant deadlines) for both safety and liveness. `tests/model.spec.ts` runs 400 seeded random traces of waits and
  deadlines. Both watch what the clock reads of the time of day at the source, so a deadline is held to what the clock
  could know without the spec asking the clock anything; asking it the time is a step of its own in both, being where
  the clock learns that the time of day was set. `tests/contracts.spec.ts` and
  `tests/support/checked-sources.ts` enforce all four source contracts on every call. `tests/worker.spec.ts` and
  `tests/support/clock-worker.ts` verify dedicated Web Workers across Chromium, Firefox, and WebKit.
  `tests/support/world.ts` supplies controlled sources wrapped in `checkedSources`.
- `scripts/` is what CI and a release run: build determinism and size/cost checks (`package-check.mjs`), consumer
  runtime + TS 5.7 ES2023 typecheck smoke (`package-smoke.mjs`), `publint` + `attw` (`package-lint.mjs`), and the
  check that no workflow publishes to npm (`workflows-check.mjs`).

## Internals to preserve

- **Indexed binary min-heap (`O(log n)` remove-on-cancel):** each entry tracks its current `index` so cancelling
  removes it directly without leaving tombstones or walking the queue. Signed 32-bit bit-shift index arithmetic
  (`(index << 1) + 1`, `(index - 1) >> 1`) supports up to `< 2^30` concurrent entries in a queue; `nextSeq` (`number`)
  provides unique total-order tickets for up to `2^53` registrations/clamped promotions per clock lifetime.
- **No mid-callback timer churn (`running` guard):** while a due callback executes, `arm()` defers until `finally` so
  multiple `after()` / cancel edits inside one callback settle into at most one underlying timer call.
- **Stale wakeup guard (`armed.token`):** every armed underlying timer carries a fresh object token so a cancelled
  timer firing late cannot disarm or leak a newer timer.
- **A timer that wakes in time anyway is left alone (`armed.ms`, `armed.left`, `armed.armedAt`, `armed.queue`):** a new
  first of the waits, or of the deadlines whose time has not come, sets the timer again only where it is neither covered
  by the rounded timer budget (`Math.ceil(left) >= armedLeft(raw)`) nor behind the unchanged controlling entry's wake
  plan (`left >= armed.left - (raw - armed.armedAt)`), and calling off the first of a heap only where the timer was set
  for that heap (`heap.length > 0 && wait <= deadline ? heap : deadlines`, so a deadline further off than a number holds
  is still the deadlines'). A wait and a deadline never set a timer for each other's sake while the other is due first,
  even across fractional clock progression. No timer is set while a deadline whose time has come waits: a turn is asked
  for.
- **Unified active monotonic timeline (`O(1)` active-time accounting; `O(k log n)` deadline promotion):** `after()`,
  `arm()`, `next()`, and `clock.monotonic()` all use `activeBase + ((suspended ?? from.monotonic()) - resumeAnchor)`,
  so duration waits' `due` values never change and `resume()` never re-heapifies duration waits (`O(1)` when no
  deadlines crossed). When `look()` discovers `k` newly eligible deadlines (inside `now()`, `until()`, `suspend()`,
  `resume()`, or a wake), it eagerly promotes all `k` from `deadlines` into `heap` in `O(k log n)` synchronous work
  (`O(log n)` amortized per deadline).
- **A deadline is due by what `now` says, and its timer is set by what `wall` reads (`deadlineLeft`):** due is
  `entry.due <= said`, the one base `now()` answers from, so a deadline at or before `said` runs at once after the
  time of day is set back. Until it is due, the timer is for `entry.due - wall` where `wall` reads finite: `said`
  stands still while `wall` is behind it, and a timer set by `said` would wake the clock every `entry.due - said` for
  the whole of that with nothing to run. Where `wall` does not read finite there is nothing better than `said`.
- **Single strict total order across all active entries (`heap`, `look`, `clear`):** every entry carries a unique
  current scheduling `order` from `nextSeq`, and `heap` orders both waits and promoted deadlines by `before` =
  `(due, order)`. Invariants:
  1. Every active entry in `heap` has one fixed total key `(due, order)`.
  2. All dispatch decisions use that single key — no cross-queue comparator.
  3. Heap keys change only during controlled removal from `deadlines` and insertion (`siftUp`) into `heap`.
  4. Strictly later projections (`at - (said - time) > clear`) retain their registration `order` for ordinary FIFO ties.
  5. Observation-boundary promotions (`at - (said - time) <= clear`) receive fresh `order = nextSeq++` in `(wallTarget,
     order)` order, placing them behind entries already assigned `clear`.
  6. New immediate `until(time <= said)` registrations receive a fresh `order` at `due = clear`, giving the same
     immediate queue placement as `after(0)`.
- **When a deadline became due is fixed once, and never worked out again:** worked out at each turn, how long it has
  been due grows as `said` does and stands still while `said` does, so what is asked later can run ahead of what was
  due before it, for as long as it keeps being asked. Fixed, everything asked later is due later or at the same moment
  with a higher `order`, and nothing can be held back by what comes after it.
- **`suspend()` looks where a deadline waits:** one whose time comes while suspended is bounded by the observation
  boundary at `suspend()`, so a wait already due before or at `suspend()` runs first (even at the same monotonic timestamp).
- **`now()` and `until()` see to the timer the same way, once the clock has looked (`seeToDeadlines`,
  `SET_AFTER_MS`):** the clock is not told when the time of day is set, so where it looks is where it finds out. It
  asks for a turn where a deadline's time has come (`dueNow`), sets the timer again where the one set (`armedLeft`)
  would wake `SET_AFTER_MS` or more after the first deadline is due by `wall`, or where that deadline is a new first
  and due sooner than the timer wakes, and touches no timer otherwise: with the time of day never set, a timer set by
  it wakes less than that after, so asking the time sets none. `until()` looks, puts its entry in, and sees to the
  timer once, so it never sets a timer only to set another.
- **Minimal source reads per scheduling decision:** `after`, `until`, `now`, calling one off, `suspend()`, and
  `resume()` each read `monotonic` once at most and `wall` once at most, passing readings on (`arm(rawMono, rawWall)`).
  A wake (`next`) takes one pre-callback reading to decide dispatch, and after the user callback returns, `finally`
  calls `arm()` with fresh post-callback readings for the next scheduling decision. `wall` is read only by a `look`, or
  by `now()` with no deadline waiting; `now()` reads `monotonic` only while a deadline waits for its time. A `look` is
  handed the reading of `monotonic` taken before it reads `wall`, so `clear` is no later than the wall time it read.
- **The testing driver uses one exact `BigInt` progression coordinate (`nowT`, `wallBaseT`, `wallAnchorT`, `stepLimitT`)
  in `2^-1074` ms units with downward-rounded float64 projections (`floatToExact`, `exactToFloat`, `firstFloatIn`):**
  `monotonic()` is `exactToFloat(nowT, false)` and `wall()` is `exactToFloat(wallBaseT + (nowT - wallAnchorT), false)`,
  accumulating the exact binary64 values of supplied `advance(ms)` increments without additional summation rounding.
  Downward projection maps `[-Number.MAX_VALUE, Number.MAX_VALUE]` to exact `floor_f64`, `(Number.MAX_VALUE, 2^1024)` to
  `Number.MAX_VALUE`, `>= 2^1024` to `+Infinity` (explicit overflow policy: rejected by `advance()` for monotonic time
  before mutating state, ignored/clamped via `said` for wall time), and `< -Number.MAX_VALUE` to `-Infinity`. There is
  no coordinate rebasing during internal dispatch, `drain()`, `next()`, or `setWall()`, so side-effect-free work never
  perturbs future trajectories, `advance()`/`drain()`/`next()` execute identically under controlled observations, and
  nonzero `setWall()` resets keep full wall precision at any elapsed scale without intermediate overflow. `reachT` is
  closed-form (`O(1)` in queue size `n`, bounded `<= 2,099`-bit arithmetic) over finite targets (`<= Number.MAX_VALUE`,
  never selecting an overflowing wall instant); `waitT` searches ordered finite float64 raw monotonic readings
  (`firstFloatIn`, `<= 65` evaluations: 2 endpoint checks + up to 63 bisections) and maps `raw` into `nowT` via
  `floor_f64(t) >= raw` iff `t >= floatToExact(raw)`. While active, `advance(ms)` targets
  `max(nowT + floatToExact(ms), waitT(active + ms))` (frozen before dispatch, independent of queued callbacks, so a
  fresh `after(ms)`/`sleep(ms)` completes under active execution, including across suspension anchors); while suspended,
  `advance(ms)` targets `nowT + floatToExact(ms)`. Endpoints `>= 2^1024` reject before mutating state. `maxSteps` bounds
  counted dispatches rather than infinite synchronous callbacks or microtask loops.

## Glossary (one voice)

Use these nine words consistently across `src/`, comments, specs, and docs:

| Word | Meaning |
|---|---|
| `due` | When an entry may run: for a wait, a moment on `monotonic()` (active time, excluding suspended spans); for a deadline, a time of day that `now()` is to have said, and once the clock has seen that it has, the moment on `monotonic()` the deadline became due |
| `deadline` | An entry `until` asked for, held to the time of day; a wait is one `after` asked for, held to `monotonic()` |
| `waits` | An entry still in either queue, not yet run or called off (`waiting()` counts them) |
| `armed` | The single underlying timer currently set for what is due first, wait or deadline |
| `turn` | One turn of the event loop, in which at most one due entry runs |
| `hop` | One underlying timer leg of at most `MAX_TIMER_MS` ms for a wait longer than a timer accepts |
| `suspended` | Counting stopped (`suspend()` until `resume()`): nothing runs, and elapsed monotonic time is not counted; the time of day goes on, so a deadline is not held back |
| `closed` | Permanently shut down (`close()`): everything waiting is called off, pending sleeps reject, and later asks fail |
| `said` | The latest finite time of day the clock has read, never going back: what `now()` returns, and what a deadline is due by |

## Rules

- **Nothing runs early**, whatever a timer does. What is due is decided by reading `monotonic` for a wait and `wall`
  for a deadline, never by a timer having woken. Sub-millisecond remainders round up (`Math.ceil`) so OS jitter never
  spins at `0 ms`.
- **Nothing is guessed from a late timer.** It does not say whether the machine slept. Whoever is told says so through
  `suspend()` and `resume()`.
- **How long is `monotonic()`; the time it is, `wall`.** The two are never mixed: `wall` jumps never move `monotonic()`
  or any wait, and `monotonic()` excludes suspended spans just as `after()` and `sleep()` do. A deadline is never
  turned into a wait (`time - now()` handed to `after`): that is late by every suspended span and every time the time
  of day is set forward. Where a deadline's time has come, when it became due is placed on `monotonic()` once, from
  how far past its time the time of day reads and no earlier than the clock last looked, and that moment is what is
  compared with a wait's.
- **Nothing is polled.** The clock is not told when the time of day is set, and it does not look: a deadline set past
  runs when the clock next reads `wall` anyway (a wake, `resume()`, `now()`). The one wake that repeats with nothing
  learned is for a deadline not yet due while `wall` reads no time: the timer is set by `said`, wakes, and is set
  again for as long, since nothing else tells the clock that `wall` reads a time again.
- **Everything it reads or is woken by is a `ClockSources` member**, so specs choose it. Nothing in `src/` reaches for
  a timer or the time except as the default of one.
- **No dependencies at run time.** It runs in Node, browsers, and Web Workers from one source, with
  `erasableSyntaxOnly: true` and Node `>=24.12.0`.
- **Every mutant is caught.** A line whose change no spec notices is a line nothing holds: add the case, or where the
  change is mathematically equivalent, explain why on that line.

## Commands

```bash
npm run typecheck
npm run typecheck:floor
npm test
npm run test:browser
npm run mutants
npm run build
npm run package:check
npm run package:lint
npm run package:smoke
npm run workflows:check
```
