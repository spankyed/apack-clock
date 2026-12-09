# What a Virtual Clock Must Preserve

**Contracts and Conformance for JavaScript Time Services**  
Angel J Santiago  
Research draft v3.5 · 9 December 2026 · Not peer reviewed

## Read the report

- **[`report.pdf`](report.pdf)** — Typeset 32-page publication PDF (SHA-256 `94deec412823966332e9024c18eb0419f896f23ff312ad6885207ddae3d610e1`).
- **[`report.md`](report.md)** — Generated GitHub-readable Markdown view.
- **[`manuscript.md`](manuscript.md)** — Single editable source manuscript (`report.md`, [`report.tex`](report.tex), and `report.pdf` are generated from this file together with [`references.bib`](references.bib) and [`assets/`](assets/)).

## Build, evidence, and experiments

- **[`EVIDENCE.md`](EVIDENCE.md)** — Claim-to-evidence ledger mapping Studies A1/A2, B, C, D1/D2, E, F, R, S, maintained conformance, and source-matched mutation checks to their exact source revisions and recorded artifacts.
- **[`REPRODUCING.md`](REPRODUCING.md)** — Step-by-step instructions to reproduce current functional studies, the paired resumption study R, retained historical A–F studies, independent audits, and the report build.
- **[`experiments/README.md`](experiments/README.md)** — Index of all executable study runners, independent oracles, and canonical [Experiment C](experiments/experiment-c/README.md).
- **[`build_report.py`](build_report.py)** — Single-source report builder (uses committed figures in [`assets/`](assets/) by default; requires Pandoc and Tectonic or XeLaTeX).

## Immutable reproducibility archive

The complete 424-file v3.5 research package — including all 298 raw evidence files, 39 independent audit/research records, 25 retained v2 baseline files, historical diagnostic scripts, upstream source notices, and full `SHA256SUMS` — is archived unchanged on GitHub Releases:

- **Release:** [`report-v3.5`](https://github.com/spankyed/apack-clock/releases/tag/report-v3.5)
- **Archive:** [`apack-clock-report-v3.5-reproducibility.zip`](https://github.com/spankyed/apack-clock/releases/download/report-v3.5/apack-clock-report-v3.5-reproducibility.zip) (`4,635,774` bytes)
- **Archive SHA-256:** `e257898ae12aa258bd77ed46b94e0594797cac33fb138f70837dae93b6bf5195`
- **Checksums:** [`SHA256SUMS`](https://github.com/spankyed/apack-clock/releases/download/report-v3.5/SHA256SUMS)

## Primary source revisions

| Role | Revision |
|---|---|
| Reviewed `apack-clock` revision (v3.5) | `82bd825ee63f9f72c7a0f692b3aab0563c77f481` |
| Earlier resumption policy (Study R baseline) | `22c5e832e5eaf78f6ec083b1281fee13254db662` |
| Retained A–F baseline (`apack-clock`) | `eaf482aba9478f06b5d1dfe776031f4682aa3807` |
| Canonical C / E `apack-orderings` pin | `625ed74e77a7a8bb56bd87fdca8a1590a1be3f64` |
| Separately supplied repository C `apack-orderings` pin | `d7f987bf98c8fa626bfd4025f72585178e6c72d3` |
