# Temporal Contract & Conformance Profile

Canonical behavioral specification for `@apackdev/clock`. Shipped in the package tarball alongside `README.md`;
`README.md`, `CLAUDE.md`, the test suites, and technical reports all refer to this contract.

## 1. Exported Variants & Profile Comparison

| Entry point | Runtime exports | Role |
|---|---|---|
| `@apackdev/clock` | `ClockController`, `ClockClosedError`, `MAX_TIMER_MS` | Duration-only `Number` clock (`now`, `monotonic`, `after`, `sleep`) |
| `@apackdev/clock/testing` | `TestClock` | Virtual driver wrapping `@apackdev/clock` |
| `@apackdev/clock/deadline-clock` | `ClockController`, `ClockClosedError`, `MAX_TIMER_MS` | `Number` clock adding wall-clock `until(time, run)` |
| `@apackdev/clock/deadline-clock/testing` | `TestClock` | Virtual driver wrapping `@apackdev/clock/deadline-clock` |
| `@apackdev/clock/exact-clock` *(experimental)* | `ClockController`, `ClockClosedError`, `MAX_TIMER_MS` | Exact `BigInt` ($2^{-1074}$ ms) scheduler with rounded `monotonic()` projection |
| `@apackdev/clock/exact-clock/testing` *(experimental)* | `TestClock` | Virtual driver with exact-increment `advance(ms)` and authoritative exact source adapter |

Internal testing hooks (`clockInternals`, `ClockInternal`, `exactMonotonicSources`) stay package-private and are never
exported from public runtime entries.

### Numerical Profile Matrix

| Property | Default & Deadline (`Number` profiles) | Exact (`BigInt` profile, experimental) |
|---|---|---|
| Scheduling time | `Number` active-time expression $M(r)$ | Exact signed integer coordinate in $2^{-1074}$ ms units |
| Duration deadline | Rounded `Number`: `M(r) + Math.max(0, ms)` | Exact `BigInt`: `at + E(Math.max(0, ms))` (sub-ULP waits preserved) |
| Public `monotonic()` | Authoritative scheduling value $M(r)$ | Nearest-even `Number` projection of exact active coordinate |
| Virtual `advance(ms)` | Active-target endpoint extension (while running) | Exact increment `nowT + E(ms)` (no endpoint extension) |
| Upper admission cap | Non-finite `Number` deadline (`> Number.MAX_VALUE` in float64) | Exact deadline `> MAX_EXACT` (`Number.MAX_VALUE` exact units) |
| Virtual monotonic source | `floor_f64(nowT)` `Number` reading | Package-private `exactMonotonicSources` adapter supplying `nowT` directly |

**Shared laws & deadline-clock parity:** On code restricted to `now`, `monotonic`, `after`, `sleep`, `suspend`,
`resume`, and `close`, `@apackdev/clock/deadline-clock` satisfies the same abstract duration eligibility, ordering,
active-time, suspension, and lifecycle laws as `@apackdev/clock`, and matches it identically under ideal virtual
driving (`TestClock`) and controlled-turn execution. Under arbitrary injected host timer deliveries, concrete timer
wake plans may legitimately differ because `deadline-clock` retains an already-covering timer (`covered()`) whereas
`@apackdev/clock` re-arms on a new heap head.

## 2. Supported Source Domain (`ClockSources`)

- **`monotonic(): number`** — Must return a finite IEEE-754 binary64 value in milliseconds, never decrease
  ($r_{i+1} \ge r_i$), and maintain finite differences ($r_j - r_i$ finite for all observed readings $r_i \le r_j$).
  Any finite origin (positive, zero, or negative) is permitted.
- **`wall(): number`** — Milliseconds since 1970; may jump forward or backward or return non-finite values.
- **`timer(ms, run): () => void`** — Must never invoke `run` inline and must return an idempotent cancel function. May
  wake early, late, or stale. In return, the controller passes only finite `ms` in $(0, \mathrm{MAX\_TIMER\_MS}]$
  (`0x7fffffff`) and keeps at most one timer live at a time (including under synchronous reentrant controller calls
  made during `timer()` registration).
