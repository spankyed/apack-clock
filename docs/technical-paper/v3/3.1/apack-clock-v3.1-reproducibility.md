# Reproducing the v3.1 research package

Run the commands below from the unpacked report directory. They create or replace experiment outputs; preserve the supplied `evidence/` directory if comparing with the recorded results. The archive contains scripts, models, raw traces, manifests and report sources, not full Git checkouts, browser binaries or node_modules.

## 1. Sources and environment

| Role | Revision/version |
|---|---|
| apack-clock | `eaf482aba9478f06b5d1dfe776031f4682aa3807` |
| Clock source tree | `8a45dbc0eabb3b5698a5b000985b22d814b38e9d` |
| Identical-tree PR #20 head | `438949b664992d2ddd8053f8d302c6357e2227a3` |
| apack-orderings (C/E feature revision) | `625ed74e77a7a8bb56bd87fdca8a1590a1be3f64` |
| Sinon fake-timers | 15.5.0; release commit `98201ac58e7ee89b7d0bb2c6617c4ec711f64db9` |
| Local runtime | Node v24.22.3, V8 13.6.233.17-node.63, Linux x64 |
| Independent oracle | Python 3.12.16, standard library |

Clone the two public repositories and check out the exact revisions. No research script requires changing their tracked source. Node 24 native TypeScript stripping executes the direct source probes. The repository's gates require its locked development dependencies (`npm ci`). The new standalone A/B/C/D scripts otherwise use platform APIs and source checkouts.

```sh
git clone https://github.com/spankyed/apack-clock.git /absolute/apack-clock
git -C /absolute/apack-clock checkout eaf482aba9478f06b5d1dfe776031f4682aa3807
git clone https://github.com/spankyed/apack-orderings.git /absolute/apack-orderings
git -C /absolute/apack-orderings checkout 625ed74e77a7a8bb56bd87fdca8a1590a1be3f64
```

`evidence/source-manifest.json`, `environment.json`, `A-B-manifest.json`, `C-E-source-manifest.json`, and the D/F manifests identify source and dependency hashes. Source-status checks distinguish untracked dependency directories from tracked modifications. The clock source pin and A/B/D/F evidence are retained from v3. Experiments C and E were rerun for v3.1 at the explicitly pinned orderings feature revision; the pin is not a claim about the default branch or a released package.

## 2. A: generated source correspondence

```sh
node scripts/a-source-coupling.mjs /absolute/apack-clock evidence/A
node scripts/a-signed-zero-witness.mjs /absolute/apack-clock evidence/A/signed-zero-witness.json
```

A1 uses 64 seeds `(0x9e3779b9 ^ i)`, `i=1..64`, 149 actions per history, and a fixed coverage prefix plus generated choices. The two sides share authoritative information, actions and host-job opportunities. The exact adapter uses independent radix-2-string embeddings, not the library conversion helper. Recorded action and source labels normalize fresh identities.

A2 uses 32 seeds `(0xc0ffee ^ i)`, `i=1..32`, in a derived bounded integer fragment with canonical positive zero. The supplemental signed-zero script records a policy distinction outside that correspondence; it does not change the original A2 counts. The output includes the deliberate arithmetic/source-capability/relative-wall divergences. A match does not mean every shared-interface program agrees.

## 3. B: stateful boundaries and stopping states

```sh
node scripts/b-stateful-boundaries.mjs /absolute/apack-clock evidence/B
python scripts/b-independent-oracle.py .
```

The Python command also independently checks all 423 A input embeddings and the exact rational gaps. The bundled v2 boundary artifact is `evidence/B/v2-boundary-source.json`; its hash is recorded. No access to a previous conversation is required.

Boundary evidence separates strict crossings from already-satisfied lower bounds. Mixed certificates check candidate minima, not complete tie-ticket reconstruction. Exact coordinates are observed through a transparent capture of the existing exact reader. Number private coordinates are constrained through raw/active/wall projections and continuation; they are not directly observed. Grouping and interruption assertions execute in the JavaScript harness; Python records their counts but does not independently rerun those relational assertions.

The tests intentionally distinguish callback throw or budget exhaustion from successful endpoint completion after suspension/closure. They do not impose transactional rollback on callback effects.

## 4. C: the final composed-consumer study

The canonical consumer, trace monitor, runner and focused test suite are under `experiments/experiment-c/`. One wrapper stages these files in their intended source layout and runs them against the pinned, unmodified clock sources:

```sh
python scripts/run-experiment-c.py --clock /absolute/apack-clock --orderings /absolute/apack-orderings
```

The wrapper uses a temporary directory beneath `build/`, copies the clock source and canonical experiment, sets explicit source paths for provenance, and writes final results and logs into `evidence/C/`. It does not edit either Git checkout. It records the exact source and experiment hashes. Node 24.12 or later is required for the runner's native TypeScript support; the recorded run uses Node v24.22.3.

