# Experiment evidence ledger — v3.1

Every experiment in the current study uses apack-clock `eaf482aba9478f06b5d1dfe776031f4682aa3807`. The baseline implementation is unchanged from v2. Fresh local executions use Node v24.22.3 / V8 13.6.233.17-node.63 / Linux x64; Python 3.12.16 supplies independent rational checks. C and E were rerun for v3.1 with orderings `625ed74e77a7a8bb56bd87fdca8a1590a1be3f64`; A/B/D/F and implementation-gate evidence retain their recorded v3 executions. Source/environment/script hashes accompany each family. The ledger distinguishes evidence units rather than summing unrelated checks into a purported correctness percentage.

## A1 — equal authoritative samples

**Question:** Can two adapters substitute for one another when they deliver exactly the same information to the same exact scheduling kernel?

**Method:** 64 generated histories with coupled actions and delivery opportunities, 149 checkpoints each. Ordinary Number readings are paired with independently embedded exact values. The full normalized traces include source observations, registrations/cancellations, deferred and stale notifications, callbacks, sleep settlements and ownership. Radix-2-string embedding is checked with Python rational arithmetic.

**Result:** 128 executions, 9,536 coupled checkpoints per side, zero mismatches. There are 423 distinct embedding inputs, all independently confirmed. Peak live host timers is one and modeled final resources are zero.

**Supported conclusion:** Adapter/source correspondence is observed over this generated domain, consistent with the report's conditional equal-authority model lemma.

**Not established:** Independent correctness of the shared controller kernel, all source histories, unrestricted production/TestClock equivalence, or equivalent richer source information.

**Artifacts:** `evidence/A/{summary,a1-histories,independent-embeddings}.json`, `scripts/a-source-coupling.mjs`, `scripts/b-independent-oracle.py`, `evidence/A-B-manifest.json`.

## A2 — different profiles in a common arithmetic fragment

**Question:** When do the three profiles preserve the same duration-program behavior?

**Method:** 32 generated integer histories with canonical positive zero, values and every arithmetic intermediate bounded below 100,000, ideal matched servicing and common duration operations. Negative controls deliberately leave this relation.

**Result:** 96 executions and 2,944 checkpoints per profile agree. Same-Number suspension arithmetic, richer sub-ULP sources, relative-wall expressions and compound/nested duration programs show the expected scoped differences. A supplemental three-controller witness shows Number -0 versus exact +0 observations from the same raw -0 input; an integer-only condition without canonical zero is insufficient for signed-zero-sensitive equivalence.

**Supported conclusion:** The declared finite arithmetic and delivery fragment supports the observed common behavior. Integer inputs alone are not the reason; the intermediate exactness bounds are essential.

**Not established:** Identical arbitrary-host timer plans, wall support in the default profile, or equality outside the fragment.

**Artifacts:** `evidence/A/{summary,a2-histories,signed-zero-witness}.json`, `scripts/a-signed-zero-witness.mjs`, `research/a-b-findings.md`.

## B — stateful numerical boundaries, grouping and interruption

**Question:** Do numerical and trajectory laws survive complete driver histories and public-operation boundaries?

**Method:** 210 duration-boundary histories across ten magnitudes and seven durations, repeated pauses and continuation; 24 mixed-candidate histories; independent Fraction forward predicates, predecessor certificates and analytic exact/wall crossings. Separate JavaScript assertions compare grouping and stopping/continuation states.

**Result:** Duration certificates: default42 strict +28 lower-bound, deadline42+28, exact70+0. Mixed first selections:120, comprising100 strict and20 lower-bound. 6,102 projected-state checks agree. Eighteen grouping families yield72 executions;30 stopping/continuation cases pass. Existing v2 certificates recheck as208 strict +184 lower-bound.

**Supported conclusion:** No strictly earlier relevant crossing was skipped in the numerical corpus; observed continuation and the qualified grouping relations hold in the selected scenarios. Successful endpoint commitment after pause/close differs from stopping after throw/budget.

**Not established:** Universal latent Number-coordinate identity, all equal-crossing admission tickets, arbitrary callback/Promise behavior, or transactional rollback. Python does not independently revalidate the grouping/interruption assertions.

