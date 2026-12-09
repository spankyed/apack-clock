# apack-clock

A clock a program is handed in place of `setTimeout`, `Date.now()`, and `performance.now()`. `README.md` holds the
public overview, [docs/temporal-contract.md](docs/temporal-contract.md) holds the canonical behavioral specification,
and this file holds internal design details, vocabulary, proof-domain bounds, and contributor rules.

## Layout

- **Default variant (`@apackdev/clock` & `@apackdev/clock/testing`):**
  - `src/clock.ts` implements `ClockController` (`clock`, `waiting()`, `suspend()`, `resume()`, `close()`), the
    indexed binary min-heap of what waits (`O(log n)` insert, pop, and remove-on-cancel with no dead entries left
    behind), the one armed timer for what is due first, and the real sources it reads unless given others. `src/index.ts`
    re-exports only the public `@apackdev/clock` contract (keeping `clockInternals` internal).
  - `src/testing.ts` is the deterministic testing driver (`@apackdev/clock/testing`): `TestClock`, wrapping
    `ClockController` via `ClockSources` (plus package-internal `clockInternals`), backed by one exact `BigInt`
    progression coordinate (`2^-1074` ms units, `floor_f64` projections), monotone forward-predicate boundary search
    (`firstFloatIn`, `<= 65` evaluations), active-target `advance()`, async microtask-flushing `advance()`/`next()`/`drain()`,
    `elapsed()`, `setWall()`, and `maxSteps` runaway protection.
- **Deadline variant (`@apackdev/clock/deadline-clock` & `@apackdev/clock/deadline-clock/testing`):**
  - `src/deadline-clock/clock.ts` conservatively extends the duration clock with wall-clock `until(time, run)` using two
    indexed min-heaps (`heap` and `deadlines`), one unified `(due, order)` arbitration queue, `projected <= clear`
    clamping and ticket reassignment, and `armed.left` cross-queue wake-plan stability. `src/deadline-clock/index.ts`
    re-exports only the public `@apackdev/clock/deadline-clock` contract (keeping `clockInternals` internal).
  - `src/deadline-clock/testing.ts` wraps deadline `ClockController` with the same exact `BigInt` progression
    coordinate, forward-predicate wait search, exact closed-form wall-deadline reachability, and active-target `advance()`.
- **Exact variant (`@apackdev/clock/exact-clock` & `@apackdev/clock/exact-clock/testing`, experimental):**
  - `src/exact-clock/exact.ts` holds package-internal `2^-1074` ms `BigInt` arithmetic (`floatToExact`, `exactToFloat`,
    `exactToFloor`, `bitLength`, `MAX_EXACT`, `MS_UNIT`, and internal `exactMonotonicSources` adapter).
  - `src/exact-clock/clock.ts` implements the exact-core `ClockController` (`due: bigint`, exact active-time accounting,
    nearest-even `monotonic()` projection). `src/exact-clock/index.ts` re-exports only the public contract.
  - `src/exact-clock/testing.ts` wraps exact `ClockController` through `exactMonotonicSources` with exact-increment
    `advance(ms)` and closed-form wake calculation.
