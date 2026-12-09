# Won't Do: Defer Wall Observation on Resumption

**Status:** Rejected as the default for `deadline-clock` and `exact-clock`.
**Adopted alternative:** Observe unresolved wall deadlines on an actual resumption.
**Decision implemented in:** [PR #30](https://github.com/spankyed/apack-clock/pull/30), merged at [82bd825](https://github.com/spankyed/apack-clock/commit/82bd825ee63f9f72c7a0f692b3aab0563c77f481).

## The alternative considered

Option B was to preserve the previous `resume()` behavior and revise the documentation to match it. Resumption would restore active-time accounting immediately, then request timer reconciliation. That reconciliation would observe wall time when it proceeded normally, but could defer the observation when a turn was already queued or a callback was running.

This was a coherent alternative contract. It preserved established behavior and could avoid wall reads and deadline-promotion work inside `resume()`. Its limitation was that resumption itself did not guarantee a wall-observation checkpoint.

## Why we rejected it

A lifecycle owner should be able to resume a clock and know that unresolved wall deadlines have been checked against a wall observation made during that transition. Under Option B, whether this happened could depend on delivery state: the presence of a queued turn or a running callback.

Consider a pending `until(100)` deadline, an observed wall value of `0`, and a suspended controller with a turn already queued. Keep raw monotonic time fixed and allow no intervening wall observations:

| Event | Deferred observation: Option B | Observation on resumption: adopted policy |
|---|---|---|
| Raw wall time becomes `200`; the owner calls `resume()` | Active accounting resumes; the queued turn causes the wall observation to be deferred. | Resumption observes `200` and admits the deadline before returning. |
| Raw wall time returns to `0` before servicing | The crossing has not been observed. | The deadline remains admitted under the retained-wall policy. |
| Subsequent servicing observes the corrected wall value | The deadline remains unresolved in this history. | The deadline remains eligible; dispatch follows the normal ordering on a later turn. |

Both policies defer callback execution. The difference is whether the service records the reaching observation before it disappears. Under the former policy, even a queued turn left behind by cancelled work could affect that outcome. The adopted checkpoint removes this dependency from resumption. The [regression tests](https://github.com/spankyed/apack-clock/blob/82bd825ee63f9f72c7a0f692b3aab0563c77f481/tests/deadline-clock/clock.spec.ts) cover both live and cancelled queued turns.

We prefer a resumption contract that owners can rely on without knowing the scheduler's delivery state. This also gives conformance tests a direct obligation: check the observation and admission at resumption separately from subsequent dispatch.

## The contract we retain

For both deadline-capable profiles:

- When an open controller actually resumes from suspension with unresolved wall deadlines, it observes wall time and admits reached deadlines before returning, including when a turn is queued or a callback is running.
- Callback dispatch remains deferred and follows the existing ordering and lifecycle rules.
- Without unresolved wall deadlines, the resumption checkpoint itself performs no wall read. Calling `resume()` on an already-running controller remains a no-op.
- The checkpoint's sample is reused during ordinary reconciliation. Supported reentrant changes can require further observations; this is not a promise that the whole call always performs exactly one wall read.

The [temporal contract](../temporal-contract.md) defines the full source, retained-wall, and lifecycle rules. [Registration and lifecycle tests](https://github.com/spankyed/apack-clock/blob/82bd825ee63f9f72c7a0f692b3aab0563c77f481/tests/support/registration-lifecycle.ts) cover the resumption checkpoint during a running callback and the read/no-read cases.

## Costs and limits

The stronger checkpoint can do synchronous work. Active-time accounting is constant-time, but promoting `k` reached deadlines can require `O(k log n)` heap work for `n` pending entries. This cost belongs in the operation's complexity contract.

Observation on resumption cannot recover a wall crossing that occurs and reverses entirely between observations. It guarantees a sample at this lifecycle boundary; it does not reconstruct an unobserved history or promise immediate callback delivery.

Option B remains a defensible policy for a service whose contract permits deferred observation. We rejected it for these profiles because predictable observation at resumption better serves their lifecycle contract.

## When to reconsider

Reconsider only if a concrete application requires different observation semantics or measured resumption latency makes the synchronous work unsuitable. Any proposal must state how it changes observation, retained eligibility, ordering, and delivery, and compare the resulting behavior under the same prescribed source histories.

A change that skips the checkpoint is a semantic change, not merely a timer optimization. Optimizations that preserve the checkpoint remain compatible with this decision.
