# What a Virtual Clock Must Preserve

## Contracts and Conformance for JavaScript Time Services

Angel J Santiago

Research draft v3.0. 7 December 2026. Not peer reviewed.

## Abstract

A virtual clock is faithful relative to a temporal contract and an explicit correspondence with the environment it represents. Deterministic callbacks, exact arithmetic, and reuse of production code do not independently establish that correspondence. This report develops a contract-oriented account of JavaScript time services through three apack-clock profiles: Number duration scheduling, retained wall deadlines, and experimental exact-duration scheduling. It separates eligibility, arbitration, and progression, while treating source authority and resource ownership as additional preservation obligations. Short proofs establish information limits, numerical counterexamples, first-crossing conditions, and a conditional equal-authority correspondence. Experiments then connect those laws to executable behavior: 64 paired source histories, stateful numerical certificates, a composed retry client with finite schedule exploration and actual replay, and 128 programs compared across five environments including isolated Sinon. Auditing the application and its checker exposes and repairs research-artifact defects rather than assuming that passing traces validate their specification. Fresh-process measurements distinguish timer-plan quality, synchronous promotion latency, and representation costs; exact arithmetic can increase observation cost while simplifying virtual event selection. The selected historical clock defects are repaired at the pinned implementation, and 390 Node tests pass. Limits include unproved source refinement, incomplete full mutation execution, and unavailable local browser runs. The contribution is a reusable specification and conformance case study, grounded in established simulation and injectable-time practice, rather than a new general scheduling algorithm or a universal equivalence claim.

# 1. Introduction: correctness is relative to a time contract

A timeout is often treated as a number passed to a timer. In a composed
program, it is also a claim about a temporal domain, a numerical
operation, and an execution boundary. Does a ten-second wait count
explicit suspension? Does a calendar deadline remain attached to the
time of day after a wall-clock correction? If two deadlines become
observable together, which receives priority? What does advancing a test
clock by `0.1` mean when its current observation is already rounded?

These questions cannot be settled by choosing a priority queue. They
require a contract connecting three decisions:

1.  **Eligibility:** whether the information available to the service
    permits an entry to run.
2.  **Arbitration:** which eligible entry has priority.
3.  **Progression:** which source state and observation the virtual
    environment presents next.

