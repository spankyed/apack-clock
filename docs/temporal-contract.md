# Temporal Contract & Conformance Profile

Canonical behavioral specification for `@apackdev/clock`. `README.md`, `CLAUDE.md`, the test suites, and technical
reports all refer to this contract.

## 1. Exported Variants & Conservative Extension

| Entry point | Runtime exports | Role |
|---|---|---|
| `@apackdev/clock` | `ClockController`, `ClockClosedError`, `MAX_TIMER_MS` | Duration-only clock (`now`, `monotonic`, `after`, `sleep`) |
| `@apackdev/clock/testing` | `TestClock` | Virtual driver wrapping `@apackdev/clock` |
| `@apackdev/clock/deadline-clock` | `ClockController`, `ClockClosedError`, `MAX_TIMER_MS` | Conservative extension adding wall-clock `until(time, run)` |
| `@apackdev/clock/deadline-clock/testing` | `TestClock` | Virtual driver wrapping `@apackdev/clock/deadline-clock` |
| `@apackdev/clock/exact-clock` *(experimental)* | `ClockController`, `ClockClosedError`, `MAX_TIMER_MS` | Experimental exact `BigInt` (`2^-1074` ms) scheduler with rounded `monotonic()` projection |
| `@apackdev/clock/exact-clock/testing` *(experimental)* | `TestClock` | Virtual driver with exact-increment `advance(ms)` and authoritative exact source adapter |

Internal testing hooks (`clockInternals`, `ClockInternal`, `exactMonotonicSources`) stay package-private and are never
exported from public runtime entries.

**Conservative extension guarantee:** On any command sequence restricted to the common interface (`now`, `monotonic`,
`after`, `sleep`, `cancel`, `suspend`, `resume`, `close`, and virtual driver stepping) with identical controlled
sources, `@apackdev/clock/deadline-clock` produces the same callback traces, observations, pending counts, and errors
as `@apackdev/clock`.

## 2. Supported Source Domain (`ClockSources`)

- **`monotonic(): number`** — Must return a finite IEEE-754 binary64 value in milliseconds, never decrease
  ($r_{i+1} \ge r_i$), and maintain finite differences ($r_j - r_i$ finite for all observed readings $r_i \le r_j$).
  Any finite origin (positive, zero, or negative) is permitted.
- **`wall(): number`** — Milliseconds since 1970; may jump forward or backward or return non-finite values.
- **`timer(ms, run): () => void`** — Must never invoke `run` inline and must return an idempotent cancel function. May
  wake early, late, or stale. In return, the controller passes only finite `ms` in $(0, \mathrm{MAX\_TIMER\_MS}]$
  (`0x7fffffff`) and keeps at most one timer armed at a time.
- **`turn(run): void`** — Must never invoke `run` inline and must dispatch callbacks in FIFO request order.

## 3. Active Monotonic Time & Suspension Policy

Let `(activeBase, resumeAnchor)` start at `(0, 0)` and `suspended` start as `undefined`.

- Raw effective reading: $r = \text{suspended} \mathrel{??} \text{from.monotonic}()$.
- Active monotonic expression:
  $$M(r) = \min\bigl(\text{activeBase} + (r - \text{resumeAnchor}),\; r\bigr)$$
- On `suspend()` (when running and open): record `suspended = from.monotonic()` and disarm any active timer.
- On `resume()` (when suspended): set `activeBase = M(suspended)`, `resumeAnchor = at` (where `at = from.monotonic()`),
  `suspended = undefined`, and re-arm (in `deadline-clock`, after promoting any wall deadlines reached by `now()`).

**Invariants across supported finite source histories:**
1. Inductively $\text{activeBase} \le \text{suspended} \le \text{resumeAnchor}$.
2. $M(r)$ is always **finite** and bounded above by $r$ (preventing both `+Infinity` overflow at `Number.MAX_VALUE` and
   finite rounding overshoots above `r`).
3. $M(r)$ is non-decreasing in $r$ and continuous across `suspend()`/`resume()`: $M_{\text{after}}(\text{at}) = M_{\text{before}}(\text{since})$.
4. Duration eligibility (`after`/`sleep`) and `clock.monotonic()` observations evaluate the exact same $M(r)$; stored
   duration deadlines (`due`) are immutable across suspension and `resume()` does not rebase duration heap entries.