- **`turn(run): void`** — Must never invoke `run` inline and must dispatch callbacks in FIFO request order.
- **Supported reentrancy & normal-return boundary:** Controllers explicitly handle synchronous `abort`, `close()`,
  `suspend()`, `resume()`, and head cancellation triggered during `timer()`, `cancel()`, or `turn()` registration
  (including reentrant `suspend(); resume()` inside `disarm()` or reconciling `cancel()`). Full timer-ownership and
  progress guarantees assume `timer()`, `cancel()`, and `turn()` return normally (do not throw after partially
  committing external side effects). Arbitrary controller mutations from inside `monotonic()` or `wall()` source
  readers are outside the supported source contract.
- **Exact-profile source boundary:** For ordinary `ClockSources`, `@apackdev/clock/exact-clock` embeds each finite
  binary64 `monotonic()` reading exactly via $E(r)$. Its companion `@apackdev/clock/exact-clock/testing` driver
  registers its `monotonic` reader in package-private `exactMonotonicSources` to supply the unrounded `BigInt`
  coordinate directly, which can carry finer information than a `Number`-only production source.

## 3. Active Monotonic Time & Suspension Policy

Let `(activeBase, resumeAnchor)` start at `(0, 0)` (or `(0n, 0n)` in `exact-clock`) and `suspended` start as
`undefined`.

- **Default & deadline (`Number` profiles):**
  - Effective raw reading: $r = \text{suspended} \mathrel{??} \text{from.monotonic}()$.
  - Active monotonic expression:
    $$M(r) = \min\bigl(\text{activeBase} + (r - \text{resumeAnchor}),\; r\bigr)$$
  - On `suspend()` (when running and open): record `suspended = from.monotonic()`, observe/promote any reached wall
    deadlines (`deadline-clock` and `exact-clock`), and disarm any active timer.
  - On `resume()` (when suspended and open): let `at = from.monotonic()`, then apply the two-case anchor transition,
    clear `suspended = undefined`, observe wall time and admit any reached wall deadlines whenever unresolved wall
    deadlines exist (`deadline-clock` and `exact-clock`), and request timer/turn reconciliation (`arm()`):

    | Condition | Anchor transition | Preserved property |
    |---|---|---|
    | `at === since` (zero span) | Keep `activeBase` and `resumeAnchor` unchanged | Future active-time mapping $M(r)$ is identical for all subsequent raw readings |
    | `at > since` (positive span) | Set `activeBase = M_old(since)` and `resumeAnchor = at` | $B' = M_{\text{old}}(\text{since}) \le \text{since} < \text{at} = R'$ |

  - **State & transition invariants:**
    - While running (`suspended === undefined`): $\text{activeBase} \le \text{resumeAnchor}$ (and $\text{resumeAnchor} \le r$
      after any positive suspension).
    - While suspended (`suspended = since`): `since` is the finite monotonic sample at suspension.
    - Across both `resume()` branches: immediate resume continuity $M_{\text{after}}(\text{at}) = M_{\text{before}}(\text{since})$,
      finiteness, non-decrease, $\text{activeBase} \le \text{resumeAnchor}$, and $M(r) \le r$ all hold immediately.
      Across both `deadline-clock` and `exact-clock`, when an open controller actually resumes with unresolved wall
      deadlines, it observes wall time and admits deadlines reached by that observation before returning, even when a
      turn is queued or a callback is running; callback dispatch remains deferred. The resumption checkpoint takes one
      wall sample when unresolved deadlines exist and reuses it during ordinary reconciliation; supported reentrant
      changes or external cancellation can require fresh observations. Without unresolved deadlines, the checkpoint
      itself performs no wall read.
    - Duration eligibility (`after`/`sleep`) and `clock.monotonic()` evaluate the same $M(r)$; stored duration
      deadlines remain immutable across suspension and `resume()` does not rebase duration heap entries.
