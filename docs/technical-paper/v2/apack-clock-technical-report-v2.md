# What a Virtual Clock Must Preserve

## Numerical Contracts and Conformance for JavaScript Time Services

Angel J Santiago

Research draft v2.0. 7 December 2026. Not peer reviewed.

## Abstract

A virtual clock is faithful only relative to the temporal contract and source information it promises to preserve. Deterministic callbacks and shared production code are insufficient: numerical deadline construction, observation, advancement, and resource ownership can each change a program's behavior. This report develops a contract-oriented account of JavaScript time services and evaluates three apack-clock profiles: Number duration scheduling, Number scheduling with retained wall deadlines, and experimental exact-duration scheduling. We distinguish eligibility, arbitration, and progression; give counterexamples to two rounded-observation designs that would promise unconditional fractional duration completion; and show how active-target advancement and exact-duration arithmetic make different coherent choices. Short proofs establish limits on recovering historical wall crossings, stability of admitted priority, and conditions for first eligible advancement. Independent rational checks, pinned historical witnesses, lifecycle probes, and current implementation tests support a reproducible conformance method. At the examined revision, 390 Node tests pass; 7,995 arithmetic checks and 392 boundary certificates agree with independent oracles. The historical defects selected for reproduction are repaired. Remaining evidence and documentation limitations are reported separately. The contribution is a specification and conformance case study, informed by close precedents in simulation and injectable time services, rather than a new general scheduling algorithm or a proof of the entire implementation.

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

The resulting research question is not whether floating point should
always be replaced. It is how a service states its arithmetic and source
obligations, and how a virtual environment demonstrates that it
preserves them.

## Scope and evidence

