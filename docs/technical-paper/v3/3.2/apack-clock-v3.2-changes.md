# Editorial changes in v3.2

This revision polishes the report's language and structure. It introduces no experiment, measurement, library change or stronger correctness claim.

## Voice and argument

The abstract again begins with the temporal contract and source information a virtual clock promises to preserve. Its explanation names the mechanisms that affect a program: deadline construction, observation, advancement and resource ownership. Formal correspondence remains where the paired executions and assumptions are defined.

The introduction, related work, technical explanations, evaluation, implications and conclusion have been edited for directness and rhythm. Revision history and progress-report language have been removed from the main argument. Related work states the actual precedents and differences without rebutting hypothetical novelty claims. Necessary qualifications remain beside the claims they limit.

The research-direction section again opens with “An archival paper would be strengthened most…” and sets out the evidence still needed. The conclusion returns to concrete clock behavior and independent verification. The companion contribution assessment now stands on its own rather than comparing report versions.

## Technical preservation

The displayed equations, formal statements, proof text, code examples and numerical table data have been preserved. Minor table labels now identify reviewed implementations instead of calling them current. The 34 bibliography entries remain cited. Source history and complete revision identities remain in the reproducibility appendix and evidence manifests.

All 257 protected experiment, script and raw-evidence files checked against v3.1 are unchanged. Figure 2's rendering helper has one presentation adjustment: its arrow and label move upward to avoid an overlap; the depicted values are unchanged. C retains 112 explored schedules, 15 primary controlled executions and six wall-extension executions. Its focused regression controls and calibration cases remain separately counted. E retains 128 programs across five environments. No study has been relabeled as a new execution.

The report continues to distinguish model results from implementation evidence, bounded exploration from arbitrary executions, and source capability from arithmetic precision. The exact-profile discussion explicitly requires a source that can distinguish any instants scheduled below the spacing of public readings.

The mechanical integrity record is `evidence/editorial-integrity.json`. The final PDF's page-by-page visual review is recorded separately in `evidence/document-review.json`.