- **Exact (`BigInt` profile):**
  - Effective raw reading: $r = \text{suspended} \mathrel{??} \text{readMono}()$ in exact $2^{-1074}$ ms units.
  - Active coordinate: $A(r) = \text{activeBase} + (r - \text{resumeAnchor})$ (exact integer addition; zero-span
    rebasing is algebraically neutral).
  - Public observation: `clock.monotonic()` returns `exactToFloat(A(r))` (nearest-even projection), never used to
    determine duration eligibility.

## 4. Observed-Wall Policy

Let `said` hold the maximum finite `from.wall()` value observed so far (`undefined` initially; `exact-clock` caches
its exact embedding `saidExact`).
- Reading `wall()` updates `said = said === undefined ? w : Math.max(said, w)` whenever `Number.isFinite(w)`.
- Calling `now()` (or `until()` in deadline/exact profiles) before any finite wall reading has been observed throws
  `RangeError`.
- Once finite, `now()` never decreases even if `from.wall()` steps backward or returns `NaN`/`±Infinity`.

## 5. Eligibility, Admission & Stable Ordering

- **Duration waits (`after(ms, run)`, `sleep(ms, options?)`):**
  - Require finite `ms` (negative values clamp to `0`). Reject with `RangeError` if `ms` is non-finite or if the
    deadline overflows (`!Number.isFinite(due)` in `Number` profiles; `due > MAX_EXACT` in `exact-clock`).
  - Domain isolation: wall readings never construct or move stored duration deadlines (even when timer reconciliation
    in `deadline-clock` or `exact-clock` observes pending wall deadlines).
  - Eligible iff active time reaches `due` ($M(r) \ge \text{due}$ in `Number` profiles; $A(r) \ge \text{due}$ in
    `exact-clock`). Never dispatched inline; each callback runs alone on its own turn.
- **Wall deadlines (`until(time, run)` in `deadline-clock` & `exact-clock`):**
  - Require finite `time` and an observable finite `said`; reject with `RangeError` otherwise.
  - Eligible iff `said >= time`. Held to wall time: moves with wall jumps and is not held back by suspended spans.
  - Already reached at registration (`time <= said`): admitted immediately to `heap` at the current observation
    boundary with registration ticket `order` (same immediate placement as `after(0)`).
  - Future (`time > said`): held in `deadlines` ordered by `(wallTarget, order)`. At any wall observation `(r, said)`
    where `target <= said`, promoted into `heap` with arbitration projection $\text{projected} = \text{at} - (\text{said} - \text{target})$
    (computed in `Number` for `deadline-clock` and exact `BigInt` for `exact-clock`; this is an arbitration policy over
    observed samples and does not recover unobserved historical wall crossings) bounded below by the preceding
    observation boundary `clear`:
    - If $\text{projected} > \text{clear}$: receives `due = projected` and retains ask-time `order`. Note that in
      `deadline-clock`, `Number` rounding of `at - (said - target)` at very large `monotonic()` (where `said - target`
      falls below 1 ULP of `at`) can collapse distinct unclamped wall targets to the same rounded `due`, falling back
      to ask-time `order`; `exact-clock` computes `at - (saidExact - target)` without rounding and preserves exact
      wall-target order.
    - If $\text{projected} \le \text{clear}$: clamped to `due = clear` and reassigned a fresh monotonically increasing
      `order` in wall-target order behind entries already assigned `clear`.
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
  side-effect-free work, assume controlled observations (and in deadline/exact profiles, no added/removed
  wall-observing `until()` calls that shift `said` across wall jumps).
- **Exact-deadline domain:** Always distinguish (a) stored deadline (`Number` `due` vs `BigInt` `due`), (b) first
  eligible representable `Number` raw reading, and (c) first eligible exact virtual coordinate (`nowT`).

## 7. Virtual Source Progression, Rounding & Overflow (`TestClock`)