The source cutoff is commit `eaf482a`, the merge of PR \#20 and the
default-branch head when the investigation began. Its tree is identical
to PR head `438949b`. Appendix A supplies the full identifiers. An
isolated checkout was inspected and executed without tracked
modifications. The first report’s latest revision, `f2c741c`, is now a
historical comparison, not the current implementation
\[[4](#ref-apackpr20)\].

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

Here $\oplus$ denotes ordinary rounded Number addition. Public timing
parameters remain Numbers in all profiles. The exact profile therefore
changes arithmetic after input conversion, not the caller’s evaluation
of an expression such as `0.1 + 0.2` \[[3](#ref-apackcontract)\].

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

| Law                                  | Required qualification                                                                          |
|:-------------------------------------|:------------------------------------------------------------------------------------------------|
| Eligibility safety                   | Use the profile’s authoritative domain, not an approximate display                              |
| At-most-once and cancellation safety | Cancellation precedes dispatch; callback bodies may independently schedule new entries          |
| Stable admitted priority             | Keys and relevant future observations are coupled                                               |
| Duration isolation                   | Wall observations do not construct or move stored duration due values                           |
| Advance completeness                 | Successful finite servicing, admitted endpoint, no interruption of the promised active interval |
| First crossing                       | Monotone predicate, specified representable domain and source trajectory                        |
| Zero-span identity                   | Preserve the future mapping, not only the immediate reading                                     |
| Exact partition endpoint             | Equal sums of embedded inputs; trace equality requires more                                     |
| Cleanup and ownership                | Supported source behavior and reconciliation boundaries                                         |
| Conditional progress                 | Source delivery, callbacks, microtasks, and reconciliation eventually make progress             |

A `maxSteps` limit counts dispatched callbacks. It cannot preempt a
callback that never returns, arbitrary unbounded Promise activity, or
every possible internal retry. These environmental limits should be
carried into any reusable conformance profile.

# 10. Implementation evidence and historical counterexamples

## Fresh current-source results

All local executions use Linux x64, Node v24.22.3, and Python 3.12.16.
The complete command and environment records are in the evidence
package. The repository suite reports 390 passing tests and six skipped
tests. Both TypeScript configurations, build, package check,
installed-tarball smoke check, package lint, and workflow check pass.
Local Playwright browser executables are absent, so browser execution is
not attributed to this environment.

| Independent check                    | Fresh result and scope                                    |
|:-------------------------------------|:----------------------------------------------------------|
| Exact embeddings                     | 1,551 finite inputs agree with rational oracle            |
| Nearest-even projection              | 3,222 coordinates agree                                   |
| Downward projection                  | 3,222 coordinates agree                                   |
| Number first-boundary certificates   | 392 agree, across both Number drivers                     |
| Historical numerical/order witnesses | Bad results reproduced; selected current repairs verified |
| Reentrant ownership stress           | 15,000 pulses per profile complete with bounded stack     |
| Native/fallback process delivery     | 30 subprocess cases pass                                  |
| External orderings comparison        | Two version-pinned finite workloads; scope below          |

The arithmetic corpus includes exponent transitions, subnormals, signs,
cancellation, ties, extreme finite values, and seeded inputs. Some
helper-only stress coordinates exceed the accepted public monotonic
range; their success is robustness evidence for the helper, not an
expansion of the public contract. None of these finite counts
constitutes exhaustive binary64 coverage.

The fresh all-profile mutation run was interrupted after its last
progress report recorded 466 of 1,971 tested mutants, two survivors, and
43 timeouts. No completed aggregate score is reported. Targeted Stryker
diagnostics identify both survivors as semantically equivalent under the
supported contract. Changing the default controller’s initial `rearm`
from `false` to `true` survives 75 covering tests and a full 390-test
activation: ordinary reconciliation overwrites it before any read, while
nested reconciliation writes `true` itself. Removing the outer
suspension check from the deadline controller’s reconciliation guard
survives 139 covering tests; the paused-state invariant and the inner
suspension check prevent source reads or registrations in either
version. The second diagnostic kills the other nine mutations of that
guard. These scoped scores are not whole-library scores, and the
remainder of the aggregate run is unclassified. Equivalent-mutant
accounting remains to be completed before claiming a fresh 100% gate;
these two witnesses do not establish runtime defects.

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

## Ecosystem comparison with explicit scope

The clock repository contains a local expected-trace fixture labeled for
`@apackdev/orderings`; it does not import that implementation. We
therefore ran an external comparison at orderings commit `65dda86`, its
verified default-branch head (full identifier in Appendix A). With
aligned zero origins, a workload combining immediate callbacks,
microtasks, fractional waits, and sleep matches across orderings and all
three clocks. The motivating compound/nested cancellation workload
matches orderings and the two Number profiles, while the exact profile
intentionally differs. Each scenario explores one timer-lane execution
\[[32](#ref-apackorderings)\].

This is evidence about two common-fragment programs, not proof of all
shared-interface traces or of orderings’ interleaving algorithm. It
excludes wall deadlines, wall changes, suspension, host jitter, and
uncontrolled external lanes. A fixture with wall origin 1000 cannot
establish literal parity with an external clock whose `now()` starts at
zero without an explicit mapping.

# 11. Algorithmic and practical costs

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

## Exploratory measurements on the current source

The report’s new kernel benchmark uses synthetic ordinary Number
sources, no actual timer delays, three warm-up rounds, nine measured
rounds, rotated profile order, and explicit GC before workloads. It
imports unmodified source; source-loading time is excluded. The read
workload advances raw input by $1/1024$ per call.
Registration/cancellation creates 20,000 waits and cancels alternate
entries. Dispatch pre-registers 10,000 equal-time waits and manually
services FIFO turns; harness overhead is included. These are narrow
microbenchmarks, not real application throughput or host latency claims.

| Workload                                         | Default | Deadline | Exact |
|:-------------------------------------------------|--------:|---------:|------:|
| 100,000 active reads, median ms                  |    3.15 |     3.53 | 72.11 |
| 20,000 registrations + 10,000 cancels, median ms |    7.11 |     7.53 | 16.04 |
| 10,000 due callbacks, median ms                  |    4.18 |     5.81 | 18.69 |
| 50,000 retained waits, median heap delta MiB     |    5.74 |     6.12 | 13.36 |
| Runtime concatenation gzip bytes                 |   4,347 |    7,276 | 9,476 |

Timing ranges are retained in the raw artifact: for example, exact reads
span 62.40–140.77 ms, while default reads span 2.73–6.62 ms. These
samples are not independent process-level trials and do not establish
statistical confidence intervals. Memory figures are five GC-separated
retained-heap deltas without retaining returned cancel handles. Gzip
figures come from the package check’s level-9 concatenation of emitted
runtime modules, not a minified or tree-shaken application bundle.
Testing-module size is separate and does not include its transitive
runtime dependencies.

The current exact representation has measurable costs in these
workloads, especially read conversion. This supports leaving
representation optimization as measured engineering work. It does not
determine whether those costs matter in a particular application or
justify substituting a faster representation without a
semantics-preserving argument. No old prototype ratios or third-party
performance comparisons are used.

# 12. Implications, limitations, and research direction

## Choosing a profile is part of program meaning

For ordinary duration-based application code, the default profile has
the smallest capability and runtime footprint. The deadline profile adds
retained wall targets while preserving the Number duration contract. It
shares abstract duration laws and ideal-driver behavior with the
default, but its reuse of covering timers permits different concrete
wake plans under arbitrary host deliveries. The exact profile is useful
when exact sums of supplied binary64 durations and sub-ULP scheduling
are part of the model. Its public Number readings are observations
rather than complete scheduling state.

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
in the canonical contract. The separate issues assessment also records
verification limitations and recommended evidence improvements rather
than relabeling intentional profile differences as defects.

The study examines one library family on one local Node/V8 environment.
Local browser binaries were unavailable. Remote CI results have separate
timestamps and provenance. Numerical corpora are finite and partly
adversarial rather than probabilistic samples; their passing counts have
no general failure-rate interpretation. The implementation and its
specification coevolved, so independent rational arithmetic and
declarative models reduce correlated error without eliminating it.
Bounds, environmental assumptions, and model quotients have not been
mechanically proved against all source transitions.

The literature review is focused rather than exhaustive. External
systems were compared through primary documents, except for the two
explicitly versioned orderings experiments. Different documented clock
policies are not counted as defects. Benchmark workloads are synthetic,
and the current representation’s costs cannot be extrapolated to all
engines or realistic workloads without further study.

## Toward a research paper

An archival paper would be strengthened most by an independently
specified executable contract shared across implementations, an
auditable refinement mapping, and a multi-system conformance evaluation
within each system’s supported features. A mechanized proof of one
central boundary property would be more useful than ornamental formalism
covering the whole API. Broader workload and engine measurements would
make representation tradeoffs actionable.

Promising narrower questions include automatic generation of
rounding-boundary witnesses; trace relations that account for source
adapters; sound abstractions for bounded clock exploration; and compact
exact representations whose projection and admission operations are
independently certified. These are research directions, not claims that
this implementation has already solved them.

# 13. Conclusion

A faithful virtual clock preserves a declared relationship among
observations, eligibility, arbitration, progression, and owned execution
resources. Exactness is one possible arithmetic commitment; it does not
replace a source contract or supply missing historical information. The
three apack-clock profiles make these choices explicit enough to
compare: Number deadline construction with active-target advancement,
retained wall targets with deterministic admission, and exact-duration
construction with exact increments.

The strongest lesson is methodological. Specify the law independently,
identify the representation and observation boundary on which it
depends, and verify that boundary with evidence that does not repeat the
same implementation decision. The repaired historical examples show why
those obligations must remain separate. The current implementation and
artifacts provide a useful basis for that study, with finite evidence
and remaining limitations stated alongside the results.

# Appendix A. Reproducibility and evidence ledger

## Source identities

| Role                         | Full revision                              |
|:-----------------------------|:-------------------------------------------|
| Current clock cutoff         | `eaf482aba9478f06b5d1dfe776031f4682aa3807` |
| Identical-tree PR \#20 head  | `438949b664992d2ddd8053f8d302c6357e2227a3` |
| Current source tree          | `8a45dbc0eabb3b5698a5b000985b22d814b38e9d` |
| Early queue/boundary witness | `a0825f0e26c5371e9df4cd1bdf93a52a3609fe8f` |
| Historical reanchor witness  | `f2c741cb6016c4bec458f37efcdc1d5082bf5851` |
| Orderings comparison         | `65dda86e8e69679dd420ed32d8c3b5df171cbe2c` |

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

From the delivered report directory, with clean checkouts at the listed
revisions:

``` sh
python scripts/run_numerical.py /path/to/apack-clock

node scripts/historical-witnesses.mjs \
  /path/to/apack-clock /path/to/expendable-snapshots \
  evidence/historical-witnesses.json

node scripts/orderings-comparison.mjs \
  /path/to/apack-clock /path/to/apack-orderings \
  evidence/orderings-comparison.json

node --expose-gc scripts/kernel-benchmark.mjs \
  /path/to/apack-clock evidence/kernel-benchmark.json

APACK_REPORT_REPO=/path/to/apack-clock \
  python scripts/run-current-gates.py

python build_report.py
```

Install the clock repository’s locked development dependencies before
running its gates. The standalone numerical, historical, and ecosystem
probes require no npm dependencies beyond the checked source and a
suitable Node runtime. Detailed lifecycle and subprocess commands are
recorded in `REPRODUCING.md`; raw logs and exit codes accompany the
result JSON.

## What each artifact supports

| Artifact                             | Supported claim                                                                                     |
|:-------------------------------------|:----------------------------------------------------------------------------------------------------|
| `evidence/numerical/`                | Exact arithmetic corpus, forward boundary certificates, profile differences, source-adapter witness |
| `evidence/historical-witnesses.json` | Historical failures and current counterpart outcomes, with source hashes                            |
| `evidence/implementation/`           | Current gate exits, lifecycle witnesses, process-liveness cases, CI and mutation provenance         |
| `evidence/orderings-comparison.json` | Two aligned-origin external runtime comparisons                                                     |
| `evidence/kernel-benchmark.json`     | All exploratory samples, workload sizes, environment, timing ranges                                 |
| `evidence/prior-art/`                | Verified primary-source metadata, URLs, relevant sections, and comparison scope                     |
| `implementation-issues.md`           | Current confirmed issues distinguished from policy choices and evidence gaps                        |

Passing an expected-defect witness verifies its reproduction, not the
old implementation. A partial mutation run is not a completed score. A
remote job result is not a local rerun. These distinctions are part of
the evidence format.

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

<div id="ref-apackorderings" class="csl-entry">

<span class="csl-left-margin">\[32\]
</span><span class="csl-right-inline">apack-orderings contributors.
<span class="nocase">apack-orderings</span>: Source and documentation.
<https://github.com/spankyed/apack-orderings/tree/65dda86e8e69679dd420ed32d8c3b5df171cbe2c>.
Current default branch verified by git ls-remote; interface and source
inspected at the pinned commit.</span>

</div>

</div>