**Artifacts:** `evidence/B/`, `scripts/b-stateful-boundaries.mjs`, `scripts/b-independent-oracle.py`.

## C — composed application, actual replay and finite exploration

**Question:** Does a temporal capability preserve useful application obligations under controlled execution and a separate schedule explorer?

**Method:** One retry consumer with independently injected transport completions; 100 ms timeout, 50 ms backoff, and two attempts. The unchanged consumer receives the four-method Clock capability. Three TestClocks and pinned orderings separately expose lifecycle authority to the harness. Four finite orderings models interleave replies with timeouts/retries, abort, owner closure, or owner suspension/resumption. An independent trace monitor checks application states and policy; terminal probes record unsettled sleeps and pending clock registrations before teardown, followed by checks at rest. `onRun` records a passing choice vector for direct `replay()`; an optional wrapper supplies wall deadlines only to the two supporting profiles.

**Result:** Five controlled scenarios across three profiles give 15 executions with matching traces and outcomes. Three wall scenarios across two profiles give six executions. Complete enumeration yields 112 positive schedules: O1 reply/timeout/retry (8), O2 abort (22), O5 closure (22), and O6 suspension/resumption (60). All satisfy the checked application and cleanup obligations; each reports `schedule.clockControl.waiting() === 0` at rest. O3 captures the passing vector `[1, 0, 1]` directly through `onRun`; two replays match steps, trace, and outcome. Replays are not additional distinct schedules.

**Calibration:** Six intentionally malformed traces exercise the monitor's rejection conditions. O4 detects and replays a deliberately faulty late-reply consumer. These known positive controls are separate from the 112 positive schedules and are not a held-out effectiveness estimate. Fifteen focused consumer/monitor regression controls were also rerun, covering success, in-flight abort, pre-abort, transport failure and final timeout across the three profiles; they are separate from P1–P5 and the exploration count.

**Supported conclusion:** Explicit temporal and external-event dependencies, with separate consumer and owner capabilities, permit one application to participate in controlled execution, direct replay, and bounded lifecycle exploration while retaining the checked obligations.

**Not established:** Exhaustiveness beyond the four finite models, a complete application specification, every same-stack completion/abort race, arbitrary distributed-protocol correctness, control of native I/O, achieved partial-order reduction, or independent proof of the explorer. O6 varies lifecycle placement; P5 separately advances elapsed time by 500 ms while the active clock is suspended. The 112 orderings schedules are not 112 executions under each of the three TestClocks. Resource checks concern logical clock registrations and unsettled consumer sleeps, not every process handle or retained object.

**Artifacts:** `experiments/experiment-c/{consumer.ts,run-experiment-c.ts,experiment-c.spec.ts}`, `scripts/run-experiment-c.py`, `evidence/C/evidence.json`, and the associated command logs and source hashes under `evidence/C/`.

## D1 — requested timer plans and resource ownership

**Question:** Do plans remain adequate and resource-bounded when each implementation receives its own requested timer deliveries?

**Method:**44 controlled scenarios under on-time or+0.25ms requested-timer delivery, plus labeled early/stale interventions, reentry, wall changes, cross-queue insertion, pauses and immediate work. A separate known-witness ablation removes only the fractional-horizon coverage clause.

**Result:**6,130 callbacks satisfy checked eligibility and cancellation/at-most-once assertions; peak timers and queued turns1; final resources0 after close and servicing already handed-out wrappers. The model does not claim that close withdraws external turn work. The shared duration example delivers at2.25 in default and2.0 in deadline/exact, both adequately. Ablation changes one arm/zero cancels into1,001 arms/1,000 cancels.

**Supported conclusion:** The selected resource and eligibility laws hold under these declared host models. Retaining the original fractional horizon causally avoids redundant replacement in the known witness.

**Not established:** Real-host latency guarantees, proportional elapsed-time speedup, universally equal concrete timer plans, or a held-out fault-detection result.

**Artifacts:** `evidence/D/host-plans.json`, `scripts/d-host-plans.mjs`, `research/d-f-findings.md`.

## D2 — promotion backlogs

**Question:** How does synchronous public-operation latency depend on pending count n and newly reached count k?