- **Default & deadline drivers (`@apackdev/clock/testing`, `@apackdev/clock/deadline-clock/testing`):**
  - Single exact `BigInt` coordinate `nowT` in $2^{-1074}$ ms units (never rebased on dispatch, `next()`, `drain()`, or
    `setWall()`).
  - Downward projections (`floor_f64`): $\text{mono}(t) = \lfloor t \cdot 2^{-1074} \rfloor_{\text{f64}}$ and
    $\text{wall}(t) = \lfloor (\text{wallBaseT} + (t - \text{wallAnchorT})) \cdot 2^{-1074} \rfloor_{\text{f64}}$.
    Saturation policy: $[-\mathrm{MAX}, \mathrm{MAX}]$ exact `floor_f64`, $(\mathrm{MAX}, 2^{1024})$ saturates to
    `Number.MAX_VALUE`, $\ge 2^{1024}$ maps to `+Infinity`, $< -\mathrm{MAX}$ maps to `-Infinity`.
  - Minimal duration boundary selection: binary search over representable non-negative binary64 readings (`<= 65`
    evaluations) for the least `raw >= mono(nowT)` satisfying $P(x) \equiv M(x) \ge \text{due}$, guaranteeing
    $P(\text{raw}) = \text{true}$ and $P(\operatorname{pred}(\text{raw})) = \text{false}$ whenever `raw > mono(nowT)`.
  - Active-target `advance(ms)`: rejects invalid/negative `ms` without mutating state; freezes endpoint before dispatch
    as `nowT + E(ms)` while suspended or `max(nowT + E(ms), waitT(M(mono(nowT)) + ms))` while running; rejects before
    mutating state if `mono(targetT)` is non-finite. Splitting active `advance()` calls need not preserve the combined
    endpoint.
- **Exact driver (`@apackdev/clock/exact-clock/testing`):**
  - Supplies `nowT` directly via `exactMonotonicSources`; `elapsed()` returns nearest-even `exactToFloat(nowT)` (total
    virtual time, including suspended spans), `clock.monotonic()` returns nearest-even
    `exactToFloat(activeBase + (nowT - resumeAnchor))` (active monotonic time, excluding suspended spans), and virtual
    `wall()` returns downward `exactToFloor(wallBase + nowT - wallOrigin)` (saturating positive overflow to
    `Number.MAX_VALUE`).
  - Closed-form wake crossing: `resumeAnchor + due - activeBase` for waits, `max(wallOrigin + due - wallBase, nowT)`
    for wall deadlines.
  - Exact-increment `advance(ms)`: freezes `targetT = nowT + E(ms)` and rejects with `RangeError` before mutating state
    if `targetT > MAX_EXACT`. Repartitioning preserves the endpoint whenever the sums of embedded binary64 inputs agree
    ($E(a) + E(b) = E(c)$), not across pre-rounded JavaScript additions such as `0.1 + 0.2`.

## 8. Registration Ownership, Cancellation & Failure Stopping States

1. **Synchronous reentrancy during `timer()`, `cancel()`, or `turn()` registration:**
   - `sleep()` establishes abort and close handling before invoking `after()`, uses a single settlement discipline with
     first-observed-event-wins precedence between `abort` and `close`, cancels the entry immediately if settled
     synchronously during registration, re-checks `signal?.aborted` after registration (catching aborts whose event
     delivery was suppressed during registration without overriding an already-observed `close()`), and removes both
     hooks on every terminal path (including failed admission).
   - `arm()` guards the entire disarm-and-arm reconciliation loop iteratively (`O(1)` stack depth) with `arming = true`
     and resets temporary reconciliation state in `finally`, so synchronous `after()`, `until()`, `close()`, `suspend()`,
     `suspend(); resume()`, or head cancellation inside `disarm()`'s `cancel()` or `from.timer()` never holds two live
     timers, never loses cancellation ownership of a timer, never invokes `from.timer()` or `from.turn()` while
     suspended/closed, and invalidates cached `rawMono`/`rawWall` snapshots whenever an external `cancel()` ran or a
     retry was requested.
   - **Defensive source-failure hygiene:** Under the supported contract, `timer()`, `cancel()`, and `turn()` return
     normally; if a faulty source throws synchronously, the controller performs defensive internal cleanup (resetting
     `turning`, `arming`, and `rearm`, rolling back the unadmitted entry in `after()`/`until()`, clearing internal
     queues and rejecting pending `sleep()` promises in `close()`'s `finally`, and disarming in `suspend()`'s
     `finally`), without promising to retract an external timer or turn handle that a throwing source never returned or
     failed to cancel.
   - Owned `MessageChannel` fallback turns ref `port1` while a turn is queued and unref it on delivery so pending turns
     are not dropped on Node event-loop exit when `setImmediate` is absent, while idle clocks never hold Node open.
