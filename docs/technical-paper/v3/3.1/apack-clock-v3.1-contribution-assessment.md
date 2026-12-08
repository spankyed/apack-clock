# Contribution and publication-readiness assessment — v3.1

## Assessment

The evidence supports a substantial technical report and a plausible empirical software-engineering or programming-systems workshop paper. It does **not** establish a new general scheduling algorithm, a first use of injectable time, or a proof that the entire implementation is correct. The strongest contribution is a practical conformance methodology: state the temporal contract and source correspondence, derive the shared fragment, then independently check the application decisions that should be preserved.

V3 strengthens v2 constructively. Matching traces are no longer limited to two small compatibility programs. Generated equal-authority histories, stateful boundary checks, a composed consumer with direct schedule replay and lifecycle exploration, and transfer to an independent implementation give the method a concrete evaluation. Independently stated application obligations and explicit resource observations connect this evaluation to observable program decisions.

## Contribution classification

| Category | What belongs here | Evidence and qualification |
|---|---|---|
| Established techniques | Injectable time and lifecycle capabilities; discrete-event simulation; stable priority queues and indexed heaps; sequence tickets; exact integer arithmetic; model-based/metamorphic testing; deterministic replay and finite schedule exploration | Explicitly attributed to prior systems and literature in the report. These are not claimed as apack inventions. |
| Distinctive synthesis | Eligibility, arbitration, progression, source authority and resource ownership as separately testable obligations; numerical profile descriptors; source-coupled conformance | Coherent model and reusable experiments spanning the three profiles, orderings and Sinon. Novelty of the general decomposition is not established. |
| Concrete technical results | Short counterexample proofs; conditions for exact relative completion and endpoint partition; admitted-order stability; first-crossing certificates; equal-authority model correspondence | Proofs state their premises. These mathematical facts are modest and often follow directly from established arithmetic/refinement principles. |
| Transferable experimental knowledge | Reproducible inverse/forward and rebasing failures; same-source/different-arithmetic witnesses; stateful predecessor checks; grouping/interruption distinctions; request/retry composition; descriptor-first external comparison | Results use pinned source and raw artifacts. Finite experiments establish their observations, not universal source refinement. |
| Potentially original material | This particular collection of minimized JavaScript clock counterexamples, operational profiles and independent conformance artifacts | Originality in presentation and case study is plausible. A focused review cannot establish historical priority over all simulation and timed-systems literature. |
| Unestablished claims | Universal production/virtual equivalence; superiority of exact arithmetic; best possible data structure or representation; arbitrary distributed-program correctness; user-level usability; broad fault-detection efficacy | Deliberately excluded. They require substantially different evidence. |

## What is stronger than v2

1. **A positive substitution relation.** Two exact controllers receiving equal authoritative samples agree across 64 generated histories, while deliberately richer sources and different arithmetic preserve the expected distinctions. This supports a clear conditional relation instead of a claim based on matching method names.
2. **Stateful numerical coverage.** The new boundary and mixed-candidate histories cover repeated pauses, coarse projections, competing crossings and continuation. The original 392 certificates are correctly split into 208 strict and 184 lower-bound cases.
3. **Application adequacy evidence.** One retry consumer executes under all three clocks and actual orderings exploration. Fifteen controlled executions, six optional wall executions, and 112 schedules across four finite models connect the abstraction to a meaningful consumer. Owner closure and suspension/resumption are explored without expanding the consumer's four-method capability. Terminal and quiescence checks make resource obligations observable; the scope excludes uncontrolled external effects.
4. **External transfer.** An independently designed Sinon clock participates in 128 bounded programs alongside the three clocks and orderings. The descriptor separates intentional differences from violations. No external-library defect is needed for this to be useful evidence.
5. **Direct replay and independent obligations.** A passing execution's choice vector is captured through `onRun` and supplied directly to `replay()`, preserving the selected steps, application trace, and outcome. The application monitor is stated independently of the consumer's control flow. Six malformed traces and a deliberately faulty late-reply consumer calibrate selected rejection conditions; they do not establish general fault-detection efficacy.
6. **Cost decomposition.** Timer-plan counts, promotion-backlog measurements and isolated representation measurements replace extrapolation from an older prototype. They support engineering decisions within a stated workload and engine, not universal performance rankings. Exact-clock costs more in the observed read and retention workloads but is faster in a selected fractional virtual-driving workload, where direct event selection avoids the Number boundary search. This is a concrete implementation tradeoff, not permission to substitute profiles outside a proved or tested correspondence. The report also derives a possible Number-driver identity-map fast path, without claiming it has been implemented or measured.

## What an archival paper still needs

### Highest priority: an independently specified executable contract

Extract the conformance descriptor and declarative laws into a small reusable package whose semantics can be reviewed without reading the production controllers. Distinguish executable reference models from trace-property monitors. The A1 comparison uses the same kernel twice and can expose adapter disagreement; it cannot independently certify the shared scheduler. B's mixed certificates establish no strictly earlier skipped crossing, not every equal-crossing admission ticket.

### Auditable verification accounting

Complete the configured mutation gate and classify actual surviving forms. The fresh suppression audit identifies a concrete methodological weakness: line-level family exclusions can hide behavior-changing transformations beside an intended equivalent. The existing tests detect all fourteen such forms in the scoped diagnostic, but the original exclusions would omit that evidence. A reusable artifact should retain raw statuses and a source-bound equivalence allowlist, independently review its scope, and avoid calling selected or incomplete runs a whole-library score.

### A mechanized central result

Choose one central claim and formalize the implementation/model correspondence rather than formalizing many superficial definitions. Candidates include the Number first-crossing search under its finite arithmetic domain, or exact-source embedding correspondence with lifecycle and admission transitions. The report's conditional model arguments are not a mechanized proof of the full TypeScript source, Promise runtime, or host API.

### Independent replication and multiple engines

Have another group reproduce the artifacts from the documented revisions without private agent context. Browser CI is useful implementation evidence; it is not a replication of the new research experiments. Run the conformance and representation studies on relevant JavaScript engines and repeat latency measurements on a controlled machine with declared load and hardware.

### A genuinely held-out fault study

The historical failures, intentionally defective consumer, isolated `armed.left` ablation and independent model faults are known-positive or contemporaneously designed checks. Do not describe their detection as a general effectiveness estimate. A stronger study would freeze laws and generators, register fault categories independently, separate development and evaluation faults, and report misses as well as detections.

### Adequacy and usability evaluation

The retry example establishes one useful application of the contract. It does not show that developers reliably choose the correct profile, distinguish `until(now()+d)` from `after(d)`, understand high-water wall observations, or use lifecycle authority correctly. A developer study or a broader corpus of existing consumers would support those claims.

## Publication form and central message

The current work is best presented as an engineering research case study with reusable conformance artifacts. Its title and central topic should remain faithful virtual time. The emphasis has become more constructive: a virtual environment is faithful under an explicit relation that preserves relevant decisions, rather than because it is deterministic, exact, or built from the same scheduler.

The BigInt representation is an implementation choice to evaluate and possibly optimize within the exact contract. A fourth public clock, callback-dependent snapping, undocumented epsilon rules, or a new queue architecture is not justified merely by the desire for a more impressive report. Representation changes would require preservation evidence of their own.
