# Implementation and specification issues — v3

## Scope and disposition

Source: apack-clock `eaf482aba9478f06b5d1dfe776031f4682aa3807` (tree `8a45dbc0eabb3b5698a5b000985b22d814b38e9d`). No tracked clock or orderings source was changed for this investigation. The numerical and supported-source lifecycle cases exercised by the new studies did **not** expose a new production-clock correctness defect. This is a finite result, not certification of bug-freedom.

The report separates confirmed implementation defects, documentation inconsistencies, verification gaps, intentional contracts and research-artifact repairs. A red mutation threshold or a measured cost does not become a runtime defect merely because the aim is a highly reliable library.

## Prioritized actions

### 1. Make mutation exclusions precise and finish an auditable configured gate

**Status:** confirmed verification-accounting weakness, plus an incomplete full-gate result; no runtime defect follows from the percentage alone.

The installed Stryker instrumenter generates 1,996 forms, with 25 ignored by the current directives. Eleven ignored forms are equivalent under the supported contract; fourteen change behavior. A line-level `EqualityOperator` directive intended to exclude a strict-to-nonstrict boundary change also suppresses order reversal. One comparator line suppresses five forms, only one of which is equivalent.

A separate source copy with only eleven directive comments blanked preserves executable code and all tests. Its 390 initial tests pass. Within the 25 formerly ignored forms, the diagnostic observes 11 equivalent survivors, 12 behavior-changing forms detected by failing tests, and two behavior-changing reversed overflow guards detected by deterministic mutation-hit limits. No behavior-changing form in that selected set survives. This narrows the finding: the tests detect these changes, but broad exclusions conceal that evidence and make a headline score less informative. The full scoped diagnostic is 43 killed, 11 survived and four timeouts across 58 forms; it is not a whole-library score.

Neither monolithic v3 attempt yields a final report. The first reaches its 1,800-second limit. The second execution session becomes unavailable before wrapper completion; its cause and process exit status are unknown. Both raw logs and the last observed counts are retained. The subsequent bounded file-wise study also leaves the deadline and exact controllers incomplete at 900-second caps, and the deadline driver incomplete at a 600-second cap. Their 1,180 instrumented forms lack final per-mutant results; progress lines are preserved but are not a substitute for those reports.

Four completed file reports account for 816 forms: 681 killed, 121 timeouts, one survived and 13 ignored, with no NoCoverage, CompileError or RuntimeError in that completed subset. The actual survivor is `src/clock.ts:251`, BooleanLiteral `false` to `true`, the initial `rearm` flag. Its source proof shows every behavior-affecting read is preceded by an unconditional overwrite; 77 covering tests completed for that transformation. It is equivalent under the supported contract. Survivors reported only by progress in incomplete scopes remain unidentified and unclassified. All seven mutation-bearing shards passed their 390-test initial runs; repeated initial runs do not represent additional distinct tests.

**Recommended action:** replace broad family suppressions with an auditable equivalence allowlist keyed to source identity, file, location, mutator and replacement. Retain the tool's raw statuses and require CI to reject new or unclassified surviving forms and unexpectedly broadened exclusions. Keep behavioral mutations active even when an adjacent equivalent form is allowed. Complete the configured gate in an environment where the runner can finish, then classify its actual survivor identities; do not infer them from progress totals. Source-level equivalence arguments for previously isolated forms are in `research/mutation-accounting-audit.md`, but do not identify unlocated survivors in the incomplete runs.

**Acceptance:** the complete original mutation inventory is accounted for, each observed survivor is classified from its actual transformation, exclusions match their stated scope, and the published raw score comes from a finished run. Do not remove useful defensive code, invent tests of unobservable state, or report a manually adjusted percentage as Stryker's result.

### 2. Correct the contributor guide's unqualified constant-time claim

**Status:** confirmed documentation inconsistency; small change recommended.

`CLAUDE.md` describes the unified active timeline as “O(1) resume()”. That is accurate for active-anchor accounting. In the deadline and exact profiles, the complete operation may observe and promote `k` reached wall targets, with `O(k log n)` queue work, and can perform additional work caused by supported finite reentry. The canonical `docs/temporal-contract.md` already states the promotion qualification.

**Recommended wording:** “O(1) active-time anchor accounting; full deadline/exact public operations may pay O(k log n) promotion, plus source and reentry work.” Keep the Number formula explicitly scoped to the Number profiles; exact-clock uses the authoritative exact active coordinate. The glossary's description of `due` as a moment on `monotonic()` should likewise refer to the selected active-time domain, since an exact due value is not recoverable from every projected public reading.

Experiment D2 makes the practical consequence concrete: at 32,768 entries with 32,767 newly reached wall targets, `resume()` process-median medians are 7.019 ms for deadline and 21.346 ms for exact on the recorded Node/V8 machine. These are workload-specific measurements, not complexity proofs or latency bounds. See `research/d-f-results.md` and the raw D evidence.

**Acceptance:** contributor instructions, README wording and canonical contract agree about profile scope and complete-operation cost. No scheduler rewrite is required.

### 3. Close the local browser/Worker verification gap when the runtime is available

**Status:** environmental evidence gap; no browser defect inferred.

Local browser executables were absent. The recorded browser download retry failed with HTTP 403. Browser and dedicated browser-Worker tests were not rerun locally. The public CI snapshots for the pinned tree show successful platform/browser jobs, attributed as remote evidence; those statuses are not a local replication of the new research scripts. Native Node and forced MessageChannel subprocess liveness checks passed and remain separately identified.