Resource ownership supplies a further obligation across all three:
cancellation, suspension, closure, and reentrant source calls must
preserve admitted work and its delivery facilities. We use *virtual
clock* in the testing-library sense of a controllable time service. This
does not identify it with every formal meaning of virtual time in
simulation research; the distinctions among simulated, logical, and
virtual event times have an established literature
\[[1](#ref-goldsteintaxonomy2017)\].

apack-clock makes these obligations visible in a small
ordinary-JavaScript interface. A frozen consumer clock supplies readings
and scheduling; a separate controller owns suspension, resumption, and
closure. The current repository has three public profiles, each with a
companion `TestClock` that drives its production controller. This report
examines their contracts rather than ranking them by the amount of
arithmetic machinery they contain \[[2](#ref-apackclock),
[3](#ref-apackcontract)\].

## A motivating difference that is not a defect

Consider this program, with `clock` supplied by a test driver:

``` typescript
let cancelNested = () => {}
clock.after(0.1 + 0.2, () => {
  trace.push('compound')
  cancelNested()
})
clock.after(0.1, () => {
  cancelNested = clock.after(0.2, () => trace.push('nested'))
})
await testClock.drain()
```

The two Number profiles produce `['compound']`. The exact profile
produces `['nested', 'compound']`. Both outcomes were reproduced at the
source cutoff. Ordinary Number construction rounds the two duration
deadlines onto the same value, so the earlier ticket wins. Exact
construction preserves a strictly earlier deadline for the nested sum of
the two supplied binary64 inputs. Exact arithmetic therefore changes
observable cancellation behavior; it is not merely a more precise
display of the same execution.

The resulting research question is how a service states its arithmetic
and source obligations, and how another environment demonstrates
preservation of the decisions on which a consumer depends. Interface
compatibility alone does not establish that correspondence.

## Conformance, adequacy, and usability

Three questions must be answered separately. **Conformance** asks
whether an implementation satisfies its specified traces. **Adequacy**
asks whether those traces preserve the obligations an application
actually needs. **Usability** asks whether the interface makes the
intended obligation easy to express and misuse apparent. Documenting an
inconvenient outcome can explain a coherent policy; it cannot establish
that the policy is adequate for every application.

A duration-based retry client should express a timeout as `sleep(d)` or
`after(d)`. An expiry tied to the time of day should retain its absolute
target. The application’s lifecycle owner should decide when its shared
temporal domain pauses or closes. These choices let ordinary consumers
use time without knowing the scheduler’s numeric representation.
Selecting an experimental exact profile remains a deliberate semantic
decision, because callers can still construct rounded inputs before they
enter it.

The constructive thesis is therefore: **faithful virtual time requires a
useful temporal contract, an explicit correspondence between
environments, and independent evidence that the correspondence preserves
application decisions.** Reuse of a controller removes one source of
duplicated logic, but the source adapter, driver, and external
completions still need their own evidence. The expanded experiments
combine source-coupled histories, stateful boundary certificates, a
composed request client, and transfer to an independently designed
clock.

## Scope and evidence

The source cutoff remains commit `eaf482a`, the merge of PR \#20. A
fresh remote lookup for this revision found it still at the
default-branch head, so there is no implementation diff from the v2
baseline. Its tree is identical to PR head `438949b`. Appendix A
supplies the full identifiers. An isolated checkout was inspected and
executed without tracked modifications. The first report’s latest
revision, `f2c741c`, is now a historical comparison, not the current
implementation \[[4](#ref-apackpr20)\].

We distinguish **definitions**, **derived propositions**, **source
inspection**, **fresh execution**, and **attributed CI evidence**. The
proofs below concern explicit models and assumptions. The executable
checks establish concrete observations, not unrestricted source
correctness. Appendix A and the delivered manifests identify revisions,
scripts, inputs, commands, and limits.

The report’s contributions are a small family of temporal contracts;
precise numerical and information-limit examples; a decomposition of
conformance obligations; and an independently reproducible case study.
Claims of priority over all prior work, universal production/virtual
equivalence, or a universally preferable clock are not supported.

# 2. Related work and intellectual context

Injectable time services are established practice. .NET `TimeProvider`
combines date/time readings, timestamp measurement, and timer creation,
with `FakeTimeProvider` for controlled tests. Its optional automatic
time advancement also illustrates that observation independence is a
selected policy, not a universal requirement \[[5](#ref-dotnettime),
[6](#ref-dotnettesting)\]. Twisted’s `IReactorTime` joins time readings
and delayed calls; `task.Clock` supplies deterministic advancement
\[[7](#ref-twistedtime), [8](#ref-twistedclock)\]. Effect integrates
clock and test-clock services with its effect runtime; the inspected v4
API includes BigInt nanosecond readings \[[9](#ref-effectclock),
[10](#ref-effecttest)\]. These systems precede the architectural
decision to inject both observation and execution.

RxJS schedules observable computations through schedulers and supplies a
`TestScheduler`; its guide explicitly explains the limits of
virtualizing Promise-based activity \[[11](#ref-rxjsmarble)\]. Sinon
fake-timers supports both isolated clock creation and optional global
installation, with asynchronous stepping operations that allow Promise
activity between timers \[[12](#ref-sinon)\]. A comparison that
described these systems as merely replacing timestamps, or Sinon as
necessarily patching globals, would misstate the prior art.
apack-clock’s contribution is its particular ordinary-callback contract,
not the existence of controlled time.

The closest numerical precedent is Goldstein, Khan, Dalle, and Wainer’s
*Multiscale Representation of Simulated Time*. Their sections
4.2.1–4.2.3 distinguish exact simulator coordinates, model-level
perceived time, accumulation, and advancement. An advance can choose the
smallest coordinate movement that produces the prescribed perceived
increment, even if that movement is shorter than the supplied duration.
This directly precedes the separation of coordinates, observations, and
advancement. apack-clock’s Number driver instead requires at least the
exact supplied increment and extends to the rounded active-time target;
its exact profile directly preserves embedded binary64 increments. These
are different contracts, not a rediscovery of uniquely new numerical
principles \[[13](#ref-goldstein2018)\].

OMNeT++ provides another close precedent: authoritative `SimTime` values
use decimal fixed-point storage with a shared scale, while conversion to
`double` can lose precision. Its configured decimal quantum and bounded
integer representation differ from the universal binary lattice examined
here, but the separation between internal scheduling authority and
approximate observation is already explicit
\[[14](#ref-omnetppsimtime)\]. Lee and Tripakis describe timed actors,
suspension, expiration-preserving transitions, and superdense time in
Ptolemy. A pair of a model-time coordinate and a microstep distinguishes
reactions at one time; apack-clock’s scheduling ticket is an admission
tie-breaker and should not automatically be identified with that
microstep \[[15](#ref-lee2010)\].

Stable event ordering is also established. SimPy explains deterministic
processing of equal-time events through increasing identifiers and a
timestamp/identifier queue \[[16](#ref-simpy)\]. Java’s scheduled
executor specification distinguishes eligibility from actual
commencement, promises FIFO enabling for equal execution times, and
discusses retention of cancelled tasks \[[17](#ref-javapool)\]. libuv
documents timers against an event loop’s sampled notion of current time
\[[18](#ref-libuvtimers)\]. These references support the separation of
eligibility, delivery, ordering, and resource cost.

Operating systems already expose distinct clock domains. Linux
distinguishes clocks whose accounting does or does not include system
suspension; systemd distinguishes monotonic and calendar timers
\[[19](#ref-linuxclocks), [20](#ref-systemd)\]. An application-level
pause policy is additional semantics: it does not follow simply from a
source being monotonic. FoundationDB’s deterministic simulation reuses
production execution machinery while controlling machines, networking,
time, and failure injection. That broader environmental control is
precisely why a local injected clock should not claim comparable
whole-system reproducibility \[[21](#ref-foundationdb)\].

The verification methods likewise have precedents: model-based testing
derives tests from models, metamorphic testing relates executions when
an ordinary oracle is inadequate, and refinement distinguishes an
implementation’s behavior from its abstract specification
\[[22](#ref-utting2012)–[24](#ref-lamport1996)\]. The case study’s value
lies in applying these ideas to interacting numerical, scheduling, and
lifecycle boundaries and distributing checkable artifacts.

# 3. Time domains and a small operational model

## Sources, observations, and owners

Let a source observation provide a raw monotonic value $r$ and a raw
wall value $w$. Their observations need not occur simultaneously at the
physical level; the service sees an ordered sequence of source calls.
The supported ordinary monotonic source returns finite, nondecreasing
binary64 milliseconds, with finite differences between observed values.
Negative origins are permitted. The wall source may jump or become
non-finite. Timer delivery is deferred and may be early, late, or stale;
turn requests are deferred and FIFO. The supported contract permits
specified controller reentry from timer, cancellation, and turn
registration, but excludes arbitrary controller mutation inside source
readers \[[3](#ref-apackcontract)\].

The consumer receives `now`, `monotonic`, `after`, and `sleep`, plus
`until` in the deadline profiles. The owner controls `suspend`,
`resume`, and `close`. This separation makes lifecycle authority
explicit. It does not prevent consumers from accessing ambient global
timers unless the surrounding program also confines those capabilities.

ECMAScript specifies Promise reaction jobs, while host task and
microtask processing belongs to the surrounding execution environment.
HTML and Node timer APIs also do not promise exact physical delivery
times \[[25](#ref-ecma2026promises)–[27](#ref-nodeTimers)\]. The test
driver’s barrier allows already-queued native reactions to settle
between its callbacks. It cannot force an unresolved external Promise to
complete or establish quiescence of an infinite microtask chain.

An observed-wall state $S$ retains the greatest finite wall value seen.
Before any finite reading exists, a wall observation fails; afterward,
backward or non-finite readings do not reduce $S$. This high-water
policy stabilizes observed deadline eligibility. If a forward clock
error advances $S$ by a day, correcting the raw wall source can leave
`now()` on a day-long plateau. Applications needing corrected civil time
rather than retained observations must account for this policy. A wall
deadline here is an absolute millisecond target, not a timezone-aware
recurring calendar rule.

## Profile-parametric state

Use a state

$$\Sigma=(\pi,B,R,s,S,C,U,Q,j,L,H).$$

Here $\pi$ selects the numerical profile; $B,R$ are active-time anchors;
$s$ records suspension or absence of suspension; $S$ is observed wall
time; $C$ is the previous observation boundary; $U$ is the set of
unresolved wall deadlines; $Q$ contains admitted entries; $j$ generates
tickets; $L$ holds lifecycle and sleep-settlement state; and $H$
represents timer/turn ownership. A virtual driver adds an exact
progression coordinate $T$, a wall anchor, an operation endpoint, and a
stepping guard. These are conceptual components, not a requirement to
reproduce the source’s object layout.

Each entry has an identifier, callback, status, and priority. An
admitted entry’s key is $(q,j)$, where $q$ is an effective due value in
the profile’s active-time domain. Unresolved deadlines retain a wall
target and registration ticket. An abstract implementation may use a
sorted set, a tree, or heaps; the contract does not require a particular
container.

The principal transitions are:

- **Register duration:** validate, construct a due value with the
  selected arithmetic, and admit the entry.
- **Observe wall:** update $S$, promote reached targets, assign
  priority, and update $C$.
- **Service turn:** while open and active, select the least eligible
  admitted key, remove it before invoking its callback, and reconcile
  afterward.
- **Cancel:** retire an existing entry idempotently; reconcile if
  ownership or the next wake changes.
- **Suspend/resume:** freeze or restart active accounting, with wall
  observations handled separately.
- **Close:** retire pending work, settle pending sleeps, and release
  owned delivery resources.
- **Advance:** validate and freeze the profile-specific endpoint, then
  service the relevant crossings in order up to that endpoint.

Callbacks are external transitions that can enqueue more work, cancel,
throw, or change lifecycle state. Treating them as uninterpreted effects
prevents a clock model from silently assuming away reentrancy.

**Definition (contract-relative conformance).** For a profile $\pi$ and
admitted environment $E$, an implementation conforms when its observable
traces belong to the traces permitted by the profile specification under
$E$, using the stated observation mapping. A deterministic virtual
driver selects particular environments and traces. It need not reproduce
every late host delivery, and its trace equality with a real execution
requires additional coupling assumptions.

This is a useful refinement target, not a claim that this report proves
source-level refinement for all executions.

# 4. What sampled observations cannot reveal

Suppose the service observes only $(r,w)=(0,0)$ and $(100,200)$. Let
wall history A be $w(t)=t$ before $t=25$ and $w(t)=t+100$ afterward. Let
history B have the same jump at $t=75$. Both histories are nondecreasing
and produce the same sampled endpoints. A wall target of 125 is crossed
at 25 in A and 75 in B; an active-duration threshold of 50 lies between
these times.

![Two constructed histories produce identical observed endpoints but reverse the historical order of a wall crossing and a duration threshold. Interior paths are not observed by the scheduler.](figures/indistinguishable-histories.png)

*Two constructed histories produce identical observed endpoints but reverse the historical order of a wall crossing and a duration threshold. Interior paths are not observed by the scheduler.*

**Proposition 1 (historical-order ambiguity).** No algorithm whose
entire information about these histories is the two endpoint
observations can always recover the historical order of the two
crossings.

*Proof.* Its inputs are identical in A and B. A deterministic answer is
therefore identical in both, although the correct historical orders
differ. A randomized answer cannot guarantee correctness in both because
its input-conditioned output distribution is identical. Extra
observations or restrictions on admissible wall histories can change the
premise; the two endpoint samples alone cannot. $\square$

Eligibility and arbitration remain well-defined despite this limit. At
the second sample, the wall target is observably reached, and a
deterministic policy can assign it a priority relative to
active-duration work. That assignment is not evidence that the service
recovered the unobserved jump time. Nor does historical eligibility
imply that a callback was dispatched at its crossing: no callback may
have been serviced between the samples.

# 5. Numerical profiles: three coherent choices

## Representation and arithmetic

Let $u=2^{-1074}$ milliseconds. Every finite binary64 input $x$ has an
exact integer embedding $E(x)=x/u$, identifying the two zero signs for
arithmetic. Let $\operatorname{RN}$ round a real value to binary64,
nearest with ties to even, and let $\operatorname{RD}$ round downward
with an explicitly stated overflow policy. For exact coordinates define
$P_N(T)=\operatorname{RN}(uT)$ and $P_D(T)=\operatorname{RD}(uT)$. Exact
embedding preserves the supplied binary64 input; it does not recover an
intended decimal rational
\[[28](#ref-ecma2026numbers)–[30](#ref-goldberg1991)\].

The Number active-time function is

$$M(r)=\min\{\operatorname{RN}(B+\operatorname{RN}(r-R)),r\}.$$

Every operation rounds separately; algebraic reassociation is not valid.
While suspended, the effective raw reading remains the recorded
suspension sample. For the exact profile, with anchors in exact units,

$$A(T)=B+T-R.$$

Its public `monotonic()` is $P_N(A)$, while duration construction and
eligibility use $A$ itself. `elapsed()` observes total virtual time,
including suspended spans; it is not the active-time reading after a
pause.

| Property                       | Default Number             | Deadline Number            | Exact profile              |
|:-------------------------------|:---------------------------|:---------------------------|:---------------------------|
| Consumer scheduling            | Durations                  | Durations and wall targets | Durations and wall targets |
| Duration due value             | $M(r)\oplus\max(0,d)$      | Same Number expression     | $A+E(\max(0,d))$           |
| Duration eligibility authority | Number $M(r)$              | Number $M(r)$              | Exact $A$                  |
| Public active reading          | $M(r)$                     | $M(r)$                     | $P_N(A)$                   |
| Running virtual advance        | Active-target extension    | Active-target extension    | Exact increment            |
| Virtual raw source             | Downward Number projection | Downward Number projection | Exact source adapter       |
| Scheduler heaps                | One indexed heap           | Two indexed heaps          | Two indexed heaps          |

Here $\oplus$ denotes ordinary rounded Number addition. Public duration
and deadline arguments remain Numbers in all profiles. The exact profile
therefore changes arithmetic after input conversion, not the caller’s
evaluation of an expression such as `0.1 + 0.2`
\[[3](#ref-apackcontract)\].

## An incompatible combination of promises

Consider a proposed driver with an exact persistent coordinate $T$,
exact advancement $T'=T+E(d)$, and public observation $P_D(T)$ or
$P_N(T)$. Suppose production duration deadlines are still constructed by
rounded addition of that public observation and $d$.

**Proposition 2 (two rounded-observation counterexamples).** Neither of
these two proposed projection choices supports a universal promise that
every accepted, uninterrupted `after(d); advance(d)` pair is eligible by
the endpoint.

*Proof by witnesses.* For downward observation, begin at $T=E(1)$ and
let $d=0.1$. The stored Number due value is `1.1`; the downward
projection of the exact new coordinate is `1.0999999999999999`.
Eligibility fails.

For nearest-even observation, first reach $T=E(0.1)+E(0.2)$. Its public
observation is `0.30000000000000004`. Register $d=0.3$. The rounded due
value is `0.6000000000000001`, whereas $P_N(T+E(0.3))$ is `0.6`.
Eligibility again fails. Both are accepted finite values; independent
rational calculations reproduce them. A single counterexample refutes
each universal promise. $\square$

This is a bounded impossibility statement about these deadline and
projection rules. It is not a theorem against all conceivable clocks.
Both current designs avoid the incompatible combination by changing one
premise.

## Number advancement: preserve the rounded duration target

Let $T$ be the current exact driver coordinate, $r=P_D(T)$, and
$q=M(r)\oplus d$. Define $X(q)$ as the least admitted exact coordinate
at or after $T$ whose projected raw reading makes $M$ reach $q$. While
running, the Number drivers freeze

$$T'=\max\{T+E(d),X(q)\}.$$

While suspended, they use $T'=T+E(d)$. Endpoint selection happens before
dispatch and does not inspect arbitrary pending callbacks to extend the
step \[[2](#ref-apackclock)\].

**Proposition 3 (fresh Number-wait completion).** For finite $d\ge0$, if
$X(q)$ exists in the admitted domain, advancement succeeds, the clock
remains active, and finite servicing is not interrupted by cancellation,
closure, callback failure, or unbounded generated work, a freshly
registered duration $d$ is dispatched by this endpoint.

*Proof.* The entry uses the same $q$ as the endpoint rule. Monotonicity
of the fixed active-time map and $T'\ge X(q)$ establish eligibility.
First-crossing servicing encounters the due entry no later than the
endpoint; the servicing assumptions permit dispatch. $\square$

This policy supports ordinary relative-duration tests while preserving
Number construction. It can advance farther than the exact supplied
duration and is not generally partition invariant. At raw origin
$2^{53}$, a requested `1.1` can require a raw reading $2^{53}+2$. That
is a documented active-target decision; it would violate a different
promise of exact increments.

## Exact advancement: preserve the supplied increment

The exact profile uses $q=A+E(d)$ and freezes $T'=T+E(d)$.

**Proposition 4 (exact relative completion and endpoint partition).**
For finite $d\ge0$, under successful admission and advancement, fixed
active anchors, and the same servicing qualifications, a fresh duration
is due at the exact endpoint. Repartitioning increments preserves the
latent endpoint whenever their embedded integer sums agree.

*Proof.* During an uninterrupted running step, $A(T')=A(T)+E(d)=q$. For
a sequence of increments, exact integer addition gives
$T_{\mathrm{final}}=T_0+\sum_i E(d_i)$; equal sums yield equal
endpoints. $\square$

The equality premise is essential. For the common decimal-looking
inputs,

$$u\bigl(E(0.1+0.2)-E(0.1)-E(0.2)\bigr)=2^{-55}\text{ ms}.$$

A pre-rounded expression is a different input. In a reproduced
exact-profile case, an `after(0.1 + 0.2)` remains pending after separate
advances of `0.1` and `0.2`, but completes after one advance of the
evaluated expression. Both executions can report the same public elapsed
Number.

![Two exact endpoints differ by one half-ULP at this magnitude while sharing a nearest-even observation. The wait is registered with the pre-rounded expression 0.1 + 0.2.](figures/equal-observations.png)

*Two exact endpoints differ by one half-ULP at this magnitude while sharing a nearest-even observation. The wait is registered with the pre-rounded expression 0.1 + 0.2.*

This does not contradict Proposition 4: the sums supplied to the driver
differ. Equal latent endpoints also do not imply identical traces if
partitions introduce different observations, lifecycle actions, or
callback effects.

## Relative wall expressions retain the caller’s rounding

Exact duration construction does not make `until(now() + d)`
interchangeable with `after(d)`. In both deadline-capable drivers the
following program leaves the wall entry pending:

``` typescript
const t = new TestClock({ wall: 1 })
const trace: string[] = []
t.clock.until(t.clock.now() + 0.1, () => trace.push('wall'))
t.clock.after(0.1, () => trace.push('duration'))
await t.advance(0.1)
// trace: ['duration']; now(): 1.0999999999999999; waiting(): 1
```

The absolute argument is the already-rounded Number `1.1`. Its exact
embedding exceeds $E(1)+E(0.1)$ by an amount corresponding to $3/2^{55}$
milliseconds. Downward wall projection therefore has not reached that
target. Exact arithmetic cannot reconstruct the discarded pre-rounding
expression; the scheduler only receives its result. The relative wait
supplies the duration itself and completes under each profile’s own
advancement contract. The v3 negative controls reproduce these outcomes
and independently check the rational difference.

Snapping the virtual wall to a pending target would make this expression
convenient by allowing scheduled work to alter the source trajectory.
That would sacrifice a different compositional law: inserting an
otherwise empty deadline could change the readings seen by unrelated
components. The current policy keeps the trajectory independent. For an
active-duration obligation, the usable operation is the relative wait;
for an absolute wall obligation, the retained absolute target is
authoritative.

## Equal input information can still produce different arithmetic

A richer adapter is not the only reason exact arithmetic can matter.
Give ordinary Number-only sources to two production controllers.
Register `after(0.16000000000000003)` at raw 0; suspend at 0.01; resume
at 0.05; deliver a wake at 0.2. The Number active expression evaluates
`0.01 + (0.2 - 0.05)` to `0.16000000000000003`, so the wait runs. Exact
accounting over the same supplied samples observes `0.16` and leaves it
pending.

The exact active value is $92233720368547763/2^{59}$ milliseconds; the
registered duration is larger by $13/2^{59}$ milliseconds. Both use
precisely the same information from the source. They differ in
**arithmetic preservation**, not source resolution. Neither observation
alone is a defect: each must be assessed against its own construction
and eligibility rules. Source capability and arithmetic preservation are
independent dimensions of a temporal contract.

## Finite domains and overflow

The exact scheduler caps admitted duration deadlines and virtual
monotonic endpoints at the exact embedding of `Number.MAX_VALUE`. Its
downward wall projection saturates positive overflow to that finite
maximum. The Number drivers use an explicitly different projection
extension: exact downward rounding through the finite range, saturation
between the maximum and $2^{1024}$, then positive infinity at and above
$2^{1024}$; their advance rejects a non-finite projected monotonic
endpoint. Once a finite wall high-water value exists, the controller
ignores subsequent non-finite wall readings \[[3](#ref-apackcontract)\].

Consequently, finite monotonic progression does not by itself imply a
newly observable finite wall reading under every wall anchor. These
rules must appear in the contract; an unqualified phrase such as
“downward rounding” is insufficient outside the finite range. The
report’s first-crossing proofs below apply to the stated finite monotone
segment or to an explicitly handled already-reached target.

# 6. Admission and deterministic arbitration

The default controller keeps duration entries in one indexed binary heap
ordered lexicographically by `(due, seq)`. Deadline profiles retain
future wall targets in one heap and admitted work in another.
Cancellation uses the entry’s heap and index to remove it directly.
There are no cancellation tombstones waiting for their deadlines to
expire \[[2](#ref-apackclock)\].

At an observation with observed wall value $S$, previous boundary $C$,
and a reached wall target $w$, the profiles compute arbitration
projections in their respective domains:

$$p_{\mathrm{Number}}=M(r)\ominus(S\ominus w),\qquad
p_{\mathrm{exact}}=A-\bigl(E(S)-E(w)\bigr).$$

Each $\ominus$ is rounded Number subtraction; the exact expression uses
integer units, and $C$ has the corresponding domain. If $p>C$, the entry
keeps its registration ticket and receives due value $p$. If $p\le C$,
its due value becomes $C$ and it receives a fresh ticket.
Boundary-clamped entries are processed in wall-target order, with
registration order breaking equal target ties. An already-reached target
is admitted at the current boundary. This is the project’s arbitration
policy over observed samples, not the historical reconstruction ruled
out by Proposition 1 \[[3](#ref-apackcontract)\].

The field `order` is therefore a **current scheduling ticket**, not
invariably original registration order. Once an entry enters the
admitted heap, its key is fixed. A clamped deadline goes behind entries
already assigned the same boundary; it can still precede a duration
whose due value is strictly later than that boundary. Likewise,
`until(past)` can have the same immediate placement as `after(0)` while
making a wall observation that promotes other deadlines. Placement
equivalence is weaker than whole-program equivalence.

**Proposition 5 (stable admitted relative order).** Let $Q$ be a fixed
finite set of admitted entries with immutable comparable due values and
distinct tickets. Without insertion or key mutation, repeated
minimum-key selection orders the surviving entries identically whether
or not one other entry is removed before selection begins.

*Proof.* Lexicographic order on comparable due values and unique tickets
is a strict total order. Removing an element restricts this order
without changing either survivor’s key or comparison. Repeated minimum
selection enumerates that restriction. $\square$

Lifting this set-order fact to programs requires coupled observations
and registrations, and callback effects that introduce no scheduling or
lifecycle differences between the executions. Cancelling a head can
itself cause reconciliation and a wall read. A relational test must
couple those observations or establish that the additional read cannot
change admission. One should not call arbitrary execution pairs
“cancellation invariant” merely because one program contains an extra
cancellation call.

Distinct wall targets can collapse onto the same unclamped Number
projection. Their tickets then determine the tie, even if that differs
from target order. Exact subtraction avoids this particular rounding
collision, but neither profile can recover an unseen wall history. These
facts belong to the admission policy and source model, not to the heap
proof.

# 7. Faithful virtual progression

## Inversion does not establish the first crossing

Let $W=1{,}700{,}000{,}000{,}000$ and $w=W+0.5$. Under nearest-even
Number addition, `(w - W)` is `0.5`, yet `W + 0.4999 >= w` is true. The
inverse provides an eligible point, not the first eligible point of the
rounded forward mapping.

An independent exact-rational search finds the least nonnegative
binary64 offset satisfying that forward predicate:

$$x=0.4998779296875.$$

Its immediate predecessor, `0.49987792968749994`, fails. The ULP near
$W$ is $2^{-12}$, so the preceding rounding midpoint lies $2^{-13}$
before the target; ties-to-even selects the target in this case. These
are derived and reproduced machine values. This example concerns the
nearest-even wall expression, not the current downward virtual-wall
policy.

First eligible progression matters because another callback can lie
between the first crossing and an algebraically inverted point. Choosing
the later point can change which callback observes eligibility first or
cancels another entry. “Never runs early” is only a safety property; it
does not establish this stronger progression contract.

## Boundary certificates and closed-form crossings

For fixed finite Number anchors, rounded addition and subtraction are
order-preserving on the admitted domain. Therefore $M(r)$ is
nondecreasing: both its rounded arithmetic branch and $r$ are
nondecreasing, and so is their minimum. The predicate $M(r)\ge q$ is
suitable for a lower-bound search.

**Lemma 6 (first eligible Number certificate).** If $r$ satisfies this
predicate and its immediate predecessor fails, with $r$ above the lower
bound, then $r$ is the least satisfying representable reading. If the
lower bound itself satisfies it, that bound is the answer.

*Proof.* By monotonicity, every representable value at or below the
failing predecessor also fails. There is no representable value strictly
between that predecessor and $r$. $\square$

The Number drivers search the ordered bit representations of nonnegative
finite binary64 raw readings. Two endpoint tests and at most 63
bisection probes give a 65-evaluation upper bound. The mapping back to
the exact latent coordinate is $\max(T,E(r))$. This is constant in the
fixed binary64 format; it is not a claim that arbitrary-precision
searches have constant cost \[[2](#ref-apackclock)\].

For exact active time the crossing is directly $R+q-B$. For a finite
affine wall source with true downward projection and finite
representable target $w$,

$$\operatorname{RD}(x)\ge w\quad\Longleftrightarrow\quad x\ge w.$$

The forward direction follows from $\operatorname{RD}(x)\le x$; the
reverse follows because $w$ is itself a representable candidate below
$x$. Thus a wall anchor $(W_0,T_0)$ yields crossing coordinate
$T_0+E(w)-E(W_0)$, bounded below by the present coordinate. Existing
high-water eligibility and deliberately non-finite sources require
separate branches. The equivalence does not justify an inverse under a
different rounding policy.

## Preserve the trajectory being searched

A locally correct search cannot repair an event-dependent source
trajectory. If a driver rebases floating anchors after each internal
event, inserted empty work can change subsequent arithmetic grouping.
Agreement at the rebasing instant does not imply agreement at future
instants.

The current drivers retain an exact progression coordinate and alter the
wall anchor only for an explicit wall-setting operation. Internal
dispatch does not rebase this coordinate. A zero-span suspension in the
Number controllers leaves both active anchors unchanged, preserving the
entire future expression $M(r)$ by identity. In exact arithmetic,
algebraically equivalent anchor changes preserve the mapping directly
\[[2](#ref-apackclock)\].

This supports a precise no-op law: with explicit advancement and
wall-setting calls fixed, compatible effects, and controlled relevant
observations, compare the source mapping at the same latent coordinate,
or survivor events within a common endpoint. Inserted work must not
change that mapping. An additional later empty event can legitimately
change where `drain()` finishes. The law is not an unconditional claim
that adding an `until()` call across a wall jump leaves observed
high-water state unchanged. Nor does it equate differently partitioned
active-target advances.

## Driver grouping and interruption

A fixed endpoint does not make an entire advancing call transactional. A
callback may already have run before a later callback throws, a dispatch
budget is reached, or a lifecycle transition interrupts service. Correct
recovery must preserve the committed stopping state and allow the
documented continuation; it should not invent rollback of external
effects.

A useful grouping relation compares one `drain()` with repeated `next()`
operations over a common finite event horizon. It requires compatible
callback budgets, coupled relevant observations, no intervening external
actions, and the same callback and lifecycle effects. For example, an
observer inserted between `next()` calls can itself promote wall
deadlines, invalidating the coupling. Likewise, a finite budget per call
can allow repeated `next()` operations to do more work than one capped
`drain()`.

Under a fixed source trajectory, identical next-event selection, and
those coupling assumptions, grouping only changes where control returns
to the caller. Induction on the finite sequence of servicing steps then
preserves its meaningful callback trace and stopping state. This is a
conditional property of the driver transition model, not a source-level
proof of every asynchronous call. Experiment B checks grouping,
continuation, and predecessor conditions independently; its interruption
cases distinguish rejected operations from legitimately committed
partial progress.

## Stateful numerical evidence

Experiment B adds 210 duration-boundary histories: 70 for each profile,
using ten starting magnitudes and seven durations after two requested
positive suspension increments and one zero-increment pause. At coarse
origins a positive supplied increment can leave the raw Number
observation unchanged; the oracle classifies those source-visible zero
spans separately. The magnitudes include subnormals, exponent
transitions, and origins up to $2^{970}$. Independent rational
evaluation finds 42 strictly future crossings and 28 already-eligible
lower bounds for each Number profile, and 70 strict crossings for the
exact profile. These categories are kept separate. The existing v2
corpus is also reclassified and rechecked: its 392 certificates comprise
208 strict crossings and 184 already-satisfied lower bounds.

Another 24 histories combine competing waits and, where supported, wall
targets. They yield 120 first-event selections: 100 strict and 20
lower-bound cases. The oracle checks the forward predicate, predecessor
or exact-lattice predecessor, candidate minima, finite domain, and
subsequent projected state. The mixed certificates exclude a strictly
earlier candidate; they do not reconstruct tie tickets or independently
prove all equal-crossing arbitration. Across the boundary and mixed
corpora it checks 6,102 projected states. It uses Python rational
arithmetic and an independently implemented search, supplemented by
analytic wall crossings and predecessor certificates. It does not import
the production inverse or search.

Exact coordinates are measured through a transparent wrapper of the
already-authoritative adapter. Number-driver private coordinates are not
directly exposed: raw, active, and wall projections plus continuation
probes constrain them, while the predecessor certificate establishes the
least eligible raw Number. This evidence should not be recast as
observing every hidden Number-driver coordinate uniquely.

Separate JavaScript relational checks execute eighteen grouping
families. Running each as `drain` or repeated `next`, with and without
empty work, yields 72 executions with matching meaningful traces. The
relation permits extra later work to extend a final horizon; none of the
selected empty-work cases actually extends it. Thirty interruption cases
cover ten operation classes across three profiles. In the witnesses, a
thrown callback or dispatch limit stops `advance(5)` at the first
callback’s coordinate 1; a suspension or closure at 1 still allows the
call to commit its frozen total elapsed endpoint 5. Suspension keeps
active time at 1. A `drain` interrupted by suspension stops at 1.
Invalid or overflowing advance and failed admission preserve the tested
prior state; rejected reentrant stepping leaves the outer operation able
to continue. These observations make the stopping-state contract
concrete rather than assuming uniform rollback.

# 8. Source capability and lifecycle are part of fidelity

## Public observations are not always scheduling authority

For an ordinary exact-profile source, every raw Number reading is
embedded through $E$. Its virtual companion instead registers an
authoritative exact reader in the package-private
`exactMonotonicSources` adapter. The controller selects that reader and
uses the same scheduling kernel, but the information available to the
two environments differs \[[2](#ref-apackclock)\].

**Proposition 7 (projection is insufficient for exact eligibility).**
There exist exact states with the same public monotonic Number but
different eligibility for an exact duration.

*Proof.* With zero suspension anchors, let $T_0=E(2^{53})$ and
$T_1=T_0+E(0.25)$. Both nearest-even projections equal $2^{53}$. A wait
due at $T_1$ is pending at $T_0$ and eligible at $T_1$. No decision
based only on the shared public value can distinguish them. $\square$

A fresh source-adapter experiment reproduces this distinction. The exact
reader dispatches the quarter-millisecond wait without a changed public
reading. A Number-only reader cannot supply that intermediate coordinate
and dispatches only at a later representable sample. The exact adapter
enables a useful ideal model, but shared controller code does not
establish unrestricted production/virtual trace equality. Improving
arithmetic precision cannot invent missing physical source information.

## A correspondence that does preserve exact execution

Let one exact controller receive a finite Number sample $r_i$ at its
$i$th authoritative read. Let another receive exactly $E(r_i)$ through
the internal exact adapter. Match their initial states, wall samples,
consumer actions, deferred notifications, callback effects, and finite
job order. The richer interface then contributes no additional
information.

**Lemma 8 (equal-authority correspondence).** For the deterministic
exact transition model, the two environments have equal clock
observations, admitted priorities, dispatches, and resource requests
under this coupling, up to systematic renaming of fresh entry and timer
identities.

*Proof.* Ordinary source conversion yields $E(r_i)$, identical to the
other adapter’s authoritative input. Initially the controller states
agree under that renaming. At a corresponding transition, the kernel
therefore receives equal state and effective inputs, takes the same
branches, emits the same outputs, and produces equal successor state.
Coupled callback effects and job delivery preserve the induction
hypothesis. By induction the finite observable traces agree. This proof
assumes the adapter implements $E$ correctly and the stated transition
model describes the kernel; it does not establish those premises by
inspection alone. $\square$

The relation is stronger than equality of public readings and narrower
than arbitrary production/test equivalence. Experiment A1 checks it with
generated legal source histories and independently computed embeddings.
It compares sleep settlements, cancellation, normalized
authoritative-read traces, deferred and stale delivery, and ownership as
well as callback order. Normalization pairs a Number-reader invocation
with its corresponding exact-reader invocation; it does not equate those
two function identities. A richer quarter-millisecond source at $2^{53}$
is a negative control: it deliberately violates equal authority while
retaining equal public observations.

There is also a useful common fragment across different profiles.
Restrict origins, raw updates, durations, active anchors, wall values,
and every arithmetic intermediate to exactly representable integers in a
bounded range, using canonical positive zero; exclude wall-only
operations when comparing with the default profile. Use ideal matched
servicing, equal tie tickets, and controlled effects. Embedding then
commutes with every used addition and subtraction, so the Number and
exact transition equations agree. This argument depends on the
intermediate bounds, not merely on the word *integer*: a large integer
addition can still round. Experiment A2 enforces a small bounded
fragment and compares its abstract traces without demanding identical
arbitrary-host timer plans.

The zero representation is a real qualification. A separately executed
ordinary-source witness returns `-0` from both Number controllers and
`+0` from exact-clock when their raw source returns `-0`. `Object.is` or
reciprocal computation distinguishes them, even though
`Number.isInteger(-0)` and `-0 >= 0` are both true. Canonical positive
zero belongs in a signed-zero-sensitive correspondence. Alternatively, a
relation may identify both zeros, but consumers and effects must respect
that weaker observation relation. A2’s generated histories already start
at positive zero and preserve it; this counterexample narrows the
general argument without changing their results.

## Generated correspondence evidence

Experiment A1 executes 64 seeded legal histories twice, once with
ordinary Number samples and once with independent radix-2 embeddings of
those same samples. Across 9,536 coupled action checkpoints, all
compared traces agree. Each side records 18,744 authoritative reads,
13,498 wall reads, 728 timer registrations, 698 stale notifications, and
747 settled sleeps. Delivered live notifications include 198 early, 19
late, and two nominal deliveries; turns remain deferred. Peak live timer
ownership is one. The generated domain includes fractional progression,
wall reversals, multiple pauses, nested callbacks, abort, closure, and
post-close rejection. A separate Python rational check confirms all 423
distinct sampled embeddings.

A2 executes 32 generated integer-fragment histories with canonical
positive zero under each profile, giving 96 executions and 2,944
explicit checkpoints per profile, with no mismatch. Every cumulative
value and used intermediate lies below 100,000. The comparison concerns
observations and consumer behavior under ideal delivery, not
arbitrary-host timer requests. The equal-Number arithmetic,
richer-source, compound/nested cancellation, relative-wall, and
supplemental signed-zero witnesses produce their stated intentional
divergences. These negative controls prevent agreement from being
interpreted as universal profile equivalence. Generator code, seeds,
complete normalized histories, and domain restrictions accompany the
results.

## Registration ownership and finite reentry

The current reconciliation guard begins before disarming an existing
timer and remains active while invoking injected registration and
cancellation. Nested controller calls request another reconciliation;
the outer operation uses an iterative loop and refreshes cached
observations after external cancellation. A returned timer handle is
either installed as owned or cancelled when the intervening lifecycle
state makes it inappropriate. Stale notifications carry identity tokens
and cannot disarm newer ownership \[[2](#ref-apackclock)\].

Ownership guarantees must be understood at supported normal-return
boundaries. An external `timer()` can create a resource, synchronously
call `close()`, and return the handle afterward. The controller cannot
cancel an unknown handle before it exists in the caller’s state. It
reconciles that handle when registration returns. This transient
interval is different from losing the handle or permanently retaining a
timer after the outer call completes.

Sleep establishes abort and close handling before registering its wait.
A single settlement state enforces first-observed-event precedence and
cleans up both hooks, including failed admission and settlement during
registration. The source contract excludes inline invocation of
scheduled work and assumes normal return for full ownership guarantees.
Defensive cleanup after a throwing source can restore internal
consistency, but cannot guarantee retraction of an external resource
whose handle was never returned or whose cancellation failed
\[[3](#ref-apackcontract)\].

Finite reentry is not constant work. The independent stress witness
forces 15,000 registration-time suspend/resume pulses; each profile
completes 15,001 attempts without recursive stack growth and without two
simultaneous live timers in the modeled source. The environment can
force arbitrarily many finite retries, or prevent return with infinite
reentry. Any progress or complexity claim must state that condition.

The owned fallback turn channel is referenced while pending work exists
and unreferenced before delivery. Thirty fresh subprocess cases cover
native and forced MessageChannel paths on Node, including a timer
followed by another due callback. Every child delivered the expected log
before exiting. This checks process liveness as well as queue logic. It
does not establish behavior on every host.

# 9. Independent conformance methodology

No single test technique establishes the whole contract. The proposed
reusable method separates its evidence into four layers.

**First, define laws without container mechanics.** An ordering oracle
should sort all admitted eligible entries by their declared keys, not
reproduce a selection among production heap heads. Arithmetic
eligibility should be a forward predicate over independently represented
values. Public-operation properties should include observations and
lifecycle effects, not just callback order.

**Second, certify numerical boundaries.** The report’s Python `Fraction`
oracle derives binary64 values from exact ratios. It generates
adversarial inputs and compares exact embedding, nearest-even
projection, and downward projection against the current helper.
Separately, it validates the current Number drivers’ returned first
readings through the forward active-time predicate and the predecessor
test. It imports neither the production search nor the production
arithmetic helper. Independence is methodological: the two runtimes
still depend on their documented conversion semantics.

**Third, test relations between executions.** Useful transformations
include adding empty callbacks without changing explicit advancement,
deleting an admitted entry after a common observation, performing a
zero-span pause, and repartitioning exact increments whose embedded sums
are equal. Each relation needs a coupling: identical relevant
observations, compatible callback effects, and the same numerical
profile. The transformations should be minimized when they fail so that
a trajectory change is not confused with a legitimate changed
observation.

**Fourth, exercise external boundaries.** Lifecycle matrices should
trigger abort, close, suspension, resume, head cancellation, and source
failure during registration and cancellation. Process-level tests should
establish that pending owned work keeps the host alive while idle
ownership does not. Callback exceptions, overflow rejection, and
step-limit recovery need stopping-state assertions, not merely an
expected thrown error.

The repository also supplies seeded reference-model tests and bounded
exploration. Its proof tests search a finite action domain and
canonicalize relative-time states; the exact exploration uses an
integer/half-integer lattice on which its reference Number arithmetic is
exact. Reaching a fixed point demonstrates the explored quotient, not a
theorem about every concrete binary64 state. An unrestricted proof would
additionally establish the quotient’s soundness and an
implementation-to-model refinement relation. The independently
represented exact seeded model is valuable, but its projection helper is
also scoped to the generated range \[[2](#ref-apackclock)\].

Mutation testing measures whether the chosen observations detect
configured source changes. Stryker counts timeouts as detected and
excludes some error states from its score \[[31](#ref-strykermetrics)\].
A complete score can coexist with an inadequate specification, missing
relational property, or a model that repeats the implementation’s
mistake. Conversely, a semantically equivalent mutant is not evidence of
a runtime defect. Mutation exclusions therefore require precise
equivalence arguments, and aggregate percentages must be reported with
their execution scope.

## Relational laws worth standardizing

| Law                                  | Required qualification                                             |
|:-------------------------------------|:-------------------------------------------------------------------|
| Eligibility safety                   | Eligibility uses the authoritative domain                          |
| At-most-once and cancellation safety | Cancel before dispatch; re-registration creates a new entry        |
| Stable admitted priority             | Couple keys, observations and relevant callback effects            |
| Duration isolation                   | Wall reads preserve stored duration due values                     |
| Advance completeness                 | Admitted endpoint; finite servicing; uninterrupted active interval |
| First crossing                       | Monotone predicate on the declared trajectory and domain           |
| Zero-span identity                   | Preserve future mapping as well as the current reading             |
| Exact partition endpoint             | Equal embedded sums; trace equality needs further coupling         |
| Cleanup and ownership                | Supported source behavior and reconciliation boundaries            |
| Conditional progress                 | Eventual source, callback, microtask and reconciliation progress   |

A `maxSteps` limit counts dispatched callbacks. It cannot preempt a
callback that never returns, arbitrary unbounded Promise activity, or
every possible internal retry. These environmental limits should be
carried into any reusable conformance profile.

# 10. Composition: a request client across temporal environments

## Application and independent obligations

Experiment C uses one retrying request consumer with separately injected
`Clock` and `RequestTransport` dependencies. An attempt races a
transport Promise against `clock.sleep(timeout, { signal })`. Reply or
transport failure cancels the timeout; timeout, abort, or closure
cancels the transport attempt. A two-attempt policy uses a 100 ms
timeout and a 50 ms retry backoff. The common consumer uses no
wall-deadline capability or controller authority. A separate wrapper
translates an absolute `until` target into an abort signal for the
deadline-capable profiles.

The following scenario is distributed as `scripts/c-example.ts` and was
executed against the hardened consumer. Its imported transport and
consumer are the same bodies used throughout C:

``` typescript
import { clockProfiles, makeManualTransport, runReliableRequest,
  type TraceEvent } from './c-hardened-module.ts'
const [, TestClock] = clockProfiles[0]
const t = new TestClock({ wall: 10_000 })
const events: TraceEvent[] = []
const { transport, attempts } = makeManualTransport(
  t.clock, event => events.push(event))
const done = runReliableRequest(t.clock, transport, {
  maxAttempts: 2, timeoutMs: 100, backoffMs: [50],
}, { onEvent: event => events.push(event) })
await t.advance(160)
attempts[0]!.deliver('stale-reply')
await t.advance(15)
attempts[1]!.deliver('fresh-reply')
await t.advance(0)
const result = await done // succeeds on attempt 2 at active time 175
if (result.kind !== 'succeeded' || t.waiting() !== 0) {
  throw new Error('request or cleanup obligation failed')
}
t.close()
```

The independent checker distinguishes idle, in-flight, expired, backoff,
and terminal states. It requires a valid expired and cancelled attempt
before retry, checks the retry delay against policy, accepts success
only from a reply eligible for the current attempt, rejects overlapping
attempts, and checks non-earliness and single termination. Resource
probes additionally count unsettled consumer sleeps at terminal time.
These are explicit application properties, not a complete specification
of arbitrary network behavior or all possible asynchronous consumers.

A supplied Experiment C was first rerun unchanged apart from import and
output paths. Its reported schedules reproduced, but two audit passes
constructed six malformed traces covering stale-reply success, policy
bypass, overlapping attempts, missing terminal evidence, and an unknown
outcome kind. The supplied checker accepted five. An initial stricter
checker also needed explicit event-presence and outcome-domain checks;
the final checker rejects all six. They calibrate the checker and expose
specification gaps; they are neither library defects nor a held-out
statistical fault-detection study.

The audit also found a concrete defect in the supplied consumer. If
`transport.send()` or the attempt-start observer synchronously aborts
the outer signal before its listener is attached, the attempt misses
that abort and later times out. An already-fired abort event is not
replayed to a later listener; the aborted state must also be checked
\[[32](#ref-domAbort)\]. Six witnesses reproduce this across the three
profiles. The experimental consumer is repaired with a post-subscription
check, `if (signal?.aborted) onOuterAbort()`. Six repaired counterparts
abort at active time zero, cancel transport once, and retain no wait.
The original, one-line patch, and both results are preserved. All
positive results below were rerun with this single hardened consumer
body; no production clock implementation was changed. The
registration-abort witnesses use a pending transport Promise; they do
not prove precedence for every same-stack completion, abort, or throwing
application hook.

## Controlled execution, replay, and exploration

Five controlled scenarios run under all three clocks: timeout followed
by retry success and a stale first reply; abort during backoff; closure
during an attempt; closure during backoff; and a 500 ms suspension
followed by a reply at active time 80. All 15 runs agree across profiles
and end with zero pending work. Fifteen additional runs cover
first-attempt success, abort in flight, pre-aborted admission, transport
failure, and final timeout. The temporal policy uses a bounded integer
fragment where the three arithmetic contracts agree.

| Representative controlled trace               | Active ms | Observed wall ms |
|:----------------------------------------------|----------:|-----------------:|
| Start attempt 1                               |         0 |           10,000 |
| Timeout, cancel attempt 1, request backoff    |       100 |           10,100 |
| Start attempt 2                               |       150 |           10,150 |
| Deliver stale reply from attempt 1; ignore it |       160 |           10,160 |
| Deliver attempt-2 reply; succeed and clean up |       175 |           10,175 |

The actual pinned orderings implementation supplies external reply and
abort lanes \[[33](#ref-apackorderings)\]. Complete enumeration finds
eight schedules without the abort lane: one succeeds on attempt 1, three
succeed on attempt 2, and four time out. Adding the abort lane yields 22
schedules. All 30 satisfy the checked obligations. The recorded choice
vector `[1, 0, 1]` reproduces the selected reply-during-backoff
execution twice with equal steps and application trace. A deliberately
faulty consumer is detected at the second explored schedule,
`[1, 0, 0]`, and replay reproduces its failure. This is a known-positive
calibration, not discovery of an independently unknown defect.

The experiment uses the explorer’s finite modeled schedule space. It
does not validate the explorer’s algorithm or exhaust production
schedules. In this setup `reduce: true` reports `reduced: false`; that
is not evidence of successful partial-order reduction. The external
tasks do not opt into tracked resource access, so the executor falls
back to unreduced search; clock operations are also globally conflicting
in the pinned source. Independent resource instrumentation across all 30
schedules observes zero unsettled consumer sleeps at terminal time and
no subsequent positive-future clock advance. It does not claim
visibility into hidden physical resources of the explorer.

Six optional wall scenarios run only under deadline and exact profiles:
early success cancels the outer deadline; a forward wall adjustment
aborts retry backoff; and a deadline becomes eligible on resumption
while active-duration accounting remains paused. They preserve the
separation between active durations and absolute wall requirements
without changing the core consumer.

Finally, two ordinary ambient-timer witnesses illustrate the dependency
boundary. Advancing an injected timestamp from 0 to 500 does not deliver
its still-live 100 ms host timeout; conversely, an ambient timeout can
complete while the injected reading stays zero. The host delay is
variable and is not used as a benchmark. Controlling additional
dependencies could make that program testable; injecting the timestamp
alone does not control them.

The result is a concrete adequacy example: a shared temporal capability
supports independent components, controlled execution, replay, and
exploration over a declared fragment. It establishes neither arbitrary
distributed-protocol correctness nor measured usability for a population
of developers.

# 11. Implementation evidence and historical counterexamples

## Fresh current-source results

Fresh implementation gates use Linux x64, Node v24.22.3, V8
13.6.233.17-node.63, and the pinned checkout without tracked
modifications. The all-profile suite reports 390 passing tests and six
skips. Both TypeScript configurations, build, package check,
installed-tarball smoke check, package lint, and workflow check pass.
Independent lifecycle probes complete 15,000 registration-time pulses
per profile; all 30 native/fallback subprocess delivery cases pass.
Commands, durations, environment and raw logs accompany the results.

The new research evidence is organized by its claim rather than added
into one correctness percentage. A checks source/profile correspondence;
B checks stateful numerical boundaries and continuation; C checks a
composed consumer; D checks ownership and synchronous backlog cost; E
transfers a declared common fragment to Sinon; and F decomposes
representation costs. Each has its own input domain, oracle and
limitations. The 7,995 arithmetic checks and pinned historical
reproductions retained from v2 remain explicitly labeled baseline
evidence at the same source pin. The 392 baseline boundary certificates
are freshly rechecked and correctly separated into 208 strict crossings
and 184 already-satisfied lower bounds.

Local browser executables were absent, and the browser-download retry
failed with HTTP 403 from the CDN. Browser and dedicated browser-Worker
suites were not rerun locally; six Node-suite skips include browser-only
paths. Public CI snapshots at the pinned tree report successful Ubuntu,
macOS, Windows and browser jobs, with a failed mutation job. These are
attributed remote results, not local reruns. Job logs were unavailable,
so their failure cause is not inferred from status alone.

## Mutation evidence

Mutation accounting must inspect transformations and exclusions, not
only a percentage. The installed Stryker 9.6.1 instrumenter generates
1,996 forms from the unchanged source, including 25 ignored forms.
Inspection classifies 11 ignored forms as equivalent under the supported
contract and 14 as behavior-changing. A line-level `EqualityOperator`
exclusion intended to ignore `<` becoming `<=` also hides `<` becoming
`>=`. One comparator line suppresses five forms, four of which change
behavior. The explanatory comment does not narrow the tool’s actual
scope.

A diagnostic blanks only the eleven directive lines in an isolated copy,
preserving executable code, tests and source positions. All 390 initial
tests pass. Across 58 scoped forms, the statuses are 43 killed, 11
survived and four timeouts. Within the 25 formerly ignored forms, all
eleven equivalent forms survive; twelve behavior-changing forms are
killed and two reversed overflow guards reach deterministic mutation-hit
limits. Those two are tool detections, not assertion kills or physical
latency measurements. No behavior-changing form in this selected set
survives. The tests detect these changes when enabled; the original
exclusions conceal that evidence.

The complete configured mutation score remains unestablished. Two
monolithic attempts yield no final report: one reaches its time limit,
and the other’s execution session becomes unavailable for an unobserved
reason. A separately bounded file-wise study completes four reports
covering 816 forms, while three capped scopes lack final per-mutant
results. Its completed subset has 681 killed, 121 timeouts, one survivor
and 13 ignored forms, under its own declared instrumentation and
test-selection scope. One identifies the default controller’s initial
`rearm` value changed from `false` to `true`; source inspection
establishes that a behavior-affecting read is always preceded by an
overwrite, making that transformation equivalent under the supported
contract. The evidence ledger records complete per-file statuses,
unlocated progress-only survivors, errors, limits and provenance without
combining partial runs into a score.

The reusable recommendation is to retain raw statuses and enumerate a
source-bound equivalence allowlist by file, location, mutator and
replacement. Broad operator-family exclusions can suppress useful
behavioral evidence alongside an intended equivalent. Mutation testing
establishes responses to generated changes; it does not establish the
specification’s completeness or an oracle’s independence. Detailed
source arguments and actual tool reports accompany the study.

## Three historical witnesses with present counterparts

At `a0825f0`, the sequence
`advance(1); setWall(1000); after(0.1); advance(0.1)` leaves a duration
pending although the public active reading reaches its stored due value.
Both current deadline-capable profiles dispatch it. This illustrates the
disagreement between inverse positioning and the forward eligibility
predicate.

The same historical revision orders a wait and two reached deadlines
through incompatible queue preferences. With sources held fixed, the
trace is `[wait, early, late]`; cancelling `early` after promotion
changes the survivors to `[late, wait]`. The current profiles return
`[wait, late]`. Their immutable admitted keys support Proposition 5. The
old relation’s non-transitivity was a scheduler defect; the current
boundary-ticket policy is a separate semantic choice.

At `f2c741c`, advance to $2^{53}$, reset wall to 1000, register a
duration of 2 and a wall target of 1001.5, then drain. Adding empty
deadlines at 1000.5 and 1001 changes the meaningful callback order and
final wall reading:

| Revision and added work               | Meaningful order   | Final wall |
|:--------------------------------------|:-------------------|-----------:|
| Historical, no empty deadlines        | duration, deadline |     1001.5 |
| Historical, two empty deadlines       | deadline, duration |     1002.5 |
| Current deadline profile, either case | deadline, duration |       1002 |
| Current exact profile, either case    | deadline, duration |       1002 |

Making the deadline cancel the duration changes the historical action
count from one to zero, while both current executions consistently
cancel it before dispatch. This failure was caused by internal rebasing,
despite a locally valid boundary search. The current profiles preserve
their own trajectories. Their public elapsed readings during callbacks
can differ because one uses floor and the other nearest-even projection;
the repair does not make the profiles identical.

These reproductions use unmodified Git blobs and record their hashes.
The historical harness asserts the expected *defects* as well as current
outcomes; its exit status must not be mistaken for old-revision
conformance. Later lifecycle repairs are independently rerun at the
current revision. Additional extreme wall-overflow witnesses also pass
under both current deadline-capable profiles; the numerical artifact
documents their exact operands.

## Transfer to an independently designed time service

Experiment E compares the three apack-clock drivers, pinned orderings,
and an isolated `@sinonjs/fake-timers` 15.5.0 clock. Sinon is created
with `createClock`; globals are never patched. Before execution a
descriptor records each implementation’s units, delay admission,
quantization, advancement, endpoint rules, ties, nested work, Promise
checkpoints, wall correction, lifecycle, and overflow behavior. It
distinguishes documented guarantees from properties observed in a pinned
source. For example, timeout-only FIFO ties are verified in Sinon’s
comparator, without asserting that its README promises every mixed-timer
ordering \[[34](#ref-sinonPinned)\].

The common corpus contains 128 generated programs, each with 3–8 roots
due at integer offsets 1–40, cancellations, synchronous or
native-Promise-created positive children, and callback-driven
cancellation. All intermediates stay in $[0,50]$, so the compared
arithmetic is exact. A declarative model sorts all live records by
integer due value and ticket and applies declared effects. Across 640
implementation/program executions, all callback identities, callback
times, and cancellation effects match the model. Its 987 reference
callback events across the 128-program corpus are compared in each of
five environments. Sixty-two programs contain initial ties. Explicit
endpoint witnesses check inclusion. The explorer stops at its last
callback, so its final trajectory endpoint is not equated to a driver
advanced to 50.

Tests outside that fragment characterize policy differences rather than
assign failure scores. In the tested `0.5` case, Sinon schedules the
timeout at 0; its pinned construction uses `parseInt(String(delay))`,
which should not be summarized as universal numeric truncation. It
defers a zero-delay child registered while ticking by one millisecond;
apack’s children can remain at the same coordinate. Sinon permits
backward wall correction while apack retains its observed high-water
value. Non-finite and overflow admission rules also differ. These
results do not identify a Sinon defect. Unsupported wall deadlines,
suspension, and clock-closure settlement are excluded rather than
simulated through misleading adapters.

The same declarative properties reject three isolated model faults:
reversed equal-time priority, ignored cancellation, and omitted child
registration. This demonstrates that the selected observations have
discriminatory power for those faults; it is not a held-out
effectiveness estimate. Combined with the versioned external comparison,
it supports transfer of a descriptor-first conformance method beyond the
originating library. The comparison still uses one local engine and a
small common fragment, not a universal cross-library contract.

# 12. Algorithmic and practical costs

Let $n$ denote live entries, $k$ the deadlines promoted during an
operation, $h$ environment-induced reconciliation retries, and $b$ exact
operand width. Indexed heap insertion and removal use $O(\log n)$
comparisons and moves; head inspection is constant time; live storage is
$O(n)$ entries. Promotion removes an entry from one heap and inserts it
into another, yielding $O(k\log n)$ queue work. Each unresolved deadline
is promoted at most once, but a backlog still imposes synchronous
latency.

These are primitive bounds, not whole-operation promises. `now`,
`until`, suspension/resumption, head cancellation, and some duration
registrations can observe and promote deadlines. Their queue cost can be
$O((k+1)\log n)$, plus source calls and reentry-induced work.
Constant-time active-anchor accounting does not imply constant-time
`resume()`. Dispatch includes removal, reconciliation, promotions, and
user work. Closure clears entries and pending sleep references, so it is
linear in retained state. A finite $h$ can be arbitrarily large;
constant stack depth does not bound total reconciliation time
\[[2](#ref-apackclock)\].

Number arithmetic is constant under the fixed machine-format cost model.
Exact comparisons, additions, and projections have operand-dependent
costs. Accepted source and endpoint bounds limit widths in the present
implementation, but a mathematical 1,075-bit representation of one
millisecond does not directly predict an engine’s allocation layout. The
current full-scale BigInt representation is a reference realization, not
the definition of exact-duration semantics.

Finite proof assumptions matter. Lifetime ticket assignments must remain
within the stated safe-integer bound; promotions consume tickets too.
The implementation does not dynamically enforce exhaustion. Heap lengths
must be below $2^{31}$: the loop uses `length >> 1`, and only computes
child shifts for indices below that half-length. This validates the
stated bound without demanding the unnecessarily smaller $2^{30}$ limit.

## Host wake plans and ownership

Experiment D1 drives each controller by its own timer requests under two
declared laws: delivery at the requested raw deadline, or 0.25 ms
afterward. Additional early and stale notifications are explicit
interventions; turns are deferred and FIFO. Forty-four scenarios execute
6,130 callbacks with no early, cancelled, duplicate, inline, or
suspended dispatch under the checked predicates. Peak live timers and
queued turns are each one; final entries and resources are zero after
closure and servicing already handed-out turn wrappers and selected
stale notifications. Closing does not claim to withdraw a turn already
owned by an external provider. The scenarios cover fractional plans,
partial progress, wall changes, cross-queue insertion, reentry, pauses,
and immediate bursts. These are controlled request/delivery
observations, not measurements of real host jitter.

Different adequate plans need not produce equal concrete delivery times.
Register `after(1.5)` at raw 0, then `after(0.125)` at raw 1.25. With
on-time delivery of each controller’s own requests, the default replaces
its timer and dispatches at raw 2.25; deadline and exact retain the
existing timer and dispatch at 2. Both honor their ordered eligibility
obligations. The example supports the canonical contract’s narrower
duration equivalence claim.

The original fractional horizon retained in `armed.left` also has a
measurable operation-count benefit. In a known 1,000-insertion witness,
each deadline-capable controller makes one registration and no
cancellations before service. Removing only that coverage disjunct in
isolated experimental copies produces 1,001 registrations and 1,000
cancellations. Recorded source hashes identify the ablation. This
isolates a cause of redundant timer replacement; it does not establish a
proportional runtime speedup or serve as a held-out defect-detection
study.

## Synchronous promotion backlogs

Experiment D2 fixes a matrix before collection: pending counts
$n=128,4096,32768$, independently varied newly reached counts $k$, and
six invocation paths—`now`, `suspend`, `resume`, `until` registration,
controlling-head cancellation, and timer wake. The wake additionally
records first-callback latency. The 132 matrix points run in three fresh
processes, with two warmups and five measured repetitions per process,
producing 1,980 measured invocations. Setup, forced GC, assertions and
cleanup are outside timing. Read/lifecycle operations execute no user
callback in the interval; a wake executes one minimal callback. The
declared illustrative budgets are 1 ms for a small synchronous operation
and 16.7 ms for a nominal 60 Hz frame interval. They are examples of
application budgets, not universal service requirements.

Reported timing medians are the median of three process medians, each
based on five measurements. At $n=32768,k=32767$, median `now()` times
are 7.305 ms for deadline-clock and 21.829 ms for exact-clock;
`resume()` is 7.019 and 21.346 ms. All 90 raw exact-profile samples
across the six saturated-backlog paths exceed 16.7 ms, ranging from
18.094 to 25.511 ms. At $n=4096,k=4095$, `now()` medians are 0.969 and
2.303 ms. At the largest queue with only $k=16$, they are 0.036 and
0.126 ms. Pending count and newly reached work must therefore be kept
distinct.

![Synchronous now() costs under full and small promotion backlogs. Points are medians of three process medians; vertical ranges show their minimum and maximum, not confidence intervals. Each process has five measurements after warmup. Both axes are logarithmic. Budgets were selected before collection.](figures/promotion-backlogs.png)

*Synchronous now() costs under full and small promotion backlogs. Points are medians of three process medians; vertical ranges show their minimum and maximum, not confidence intervals. Each process has five measurements after warmup. Both axes are logarithmic. Budgets were selected before collection.*

Medians are not latency bounds: the deadline profile’s largest
total-wake sample is 16.333 ms despite its saturated-wake median of
6.872 ms. Without profiling, the study does not attribute individual
slow samples to garbage collection or operating-system scheduling.
Collection was sequential during a coordinated quiet window with no
competing research workloads; it did not eliminate all background host
activity.

The source-level $O(k\log n)$ analysis and measurements agree that eager
promotion can impose material synchronous work, including inside a read.
The evidence supports accurate cost documentation and workload-based
sizing. It does not require a new architecture for small backlogs.
Deferred or bounded promotion would need to preserve
observation-boundary admission and ordering; that is a separate semantic
design, not a performance-only substitution.

## Representation and integrated workload costs

Experiment F separates embedding, exact arithmetic, projection, ordinary
versus equal-information exact sources, repeated/changing observations,
queue operations, driver stepping, and retained values. It includes 142
timing points with the same three-process, two-warmup, five-repetition
design: 2,130 measurements. Fourteen retention conditions use 42
separate fresh processes with explicit garbage collection. The
environment exposes an Intel Xeon Platinum 8370C; all results are
specific to this Node/V8 configuration. The complete process medians,
ranges, raw samples, source hashes and pre-collection design accompany
the report.

For 100,000 ordinary-input component operations, median loop times are
15.976 ms for embedding, 43.280 ms for nearest projection of inexact
coordinates, 30.680 ms for downward projection, 8.936 ms for exact
addition, and 3.710 ms for comparison. Indexing and result consumption
are included. These are diagnostic component workloads, not subtractable
instruction-level profiles. Nearest projection also varies with
magnitude: 1.805 ms for subnormal values versus 63.019 ms for the tested
large inexact coordinates.

The integrated examples below report the median of three process
medians. Full process ranges are distributed in
`research/d-f-results.md` rather than hidden behind a single headline
ratio.

| Integrated workload, total ms                                                     | Default | Deadline |  Exact |
|:----------------------------------------------------------------------------------|--------:|---------:|-------:|
| 50,000 active reads; ordinary changing Number inputs                              |   1.845 |    2.242 | 32.507 |
| Register 4,096 waits; cancel alternate entries                                    |   1.074 |    1.025 |  2.588 |
| Dispatch 4,096 pre-registered due callbacks                                       |   1.155 |    1.198 |  5.070 |
| Drive 1,024 distinct fractional event times                                       |  20.450 |   20.212 |  5.616 |
| 1,000 request timeouts; cancel 80%; service remaining timeouts and retry backoffs |   0.594 |    0.675 |  1.465 |

Supplying precomputed exact embeddings of the same Number samples
reduces the exact read interval from 32.507 to 24.375 ms. Upstream
embedding is outside that timed interval; a real integration must still
account for acquisition and conversion. All fifteen ordinary-source
exact read samples span 29.148–45.104 ms; the corresponding default
samples span 1.284–3.171 ms. These are observed ranges, not confidence
intervals or portable slowdown factors.

The virtual-driver result is a useful counterbalance. Exact authority
permits a direct crossing calculation, avoiding the current Number
drivers’ general forward-boundary search. In this common arithmetic
fragment, the complete exact driver is faster despite more expensive
public observation. Its fifteen samples span 4.680–7.190 ms versus
19.054–26.767 ms for the default. Driver measurements include native
Promise and turn barriers; the request-shaped controller pattern is not
networking or the full Experiment C consumer. None of these results
licenses substituting an exact test profile for arbitrary Number-profile
production code: the semantic correspondence still has to hold. While
running in the identity-anchor case $B=R=0$, the Number map also
simplifies to $M(r)=r$, giving a finite-target crossing $\max(T,E(q))$
without bisection. A certified fast path could exploit that case while
retaining general search after suspension. It has not been implemented
or timed here. The measured difference is therefore a property of the
current implementations, not an inherent lower bound imposed by Number
semantics.

For 20,000 retained pending entries sharing one callback and discarding
cancellation handles, median heap deltas are 1.432, 1.798 and 4.345 MiB
for default, deadline and exact, or approximately 75.1, 94.3 and 227.8
bytes per entry in this environment. Scalar arrays vary from 31.7 bytes
per embedded subnormal to 271.9 bytes per very large embedded value,
versus approximately 7.8 bytes per Number. These include array layout,
queue capacity and runtime effects; they are neither portable object
sizes nor allocation rates.

Fresh package checks report runtime concatenation gzip sizes of 4,347,
7,276 and 9,476 bytes. These use level-9 compression of emitted runtime
modules, not a minified, tree-shaken application bundle. Testing modules
and transitive runtime dependencies must be counted according to the
intended use. Retained v2 exploratory timings are archived for
provenance but do not replace these new measurements.

The results motivate compact representations and projection fast paths
as measured engineering questions. They do not establish a replacement,
a universal best profile, or a reason to add another public clock. Exact
semantics can be preserved by different representations; any replacement
needs its own independent preservation evidence.

# 13. Implications, limitations, and research direction

## Choosing a profile is part of program meaning

For ordinary duration-based application code, the default profile
exposes the narrowest capability and has the smallest measured
runtime-module gzip size. The deadline profile adds retained wall
targets while preserving the Number duration contract. It shares
abstract duration laws and ideal-driver behavior with the default, but
its reuse of covering timers permits different concrete wake plans under
arbitrary host deliveries. The exact profile is useful when exact sums
of supplied binary64 durations and sub-ULP scheduling are part of the
model. Its public Number readings are observations rather than complete
scheduling state.

A useful API makes these choices hard to overlook: select the profile
explicitly, state units and lifecycle ownership, use relative waits for
active durations, and reserve wall targets for actual wall-domain
requirements. The report does not recommend a fourth public
implementation. Alternative internal representations can be evaluated
within the exact contract, preserving a stable reference implementation
for differential checks.

The same reasoning generalizes to simulators, replay systems,
distributed-test harnesses, and numerical services. An implementation
can preserve arithmetic exactly yet expose a different source
capability. A queue can maintain a total order while a driver presents
events at the wrong crossing. A driver can find a correct local boundary
while rebasing changes the future trajectory. A scheduler can calculate
the right next wake and still lose its cancellation handle through
reentrant registration. Each boundary needs its own evidence.

## Exact scheduling, measurement, and units

An exact scheduler can dispatch between two instants whose public
`monotonic()` values are identical. Subtracting those projected readings
may consequently return zero even though scheduling used a positive
exact interval. An opaque mark and an elapsed-since operation could
postpone projection until after subtraction. This is a possible future
capability, not a proposed requirement for the present API. .NET
TimeProvider already separates timestamp capture from elapsed-time
calculation, providing a relevant architectural precedent
\[[5](#ref-dotnettime)\]. Such a mark would still need an explicit
active/raw domain and compatibility rules across lifecycle transitions.

The lattice is exact for finite binary64 **millisecond inputs**. It is
not exact for all imaginable time units. In particular,

$$1\text{ ns}=\frac{1}{10^6}\text{ ms}=\frac{1}{2^6\,5^6}\text{ ms},\qquad
\frac{1\text{ ns}}{2^{-1074}\text{ ms}}=\frac{2^{1068}}{5^6}\notin\mathbb{Z}.$$

A native integer-nanosecond source therefore requires a stated
conversion policy; not every integer nanosecond count embeds exactly in
this lattice. Counts divisible by $5^6=15625$ do; the denominator
obstruction concerns the remaining counts. Node’s
`process.hrtime.bigint()` returns such nanosecond counts and permits
direct subtraction before conversion \[[35](#ref-nodeHrtime)\]. The
present public API accepts Numbers, so precision discarded by a prior
unit conversion remains discarded. Representation exactness, supplied
resolution, and physical accuracy are distinct. An alternative internal
representation or unit boundary is a research question, not evidence
that a fourth public profile is needed.

## What is established and what is not

The general techniques have close precedents. The supported contribution
is their synthesis into explicit JavaScript profile contracts, short
explanatory results, minimized historical counterexamples, and
independent conformance artifacts. The exact input-dependent
counterexamples and artifact collection may be original in this form;
priority for a broad numerical or scheduling theory has not been
established.

Fresh checks found no new numerical or supported-source lifecycle
failure in the exercised cases. This is not a claim of bug-freedom. A
contributor-document inconsistency remains: `CLAUDE.md` labels
`resume()` as constant time without the promotion qualification present
in the canonical contract. The mutation audit also identifies exclusions
broader than their equivalence comments justify; its focused detections
and incomplete full-gate coverage are stated above. The separate issues
assessment distinguishes these verification findings from intentional
profile differences.

The study examines one library family on one local Node/V8 environment.
Local browser binaries were unavailable. Remote CI results have separate
timestamps and provenance. Numerical corpora are finite and partly
adversarial rather than probabilistic samples; their passing counts have
no general failure-rate interpretation. The implementation and its
specification coevolved, so independent rational arithmetic and
declarative models reduce correlated error without eliminating it.
Bounds, environmental assumptions, and model quotients have not been
mechanically proved against all source transitions.

The literature review is focused rather than exhaustive. Primary
documents establish the wider precedents; pinned orderings and Sinon
also participate in executed comparisons. The shared external fragment
is deliberately small and does not rank unsupported features. Known
historical defects, the deliberately faulty consumer, model-fault
variants and timer-horizon ablation are calibrations, not a held-out
estimate of fault-detection effectiveness. The composed client
demonstrates one useful application, not population-level usability.

Performance measurements use three fresh processes and preserve raw
ranges, but remain synthetic and single-engine. The quiet window
controls known competing experiments, not all host interference. The
measured retained-heap deltas do not generalize to arbitrary closure
capture, queue growth, engine representations or allocation rates.
Native async barriers constrain the driver measurements, and
uncontrolled I/O remains outside the conformance relation.

## Toward a research paper

The study now supplies generated positive correspondences, an
application example and a small multi-system conformance evaluation. An
archival paper would be strengthened by extracting their laws into an
independently reviewed executable contract, establishing an auditable
refinement mapping, and replicating the artifacts outside this
investigation. A mechanized proof of a central boundary or
source-correspondence property would add stronger evidence than
expanding notation across the whole API. Held-out semantic faults,
additional consumer applications and multiple JavaScript engines would
establish how far the methodology transfers.

Further research can target automatically generated rounding-boundary
witnesses, sound exploration quotients and compact exact representations
with independently certified projection and admission.

# 14. Conclusion

Faithful virtual time is a preservation claim over a useful contract and
a stated correspondence between environments. Exactness does not supply
missing source information; shared code does not validate a driver;
deterministic arbitration does not recover unobserved history. The three
apack-clock profiles make these distinctions concrete.

The positive evidence connects that account to programs: generated
equal-authority adapters preserve checked execution decisions, a bounded
common fragment transfers to another clock, and a composed consumer
supports controlled execution, replay and finite exploration.
Independent numerical certificates, application audits and workload
measurements examine different obligations. Together they support a
reproducible engineering case study and a practical method: specify the
relation, identify its representation and observation boundaries, and
independently test the decisions it must preserve. Source-level proof,
broader replication and universal claims remain outside the established
results.

# Appendix A. Reproducibility and evidence ledger

## Source identities

| Role                             | Full revision                              |
|:---------------------------------|:-------------------------------------------|
| Current clock cutoff             | `eaf482aba9478f06b5d1dfe776031f4682aa3807` |
| Identical-tree PR \#20 head      | `438949b664992d2ddd8053f8d302c6357e2227a3` |
| Current source tree              | `8a45dbc0eabb3b5698a5b000985b22d814b38e9d` |
| Early queue/boundary witness     | `a0825f0e26c5371e9df4cd1bdf93a52a3609fe8f` |
| Historical reanchor witness      | `f2c741cb6016c4bec458f37efcdc1d5082bf5851` |
| Orderings comparison             | `65dda86e8e69679dd420ed32d8c3b5df171cbe2c` |
| Sinon fake-timers 15.5.0 release | `98201ac58e7ee89b7d0bb2c6617c4ec711f64db9` |

Evidence was generated on 8 December 2026 UTC, corresponding to the
report date in America/New_York. Manifests retain UTC timestamps. The
selected clock source is fixed even if the default branch subsequently
changes.

The reproduction package contains authored scripts and results, not a
duplicated Git checkout or installed dependencies. Historical source
snapshots are extracted from exact Git objects into an expendable
directory. Obtain the repository and the listed historical commits
before running those checks. Node must support the repository’s native
TypeScript imports; the recorded environment is v24.22.3. Python
numerical checks need only the standard library. Figure generation
additionally needs Matplotlib and NumPy; document generation uses Pandoc
and Tectonic.

## Commands

From the delivered report directory, with the pinned checkouts and
locked dependencies prepared as described in `REPRODUCING.md`:

``` sh
node scripts/a-source-coupling.mjs /absolute/apack-clock evidence/A
node scripts/a-signed-zero-witness.mjs /absolute/apack-clock \
  evidence/A/signed-zero-witness.json
node scripts/b-stateful-boundaries.mjs /absolute/apack-clock evidence/B
python scripts/b-independent-oracle.py .

python scripts/c-prepare.py --clock /absolute/apack-clock \
  --orderings /absolute/apack-orderings
node scripts/c-hardened-local-rerun.ts
node scripts/c-hardened-audit.mjs
node scripts/c-registration-abort-witness.mjs
node scripts/c-example.ts

SINON_ROOT=/absolute/sinon-dependencies \
  node scripts/e-transfer-conformance.mjs
node scripts/d-host-plans.mjs /absolute/apack-clock evidence/D/host-plans.json
python scripts/df-run-benchmarks.py /absolute/apack-clock /absolute/report
python scripts/df-analyze.py /absolute/report

APACK_REPORT_REPO=/absolute/apack-clock \
  python scripts/run-current-gates.py
APACK_REPORT_REPO=/absolute/apack-clock \
  python scripts/run-current-mutants.py
python build_report.py
```

Run performance collection separately from mutation and other intensive
jobs. The C preparation step regenerates portable imports and the
hardened artifact from the preserved original; its valid patch is
applied only in an expendable validation directory. Sinon uses a
separate pinned package-lock and isolated `createClock`, with no global
installation. The full reproduction guide also covers original-C
comparison, lifecycle/resource probes, baseline historical runs,
dependency preparation and report building.

## What each artifact supports

| Artifact                                  | Supported claim                                                                                     |
|:------------------------------------------|:----------------------------------------------------------------------------------------------------|
| `evidence/A/`                             | Generated source coupling, common fragment, deliberate divergences and independent embedding inputs |
| `evidence/B/`                             | Stateful numerical and predecessor certificates, grouping and stopping/continuation observations    |
| `evidence/C/` and `external-reference-C/` | Original/hardened consumer, actual replay/exploration, oracle calibration and terminal cleanup      |
| `evidence/D/`                             | Own-requested timer plans, isolated ablation, promotion-backlog process samples                     |
| `evidence/E/`                             | Pre-execution descriptor, pinned external dependency and common-law comparison                      |
| `evidence/F/`                             | Representation/integrated timings and fresh-process retained-heap measurements                      |
| `evidence/implementation/`                | Gate exits, lifecycle/process cases, local mutation and attributed CI provenance                    |
| `baseline-v2/`                            | Labeled earlier arithmetic, historical, prior-art and scoped diagnostic evidence                    |
| `research/`                               | Study designs, complete result tables and independent artifact audits                               |
| `experiment-evidence-ledger.md`           | Claim-by-claim method, result and limitation mapping                                                |

Passing an expected-defect witness verifies its reproduction, not the
old implementation. A partial mutation run is not a completed score. A
remote job status is not a local rerun. A live JavaScript identity check
is not preserved by JSON alone. These distinctions are part of the
evidence format. Distributed manifests and checksums identify the exact
scripts and results used for this version.

# Appendix B. Minimal numerical examples

The historical nearest-even wall predicate can be checked directly:

``` javascript
const wall = 1_700_000_000_000
const target = wall + 0.5
console.assert(target - wall === 0.5)
console.assert(wall + 0.4999 >= target)
console.assert(wall + 0.4998779296875 >= target)
console.assert(wall + 0.49987792968749994 < target)
```

This is not the current driver’s wall source equation. It isolates the
inverse/forward distinction independently of any scheduler.

The exact-profile distinction between elapsed and active time is:

``` typescript
await t.advance(10)
t.suspend()
await t.advance(20)
// elapsed() === 30; clock.monotonic() === 10
t.resume()
await t.advance(5)
// elapsed() === 35; clock.monotonic() === 15
```

The ordinary completion comparison is:

``` typescript
await t.advance(0.1)
await t.advance(0.2)
let ran = false
t.clock.after(0.3, () => { ran = true })
await t.advance(0.3)
// ran is true in all profiles.
// Number elapsed: 0.6000000000000001; exact elapsed: 0.6.
```

All three snippets are supported by the delivered executable checks.
Their meanings depend on the stated source and arithmetic profile, not
on a universal interpretation of decimal-looking literals.

# References

<div id="refs" class="references csl-bib-body" entry-spacing="1">

<div id="ref-goldsteintaxonomy2017" class="csl-entry">

<span class="csl-left-margin">\[1\]
</span><span class="csl-right-inline">R. Goldstein and A. Khan. A
taxonomy of event time representations. *Symposium on theory of modeling
and simulation*, Society for Modeling; Simulation International, 2017.
<https://www.research.autodesk.com/app/uploads/2023/03/a-taxonomy-of-event.pdf_rec9EtQL7GI1lnpYF.pdf>.
SpringSim-TMS/DEVS, 23–26 April 2017; author publication page and PDF
verified; no unverified DOI or page range asserted.</span>

</div>

<div id="ref-apackclock" class="csl-entry">

<span class="csl-left-margin">\[2\]
</span><span class="csl-right-inline">apack-clock contributors.
<span class="nocase">apack-clock</span>: Three clock implementations,
tests and build configuration. 2026.
<https://github.com/spankyed/apack-clock/tree/eaf482aba9478f06b5d1dfe776031f4682aa3807>.
Source cutoff eaf482aba9478f06b5d1dfe776031f4682aa3807; source tree
inspected and executed without tracked changes.</span>

</div>

<div id="ref-apackcontract" class="csl-entry">

<span class="csl-left-margin">\[3\]
</span><span class="csl-right-inline">apack-clock contributors. Temporal
contract and conformance profile. 2026.
<https://github.com/spankyed/apack-clock/blob/eaf482aba9478f06b5d1dfe776031f4682aa3807/docs/temporal-contract.md>.
Canonical intended contract at the report source cutoff.</span>

</div>

<div id="ref-apackpr20" class="csl-entry">

<span class="csl-left-margin">\[4\]
</span><span class="csl-right-inline">apack-clock contributors. Pull
request 20: Harden registration ownership, zero-span suspension
identity, and the canonical contract. 2026.
<https://github.com/spankyed/apack-clock/pull/20>. Merged as
eaf482aba9478f06b5d1dfe776031f4682aa3807; PR-head tree equals merge
tree; CI evidence is timestamped separately.</span>

</div>

<div id="ref-dotnettime" class="csl-entry">

<span class="csl-left-margin">\[5\]
</span><span class="csl-right-inline">Microsoft. What is TimeProvider?
<https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-dotnettesting" class="csl-entry">

<span class="csl-left-margin">\[6\]
</span><span class="csl-right-inline">Microsoft. Testing with
FakeTimeProvider.
<https://learn.microsoft.com/en-us/dotnet/core/extensions/timeprovider-testing>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-twistedtime" class="csl-entry">

<span class="csl-left-margin">\[7\]
</span><span class="csl-right-inline">Twisted contributors.
Twisted.internet.interfaces.IReactorTime.
<https://docs.twisted.org/en/stable/api/twisted.internet.interfaces.IReactorTime.html>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-twistedclock" class="csl-entry">

<span class="csl-left-margin">\[8\]
</span><span class="csl-right-inline">Twisted contributors.
Twisted.internet.task.clock.
<https://docs.twisted.org/en/stable/api/twisted.internet.task.Clock.html>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-effectclock" class="csl-entry">

<span class="csl-left-margin">\[9\]
</span><span class="csl-right-inline">Effect contributors. Clock API
reference. <https://effect.website/docs/v4/api/effect/Clock>. Official
documentation; accessed 7 December 2026; v4 API.</span>

</div>

<div id="ref-effecttest" class="csl-entry">

<span class="csl-left-margin">\[10\]
</span><span class="csl-right-inline">Effect contributors. TestClock.
<https://effect.website/docs/v4/testing/testclock>. Official
documentation; accessed 7 December 2026; v4 API.</span>

</div>

<div id="ref-rxjsmarble" class="csl-entry">

<span class="csl-left-margin">\[11\]
</span><span class="csl-right-inline">RxJS contributors. Testing RxJS
code with marble diagrams.
<https://github.com/ReactiveX/rxjs/blob/master/apps/rxjs.dev/content/guide/testing/marble-testing.md>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-sinon" class="csl-entry">

<span class="csl-left-margin">\[12\]
</span><span class="csl-right-inline">Sinon.JS contributors. FakeTimers:
Fake timers for JavaScript. <https://github.com/sinonjs/fake-timers>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-goldstein2018" class="csl-entry">

<span class="csl-left-margin">\[13\]
</span><span class="csl-right-inline">R. Goldstein, A. Khan, O. Dalle,
and G. Wainer. Multiscale representation of simulated time.
*SIMULATION*, vol. 94, no. 6, pp. 519–558, 2018.
<https://doi.org/10.1177/0037549717726868>.
<https://damassets.autodesk.net/content/dam/autodesk/research/publications-assets/pdf/multiscale-representation-of-simulated.pdf>.
Publisher metadata cross-checked; online 28 September 2017, issue June
2018.</span>

</div>

<div id="ref-omnetppsimtime" class="csl-entry">

<span class="csl-left-margin">\[14\]
</span><span class="csl-right-inline">OMNeT++ contributors. Simulation
manual: Simulation time.
<https://doc.omnetpp.org/manual/ch-simple-modules>. Official
documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-lee2010" class="csl-entry">

<span class="csl-left-margin">\[15\]
</span><span class="csl-right-inline">E. A. Lee and S. Tripakis. Modal
models in Ptolemy. *3rd international workshop on equation-based
object-oriented modeling languages and tools*, vol. 47, pp. 11–21,
Linkoping University Electronic Press, 2010.
<https://ptolemy.berkeley.edu/projects/chess/pubs/700/paper.pdf>.
Publisher record 47:2 and author-hosted paper verified.</span>

</div>

<div id="ref-simpy" class="csl-entry">

<span class="csl-left-margin">\[16\]
</span><span class="csl-right-inline">SimPy contributors. Time and
scheduling.
<https://simpy.readthedocs.io/en/latest/topical_guides/time_and_scheduling.html>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-javapool" class="csl-entry">

<span class="csl-left-margin">\[17\]
</span><span class="csl-right-inline">Oracle.
ScheduledThreadPoolExecutor.
<https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ScheduledThreadPoolExecutor.html>.
Java SE 8 API specification; accessed 7 December 2026.</span>

</div>

<div id="ref-libuvtimers" class="csl-entry">

<span class="csl-left-margin">\[18\]
</span><span class="csl-right-inline">libuv contributors. Uv_timer_t:
Timer handle. <https://docs.libuv.org/en/v1.x/timer.html>. Official v1.x
documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-linuxclocks" class="csl-entry">

<span class="csl-left-margin">\[19\]
</span><span class="csl-right-inline">Linux man-pages project.
<span class="nocase">clock_getres(2)</span>,
<span class="nocase">clock_gettime(2)</span>, and
<span class="nocase">clock_settime(2)</span>.
<https://www.man7.org/linux/man-pages/man2/clock_gettime.2.html>. Linux
man-pages 6.19; accessed 7 December 2026.</span>

</div>

<div id="ref-systemd" class="csl-entry">

<span class="csl-left-margin">\[20\]
</span><span class="csl-right-inline">systemd contributors.
<span class="nocase">systemd.timer</span>: Timer unit configuration.
<https://freedesktop.org/software/systemd/man/latest/systemd.timer.html>.
Official documentation displaying systemd 262; accessed 7 December
2026.</span>

</div>

<div id="ref-foundationdb" class="csl-entry">

<span class="csl-left-margin">\[21\]
</span><span class="csl-right-inline">FoundationDB contributors.
Simulation and testing.
<https://apple.github.io/foundationdb/testing.html>. Official
documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-utting2012" class="csl-entry">

<span class="csl-left-margin">\[22\]
</span><span class="csl-right-inline">M. Utting, A. Pretschner, and B.
Legeard. A taxonomy of model-based testing approaches. *Software
Testing, Verification and Reliability*, vol. 22, no. 5, pp. 297–312,
2012. <https://doi.org/10.1002/stvr.456>.
<https://researchcommons.waikato.ac.nz/entities/publication/eb140299-43b5-4d35-8aae-5fcd8d519b90>.
Published online 12 April 2011; issue published August 2012.</span>

</div>

<div id="ref-chen1998" class="csl-entry">

<span class="csl-left-margin">\[23\]
</span><span class="csl-right-inline">T. Y. Chen, S. C. Cheung, and S.
M. Yiu. Metamorphic testing: A new approach for generating next test
cases. Department of Computer Science, The Hong Kong University of
Science; Technology, HKUST-CS98-01, 1998.
<https://www.cse.ust.hk/~scc/publ/CS98-01-metamorphictesting.pdf>. A
copy was deposited as arXiv:2002.12543 in 2020; the technical report is
dated 1998.</span>

</div>

<div id="ref-lamport1996" class="csl-entry">

<span class="csl-left-margin">\[24\]
</span><span class="csl-right-inline">L. Lamport. Refinement in
state-based formalisms. Digital Equipment Corporation, Systems Research
Center, 1996-001, 1996.
<https://lamport.azurewebsites.net/pubs/refinement.pdf>. Dated 18
December 1996; PDF copyright is 1997.</span>

</div>

<div id="ref-ecma2026promises" class="csl-entry">

<span class="csl-left-margin">\[25\]
</span><span class="csl-right-inline">Ecma International. ECMAScript
2026 language specification: Control abstraction objects. 2026.
<https://tc39.es/ecma262/2026/multipage/control-abstraction-objects.html>.
Promise objects and jobs; accessed 7 December 2026.</span>

</div>

<div id="ref-htmltimers" class="csl-entry">

<span class="csl-left-margin">\[26\]
</span><span class="csl-right-inline">WHATWG. HTML living standard:
timers.
<https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#timers>.
Living Standard; accessed 7 December 2026.</span>

</div>

<div id="ref-nodeTimers" class="csl-entry">

<span class="csl-left-margin">\[27\]
</span><span class="csl-right-inline">Node.js contributors. Timers:
<span class="nocase">Node.js</span> v24.22.3 documentation.
<https://nodejs.org/download/release/v24.22.3/docs/api/timers.html>.
Version-pinned official API documentation; accessed 7 December
2026.</span>

</div>

<div id="ref-ecma2026numbers" class="csl-entry">

<span class="csl-left-margin">\[28\]
</span><span class="csl-right-inline">Ecma International. ECMAScript
2026 language specification: ECMAScript data types and values. 2026.
<https://tc39.es/ecma262/2026/multipage/ecmascript-data-types-and-values.html>.
Number type and Number::add; accessed 7 December 2026.</span>

</div>

<div id="ref-ieee754" class="csl-entry">

<span class="csl-left-margin">\[29\]
</span><span class="csl-right-inline">IEEE. IEEE standard for
floating-point arithmetic. IEEE Std 754-2019, 2019.
<https://standards.ieee.org/ieee/754/6210/>. IEEE Std 754-2019; official
metadata accessed 7 December 2026.</span>

</div>

<div id="ref-goldberg1991" class="csl-entry">

<span class="csl-left-margin">\[30\]
</span><span class="csl-right-inline">D. Goldberg. What every computer
scientist should know about floating-point arithmetic. *ACM Computing
Surveys*, vol. 23, no. 1, pp. 5–48, 1991.
<https://doi.org/10.1145/103162.103163>.
<https://docs.oracle.com/cd/E19957-01/806-3568/ncg_goldberg.html>.
Original article March 1991; URL is an edited reprint in Oracle’s
Numerical Computation Guide.</span>

</div>

<div id="ref-strykermetrics" class="csl-entry">

<span class="csl-left-margin">\[31\]
</span><span class="csl-right-inline">Stryker Mutator contributors.
Mutant states and metrics.
<https://stryker-mutator.io/docs/mutation-testing-elements/mutant-states-and-metrics/>.
Official metric definitions and treatment of timeouts and errors.</span>

</div>

<div id="ref-domAbort" class="csl-entry">

<span class="csl-left-margin">\[32\]
</span><span class="csl-right-inline">WHATWG. DOM living standard:
Aborting ongoing activities.
<https://dom.spec.whatwg.org/#aborting-ongoing-activities>. AbortSignal
state and abort-event dispatch algorithms.</span>

</div>

<div id="ref-apackorderings" class="csl-entry">

<span class="csl-left-margin">\[33\]
</span><span class="csl-right-inline">apack-orderings contributors.
<span class="nocase">apack-orderings</span>: Source and documentation.
<https://github.com/spankyed/apack-orderings/tree/65dda86e8e69679dd420ed32d8c3b5df171cbe2c>.
Current default branch verified by git ls-remote; interface and source
inspected at the pinned commit.</span>

</div>

<div id="ref-sinonPinned" class="csl-entry">

<span class="csl-left-margin">\[34\]
</span><span class="csl-right-inline">Sinon.JS contributors. FakeTimers
15.5.0: Source and documentation.
<https://github.com/sinonjs/fake-timers/tree/98201ac58e7ee89b7d0bb2c6617c4ec711f64db9>.
Release tag and integrity-pinned npm source inspected; revision
98201ac58e7ee89b7d0bb2c6617c4ec711f64db9.</span>

</div>

<div id="ref-nodeHrtime" class="csl-entry">

<span class="csl-left-margin">\[35\]
</span><span class="csl-right-inline">Node.js contributors. Process:
Process.hrtime.bigint(), node.js v24.22.3 documentation.
<https://nodejs.org/download/release/v24.22.3/docs/api/process.html#processhrtimebigint>.
Primary versioned documentation; nanosecond BigInt observation and
subtraction verified.</span>

</div>

</div>