**Method:** Predeclared matrix of132 profile/n/k/operation points; setup outside timing; three fresh processes, warmup and five repetitions; callback-free operations separated from wake/first-callback cases; illustrative budgets1ms and16.7ms fixed before interpretation.

**Result:** 1,980 measured invocations. At n=32,768/k=32,767, median-of-process-median now() latency is 7.305 ms for deadline and 21.829 ms for exact; all 90 saturated exact-profile samples across six operation paths exceed the predeclared illustrative 16.7 ms budget (18.094–25.511 ms). At the same n and k=16, now() medians are 0.036 and 0.126 ms. All structural assertions pass. These are measured workload results, not latency bounds or application-prevalence estimates.

**Evidence:** `evidence/D/backlog-process-*.json`, `backlog-summary.json`, `evidence/df-command-ledger.json`, `research/d-f-design.md`, `scripts/d-backlog.mjs`.

**Interpretation boundary:** Public operations can pay O(k log n) synchronous promotion. Process medians/ranges describe this implementation/workload/engine; they do not prove a hard latency bound or demand a new architecture for every user. The report and findings document the completed measurements.

## E — transfer to Sinon

**Question:** Can the descriptor-first conformance method be applied fairly outside apack?

**Method:** Pinned Sinon15.5.0 isolated `createClock`; descriptor fixed before execution;128 generated bounded integer programs through five environments; declarative all-record sort and declared effects; explicit unsupported/different policy characterization.

**Result:**640 executions match987 reference callback events across the corpus, each compared in five environments. Structural coverage includes746 roots,153 initial cancellations,405 synchronous-child declarations,293 Promise-child declarations,246 callback-cancellation declarations and62 programs with initial ties. Declaration counts are not all dynamic executions. The orderings owner capability reports zero pending clock registrations at each final check. Three known independent model-fault variants are detected; no Sinon defect is claimed.

**Supported conclusion:** A small reusable shared-law corpus transfers to an independently designed service while explaining differences rather than misclassifying them.

**Not established:** All input policies, a universal library ranking, an external performance comparison, cross-engine generality, or held-out fault-detection efficacy.

**Artifacts:** `evidence/E/{contract-descriptor.md,transfer-results.json,sinon-package.json,sinon-package-lock.json}`, `scripts/e-transfer-conformance.mjs`.

## F — representation costs

**Question:** Which observed costs belong to source embedding, arithmetic, projection, retained values, queue work and driver servicing?

**Method:** Predeclared142 timing points, each with three processes and five measured repetitions per process, plus14 retention conditions with three separate single-sample fresh processes per condition; repeated/changing sources, ordinary/exact authority, magnitudes/exponent separation, queue sizes and integrated workloads; no competing research jobs during collection.

**Result:** 2,130 measured timings and 42 fresh-process retained-heap samples. Fifty thousand changing ordinary-magnitude Number-source reads take medians 1.845/2.242/32.507 ms for default/deadline/exact. In contrast, driving 1,024 distinct fractional events takes 20.450/20.212/5.616 ms. Twenty thousand shared-callback pending entries retain median deltas 1.432/1.798/4.345 MiB. All assertions pass. Full process ranges, component cases and deliberate timing boundaries are retained; neither a universal slowdown nor universal profile superiority follows.

**Evidence:** `evidence/F/costs-process-*.json`, `costs-summary.json`, `retained-*.json`, `evidence/df-command-ledger.json`, `scripts/f-costs.mjs`, `scripts/f-retained.mjs`.

**Interpretation boundary:** Component timings and integrated workloads answer different questions; asynchronous driver times include checkpoint overhead. A full-width BigInt representation is not the definition of exact semantics. Node/V8 results cannot establish all-engine costs or justify an unverified representation replacement. The report and findings supply completed workload-specific conclusions.

## Mutation inventory and suppression audit

**Question:** Do documented equivalence exclusions match the transformations actually suppressed by the installed tool?

**Method:** Enumerate the unchanged source with Stryker 9.6.1, preserving `(file, location, mutator, replacement)` identities. In a separate copy, blank only the eleven directive lines, preserve executable source and all tests, and run the selected locations with all 390 initial tests and unchanged per-test coverage.