- **Specs & verification:**
  - `tests/clock.spec.ts`, `tests/testing.spec.ts`, `tests/conformance.spec.ts`, `tests/proof.spec.ts`,
    `tests/model.spec.ts`, `tests/contracts.spec.ts`, `tests/worker.spec.ts` cover the default variant.
  - `tests/support/conformance.ts`, `tests/support/registration-lifecycle.ts`, `tests/support/checked-sources.ts`,
    `tests/support/numerical-oracle.ts`, `tests/support/numerical-corpus.ts`, and `tests/support/orderings-compat.ts`
    hold shared conformance & stopping-state invariants, reentrant registration/cancellation lifecycle checks, the
    assume–guarantee source monitor, an independent numerical boundary oracle (with explicit profile-specific positive
    wall-overflow policies) and rational-certified multi-suspend/continuation/competing-candidate corpus (with an
    explicit black-box observation protocol, `HarnessScopeError` vs `CorpusFailureIdentity` separation, passive-spy
    coupled `ClockController` witnesses, and bit-exact serialized trace replay — importing zero production arithmetic
    helpers), and a pinned `@apackdev/orderings` common-profile compatibility fixture run against both `Number`-based
    variants.
  - `tests/deadline-clock/` holds the deadline-clock variant specs plus the cross-variant differential conformance
    suite (`differential.spec.ts`).
  - `tests/exact-clock/` holds the exact-clock unit, contract, rational-oracle model, bounded-proof, testing, and
    worker suites (`exact.spec.ts`, `exact-contract.spec.ts`, etc.).
  - Variant scoping uses `CLOCK_VARIANT=clock|deadline-clock|exact-clock|all` in `vitest.config.ts`,
    `stryker.config.mjs`, and `.github/workflows/ci.yml`.
- `docs/temporal-contract.md` is the canonical contract; `docs/technical-report/` holds the flat v3.5 technical report, editable manuscript, build entry point, and maintained experiment runners (complete evidence archive on release `report-v3.5`); `docs/wont-do/` records intentionally declined optimizations and revisit triggers.
- `scripts/` is what CI and a release run: build determinism, size ceilings, and deterministic complexity/resource
  checks (`package-check.mjs`), consumer runtime + TS 5.7 ES2023 typecheck smoke (`package-smoke.mjs`), `publint` +
  `attw` (`package-lint.mjs`), the check that no workflow publishes to npm (`workflows-check.mjs`), and the
  transformation-specific mutation acceptance gate (`mutation-gate.mjs` + `mutation-gate.test.mjs`, validating the raw
  Stryker JSON report against `mutation-equivalents.json`).

## Internals to preserve

- **Indexed binary min-heap (`O(log n)` remove-on-cancel):** each entry tracks its current `index` so cancelling
  removes it directly without leaving tombstones or walking the queue.
- **No mid-callback timer churn (`running` guard):** while a due callback executes, `arm()` defers until `finally` so
  multiple `after()` / `until()` / cancel edits inside one callback settle into at most one underlying timer call.
- **Stale wakeup guard (`armed.token`):** every armed underlying timer carries a fresh object token so a cancelled
  timer firing late cannot disarm or leak a newer timer.
- **Unified active monotonic timeline (`O(1)` active-anchor accounting):** duration eligibility and `clock.monotonic()`
  observations share one active monotonic timeline with immutable stored duration `due` values. On the two `Number`
  profiles (`@apackdev/clock` and `@apackdev/clock/deadline-clock`), active time uses
  `Math.min(activeBase + (raw - resumeAnchor), raw)` and stays finite and `<= raw` across supported finite source
  histories; `@apackdev/clock/exact-clock` maintains the same active-anchor structure in exact `2^-1074` ms `BigInt`
  coordinates (projected to nearest-even `Number` by `monotonic()`). Resumption never rebases individual duration
  entries: active-anchor accounting on `resume()` is `O(1)`, plus `O(k log n)` reached-deadline promotion on
  `deadline-clock`/`exact-clock` and any supported source/reentry work (`arm()` / `turn()`).

## Proof-domain bounds

See [docs/temporal-contract.md](docs/temporal-contract.md) for the full specification. Key bounds:

- **Scheduling tickets (`seq` / `order`):** unique `Number`-valued integers assigned sequentially; uniqueness relies on
  fewer than `Number.MAX_SAFE_INTEGER` (`2^53 - 1`) ticket assignments per controller instance.
- **Heap indexing:** parent/child index arithmetic uses 32-bit signed bitwise shifts (`(index - 1) >> 1`,
  `(index << 1) + 1`), bounded to `< 2^31` concurrent entries in a single heap.
