# Changes from v3 to v3.1

## Scientific focus

The report now presents the final valid Experiment C and the application properties it measures. The incidental listener-registration repair and checker-development chronology have been removed from the abstract, application discussion, contribution claims, implementation-issues document and normal reproduction procedure. The final consumer retains correct behavior; the final monitor retains its independent state-transition checks and deliberate negative controls.

A technical report need not recount every corrected research harness mistake. Valid counterexamples, material negative results and limitations that constrain the claims remain. The mutation-accounting finding and incomplete-gate qualification are therefore retained, while operational retry chronology is moved out of the main argument.

## Replacement application study

The old 30-schedule corpus is replaced by 112 schedules from four bounded models: reply/timeout, caller abort, owner closure and owner suspension/resumption. Counts describe distinct modeled schedules, not repeated checks, replays, or executions under every clock profile. Five controlled cases execute under three profiles, and three wall cases execute under two profiles.

Passing-run replay uses choices captured through `onRun`. The original selected execution and replay are compared, as are repeated replays. Resource observations occur at request settlement before further modeled work can drain, and again at rest. No subsequent positive time progression is allowed for the experiment's consumer-owned clock. O6 covers lifecycle interleavings; P5 separately covers positive elapsed-time suspension accounting.

## Dependency and evidence consistency

C and E both use apack-orderings feature commit `625ed74e77a7a8bb56bd87fdca8a1590a1be3f64`. E was rerun independently of C's consumer module: all 128 programs across five environments preserve the compared traces. Its declared common fragment is unchanged, and it now directly observes orderings' logical pending-timer count at the final checkpoint.

The apack-clock pin remains `eaf482aba9478f06b5d1dfe776031f4682aa3807`. A/B/D/F and implementation-gate measurements retain their original executions; they are not relabeled as fresh v3.1 measurements. The previous v3 release remains a separate superseded artifact. This package supplies a single canonical C reproduction path without requiring obsolete preparation or repair stages.

## Central contribution

The thesis remains contract-relative preservation of application decisions. The replacement study gives that thesis a clearer application result: a consumer can retain the same dependency boundary while the host supplies controlled execution, bounded lifecycle exploration and replay. The count of 112 is evidence about a declared model, not a universal correctness claim or a new scheduling algorithm.