**Result:** The original inventory contains 1,996 forms, including 25 ignored forms: 11 equivalent and 14 behavior-changing. The scoped diagnostic completes 58 forms with 43 killed, 11 survived and four timeouts. Within the formerly ignored set, all 11 equivalent forms survive; the 14 behavior-changing forms yield 12 killed and two deterministic mutation-hit-limit timeouts. No such form survives or has no coverage. These are selected-transformation results, not a full-library score.

**Interpretation:** A line-level mutator-family directive can hide order reversal alongside the intended equivalent boundary change. The tests detect all behavior-changing members of this selected set when enabled. Recommend precise equivalence accounting and preserving raw statuses. Mutation evidence does not establish the validity or completeness of the temporal contract.

**Artifacts:** `research/mutation-accounting-audit.md`, `evidence/implementation/suppression-audit/`, `scripts/inventory-suppressed-mutants.mjs`, `scripts/run-suppression-audit.py`.

## Implementation gates and historical evidence

Fresh ordinary gates pass 390 Node tests (six skips), both TypeScript configurations, build, package check/smoke/lint and workflow checks. Lifecycle probes and 30 native/fallback subprocess delivery cases also pass. Local browser download fails with HTTP 403; attributed pinned-tree CI snapshots are kept separate from local execution.

The first monolithic mutation attempt stops at its 1,800-second cap with last progress 1,865/1,971, three survivors and 197 timeouts. The second session becomes unavailable without final JSON or wrapper completion; last progress is 1,439/1,971, three survivors and 145 timeouts. Neither has a completed score or identified final survivors. The cause of the second termination is unknown. The bounded file-wise study preserves separate manifests and complete reports where produced; it does not complete the monolithic gate.

### Final file-wise accounting

The separate bounded study completes four reports with **816 forms: 681 Killed, 121 Timeout, one Survived and 13 Ignored**. No NoCoverage, CompileError or RuntimeError occurs in those complete reports. Of the 121 timeouts, 28 explicitly report a mutation-hit limit and 93 omit a status reason; no cause is invented for the latter. The **1,180 forms without final per-mutant results** belong to three capped scopes; they must not be described as 1,180 never-executed tests, because their logs contain partial execution progress without complete identities/statuses. The full canonical union is incomplete, and its score is null.

| Source file | Final report | Killed | Timeout | Survived | Ignored |
|---|---:|---:|---:|---:|---:|
| `src/clock.ts` | 290 forms | 255 | 29 | 1 | 5 |
| `src/testing.ts` | 229 forms | 180 | 47 | 0 | 2 |
| `src/deadline-clock/clock.ts` | None; 900-second cap | — | — | — | — |
| `src/deadline-clock/testing.ts` | None; 600-second cap | — | — | — | — |
| `src/exact-clock/clock.ts` | None; 900-second cap | — | — | — | — |
| `src/exact-clock/testing.ts` | 200 forms | 154 | 42 | 0 | 4 |
| `src/exact-clock/exact.ts` | 97 forms | 92 | 3 | 0 | 2 |

The three export-only index files contribute zero mutations in the independent inventory. All seven mutation-bearing shards pass the full 390-test initial run with `vitest.related: false`; per-test coverage remains active for mutant execution. Source, tests and configured exclusions are unchanged. Four complete reports do not complete the monolithic run, and repeated initial runs are not additional distinct tests. The preliminary interrupted `related: true` work is retained separately and excluded.

The sole completed-report survivor is the default controller's initial `rearm = false` changed to `true` at line 251. Source inspection proves its value is overwritten before every behavior-affecting read; 77 covering tests complete. Progress-only survivors in capped scopes remain unidentified and unclassified. The 13 ignored forms in completed reports match the original ignored subset; failure to cover all 25 is an incomplete union, not a change in exclusions.

**Artifacts:** `evidence/implementation/filewise/{manifest,summary}.json`, per-file reports/logs/configs, `research/filewise-mutation-results.md` and `research/mutation-accounting-audit.md`. The fixed caps were not extended and no shard was retried in the final study.


`baseline-v2/` retains earlier rational and historical evidence at clearly identified revisions. No numerical count, mutation score or CI status is a substitute for a specification or proof.
