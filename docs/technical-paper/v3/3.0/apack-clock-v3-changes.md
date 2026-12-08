# Substantive changes from v2 to v3

## Scope and thesis

- Rechecked remote source revisions. apack-clock remains `eaf482aba9478f06b5d1dfe776031f4682aa3807`; orderings remains `65dda86e8e69679dd420ed32d8c3b5df171cbe2c`. The implementation baseline did not move.
- Preserved v2's operational model, historical witnesses, prior-art discussion and qualified proofs.
- Added conformance, adequacy and usability as distinct questions. The central thesis now includes an explicit correspondence between environments and preservation of application decisions.
- Kept exact source information separate from exact arithmetic over the same Number inputs. The report does not advocate BigInt as universally preferable.

## New executed evidence

| Study | V3 addition |
|---|---|
| A1 | 64 paired generated histories, 9,536 coupled checkpoints per side, independent validation of 423 input embeddings; no mismatches |
| A2 | 32 bounded-integer histories across three profiles, 96 executions; expected fractional and richer-source divergences kept separate |
| B | 210 stateful duration histories, 120 mixed first-selection certificates, 72 grouping executions, 30 stopping/continuation cases |
| C | Audited and locally reproduced supplied application study; 30 modeled schedules, actual replay, extra lifecycle/application cases, measured terminal cleanup |
| C repair | Reproduced six missed-abort witnesses in the supplied consumer; one-line experimental repair; complete bounded C rerun |
| C oracle | Two audit passes produced six malformed calibration traces; final checker rejects all, supplied checker accepts five |
| D1 | 44 own-requested timer-plan cases, 6,130 callbacks; known fractional-horizon ablation produces 1,001 arms versus one |
| E | 128 generated programs across five environments, including isolated Sinon 15.5.0: 640 executions matching an independent declarative model |
| D2/F | Fresh-process promotion and representation studies with predeclared workload/latency budgets; raw process samples and workload-specific conclusions |
| Gates | Fresh Node, type, build, package and resource checks; attributed current CI snapshots; incomplete monolithic attempts and separately bounded file-wise results |
| Mutation audit | Enumerated all 1,996 instrumented forms; audited the 25 ignored forms; completed a focused 58-form diagnostic; final file-wise reports cover 816 forms, with three capped scopes explicitly incomplete |

## Corrected or narrowed claims

- The v2 numerical boundary corpus is **208 strictly future crossings plus 184 already-eligible lower bounds**, not 392 strict predecessor tests.
- A1 validates adapter correspondence using one shared controller kernel; it is not an independent proof of that kernel.
- The Number driver's private coordinate is not uniquely recovered by its projected observations. B certifies its raw boundaries and observable continuation within the exercised histories.
- B's mixed numerical oracle excludes a strictly earlier skipped crossing; it does not reconstruct every admission tie. Grouping and interruption assertions are separate JavaScript checks.
- The cross-profile integer-fragment argument now explicitly uses canonical positive zero. A new ordinary-source witness distinguishes Number `-0` from exact `+0`; the generated A2 results are unchanged.
- A positive supplied suspension advance can produce a zero-span Number observation at a coarse origin.
- Successful `advance()` can commit its fixed elapsed endpoint after suspension or closure; throw and callback-budget cases stop at the failing callback. No general transactional rollback is asserted.
- Supplied Experiment C's checker and assumed orderings waiting count were not accepted without audit. The final artifact has stronger transition checks and measured consumer-sleep settlement.
- The C schedule set is finite and modeled. `reduce: true` did not achieve DPOR reduction for its untracked external tasks. Repeated audits do not increase the count of distinct schedules.
- The intentionally defective consumer is a separate faulty implementation, not a one-line mutation-score experiment.
- The Sinon comparison is versioned and contract-specific. Its `parseInt(String(delay))` behavior is not summarized as mathematical truncation for all fractions.
- Existing historical microbenchmark samples are labeled baseline evidence; new measurements use the current pinned implementation and fresh processes.
- Mutation-family comments do not isolate one intended equivalent change. Fourteen of the 25 ignored transformations change behavior; the focused audit detects twelve with tests and two by deterministic mutation-hit limits. Incomplete monolithic runs do not support a full score, and file-wise execution is labeled separately.

## New explanatory material

- Relative duration completion does not imply completion of a caller-rounded `until(now()+d)` target.
- Same Number samples can yield different eligibility after suspension solely because arithmetic preservation differs.
- Public-call grouping and continuation belong to numerical correctness, with explicit observation and horizon qualifications.
- An opaque measurement mark is discussed as a future option, drawing on TimeProvider's separation of timestamp capture and interval calculation.
- The dyadic millisecond lattice cannot exactly embed every integer nanosecond value. Counts divisible by 15,625 ns are the exact common subset, subject to range.
- Publication readiness is framed as a reusable conformance case study, with independent replication, mechanized correspondence and held-out fault evaluation still needed.

## Implementation changes

No tracked apack-clock or orderings implementation was changed. The supplied experimental consumer was repaired in separately named research artifacts; originals and the valid patch are preserved. Timer-horizon ablation uses isolated experimental copies. Findings and recommendations remain separate from the report.
