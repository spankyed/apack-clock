# Reproducing Report v3.5

This guide routes to every study reported in [`report.pdf`](report.pdf) / [`report.md`](report.md): current functional refreshes and Study R at `82bd825`, audits of the v3.5 reproducibility archive, retained historical A–F and v2 baseline studies at `eaf482a`, and the single-source report build.

All maintained experiment entry points write new outputs beneath [`experiments/results/`](experiments/README.md) (gitignored) or an explicit `--out` path so committed files and unpacked reference evidence are never overwritten.

## 1. Prerequisites and pinned source revisions

- **Runtime:** Node `>= 24.12.0` (native TypeScript stripping; recorded independent Linux runs used Node `v24.22.3` / V8 `13.6.233.17-node.63`; supplied macOS verification used Node `v24.16.0`), Python `>= 3.12` (standard library for oracles/wrappers).
- **Report build:** Pandoc (with citeproc) and Tectonic or XeLaTeX; figure regeneration additionally requires Matplotlib and NumPy.
- **Reference evidence archive:** Download and unpack [`apack-clock-report-v3.5-reproducibility.zip`](https://github.com/spankyed/apack-clock/releases/download/report-v3.5/apack-clock-report-v3.5-reproducibility.zip) from release [`report-v3.5`](https://github.com/spankyed/apack-clock/releases/tag/report-v3.5) (`SHA-256: e257898ae12aa258bd77ed46b94e0594797cac33fb138f70837dae93b6bf5195`) to `/absolute/report-v3.5-archive/apack-clock-report-v3.5`.

| Role | Commit / version |
|---|---|
| Current reviewed `apack-clock` (v3.5) | `82bd825ee63f9f72c7a0f692b3aab0563c77f481` |
| Earlier resumption policy (Study R baseline) | `22c5e832e5eaf78f6ec083b1281fee13254db662` |
| Retained A–F `apack-clock` baseline | `eaf482aba9478f06b5d1dfe776031f4682aa3807` |
| Canonical C / E `apack-orderings` | `625ed74e77a7a8bb56bd87fdca8a1590a1be3f64` |
| Separately supplied repository C `apack-orderings` | `d7f987bf98c8fa626bfd4025f72585178e6c72d3` |
| Isolated Sinon fake-timers (Study E) | `15.5.0` (`98201ac58e7ee89b7d0bb2c6617c4ec711f64db9`) |

Prepare clean detached checkouts (no tracked source edits are required by any study):

```sh
git clone https://github.com/spankyed/apack-clock.git /absolute/clock-after
git -C /absolute/clock-after checkout --detach 82bd825ee63f9f72c7a0f692b3aab0563c77f481
git -C /absolute/clock-after worktree add --detach /absolute/clock-before 22c5e832e5eaf78f6ec083b1281fee13254db662
git -C /absolute/clock-after worktree add --detach /absolute/clock-baseline eaf482aba9478f06b5d1dfe776031f4682aa3807
npm --prefix /absolute/clock-after ci

git clone https://github.com/spankyed/apack-orderings.git /absolute/orderings
git -C /absolute/orderings checkout --detach 625ed74e77a7a8bb56bd87fdca8a1590a1be3f64
```

## 2. Current v3.5 functional refresh (A1/A2, canonical C, D1, conformance, S)

```sh
python3 docs/technical-report/experiments/scripts/refresh-v35.py \
  --clock /absolute/clock-after \
  --orderings /absolute/orderings
```

Outputs are written to `docs/technical-report/experiments/results/current/` (override with `--out`). This runs A1/A2 + signed-zero witnesses, independently verifies all 423 embeddings in Python `Fraction`, runs D1, executes the three maintained conformance suites, runs Study S (`1,200` observation-protocol histories), and stages canonical Experiment C (`12` maintained specification tests — `11` in the frozen v3.5 archive — and `112` explored schedules).

To run canonical Experiment C directly against the current checkout or a pinned checkout:

```sh
APACK_ORDERINGS_PATH=/absolute/orderings/src/index.ts \
  node docs/technical-report/experiments/experiment-c/run-experiment-c.ts

APACK_ORDERINGS_PATH=/absolute/orderings/src/index.ts \
  node --test docs/technical-report/experiments/experiment-c/experiment-c.spec.ts
```

Both commands default to `docs/technical-report/experiments/results/experiment-c/evidence.json` (override with `APACK_EXPERIMENT_C_OUT`).

## 3. Resumption observation study R (`22c5e83` vs `82bd825`)

```sh
node docs/technical-report/experiments/scripts/r-resumption-observations.mjs \
  /absolute/clock-before \
  /absolute/clock-after \
  docs/technical-report/experiments/results/R
```

Runs the frozen v3.5 primary matrix (24 paired cases: 4 servicing states × 3 wall histories × 2 deadline-capable profiles × 2 policies = 48 executions) writing `results.json` and `summary.json` byte-for-byte identical to `evidence/R/`, plus the post-v3.5 companion admission-order supplement (32 paired cases / 64 executions adding `post-return-crossing` and an immediate post-`resume()` `after(0, 'post-wait')` competitor to test both wall observation and pre-return FIFO deadline admission) writing `admission-order-results.json` and `admission-order-summary.json`. All four output checksums are recorded in `manifest.json`.

## 4. Auditing the v3.5 reproducibility archive

From the unpacked `apack-clock-report-v3.5/` directory of the reproducibility archive:

```sh
shasum -a 256 -c SHA256SUMS

git -C /absolute/orderings fetch --no-tags https://github.com/spankyed/apack-orderings.git \
  d7f987bf98c8fa626bfd4025f72585178e6c72d3

python3 research/v3.5-audits/audit_handoff.py \
  --clock-after /absolute/clock-after \
  --orderings /absolute/orderings \
  --output /absolute/apack-clock/docs/technical-report/experiments/results/audits/handoff

python3 research/v3.5-audits/audit_resumption.py \
  --clock-before /absolute/clock-before \
  --clock-after /absolute/clock-after \
  --output /absolute/apack-clock/docs/technical-report/experiments/results/audits/resumption
```

`audit_handoff.py` checks all 24 supplied handoff source identities, raw Stryker reports, acceptance gates, corpus counts, and logs; `audit_resumption.py` independently reruns Study R and validates all `1,854` recorded events.

## 5. Retained historical baseline studies (`eaf482a`, `625ed74`, Sinon `15.5.0`)

Historical measurements retained by v3.5 are first-class evidence attributed to their original baseline (`eaf482a`). Always direct reruns to fresh directories under `docs/technical-report/experiments/results/`:

### Studies A and B (numerical boundaries, grouping, interruption)

```sh
node docs/technical-report/experiments/scripts/a-source-coupling.mjs \
  /absolute/clock-baseline docs/technical-report/experiments/results/baseline/evidence/A
node docs/technical-report/experiments/scripts/a-signed-zero-witness.mjs \
  /absolute/clock-baseline docs/technical-report/experiments/results/baseline/evidence/A/signed-zero-witness.json
node docs/technical-report/experiments/scripts/b-stateful-boundaries.mjs \
  /absolute/clock-baseline docs/technical-report/experiments/results/baseline/evidence/B
cp /absolute/report-v3.5-archive/apack-clock-report-v3.5/evidence/B/v2-boundary-source.json \
  docs/technical-report/experiments/results/baseline/evidence/B/v2-boundary-source.json
python3 docs/technical-report/experiments/scripts/b-independent-oracle.py \
  docs/technical-report/experiments/results/baseline
```

### Canonical Experiment C (staged at `eaf482a` + `625ed74`)

```sh
python3 docs/technical-report/experiments/scripts/run-experiment-c.py \
  --clock /absolute/clock-baseline \
  --orderings /absolute/orderings \
  --out docs/technical-report/experiments/results/baseline/evidence/C
```

### Study E (isolated Sinon `15.5.0` transfer)

Install isolated Sinon dependencies in a separate directory using `evidence/E/sinon-package.json` and `sinon-package-lock.json` from the unpacked `report-v3.5` archive (renamed to `package.json` and `package-lock.json`, then `npm ci --ignore-scripts --no-audit --no-fund`), then run:

```sh
APACK_CLOCK_ROOT=/absolute/clock-baseline \
APACK_ORDERINGS_ROOT=/absolute/orderings \
SINON_ROOT=/absolute/sinon-dependencies \
APACK_E_DESCRIPTOR=/absolute/report-v3.5-archive/apack-clock-report-v3.5/evidence/E/contract-descriptor.md \
APACK_E_OUT=docs/technical-report/experiments/results/baseline/evidence/E \
  node docs/technical-report/experiments/scripts/e-transfer-conformance.mjs
```

Validate recorded C/E summaries read-only against the unpacked archive (omit `--check` to regenerate summary JSON files inside a fresh rerun directory):

```sh
python3 docs/technical-report/experiments/scripts/summarize-c-e.py \
  --root /absolute/report-v3.5-archive/apack-clock-report-v3.5 \
  --check
```

### Studies D1, D2, and F (host timer plans, promotion backlogs, representation costs)

Run D2/F benchmarks only during an otherwise quiet window (stopped mutation workers and competing jobs):

```sh
node docs/technical-report/experiments/scripts/d-host-plans.mjs \
  /absolute/clock-baseline docs/technical-report/experiments/results/df/evidence/D/host-plans.json

python3 docs/technical-report/experiments/scripts/df-run-benchmarks.py \
  /absolute/clock-baseline docs/technical-report/experiments/results/df

python3 docs/technical-report/experiments/scripts/df-analyze.py \
  docs/technical-report/experiments/results/df
```

To recompute summary tables from the archived D2/F process files without mutating the unpacked archive, pass `--out` to `df-analyze.py` (for example `--out docs/technical-report/experiments/results/df/d-f-results.md`). Historical v2 numerical corpora (`baseline-v2/`) and earlier intermediate mutation/suppression audit scripts remain preserved in the unpacked `report-v3.5` archive with their own `REPRODUCING-ARCHIVED.md`.

## 6. Building the report from `manuscript.md`

From `docs/technical-report/`:

```sh
# Standard build using committed figures in assets/ (requires Pandoc + Tectonic)
python3 build_report.py

# Using an installed XeLaTeX toolchain
python3 build_report.py --pdf-engine xelatex

# Optional: regenerate figures from recorded D2 backlog data before building
python3 build_report.py \
  --regenerate-figures \
  --backlog-summary /absolute/report-v3.5-archive/apack-clock-report-v3.5/evidence/D/backlog-summary.json
```

`build_report.py` compiles `manuscript.md` with `references.bib`, `assets/numeric.csl`, and `assets/header.tex` to regenerate `report.tex`, `report.pdf`, and GitHub-readable `report.md` (mapping `assets/*.pdf` figures to `assets/*.png`). Visually inspect rendered PDF pages (especially §5.4 / Figure 2 and §9.1) after any manuscript edit.
