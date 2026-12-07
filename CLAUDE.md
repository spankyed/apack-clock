# apack-clock

A clock a program is handed in place of `setTimeout`, `Date.now()`, and `performance.now()`. `README.md` holds the
public contract; this file holds internal design details, vocabulary, and contributor rules.

## Layout

- `src/clock.ts` implements `ClockController` (`clock`, `waiting()`, `suspend()`, `resume()`, `close()`), the three
  indexed binary min-heaps of what waits (`O(log n)` insert, pop, and remove-on-cancel with no dead entries left
  behind): the waits (`after`), the deadlines whose time has not come (`until`), and the deadlines whose time has
  come, in the order it came. Beside them, the one armed timer for whichever is due first, and the real sources it
  reads unless given others. `src/index.ts` re-exports only the public `@apackdev/clock` contract.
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
  removes it directly without leaving tombstones or walking the queue.
- **No mid-callback timer churn (`running` guard):** while a due callback executes, `arm()` defers until `finally` so
  multiple `after()` / cancel edits inside one callback settle into at most one underlying timer call.
- **Stale wakeup guard (`armed.token`):** every armed underlying timer carries a fresh object token so a cancelled
  timer firing late cannot disarm or leak a newer timer.
- **A timer that wakes in time anyway is left alone (`armed.ms`, `armed.armedAt`, `armed.queue`):** a new first of
  the waits, or of the deadlines whose time has not come, sets the timer again only where it is due sooner than what
  remains on the armed timer (`armedLeft`: `armed.ms - (raw - armed.armedAt)`, a difference, which stays exact from
  any start of `monotonic`), and calling off the first of a heap only where the timer was set for that heap
  (`heap.length > 0 && wait <= deadline ? heap : deadlines`, so a deadline further off than a number holds is still
  the deadlines'). A wait and a deadline never set a timer for each other's sake while the other is due first. No
  timer is set while a deadline whose time has come waits: a turn is asked for.
- **Unified active monotonic timeline (`O(1)` `resume()`):** `after()`, `arm()`, `next()`, and `clock.monotonic()` all
  use `activeBase + ((suspended ?? from.monotonic()) - resumeAnchor)`, and a wait's `due` never changes, so
  `resume()` never walks or re-heapifies the heap and `clock.monotonic() >= entry.due` holds with zero float drift.
- **A deadline is due by what `now` says, and its timer is set by what `wall` reads (`deadlineLeft`):** due is
  `entry.due <= said`, the one base `now()` answers from, so a deadline at or before `said` runs at once after the
  time of day is set back. Until it is due, the timer is for `entry.due - wall` where `wall` reads finite: `said`
  stands still while `wall` is behind it, and a timer set by `said` would wake the clock every `entry.due - said` for
  the whole of that with nothing to run. Where `wall` does not read finite there is nothing better than `said`.
- **Everything due runs in the order it became due (`look`, `reached`, `clear`, `dueFirst`):** a wait became due at
  its `due`. A deadline became due when the time of day reached its time, and `look` places that on `monotonic()`
  once, as it sees it: as long before the look as `said` is past the time, and no earlier than `clear`, the look
  before, when the deadline was not yet due. The deadline moves to `reached` then, which is in the order the times
  came (`order`), and its `due` is that moment from there on. `next` runs the first wait or the first of `reached`,
  whichever became due first, and the one asked first where that was the same moment (`seq`, one count for all three
  heaps).
- **When a deadline became due is fixed once, and never worked out again:** worked out at each turn, how long it has
  been due grows as `said` does and stands still while `said` does, so what is asked later can run ahead of what was
  due before it, for as long as it keeps being asked. Fixed, everything asked later is due later or at the same moment
  with a higher `seq`, and nothing can be held back by what comes after it.
- **A deadline asked for a time already come is due from `clear`,** the look `until` has just taken: behind
  everything already due and ahead of everything asked after it, as a wait for no time is. It joins `reached` at the
  end, as every deadline does, so `reached` stays in order without a sift.
- **`suspend()` looks where a deadline waits:** one whose time comes while suspended became due no earlier than
  counting was suspended, so a wait that was due before then runs first.
- **`now()` and `until()` see to the timer the same way, once the clock has looked (`seeToDeadlines`,
  `SET_AFTER_MS`):** the clock is not told when the time of day is set, so where it looks is where it finds out. It
  asks for a turn where a deadline's time has come, sets the timer again where the one set (`armedLeft`) would wake
  `SET_AFTER_MS` or more after the first deadline is due by `wall`, or where that deadline is a new first and due
  sooner than the timer wakes, and touches no timer otherwise: with the time of day never set, a timer set by it
  wakes less than that after, so asking the time sets none. `until()` looks, puts its entry in, and sees to the timer
  once, so it never sets a timer only to set another.
- **Each source is read at most once in one operation:** `after`, `until`, `now`, a wake (`next`), calling one off,
  `suspend()`, and `resume()` each read `monotonic` once at most and `wall` once at most, and hand the readings on
  (`arm(rawMono, rawWall)`), so one operation sees one moment. `wall` is read only by a `look`, or by `now()` with no
  deadline waiting: `after` and a wake read it only while a deadline waits for its time. A `look` is handed the
  reading of `monotonic` taken before it reads `wall`, so the moment it keeps as `clear` is no later than the time of
  day it read. `now()` reads `monotonic` only while a deadline waits for its time.
- **The testing driver tracks one elapsed offset (`since`) from a paired `(monoBase, wallBase)` anchor:** both
  `monotonic()` (`monoBase + since`) and `wall()` (`wallBase + since`) are computed from the same anchor reset on
  `setWall()`, so wall time never loses precision or drifts from `elapsed()` even at coarse monotonic origins
  (`2 ** 53`, `2 ** 60`). Re-anchoring on a deadline step happens only when `wallAt(wake.at)` rounds off
  `wake.deadline`, and `advance(ms)` scopes `limit` and `asked` strictly inside `guard()`. A deadline whose time has
  come is what `nextDue` answers for, due already, so the driver steps to it with no time passing and `maxSteps`
  counts one that keeps asking for another.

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