- **Callback termination:** `TestClock` bounds dispatched callbacks per `advance()`/`drain()` via `maxSteps`
  (default `10_000`); it does not interrupt synchronous infinite loops inside a user callback or unbounded microtask
  loops queued before the `MessageChannel` barrier settles.
- **Relational & trajectory claims:** invariance across `advance()`, `drain()`, and repeated `next()`, and invariance
  to side-effect-free callbacks, assume controlled observations (no unmodeled external nondeterminism, and in
  `deadline-clock` and `exact-clock`, no added/removed wall-observing `until()` calls that shift `said` across wall
  jumps).
- **Exact-deadline domain:** on the two `Number` profiles, always distinguish between the stored `Number` deadline
  (`monotonic() + ms`), the first eligible representable `Number` raw reading (`activeAtRaw(raw) >= due`), and the
  first eligible exact virtual coordinate (`nowT` in `2^-1074` ms units); on `exact-clock`, the authoritative deadline
  is exact `BigInt` (`due`) while `monotonic()` is its nearest-even `Number` projection.

## Glossary (one voice)

Use these eight words consistently across `src/`, comments, specs, and docs:

| Word | Meaning |
|---|---|
| `due` | The moment in the profile's authoritative active-time domain (binary64 `Number` on the two `Number` profiles; exact `2^-1074` ms `BigInt` on `exact-clock`, excluding suspended spans) when an entry may run — not necessarily recoverable from public `monotonic()` on `exact-clock` |
| `waits` | An entry still in the queue, not yet run or called off (`waiting()` counts them) |
| `armed` | The single underlying timer currently set for what is due first |
| `turn` | One turn of the event loop, in which at most one due entry runs |
| `hop` | One underlying timer leg of at most `MAX_TIMER_MS` ms for a wait longer than a timer accepts |
| `suspended` | Counting stopped (`suspend()` until `resume()`): nothing runs, and elapsed monotonic time is not counted |
| `closed` | Permanently shut down (`close()`): everything waiting is called off, pending sleeps reject, and later asks fail |
| `said` | The latest finite time of day `now()` has returned, never going back |

## Rules

- **Nothing runs early**, whatever a timer does. What is due is decided by reading `monotonic` (and `wall` for
  `until()` in `deadline-clock` and `exact-clock`), never by a timer having woken. Sub-millisecond remainders round up
  (`Math.ceil` on the `Number` profiles; exact `ceilMilliseconds` on `exact-clock`) so OS jitter never spins at `0 ms`.
- **Nothing is guessed from a late timer.** It does not say whether the machine slept. Whoever is told says so through
  `suspend()` and `resume()`.
- **How long is `monotonic()`; the time it is, `wall`.** Wall readings never construct or move stored duration deadlines
  (even when timer reconciliation in `deadline-clock` or `exact-clock` observes pending wall deadlines), and
  `monotonic()` excludes suspended spans.
- **Everything it reads or is woken by is a `ClockSources` member**, so specs choose it. Nothing in `src/` reaches for
  a timer or the time except as the default of one.
- **No dependencies at run time.** It runs in Node, browsers, and Web Workers from one source, with
  `erasableSyntaxOnly: true` and Node `>=24.12.0`.
- **Every mutant is caught.** A line whose change no spec notices is a line nothing holds: add the case, or where a
  single transformation is mathematically equivalent under `docs/temporal-contract.md`, record its exact
  `(file, sha256, location, mutatorName, original, replacement, reason)` entry in `mutation-equivalents.json`. Do not
  use blanket `// Stryker disable` comments in `src/`; `scripts/mutation-gate.mjs` rejects them along with unknown
  survivors, ignored mutants, incomplete runs, and source/exclusion drift while preserving raw Stryker scores.

## Commands

```bash
npm run typecheck
npm run typecheck:floor
npm test
npm run test:browser
npm run mutants
npm run mutants:check
npm run build
npm run package:check
npm run package:lint
npm run package:smoke
npm run workflows:check
```