The positive corpus is 112 schedules: O1 reply/timeout (8), O2 caller abort (22), O5 host closure (22), and O6 host suspension/resumption (60). These are complete, unreduced enumerations of four finite scenario models, not unrestricted exploration of JavaScript. Per-run choices, application events, outcomes, monitor results, and settlement/rest resource observations are retained. O3 replays a selected passing run, and O4 checks a deliberately faulty alternative; neither increases the positive-corpus count.

Cleanup is observed when the request settles, before the explorer can drain further modeled steps, and again at rest. No later positive clock advance is permitted in these scenarios, whose remaining external lanes register no independent timers. This is a logical timer-ownership observation for this consumer-owned clock, not a claim about every host handle or arbitrary components sharing a clock.

The monitor checks the final trace against the policy and the allowed application transitions. Six deliberately invalid traces calibrate it; they are not a held-out defect-detection benchmark. Live payload/error identity checks execute before JSON serialization. JSON descriptions alone cannot establish JavaScript object identity.

Five controlled cases run under each of the three apack-clock profiles (15 executions). P5 advances elapsed time by 500 ms during suspension, testing an accounting obligation that orderings' paused timer lane does not represent. Three wall-extension cases run under each deadline-capable profile (six executions). These are separate from the 112 orderings schedules.

The ambient-timer comparison is diagnostic. Its real elapsed durations vary with the host and are not performance measurements. The earlier v3 C corpus is superseded, not added to the new counts; its released package remains a separate record.

## 5. E: comparison with isolated Sinon

Create a separate dependency directory from `evidence/E/sinon-package.json` and `sinon-package-lock.json`, renaming them to `package.json` and `package-lock.json`. Run `npm ci --ignore-scripts --no-audit --no-fund` in that directory. No global timers are patched.

```sh
APACK_CLOCK_ROOT=/absolute/apack-clock APACK_ORDERINGS_ROOT=/absolute/apack-orderings SINON_ROOT=/absolute/sinon-dependencies node scripts/e-transfer-conformance.mjs
```

The declared contract descriptor, updated before the v3.1 rerun for the new dependency and direct logical timer counter, is `evidence/E/contract-descriptor.md`. Seeds are `0x5eeda11 + i`, `i=0..127`, fed into the recorded xorshift generator. Matching results concern the bounded positive-integer program fragment. Fractional construction, zero-delay nesting, wall correction and extreme-input behavior are characterized separately, not scored as shared-law failures. The three model-fault checks are calibration, not a held-out study.

To validate the recorded C/E evidence and regenerate compact summaries after either rerun:

```sh
python scripts/summarize-c-e.py
```

## 6. D1: own-requested timer plans and isolated ablation

```sh
node scripts/d-host-plans.mjs /absolute/apack-clock evidence/D/host-plans.json
```

Each controller receives its own requested timer notifications at the requested raw deadline or 0.25 ms later, plus explicitly labeled early/stale interventions. Turns are FIFO and deferred. Counts are compared per applicable scenario; aggregate counts across different supported features are not efficiency rankings.

The script generates isolated ablation copies under the output directory and removes only the `armed.left` coverage disjunct. Those copies are experimental derivatives, not changes to a source checkout. Their source hashes and exact deleted clauses are retained in the result. The distributed archive need not contain generated ablation source copies; the script recreates them from the pinned checkout.

## 7. D2/F: bounded fresh-process performance studies

Read `research/d-f-design.md` **before** interpreting any timing table. It fixes workloads, process counts and illustrative synchronous budgets of 1 ms and 16.7 ms before collection.

Run while other research experiments and mutation workers are stopped:

```sh
python scripts/df-run-benchmarks.py /absolute/apack-clock /absolute/unpacked-report
```

D2 contains 132 points and 1,980 measured invocations; F contains 142 points and 2,130 timings plus 42 retained-heap samples. D2 varies queue size and promotion backlog separately and excludes setup from the timed interval. It separates callback-free public operations from one-callback wake/first-callback measurements. F separates arithmetic, source conversion, projection, source caches, heap/controller workloads, driver stepping and fresh-process retention. Driver timings include asynchronous checkpoint overhead and must not be read as pure arithmetic costs.

Each timing point has three fresh-process medians, each computed from five measured repetitions after warmup. Retention uses fresh processes and explicit garbage collection. The summary reports the median and range of process medians plus raw measurement ranges; no confidence interval, hard real-time guarantee, or cross-engine generality is asserted. A coordinated quiet window removes known competing research jobs, not all background host load.

To recompute summary tables from existing process files without rerunning workloads:

```sh
python scripts/df-run-benchmarks.py /absolute/apack-clock /absolute/unpacked-report --summarize-only
python scripts/df-analyze.py /absolute/unpacked-report
```

## 8. Gates and resource evidence

With locked repository dependencies installed:

```sh
APACK_REPORT_REPO=/absolute/apack-clock python scripts/run-current-gates.py
APACK_REPORT_REPO=/absolute/apack-clock node scripts/current-lifecycle-repairs.mjs
APACK_REPORT_REPO=/absolute/apack-clock node scripts/turn-runner.mjs
APACK_REPORT_REPO=/absolute/apack-clock python scripts/run-current-mutants.py
```

