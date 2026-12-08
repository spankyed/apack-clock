# Experiment C: Composed Consumer Artifact Bundle

Executable code, preserved witnesses, regression suite, captured evidence, and write-up for **Experiment C** (composed request/retry/timeout/abort/closure consumer across all three `@apackdev/clock` profiles and `@apackdev/orderings`).

## Files

| File | Purpose |
|---|---|
| [`consumer.ts`](./consumer.ts) | Unchanged consumer (`runReliableRequest`), optional `runWithWallDeadline` wrapper, independent reference oracle (`checkReferenceOracle`), preserved pre-repair synchronous-abort witness variant (`runUnrepairedRegistrationRequest`), and O4 late-reply fault-detection mutant (`runBuggyLateReplyConsumer`). |
| [`run-experiment-c.ts`](./run-experiment-c.ts) | Reproducible runner executing all 5 parts (cross-profile P1–P5, consumer sync-abort witnesses W1/W2, `orderings` exploration O1–O6 + replay, wall-deadline D1–D3, and `now()`-only negative comparison) and writing `evidence.json`. |
| [`experiment-c.spec.ts`](./experiment-c.spec.ts) | Standalone `node --test` regression suite verifying every profile, both W1/W2 witnesses (unrepaired failure + repaired pass), synthetic abort immunity, all 112 explored `orderings` schedules, replay determinism, wall deadlines, negative comparison, and `evidence.json` consistency. |
| [`evidence.json`](./evidence.json) | Machine-independent JSON evidence ledger captured from the runner. |
| [`report.md`](./report.md) | Manuscript section with architecture, reference oracle, representative traces, witness analysis, and scope of claims. |

## Reproducing

Requires Node `>=24.12.0` and a checkout of `apack-orderings` (defaults to sibling `../apack-orderings/src/index.ts`; override with `APACK_ORDERINGS_PATH`):

```bash
# Regenerate evidence.json
node docs/technical-paper/experiments/experiment-c/run-experiment-c.ts

# Run regression & witness tests
node --test docs/technical-paper/experiments/experiment-c/experiment-c.spec.ts

# Optional: point to a custom @apackdev/orderings checkout
APACK_ORDERINGS_PATH=/path/to/apack-orderings/src/index.ts \
  node --test docs/technical-paper/experiments/experiment-c/experiment-c.spec.ts
```
