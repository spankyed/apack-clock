# Experiment Evidence Ledger (Report v3.5)

This ledger maps each study and claim in [`report.pdf`](report.pdf) / [`report.md`](report.md) to its exact source revision, executable entry point in [`experiments/`](experiments/README.md), and recorded artifact path inside the v3.5 reproducibility archive ([`report-v3.5`](https://github.com/spankyed/apack-clock/releases/tag/report-v3.5) — [`apack-clock-report-v3.5-reproducibility.zip`](https://github.com/spankyed/apack-clock/releases/download/report-v3.5/apack-clock-report-v3.5-reproducibility.zip), SHA-256 `e257898ae12aa258bd77ed46b94e0594797cac33fb138f70837dae93b6bf5195`). It does not sum tests, histories, certificates, or mutants into a single correctness percentage.

## Source attribution overview

| Studies | Clock source revision | Other pinned sources | Recorded archive location (`v3.5` archive) |
|---|---|---|---|
| Refreshed A1/A2, canonical C, D1, S; selected conformance | `82bd825ee63f9f72c7a0f692b3aab0563c77f481` | `apack-orderings` `625ed74e77a7a8bb56bd87fdca8a1590a1be3f64` (C) | `evidence/current/` |
| Paired resumption study R | `22c5e832e5eaf78f6ec083b1281fee13254db662` and `82bd825ee63f9f72c7a0f692b3aab0563c77f481` | — | `evidence/R/` |
| Retained B, E, D2, F, and archived A–F checks | `eaf482aba9478f06b5d1dfe776031f4682aa3807` | `apack-orderings` `625ed74e77a7a8bb56bd87fdca8a1590a1be3f64` (C, E); `@sinonjs/fake-timers` `15.5.0` (E) | `evidence/A/`–`evidence/F/` |
| Supplied local Node/browser/package/mutation handoff | `82bd825ee63f9f72c7a0f692b3aab0563c77f481` | `apack-orderings` `d7f987bf98c8fa626bfd4025f72585178e6c72d3` (separately supplied 8-test repository C run) | `evidence/handoff/` |

Independent research runs used Linux x64, Node v24.22.3 / V8 `13.6.233.17-node.63`, and Python 3.12.16. Supplied implementation handoff verification used macOS arm64 / Node v24.16.0. Canonical Experiment C (11 specification tests, `625ed74`) and the separately supplied repository C rerun (8 tests, `d7f987b`) are preserved as distinct records and are never conflated.

---

## A1 — Equal authoritative samples

- **Question:** Can two adapters substitute for one another when they deliver identical information to the same exact scheduling kernel?
- **Method:** 64 generated histories (`149` checkpoints each) pairing ordinary `Number` readings with independently radix-2-string-embedded exact values; Python `Fraction` independently verifies every embedding.
- **Result:** 128 executions, 9,536 coupled checkpoints per side, 0 mismatches; 423 distinct embedding inputs confirmed; peak live timers `1`, final modeled resources `0`.
- **Scope limit:** Does not establish independent correctness of the shared kernel, unrestricted source histories, or richer sub-ULP source equivalence.
- **Runners & archive:** [`experiments/scripts/current-a-source-coupling.mjs`](experiments/scripts/current-a-source-coupling.mjs), [`experiments/scripts/refresh-v35.py`](experiments/scripts/refresh-v35.py); archive `evidence/current/A/` (retained baseline in `evidence/A/`).

## A2 — Different profiles in a common arithmetic fragment

- **Question:** When do the three profiles preserve identical duration-program behavior?
- **Method:** 32 generated integer histories with canonical `+0`, all values and arithmetic intermediates bounded below `100,000`, ideal matched servicing, and negative controls leaving the fragment plus a signed-zero (`-0` vs `+0`) witness.
- **Result:** 96 executions and 2,944 checkpoints per profile agree; negative controls and the three-controller `-0` witness exhibit the expected scoped divergences.
- **Scope limit:** Does not establish identical arbitrary-host timer plans, wall support in the default profile, or equality outside the exact intermediate bound.
- **Runners & archive:** [`experiments/scripts/current-a-source-coupling.mjs`](experiments/scripts/current-a-source-coupling.mjs), [`experiments/scripts/current-a-signed-zero-witness.mjs`](experiments/scripts/current-a-signed-zero-witness.mjs); archive `evidence/current/A/`.

## B — Stateful numerical boundaries, grouping, and interruption (retained baseline)

- **Question:** Do numerical and trajectory laws hold across multi-suspend histories, continuation, grouping, and interruption boundaries?
- **Method:** 210 duration-boundary histories (10 magnitudes × 7 durations) and 24 mixed-candidate histories certified with an independent Python `Fraction` oracle (`math.nextafter` predecessor checks), plus JS grouping and interruption checks at `eaf482a`.
- **Result:** Duration certificates: default `42` strict + `28` lower-bound, deadline `42 + 28`, exact `70 + 0`. Mixed selections: `120` (`100` strict + `20` lower-bound). `6,102` projected-state checks agree; 18 grouping families (`72` executions) and `30` stopping/continuation cases pass; retained v2 certificates recheck as `208` strict + `184` lower-bound.
- **Scope limit:** Does not uniquely identify latent `Number` coordinates on rounding plateaus, prove transactional rollback on callback throw, or independently revalidate JS grouping/interruption assertions in Python.
- **Runners & archive:** [`experiments/scripts/b-stateful-boundaries.mjs`](experiments/scripts/b-stateful-boundaries.mjs), [`experiments/scripts/b-independent-oracle.py`](experiments/scripts/b-independent-oracle.py); archive `evidence/B/` and `baseline-v2/`.

## C — Composed application, direct replay, and finite exploration

- **Question:** Does capability separation preserve application obligations under controlled virtual time and an independent schedule explorer?
- **Method:** Unchanged retry/timeout/backoff/abort consumer (`100 ms` timeout, `50 ms` backoff, 2 attempts) receiving the 4-method `Clock`, run across all 3 `TestClock` profiles and pinned `@apackdev/orderings` (`625ed74`) with an independent trace monitor and settlement/rest cleanup probes.
- **Result:** 15 controlled cross-profile executions (P1–P5 × 3 profiles) and 6 wall-extension executions (D1–D3 × 2 deadline-capable profiles) match; complete unreduced enumeration yields **112 positive schedules** — O1 reply/timeout/retry (`8`), O2 abort (`22`), O5 closure (`22`), O6 suspend/resume (`60`) — all with `waiting() === 0` at settlement and rest. O3 replays passing vector `[1, 0, 1]` identically twice. Calibration controls (separate from the 112 schedules): 6 malformed-trace rejections, O4 faulty late-reply detection/replay, and 15 focused consumer controls. Canonical spec suite: **11 tests**.
- **Scope limit:** Bounded to the four finite scenario models and logical clock/sleep cleanup; 112 `orderings` schedules are not 112 executions under each `TestClock`. Separate 8-test repository runner evidence at `d7f987b` is recorded under `evidence/handoff/`.
- **Runners & archive:** [`experiments/experiment-c/`](experiments/experiment-c/README.md), [`experiments/scripts/run-experiment-c.py`](experiments/scripts/run-experiment-c.py), [`experiments/scripts/refresh-v35.py`](experiments/scripts/refresh-v35.py); archive `evidence/current/C/` (refreshed at `82bd825`) and `evidence/C/` (baseline at `eaf482a`).

## D1 — Requested timer plans and resource ownership

- **Question:** Do host timer plans stay adequate and resource-bounded when each controller receives its own requested deliveries?
- **Method:** 44 controlled host scenarios (on-time / `+0.25 ms` delivery, early/stale wakes, reentry, wall jumps, cross-queue insertions, suspension) plus an isolated ablation removing only the `armed.left` fractional-horizon clause.
- **Result:** 6,130 callbacks satisfy checked eligibility/at-most-once invariants; peak live timers `1`, peak queued turns `1`, final resources `0`. Removing the coverage clause turns `1` arm / `0` cancels into `1,001` arms / `1,000` cancels on the cross-queue witness.
- **Scope limit:** Controlled host model; does not establish real-OS latency bounds or universally equal concrete timer plans across profiles.
- **Runners & archive:** [`experiments/scripts/d-host-plans.mjs`](experiments/scripts/d-host-plans.mjs); archive `evidence/current/D/host-plans.json` (and `evidence/D/` baseline).

## D2 — Synchronous promotion backlogs (retained baseline)

- **Question:** How does synchronous public-operation latency scale with pending count `n` and newly reached count `k`?
- **Method:** Predeclared 132-point matrix (3 fresh processes × 5 measured repetitions after warmup = `1,980` invocations) at `eaf482a`, with setup outside the timed interval and illustrative `1 ms` and `16.7 ms` budgets fixed before collection.
- **Result:** At `n = 32,768`, `k = 32,767`, median-of-process-median `now()` is `7.305 ms` (deadline) and `21.829 ms` (exact); all `90` saturated exact-profile samples across 6 operation paths exceed `16.7 ms` (`18.094–25.511 ms`). At `k = 16`, `now()` medians are `0.036 ms` and `0.126 ms`.
- **Scope limit:** Workload- and engine-specific measurements at `eaf482a`; no new timings are claimed for the v3.5 queued-turn or running-callback resumption paths.
- **Runners & archive:** [`experiments/scripts/d-backlog.mjs`](experiments/scripts/d-backlog.mjs), [`experiments/scripts/df-run-benchmarks.py`](experiments/scripts/df-run-benchmarks.py), [`experiments/scripts/df-analyze.py`](experiments/scripts/df-analyze.py); archive `evidence/D/backlog-*.json`.

## E — Transfer to Sinon (retained baseline)

- **Question:** Does the descriptor-first conformance method transfer fairly outside `apack-clock`?
- **Method:** 128 generated bounded-integer programs run across 5 timing environments (3 `apack-clock` `TestClock` profiles, `@apackdev/orderings` `625ed74`, and isolated `@sinonjs/fake-timers` `15.5.0` without global patching) under a predeclared contract descriptor at `eaf482a`.
- **Result:** `640` executions match `987` reference callback events across all 5 environments (`0` remaining timers in every environment); 3 known model-fault calibration variants are detected; policy differences outside the shared fragment are characterized rather than scored as Sinon defects.
- **Scope limit:** Bounded positive-integer fragment; not a general library ranking or performance comparison.
- **Runners & archive:** [`experiments/scripts/e-transfer-conformance.mjs`](experiments/scripts/e-transfer-conformance.mjs), [`experiments/scripts/summarize-c-e.py`](experiments/scripts/summarize-c-e.py); archive `evidence/E/`.

## F — Representation costs (retained baseline)

- **Question:** Where do CPU and retained-memory costs arise across arithmetic, conversion, queues, and virtual-driver stepping?
- **Method:** Predeclared 142 timing points (3 fresh processes × 5 repetitions = `2,130` timings) plus 14 retention conditions (3 fresh processes each = `42` GC-measured heap samples) at `eaf482a`.
- **Result:** 50,000 changing ordinary-magnitude `Number` source reads take medians `1.845 / 2.242 / 32.507 ms` (default / deadline / exact); driving 1,024 distinct fractional events takes `20.450 / 20.212 / 5.616 ms`; 20,000 shared-callback pending entries retain median deltas `1.432 / 1.798 / 4.345 MiB`.
- **Scope limit:** Engine- and workload-specific at `eaf482a`; driver timings include asynchronous checkpoint overhead and do not establish universal superiority of any representation.
- **Runners & archive:** [`experiments/scripts/f-costs.mjs`](experiments/scripts/f-costs.mjs), [`experiments/scripts/f-retained.mjs`](experiments/scripts/f-retained.mjs), [`experiments/scripts/df-run-benchmarks.py`](experiments/scripts/df-run-benchmarks.py), [`experiments/scripts/df-analyze.py`](experiments/scripts/df-analyze.py); archive `evidence/F/`.

## R — Observation policy under prescribed source histories

- **Question:** Can identical prescribed source trajectories and consumer actions produce different retained eligibility solely because `resume()` samples at a different point?
- **Method:** 4 servicing states × 3 wall histories × 2 deadline-capable profiles × 2 revisions differing only in production `resume()` (`22c5e83` vs `82bd825`) = **24 pairs, 48 executions**, with passive source loggers and post-outcome wall probes.
- **Result:** All 48 executions satisfy their respective declared contracts. `18/24` pairs differ in source-read traces and `6/24` differ in deadline admission (transient wall crossings in live-turn, cancelled-turn, and running-callback states in both profiles); `12/24` differ in reads without changing finite outcomes. Independent rerun reproduces results byte-for-byte; separate audit validates `1,854` recorded events.
- **Scope limit:** Controlled small-integer passive-source traces; does not claim universal preference for immediate observation, real-OS jitter behavior, or browser performance.
- **Runners & archive:** [`experiments/scripts/r-resumption-observations.mjs`](experiments/scripts/r-resumption-observations.mjs); archive `evidence/R/` and `research/v3.5-audits/resumption-study-audit.json` *(primary `results.json` / `summary.json` remain byte-identical to `evidence/R/`; see the post-v3.5 admission-order supplement below)*.

## S and maintained numerical conformance

- **Current S (`82bd825`):** 600 seeded histories × 2 deadline-capable profiles = **1,200 executions** (14 generated choices each; explicit observation after duration registration, none appended after `resume()`). All 1,200 agree with the independent oracle.
- **Maintained corpus (`82bd825`):** 8 duration histories × 3 profiles (`24`) + 12 competing histories × 2 profiles (`24`) + 1 standalone exact-overflow case (`1`) = **49 positive black-box profile/history executions from 21 unique histories per runtime**, kept separate from `4` protocol-scope rejections (`8` executions), `3` passive coupled-controller witnesses (`6` executions), reducer/replay checks, and `16` same-kernel equal-authority paired adapter histories. Selected 3 conformance suites pass `86` Vitest cases in Node.
- **Runners & archive:** [`experiments/scripts/current-observation-protocol.spec.ts`](experiments/scripts/current-observation-protocol.spec.ts), [`experiments/scripts/refresh-v35.py`](experiments/scripts/refresh-v35.py); archive `evidence/current/S/`, `evidence/current/conformance/`, and `evidence/handoff/`.

## Source-matched implementation and mutation checks (`82bd825`)

Audited from the supplied macOS arm64 / Node v24.16.0 handoff at `82bd825` (archive `evidence/handoff/` and `research/v3.5-audits/handoff-audit.json`): `415` Node passes / `6` skips, `1,236` local browser passes / `27` Node-only skips across Chromium, Firefox, and WebKit (including dedicated Web Workers), passing TS 5.7/5.9, packaging (`package:check`, `package:smoke`, `publint`, `attw`), and workflow checks.

| Profile | Killed | Timeout | Ledger-matched survivors | Ignored / No cov / Errors | Total | Raw Stryker score | Gate outcome |
|---|---:|---:|---:|---:|---:|---:|---|
| Default (`clock`) | 427 | 89 | 3 | 0 | 519 | 99.42% | PASSED (3/3 ledger equivalents) |
| Deadline (`deadline-clock`) | 621 | 83 | 3 | 0 | 707 | 99.58% | PASSED (3/3 ledger equivalents) |
| Exact (`exact-clock`) | 690 | 81 | 7 | 0 | 778 | 99.10% | PASSED (7/7 ledger equivalents) |

Raw scores and acceptance-gate outcomes remain strictly separate; `13` surviving mutants match exact source-bound entries in [`mutation-equivalents.json`](../../mutation-equivalents.json) (identity matching checks exact location/slice/replacement, not a new formal equivalence proof). Hosted CI snapshots recorded at the handoff cutoff were `queued` and are not cited as completed remote passes.

---

## Post-v3.5 archival maintenance verification ([PR #33](https://github.com/spankyed/apack-clock/pull/33))

Following the final pre-archival audit of [PR #33](https://github.com/spankyed/apack-clock/pull/33), four targeted corrections were applied separately from the frozen v3.5 report (`manuscript.md`, `report.pdf`, historical experiment pins, and the published `report-v3.5` archive remain unchanged):

- **F1 (production `suspend()` reentrant-cancellation guard):** Guarded `disarm()` during `suspend()` across `src/clock.ts`, `src/deadline-clock/clock.ts`, and `src/exact-clock/clock.ts`, updated `mutation-equivalents.json` source hashes, and added shared lifecycle regressions in `tests/support/registration-lifecycle.ts` covering top-level `suspend() -> cancel() -> resume()` (plus `resume + after/close/suspend`), deadline-capable Option A admission/ticket ordering, post-cancel fresh reconciliation, and live replacement-timer delivery (`200 -> 0`, `50 -> 200`, `50 -> 50`), nested `from.timer() -> suspend(); resume()`, and throwing `cancel()` recovery.
  - This preserves the unconditional resumption observation rule while intentionally deferring replacement timer/turn reconciliation until external cancellation returns (permitting fresh post-cancellation source observations per `docs/temporal-contract.md` §3 and §8; custom reentrant cancel hooks therefore see updated registration sequencing rather than an identical source-call trace).
- **F2 & F3 (Experiment C sample consumer):** Removed `{ once: true }` on outer abort forwarding listeners and moved `clock.until()` inside `try/finally` in [`experiments/experiment-c/consumer.ts`](experiments/experiment-c/consumer.ts), extending [`experiments/experiment-c/experiment-c.spec.ts`](experiments/experiment-c/experiment-c.spec.ts) to `12` maintained tests (`112` positive schedules unchanged).
- **F4 (refresh runner provenance):** Updated [`experiments/scripts/refresh-v35.py`](experiments/scripts/refresh-v35.py) preflight and postflight checks to reject any tracked modification via `git status --porcelain --untracked-files=no`, verified dirty tracked-test rejection before manifest creation, and re-verified a clean pinned refresh at `82bd825` / `625ed74`.

Local macOS arm64 / Node `v24.16.0` commands and results on the corrected PR #33 tree:
- `npm run typecheck`, `npm run typecheck:floor`, `npm run workflows:check`, `npm run mutants:check` (`10/10`), `npm run package:check` (within existing ceilings), `npm run package:lint` (`publint --strict` + `attw`), `npm run package:smoke`: all passed.
- `npm test`: `417` passed / `6` skipped; `npm run test:browser`: `69` files, `1,242` passed / `27` skipped across Chromium, Firefox, and WebKit.
- `node --test docs/technical-report/experiments/experiment-c/experiment-c.spec.ts`: `12/12` passed (`112` positive schedules).
- `CLOCK_VARIANT={clock,deadline-clock,exact-clock} npm run mutants`: all three mutation gates passed:

| Profile | Killed | Timeout | Ledger-matched equivalents verified | Ignored / No cov / Errors | Total | Raw Stryker score | Gate outcome |
|---|---:|---:|---|---:|---:|---:|---|
| Default (`clock`) | 423 | 89 | 3/3 (3 survived) | 0 | 515 | 99.42% | PASSED |
| Deadline (`deadline-clock`) | 619 | 94 | 3/3 (3 survived) | 0 | 716 | 99.58% | PASSED |
| Exact (`exact-clock`) | 701 | 79 | 7/7 (7 survived) | 0 | 787 | 99.11% | PASSED |

---

## Post-v3.5 Study R admission-order supplement ([PR #35](https://github.com/spankyed/apack-clock/pull/35))

The frozen v3.5 Study R (`48` executions, `24` pairs in `evidence/R/`) checks `resumeWallReads.length > 0` in its `checkpointCalibration` monitor and does not register a post-`resume()` competitor, so a hypothetical controller that reads and retains wall time during `resume()` while deferring deadline promotion until later servicing would pass the primary matrix. To close that test-scope gap without altering the frozen `report-v3.5` archive or manuscript:

- [`experiments/scripts/r-resumption-observations.mjs`](experiments/scripts/r-resumption-observations.mjs) preserves the primary 48-execution `results.json` and `summary.json` byte-for-byte identical to `evidence/R/` (`SHA-256` `f8ecd71793a88f090984847121c3d86dd53e5a844a270dd3fde0ba7da16ce823` and `71e37b9195973ce05b0901cb40bc5d602071af3b39a9605fea0b759639548880`) and additionally writes `admission-order-results.json` and `admission-order-summary.json` (all four output hashes recorded in `manifest.json`).
- **Companion matrix (`22c5e83` vs `82bd825`):** `2` deadline-capable profiles × `4` servicing states × `4` wall histories (`below-target`, `persistent-crossing`, `transient-crossing`, and `post-return-crossing` negative control) × `2` policies = **`32` pairs / `64` executions**, registering `after(0, 'post-wait')` immediately after `resume()` returns (after the `wall-after-resume` transition).
- **Results:** `24/32` pairs differ in source-read traces and `12/32` pairs differ in outcomes (`6` non-idle `transient-crossing` pairs where `before` drops deadline admission, plus `6` non-idle `persistent-crossing` pairs where `after` dispatches `'deadline'` ahead of `'post-wait'` while `before` reverses the order to `'post-wait'` ahead of `'deadline'`). Peak live timers `1`, peak queued turns `1`, final resources `0`.
- **Strengthened `checkpointCalibration` (`admission-order-summary.json`):** Requires both `resumeWallReads.length > 0` and pre-return FIFO deadline admission ahead of `'post-wait'` on crossing histories (`persistent-crossing`, `transient-crossing`), plus `'post-wait'` ahead of `'deadline'` on the `post-return-crossing` negative control. Result: `32/32` `after` traces pass (`16/16` crossing traces in pre-return order; `0` rejected), `8/32` `before` traces pass (`idle` only; `24/32` rejected, including `12/16` crossing traces missing or delaying admission), and `16/16` `post-return-crossing` controls dispatch `'post-wait'` first. Verified against a deliberate `read()`-without-promotion mutant when `turning || running`: the primary 48-execution Study R passed, while the companion supplement rejected it on callback order (`['wait', 'post-wait', 'deadline']` vs `['wait', 'deadline', 'post-wait']`).