The gate wrapper runs the all-profile Node suite, both TypeScript versions, build, package check/smoke/lint and workflow checks. The all-source mutation wrapper uses the unchanged configured exclusions, JSON reporting and an explicit wall-time bound (the final wrapper defaults to eight workers and 3,600 seconds). The recorded attempts do **not** complete: the first reaches its 1,800-second cap; the second execution session becomes unavailable without final JSON or wrapper completion. The second termination's cause and process exit status are unknown. Preserve those observations; do not infer a completed score from progress lines or from a previous revision.

### Mutation inventory and focused suppression diagnostic

Run these commands sequentially, without concurrent mutation jobs. The preparation step produces an isolated Git archive and blanks only Stryker directive comments; it preserves executable source and all tests.

```sh
python scripts/run-suppression-audit.py /absolute/apack-clock /absolute/isolated-suppression-audit --prepare-only
node scripts/inventory-suppressed-mutants.mjs /absolute/apack-clock
python scripts/run-suppression-audit.py /absolute/apack-clock /absolute/isolated-suppression-audit
```

The instrumenter inventory identifies all 1,996 original forms and classifies the 25 ignored forms by exact transformation. The focused diagnostic has 58 forms at the selected locations. Its exit status is nonzero because eleven source-equivalent forms survive; interpret the raw JSON and the classified subset instead of treating that status as an unexpected production failure. Two of the fourteen non-equivalent formerly ignored forms are detected by deterministic mutation-hit limits, not assertion failures. The wrapper prevents overlap with an aggregate job still marked unfinished. Its manifest explicitly permits the recorded unavailable-session terminal observation without inventing a process-exit cause.

### Bounded file-wise study

The following command uses the original, unchanged executable source, tests and exclusions. It creates separate Git archives, runs all 390 initial tests in every mutation-bearing shard (`vitest.related: false`), and retains per-test mutant coverage. Its maximum concurrency is two shards with two workers each. The two largest files have 900-second caps; the other mutation-bearing files have 600-second caps. No retry or limit extension belongs to this study.

```sh
python scripts/run-filewise-mutations.py /absolute/apack-clock /absolute/isolated-filewise
python scripts/audit-filewise-results.py
```

The post-run audit reads the source/archive locations recorded by that reproduction and requires those checkouts to remain available. It verifies hashes and accounting without rerunning mutation workers. `evidence/implementation/filewise/manifest.json` records each terminal state. `summary.json` compares complete reports, where available, with the original instrumenter inventory using file, location, mutator and replacement rather than global numeric IDs. The deadline controller, exact controller and deadline driver reach their caps without complete JSON. The other four mutation-bearing files yield 816 final forms, leaving 1,180 without final per-mutant results; the union is incomplete and its full-scope score is null. A nonzero wrapper exit is expected for that incomplete union. Per-file instrumentation differs from the original monolithic gate even when all initial tests run. The earlier interrupted `related: true` preparation is retained separately under `filewise-preliminary-related/` and is excluded from the final study's results.

Local browser executables were absent. The recorded download attempt failed with HTTP 403 from the browser CDN; browser and dedicated browser-Worker suites were not rerun locally. Current remote CI job snapshots are attributed separately. The Node suite's six skips include browser-only paths. Native and forced MessageChannel subprocess liveness runs are independent local evidence and are not relabeled as browser-Worker coverage.

## 9. Retained v2 evidence

`baseline-v2/` preserves the earlier rational corpus, historical defect reproductions, two-program ecosystem comparison, exploratory benchmark, and scoped equivalent-mutant diagnostics. It is explicitly labeled earlier evidence at the same source pin. New v3 scripts do not silently turn those earlier runs into fresh measurements.

To rerun the full earlier numerical corpus with the new checkout:

```sh
python baseline-v2/scripts/run_numerical.py /absolute/apack-clock
```

For historical counterexamples, obtain commits `a0825f0e26c5371e9df4cd1bdf93a52a3609fe8f` and `f2c741cb6016c4bec458f37efcdc1d5082bf5851`, then run the historical script with a separate expendable snapshot directory. It asserts expected historical *defects* as well as repaired outcomes; its exit status is not an old-revision conformance score.

## 10. Report build and integrity

The canonical editable argument is `manuscript.md`. `build_report.py` creates accessible `report.md`, publication LaTeX, and the PDF using Pandoc/citeproc and Tectonic. `references.bib`, `numeric.csl`, `header.tex`, figure scripts and generated figures are included.

```sh
python build_report.py
```

The build needs Pandoc, Tectonic and Python with Matplotlib/NumPy. A first Tectonic run may download its normal TeX bundle. The original run used an existing cached bundle. The compiled PDF was rendered and visually inspected; text extraction alone was not used to establish layout quality.

`SHA256SUMS` covers the distributed report sources, scripts and evidence. `evidence/artifact-manifest.json` records provenance and scope. `experiment-evidence-ledger.md` maps each conclusion to its evidence and explicitly lists unestablished claims. Re-execution can change timestamps, timing samples and generated local paths; compare semantic results and pinned source identities rather than expecting whole-file hashes to match after a fresh run.