2. **Invalid or overflowing arguments:** Throw/reject with `RangeError` while preserving all prior state (`elapsed`,
   `monotonic`, `now`, `waiting`).
3. **Callback throws during dispatch / stepping:** Propagates to the caller; earlier callbacks have run, virtual time
   stops at the throwing callback's timestamp, and remaining work stays runnable on later turns or steps.
4. **`maxSteps` exceeded:** Rejects with `RangeError` without wedging `TestClock`; remaining work stays runnable once
   bounded.
5. **Re-entrant driver call (`advance`/`next`/`drain` inside a callback):** Rejects with `Error` while the enclosing
   stepping call completes validly.
6. **`suspend()` during a callback in `advance()`:** No later callbacks run during the remaining advance span;
   `elapsed()` reaches the frozen endpoint while `clock.monotonic()` remains paused at the suspend timestamp.
7. **`close()` during dispatch:** Immediately cancels all remaining entries, disarms any timer, rejects pending sleeps
   with `ClockClosedError`, and rejects future scheduling. Match `ClockClosedError` structurally across realms via
   `typeof error === 'object' && error !== null && 'name' in error && error.name === 'ClockClosedError'`.
8. **Retained cancel handles:** Idempotent and clear callback closure references on dispatch, cancel, or close.

## 9. Algorithmic Bounds & Environmental Limits

- **Heap & timer bounds:** `O(1)` earliest-entry lookup; `O(log n)` indexed-heap insert and internal heap removal (no
  tombstones, `O(n)` storage); at most `1` live host timer; no redundant timer replacement on later cross-queue
  registrations covered by the armed wake plan in deadline/exact profiles; `<= 65` predicate probes per virtual
  duration jump in `Number` drivers (`O(1)` closed form in `exact-clock/testing`).
- **Public-operation promotion costs (deadline & exact profiles):** Active-time anchor accounting on
  `suspend()`/`resume()` is `O(1)`, while any public operation that observes wall deadlines and promotes $k$ reached
  deadlines (`now()`, `until()`, `suspend()`, `resume()`, or a head `cancel()` that re-arms while deadlines wait) can
  perform $O((k + 1) \log n)$ synchronous work.
- **Determinism limits & `@apackdev/orderings` correspondence:** `TestClock` isolates code wired to `Clock`, not ambient
  global `setTimeout` or external I/O. Matching the `Clock` interface permits source-code reuse across all three
  `apack-clock` profiles and `@apackdev/orderings`, whereas **behavioral correspondence** additionally requires matching
  operational, numerical, and source-information conditions:
  - *Operational:* zero host timer jitter, single-callback-per-turn dispatch, FIFO ties, microtask settlement between
    turns, and no unrestricted late host timer deliveries.
  - *Numerical:* finite representable binary64 coordinates and waits where the compared profiles agree (for example,
    without sub-ULP rounding divergence between `Number` profiles and `exact-clock`, and without `Number` deadline
    overflow).
  - *Source & timeline authority:* `@apackdev/orderings` runs on a single scenario timeline (`now() === monotonic()`
    starting at `0`, with no wall-clock jumps and with `clockControl.suspend()` pausing the single `'clock'` lane).
    Correspondence therefore holds over that shared single-timeline fragment, not over wall-clock jumps, sleep-spanning
    wall deadlines, or source-provided sub-ULP coordinates.