**Recommended action:** rerun the declared browser/Worker gates and, for stronger research evidence, port the new conformance corpus to relevant engines. Preserve exact runtime and source identities. The report is explicit about this limitation and need not conceal it until that replication is possible.

## Research-artifact defects found and repaired

### Supplied request consumer: missed registration-time abort

**Confirmed in the supplied Experiment C, repaired in the experimental consumer.** A synchronous outer abort inside `transport.send()` or the attempt-start observer occurs before the consumer attaches its listener. The event is not replayed afterward. Six witnesses across the three profiles remain pending and ultimately time out in the supplied code.

The hardened consumer attaches the listener and immediately rechecks `signal?.aborted`. All six witnesses then terminate as aborted at active time zero, cancel the transport once and retain no clock wait. The entire bounded C study was rerun with that same hardened body. These positive cases use a pending transport Promise and do not claim to define every same-stack completion/abort/throw precedence.

**Artifacts:** original preserved under `external-reference-C/`; valid `evidence/C/consumer-hardening.patch`; `scripts/c-prepare.py`; original/hardened traces and registration-abort witnesses.

### Supplied and initial stronger C checker: incomplete terminal evidence

**Confirmed and repaired in the research checker.** Audit calibrations include stale-reply success, retry-policy bypass, overlap, missing reply/error evidence and an unknown terminal outcome. The original checker accepts five of six malformed traces. An initial stricter version still confused absent map entries with legitimate undefined payloads and lacked an explicit unknown-outcome rejection.

The final checker verifies event membership before value comparison, uses `Object.is` for live values, and rejects out-of-domain outcomes. It rejects all six calibrations. Live error identity is checked before JSON serialization; saved JSON descriptions alone cannot establish object identity. These are oracle-calibration cases, not a held-out effectiveness estimate.

## Deliberate contracts that should not be labeled defects

- **Number active-target advancement** can advance farther than the exact supplied increment to reach the ordinary rounded active-time target. This supports the profile's relative-duration completion law. It is not the exact profile's increment law.
- **Signed-zero normalization** differs across profiles: the Number controllers can expose `-0` from a raw `-0` source, while exact embedding and projection expose `+0`. The common correspondence uses canonical positive zero; no runtime change is recommended to force an unpromised universal equivalence.
- **Exact duration arithmetic** can change fractional cancellation behavior even with the same ordinary Number source samples. Different arithmetic preservation is an explicit semantic choice.
- **The exact virtual adapter** can supply information unavailable through an ordinary Number source at a coarse magnitude. Shared scheduling code does not erase that source distinction; the report gives a positive equal-authority relation and negative controls.
- **`until(now() + d)`** receives an already-rounded absolute target. It is not interchangeable with `after(d)`, and callback-dependent wall snapping is not recommended.
- **Wall high-water observations** can retain a large forward error after raw wall correction. Applications needing corrected civil time need a deliberately different policy, not an undocumented change during an arithmetic repair.
- **Concrete host timer plans** can differ while the documented abstract duration laws and ideal-driver behavior agree. The earlier unrestricted trace-equality claim must remain narrowed.
- **Successful advancement after suspension/closure** can still commit its frozen elapsed endpoint, whereas throw/budget interruption stops at the event coordinate. The actual stopping-state contract is tested and described; no blanket rollback law is imposed.

## Measured engineering opportunities, not merge blockers

### Backlog management

Eager promotion is easy to reason about and promotes each deadline once, but large reached groups can block a public operation. All 90 saturated exact-profile samples across six operations exceeded the predeclared illustrative 16.7 ms budget on this machine. A caller with tens of thousands of simultaneous wall targets may need a separately specified bounded-promotion design. Deferring work would have to preserve observation-boundary admission, ordering, cancellation and resource laws; the data do not validate such a design automatically.

### Number-driver identity-map fast path

The measured Number drivers use the general forward-predicate search even when their anchors are still `activeBase = resumeAnchor = 0`. While running in that case, for nonnegative finite raw readings, the active map is exactly the identity. For a finite due value, the first exact coordinate is therefore `max(nowT, E(due))`. A guarded fast path could preserve the Number contract and fall back to the existing search after a nonzero suspension.

This is a derived optimization candidate, **not an implemented or measured improvement in this report**. Verify first-crossing and endpoint behavior, admission/overflow handling and transitions out of the fast path before adopting it. Its existence also prevents interpreting the current exact-driver timing advantage as an unavoidable cost of Number semantics. Switching a testing profile merely for its benchmark result would change a different semantic choice.

### Exact representation and observation costs

The current full-scale BigInt implementation is useful as a reference with a distinct contract. Experiments identify embedding and projection as material costs and record greater retained heap. They also show an advantage in a selected virtual-driving workload whose exact implementation uses a closed-form crossing. A single universal slowdown ratio would obscure that distinction.

Investigate compact representations, projection fast paths or cached observations only against the same explicit exact contract, with independent arithmetic and full application correspondence checks. No fourth public profile is recommended by this study. Native nanosecond adapters need their own unit-conversion contract; the binary lattice of exact millisecond inputs does not embed every integer nanosecond count.

### Verification independence

Extract a declarative conformance package, extend cross-engine replication, and consider a mechanically checked central refinement property. The current same-kernel A1 relation, mixed first-crossing oracle and finite schedule explorer each have deliberately limited authority. Increasing their passing counts is not a substitute for establishing the missing independence or proof premises.
