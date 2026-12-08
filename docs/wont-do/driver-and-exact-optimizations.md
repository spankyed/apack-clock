# Won't Do: Speculative Driver & Exact-Profile Optimizations

**Status:** Declined (`2026-12-08`, evaluated against `eaf482a` and Technical Report v3.2).
**Principle:** `apack-clock`'s primary value is simplicity, exact contract fidelity, and provable conformance. We do not add complexity, extra state, or fallback regressions for speculative micro-optimizations without a demonstrated real-world consumer bottleneck.

---

## 1. Zero-Anchor Fast Path in `Number` `TestClock` Drivers

### Idea
In `@apackdev/clock/testing` and `@apackdev/clock/deadline-clock/testing`, when both active-time anchors are zero (`activeBase === 0 && resumeAnchor === 0`), the active-time map reduces to the identity for nonnegative finite raw readings:

```ts
Math.min(0 + (raw - 0), raw) === raw
```

For a finite representable deadline `d`, downward projection of exact virtual coordinate `T` reaches `d` iff `T >= E(d)`, allowing a guarded fast path `max(nowT, E(d))` instead of the general forward-predicate search.

### Why we are not doing it
Isolated measurements on Node `v24.22.3` / V8 `13.6.233.17-node.63` (Linux x64, 3 fresh processes, median of process medians, draining 1,024 distinct fractional waits):

| Workload | Baseline (ms) | Candidate (ms) | Delta |
|---|---:|---:|---:|
| Default `TestClock`, zero-anchor path | `20.142` | `14.158` | −5.984 ms (~6 µs/timer) |
| Deadline `TestClock`, zero-anchor path | `20.263` | `13.660` | −6.603 ms (~6 µs/timer) |
| Default `TestClock`, after positive suspension | `19.789` | `23.295` | **+3.506 ms (+17.7% regression)** |
| Deadline `TestClock`, after positive suspension | `20.938` | `24.434` | **+3.496 ms (+16.7% regression)** |

- **Poor tradeoff:** Saves ~6 µs/timer on a test driver at the cost of a ~17% regression on the post-suspension fallback path (even under an alternate compact placement, with no established compiler-level cause).
- **Maintenance hazard:** The guard is only valid for `(activeBase === 0 && resumeAnchor === 0)` and **cannot** be generalized to arbitrary equal `Number` anchors; adding a second specialized branch increases cognitive load and mutation-testing surface for no demonstrated bottleneck.

### Revisit only if
1. A real downstream test suite shows `Number` `TestClock` crossing search as a dominant wall-clock bottleneck, **and**
2. The fallback regression is eliminated (or explicitly justified across V8, SpiderMonkey, and JavaScriptCore) while passing the full independent rational boundary oracle, browser matrix, and mutation gate.

---

## 2. Exact-Clock Conversion Caches & Representation Redesign

### Idea
Report v3.2 Experiment F shows that `@apackdev/clock/exact-clock` pays higher per-call `BigInt` embedding/projection and retained-memory costs than the `Number` profiles. Possible optimizations include checked bit-length fast paths or caching repeated source samples/projections.

### Why we are not doing it
- `@apackdev/clock/exact-clock` is an explicit opt-in experimental reference profile where clarity and exact $2^{-1074}$ ms arithmetic matter more than micro-benchmark throughput.
- Any sample/projection cache must still invoke the underlying source on every call, preserve `RangeError` validation and `-0` semantics, respect the private exact adapter, and prove net wins on changing (not just repeated) samples without bloating bundle size.
- No fourth public profile is warranted.

### Revisit only if
A real consumer adopts `@apackdev/clock/exact-clock` in production and profiling identifies embedding/projection overhead as an actionable bottleneck under the exact same conformance contract.

---

## 3. Incremental / Multi-Turn Promotion for Massive Wall-Deadline Backlogs

### Idea
In `@apackdev/clock/deadline-clock` and `@apackdev/clock/exact-clock`, `resume()` eagerly promotes all reached wall deadlines synchronously. On a synthetic 32,768-entry fixture with 32,767 reached targets, `resume()` took `7.019 ms` (`deadline-clock`) and `21.346 ms` (`exact-clock`) on Node/V8.

### Why we are not doing it
- Dividing promotion across turns alters observation-boundary admission, ticket assignment, cancellation visibility, and callback-visible state.
- Eager promotion is simple, exact, and already sub-25 ms even at 32k simultaneous reached deadlines.

### Revisit only if
A real workload requires bounded synchronous `resume()` latency at tens of thousands of simultaneous reached wall deadlines and defines an explicit contract for deferred promotion.