## 4. Observed-Wall Policy

Let `said` hold the maximum finite `from.wall()` value observed so far (`undefined` initially).
- Reading `wall()` updates `said = said === undefined ? w : Math.max(said, w)` whenever `Number.isFinite(w)`.
- Calling `now()` (or `until()` in `deadline-clock`) before any finite wall reading has been observed throws
  `RangeError`.
- Once finite, `now()` never decreases even if `from.wall()` steps backward or returns `NaN`/`±Infinity`.

## 5. Eligibility, Admission & Stable Ordering

- **Duration waits (`after(ms, run)`, `sleep(ms, options?)`):**
  - Require finite `ms` (negative values clamp to `0`). Reject with `RangeError` if `ms` is non-finite or if
    `due = M(r) + Math.max(0, ms)` overflows to `+Infinity`.
  - Eligible iff $M(r) \ge \text{due}$ (never early to IEEE-754 double precision).
  - Never dispatched inline; each callback runs alone on its own turn.
- **Wall deadlines (`until(time, run)` in `deadline-clock`):**
  - Require finite `time` and an observable finite `said`; reject with `RangeError` otherwise.
  - Eligible iff `said >= time`. Held to wall time: moves with wall jumps and is not held back by suspended spans.
  - Already reached at registration (`time <= said`): admitted immediately to `heap` at `due = M(r)` with registration
    ticket `order` (same immediate placement as `after(0)`).
  - Future (`time > said`): held in `deadlines` ordered by `(wallTarget, order)`. At any wall observation `(r, said)`
    where `target <= said`, promoted into `heap` with active-time projection $\text{projected} = M(r) - (\text{said} - \text{target})$
    relative to the preceding observation boundary `clear`:
    - If $\text{projected} > \text{clear}$: receives `due = projected` and retains ask-time `order`.
    - If $\text{projected} \le \text{clear}$: clamped to `due = clear` and reassigned a fresh monotonically increasing
      `order` in wall-target order so it runs behind entries already assigned `clear` and in target order among clamped
      deadlines.
- **Arbitration:** Eligible entries in `heap` dispatch in strict total order `(due, order)` (or `(due, seq)` in the
  duration-only clock).

## 6. Proof-Domain Bounds

Guarantees hold within these explicit finite bounds:
- **Scheduling tickets (`seq` / `order`):** Sequential `Number` integers; uniqueness requires fewer than
  `Number.MAX_SAFE_INTEGER` ($2^{53} - 1$) assignments per controller instance.
- **Heap indexing:** 32-bit signed bitwise parent/child arithmetic; bounded to $< 2^{31}$ concurrent entries per heap.
- **Callback termination:** `TestClock` bounds dispatched callbacks per `advance()`/`drain()` via `maxSteps`
  (default `10_000`); it cannot preempt synchronous infinite loops inside callbacks or unbounded microtask chains.
- **Relational & no-op invariance:** Agreement across `advance()`, `drain()`, and repeated `next()`, and invariance to
  side-effect-free work, assume controlled observations (and in `deadline-clock`, no added/removed wall-observing
  `until()` calls that shift `said` across wall jumps).
- **Exact-deadline domain:** Distinguish (a) stored `Number` deadline (`due`), (b) first eligible representable `Number`
  raw reading (`M(raw) >= due`), and (c) first eligible exact virtual coordinate (`nowT` in $2^{-1074}$ ms units).

## 7. Virtual Source Progression, Rounding & Overflow (`TestClock`)

Both `@apackdev/clock/testing` and `@apackdev/clock/deadline-clock/testing` share the same numerical model:
- **Single exact coordinate:** `nowT` is a non-negative `BigInt` count of $2^{-1074}$ ms units (never rebased on
  internal dispatch, `next()`, `drain()`, or `setWall()`).
- **Downward projections (`floor_f64`):**
  - Virtual monotonic reading: $\text{mono}(t) = \lfloor t \cdot 2^{-1074} \rfloor_{\text{f64}}$.
  - Virtual wall reading: $\text{wall}(t) = \lfloor (\text{wallBaseT} + (t - \text{wallAnchorT})) \cdot 2^{-1074} \rfloor_{\text{f64}}$
    when finite, else the raw non-finite `wallBase`.
  - Declared overflow saturation policy: maps $[-\mathrm{MAX}, \mathrm{MAX}]$ to exact `floor_f64`, saturates
    $(\mathrm{MAX}, 2^{1024})$ to `Number.MAX_VALUE`, maps $\ge 2^{1024}$ to `+Infinity`, and maps $< -\mathrm{MAX}$ to
    `-Infinity`.
