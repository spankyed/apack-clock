# apack-clock

A clock a program is handed in place of `setTimeout`, `Date.now()`, and `performance.now()`. `README.md` holds the
public contract; this file holds internal design details, vocabulary, and contributor rules.

## Layout

- `src/clock.ts` implements `ClockController` (`clock`, `waiting()`, `suspend()`, `resume()`, `close()`), the two
  indexed binary min-heaps of what waits, one of waits (`after`) and one of deadlines (`until`) (`O(log n)` insert,
  pop, and remove-on-cancel with no dead entries left behind), the one armed timer for whichever is due first, and the
  real sources it reads unless given others. `src/index.ts`
  re-exports only the public `@apackdev/clock` contract.
- `src/testing.ts` is the deterministic testing driver (`@apackdev/clock/testing`): `TestClock`, wrapping
  `ClockController` via `ClockSources` (plus package-internal `clockInternals` for exact `O(1)` jumps to the next wait
  or deadline, what the clock has `said`, and `maxSteps` dispatch counting) with `O(1)` driver state, async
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
  removes it directly without leaving tombstones or walking the queue.
- **No mid-callback timer churn (`running` guard):** while a due callback executes, `arm()` defers until `finally` so
  multiple `after()` / cancel edits inside one callback settle into at most one underlying timer call.
- **Stale wakeup guard (`armed.token`):** every armed underlying timer carries a fresh object token so a cancelled
  timer firing late cannot disarm or leak a newer timer.
- **A timer that wakes in time anyway is left alone (`armed.ms`, `armed.queue`):** a new first of either heap sets the
  timer again only where it is due sooner than the timer was set for, and calling off the first of a heap only where
  the timer was set for that heap. A wait and a deadline never set a timer for each other's sake while the other is
  due first.
- **Unified active monotonic timeline (`O(1)` `resume()`):** `after()`, `arm()`, `next()`, and `clock.monotonic()` all
  use `activeBase + ((suspended ?? from.monotonic()) - resumeAnchor)` with immutable `readonly due`, so `resume()`
  never walks or re-heapifies the heap and `clock.monotonic() >= entry.due` holds with zero float drift.
- **A deadline is due by what `now` says, and its timer is set by what `wall` reads (`deadlineLeft`):** due is
  `entry.due <= said`, the one base `now()` answers from, so a deadline at or before `said` runs at once after the
  time of day is set back. Until it is due, the timer is for `entry.due - wall` where `wall` reads finite: `said`
  stands still while `wall` is behind it, and a timer set by `said` would wake the clock every `entry.due - said` for
  the whole of that with nothing to run. Where `wall` does not read finite there is nothing better than `said`.
- **One count of asks for both heaps (`nextSeq`), and one rule for which heap runs (`next`):** whichever head has been
  due longer, each by its own clock, and the one asked first of two due as long. Within a heap the order is by `due`,
  never by how long is left, which rounds.
- **`now()` sees to a deadline the time of day was set towards (`wakesLate`, `SET_AFTER_MS`):** the clock is not told
  when the time of day is set, so where it is asked the time is where it finds out. It asks for a turn where the
  first deadline is due, sets the timer again where the one set (`armed.wakeAt`) would wake `SET_AFTER_MS` or more
  after the first deadline is due by `wall`, and touches no timer otherwise: with the time of day never set, a timer
  set by it wakes less than that after, so asking the time sets none. `until` asks `now()`, so it does the same.
- **`wall` is read in three places:** `now()` (and so `until`), a wake (`next`), and setting the timer while a
  deadline waits (`deadlineLeft`), whichever of `after`, `until`, or calling one off set it.
- **The testing driver's wall time is one sum (`wallAt`):** what it was last set to and what has passed on virtual
  monotonic time since, added at each reading and never kept as a running total, which neither moves by steps too
  small to add nor lands on a deadline it has reached. Stepping to a deadline makes the wall time exactly the
  deadline's from there on, and `advance(ms)` reaches a deadline up to what the wall time read plus `ms` (`asked`),
  which is what its caller worked out for `until(now() + ms)`. What is due at once is judged by `said`, as the clock
  judges it, so `maxSteps` counts what the clock would go on running.

## Glossary (one voice)

Use these nine words consistently across `src/`, comments, specs, and docs:

| Word | Meaning |
|---|---|
| `due` | When an entry may run: for a wait, a moment on `monotonic()` (active time, excluding suspended spans); for a deadline, a time of day that `now()` is to have said |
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
  of day is set forward. Where a wait and a deadline are both due, how long each has been due is a length of time on
  its own clock, and the two lengths are what is compared.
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
