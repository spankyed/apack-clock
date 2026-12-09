# Canonical Experiment C — Composed Consumer Harness

Canonical Experiment C consumer, strengthened independent trace monitor, runner, and specification suite from Technical Report v3.5 ([`../../report.pdf`](../../report.pdf)).

## Files

- [`consumer.ts`](consumer.ts) — `runReliableRequest` consumer (`100 ms` timeout, `50 ms` backoff, 2 attempts), `runWithWallDeadline` wrapper, independent trace monitor (`checkReferenceOracle`), calibration fault mutant (`runBuggyLateReplyConsumer`), and malformed-trace calibration fixtures.
- [`run-experiment-c.ts`](run-experiment-c.ts) — Executes cross-profile P1–P5 (15 runs), `@apackdev/orderings` exploration O1/O2/O5/O6 (112 positive schedules), direct replay O3, mutant bite O4, wall-deadline D1–D3 (6 runs), 6 monitor-calibration rejections, 15 focused consumer controls, and the `now()`-only negative comparison.
- [`experiment-c.spec.ts`](experiment-c.spec.ts) — Maintained `node --test` specification suite (`12` tests: the `11` canonical v3.5 report tests plus post-v3.5 abort-listener lifecycle regressions for synthetic abort followed by real abort and failed `runWithWallDeadline` admission cleanup).

## Distinction from separately supplied repository C evidence

The frozen v3.5 report evidence in `evidence/current/C/` of the `report-v3.5` archive recorded **11 specification tests** at `@apackdev/orderings` `625ed74e77a7a8bb56bd87fdca8a1590a1be3f64` and `apack-clock` `82bd825ee63f9f72c7a0f692b3aab0563c77f481` (the maintained suite above extends that to 12 tests without altering the 112 explored schedules or frozen archive). The earlier 8-test repository runner at `apack-orderings` `d7f987bf98c8fa626bfd4025f72585178e6c72d3` is preserved separately in `evidence/handoff/` and is not substituted for this suite.

## Running

Requires Node `>= 24.12.0` and a checkout of `apack-orderings` (canonical pin: `625ed74e77a7a8bb56bd87fdca8a1590a1be3f64`; defaults to sibling `../apack-orderings/src/index.ts`, override with `APACK_ORDERINGS_PATH`).

Outputs write by default to `../results/experiment-c/evidence.json` (gitignored; override with `APACK_EXPERIMENT_C_OUT`):

```sh
APACK_ORDERINGS_PATH=/absolute/orderings/src/index.ts \
  node docs/technical-report/experiments/experiment-c/run-experiment-c.ts

APACK_ORDERINGS_PATH=/absolute/orderings/src/index.ts \
  node --test docs/technical-report/experiments/experiment-c/experiment-c.spec.ts
```

For staged execution against clean detached checkouts without touching either checkout, use [`../scripts/run-experiment-c.py`](../scripts/run-experiment-c.py) or [`../scripts/refresh-v35.py`](../scripts/refresh-v35.py).