- **Minimal boundary selection:** For any pending duration wait with stored `due`, `TestClock` selects the least
  representable non-negative float64 `raw >= mono(nowT)` satisfying the monotone forward predicate $P(x) \equiv M(x) \ge \text{due}$
  via binary search (`<= 65` evaluations), guaranteeing both $P(\text{raw}) = \text{true}$ and
  $P(\operatorname{pred}(\text{raw})) = \text{false}$ whenever `raw > mono(nowT)`. For wall deadlines in
  `deadline-clock`, reachability is computed in exact closed form `wallAnchorT + (exact(deadline) - wallBaseT)`.

## 8. Active-Target Advancement (`TestClock.advance(ms)`)

- Rejects non-finite or negative `ms` with `RangeError` without mutating state.
- Freezes its endpoint before dispatching any callback, independent of queued work:
  - While suspended: `targetT = nowT + exact(ms)`.
  - While running: `targetT = max(nowT + exact(ms), waitT(M(mono(nowT)) + ms))`.
- Rejects with `RangeError` before mutating state if `mono(targetT)` is not finite (`>= 2^1024` or active target
  overflows to `+Infinity`).
- Consequence: any fresh `after(ms)` or `sleep(ms)` registered immediately before `advance(ms)` is due by completion
  (while active and uncanceled), advancing virtual time by **at least** exact `ms`. Because binary64 resolution may
  require advancing slightly past exact `ms` to reach `M(raw) >= active + ms`, splitting `advance(a + b)` into
  `advance(a); advance(b)` need not land on the same combined endpoint.

## 9. Cancellation, Interruption & Failure Stopping States

1. **Invalid or overflowing arguments (`after`, `sleep`, `until`, `advance`):** Throw/reject with `RangeError` while
   preserving all prior state (`elapsed`, `monotonic`, `now`, `waiting`).
2. **Callback throws during dispatch / stepping:** Propagates to the caller; earlier callbacks have run, virtual time
   stops at the throwing callback's timestamp, and remaining work stays runnable on later turns or steps.
3. **`maxSteps` exceeded:** Rejects with `RangeError` without wedging `TestClock`; remaining work remains inspectable
   and runnable once bounded.
4. **Re-entrant driver call (`advance`/`next`/`drain` inside a callback):** Rejects with `Error` while the enclosing
   stepping call completes validly.
5. **`suspend()` during a callback in `advance()`:** No later callbacks run during the remaining advance span;
   `elapsed()` reaches the frozen endpoint while `clock.monotonic()` remains paused at the suspend timestamp, and
   remaining work resumes cleanly after `resume()`.
6. **`close()` during dispatch:** Immediately cancels all remaining entries, disarms any timer, rejects pending sleeps
   with `ClockClosedError`, and rejects future scheduling. Match `ClockClosedError` structurally across realms via
   `typeof error === 'object' && error !== null && 'name' in error && error.name === 'ClockClosedError'`.
7. **Retained cancel handles:** Cancel functions are idempotent and release references to user callback closures on
   dispatch, cancellation, or closure so payloads remain garbage-collectible even if cancel handles are retained.

## 10. Algorithmic Bounds & Environmental Limits

- **Complexity & resources:** `O(1)` earliest-entry lookup; `O(log n)` indexed-heap insert and cancel (no tombstones,
  `O(n)` storage); `O(1)` `suspend()`/`resume()` active-time accounting plus `O(k log n)` synchronous promotion of `k`
  reached deadlines on `resume()`; at most `1` armed host timer; no redundant timer replacement on later cross-queue
  registrations covered by the armed wake plan; `<= 65` predicate probes per virtual duration jump.
- **Determinism limits:** `TestClock` isolates code wired to `Clock`, not ambient global `setTimeout` or external I/O.
  Equivalence with `@apackdev/orderings` holds over the pinned common ideal-clock profile (`now`, `monotonic`, `after`,
  `sleep`, zero host timer jitter, single-callback-per-turn dispatch, FIFO ties, microtask settlement between turns),
  not unrestricted late host timer schedules.
