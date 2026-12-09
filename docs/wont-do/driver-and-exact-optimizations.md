# Won't Do: Speculative Driver and Exact-Profile Optimizations

**Status:** Evaluated fast-path candidates declined; further caching, representation redesign, and batched promotion deferred.

**Evidence:** Original decision dated 8 December 2026, with measurements at [eaf482a](https://github.com/spankyed/apack-clock/commit/eaf482aba9478f06b5d1dfe776031f4682aa3807). Contract and implementation review updated on 9 December 2026 against [b2f3370](https://github.com/spankyed/apack-clock/commit/b2f3370f111ad654b6e7b1ed48cc4b0a9fb06098). The historical measurements retain their original attribution.

**Principle:** apack-clock prioritizes simplicity, explicit temporal contracts, and independently checked conformance. Additional complexity must demonstrate a useful benefit while preserving the specified behavior. Rejecting a particular prototype does not rule out a better implementation of the same contract.

## 1. Zero-anchor fast path in Number TestClock drivers

### Idea

In `@apackdev/clock/testing` and `@apackdev/clock/deadline-clock/testing`, the active-time map is the identity for finite nonnegative raw readings when both anchors compare equal to zero:

```ts
activeBase === 0 && resumeAnchor === 0
Math.min(0 + (raw - 0), raw) === raw
```

Let `T` be the driver's exact coordinate in units of `2^-1074` milliseconds and `E(d)` the exact embedding of a finite Number deadline. In this case, downward projection reaches `d` exactly when `T >= E(d)`, so the first eligible coordinate at or after `nowT` is `max(nowT, E(d))`. This avoids the general forward-predicate search.

The local proof applies to the zero-anchor case. Equality of arbitrary nonzero Number anchors alone does not establish the identity: subtraction followed by addition can round differently from the original raw reading. A broader guard would require its own numerical or reachable-state argument.

### Why the evaluated candidates were declined

The [original decision record](https://github.com/spankyed/apack-clock/blob/25969fda725ba7ee453bddbb22397ae53073abd1/docs/wont-do/driver-and-exact-optimizations.md) reports exploratory prototype measurements on Node `v24.22.3` / V8 `13.6.233.17-node.63`, Linux x64. Each workload drained 1,024 distinct fractional waits; the reported statistic is the median of three fresh-process medians.

| Workload | Baseline (ms) | Candidate (ms) | Change (ms) |
|---|---:|---:|---:|
| Default driver, zero-anchor path | 20.142 | 14.158 | -5.984 |
| Deadline driver, zero-anchor path | 20.263 | 13.660 | -6.603 |
| Default driver, after positive suspension | 19.789 | 23.295 | +3.506 |
| Deadline driver, after positive suspension | 20.938 | 24.434 | +3.496 |

The candidates improved the zero-anchor workload but regressed the measured post-suspension workloads by approximately 17.7% and 16.7%. No compiler-level cause was established. These results did not justify adopting those candidates. They do not establish a necessary tradeoff for every implementation or engine.

These exploratory measurements are separate from the report's Experiment F performance samples.

### When to reconsider

A representative test workload should establish a useful benefit. A replacement must preserve first eligible boundaries, endpoint selection, overflow handling, suspension, and continuation behavior, with acceptable costs on fallback paths. Validate it against the independent numerical oracle and the applicable repository conformance gates; evaluate performance on the engines and workloads for which an improvement is claimed.

## 2. Additional exact-clock caching and representation changes

### Existing implementation

The exact profile already uses a bit-length calculation that avoids allocating a binary string, a cached exact embedding of retained wall time, and source snapshots reused during reconciliation. This decision concerns further optimization. See the reviewed [exact arithmetic helpers](https://github.com/spankyed/apack-clock/blob/b2f3370f111ad654b6e7b1ed48cc4b0a9fb06098/src/exact-clock/exact.ts) and [controller](https://github.com/spankyed/apack-clock/blob/b2f3370f111ad654b6e7b1ed48cc4b0a9fb06098/src/exact-clock/clock.ts).

Experiment F identifies observation, conversion, and retention costs in its recorded workloads and environment. Those results motivate possible improvements; they do not establish a universal cost for exact semantics.

### Why further work is deferred

The full-scale BigInt representation is a clear reference implementation. Its `2^-1074` millisecond unit embeds finite binary64 millisecond inputs exactly; it is not a physical-resolution claim. A more compact representation could realize the same contract, but would need independently checked arithmetic and projection rules.

Additional caching must preserve the established observation protocol, including required source reads and their placement. Reusing a conversion of an already-observed value is different from suppressing a required observation. Validation, overflow, suspension, and the private exact-source adapter must retain their specified behavior. Exact embedding canonicalizes both zero signs; optimizations must preserve that policy and the existing public observation semantics.

The present evidence does not identify a replacement ready for adoption. Changes that preserve the exact profile's contract can be evaluated within that profile.

### When to reconsider

A representative application, simulation, or test workload should demonstrate a worthwhile benefit. Compare changing as well as repeated samples, and account for memory, allocation, implementation size, and maintenance cost. Production adoption is not a prerequisite for this evaluation.

## 3. Batched processing of large wall-deadline backlogs

### Current contract and implementation

Both deadline-capable profiles currently promote reached wall deadlines eagerly. Under the [temporal contract](../temporal-contract.md), an open controller that actually resumes with unresolved wall deadlines observes wall time and admits reached deadlines before returning, even when a turn is queued or a callback is running. Callback dispatch remains deferred.

The historical D2 fixture with 32,768 pending entries and 32,767 reached wall targets recorded median `resume()` times of 7.019 ms for `deadline-clock` and 21.346 ms for `exact-clock`. These are medians of three process medians at the original revision and Node/V8 environment. They establish no latency bound and were not recollected for the revised resumption checkpoint or its queued-turn and running-callback cases. The report retains their scope in [Section 12.2](https://github.com/spankyed/apack-clock/blob/b2f3370f111ad654b6e7b1ed48cc4b0a9fb06098/docs/technical-report/report.md#122-synchronous-promotion-backlogs).

### Why a replacement is deferred

Deferring the wall observation or logical admission beyond the resumption checkpoint changes the contract. Deferring physical heap maintenance need not do so: a different representation could potentially establish the same eligibility and priority at the checkpoint while postponing queue movement.

Such a design would have to show that subsequent cancellation, registration, observation, lifecycle changes, and dispatch see the same abstract state. That preservation argument and a worthwhile implementation have not been established here. We retain eager promotion because its transitions are straightforward, while documenting its `O(k log n)` synchronous heap work for `k` promotions among `n` pending entries.

### When to reconsider

A concrete latency requirement or representative backlog workload should justify the additional complexity. A candidate must preserve the existing observation and admission checkpoint and demonstrate useful latency and resource behavior. A proposal to change that checkpoint requires a separate semantic decision.
