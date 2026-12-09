# What a Virtual Clock Must Preserve

## Contracts and Conformance for JavaScript Time Services

Angel J Santiago

Research draft v3.5. 9 December 2026. Not peer reviewed.

## Abstract

A virtual clock is faithful only relative to the temporal contract and source information it promises to preserve. Deterministic callbacks and shared production code are insufficient: numerical deadline construction, observation, advancement, and resource ownership can each change a program's behavior. This report develops a contract-oriented account of JavaScript time services and evaluates three apack-clock profiles: Number-based duration scheduling, its extension to retained wall deadlines, and experimental exact-duration scheduling. We distinguish eligibility, arbitration, and progression, and make explicit the observation protocol through which source information becomes scheduling authority. Short proofs establish limits on recovering historical wall crossings, stability of admitted priority, and conditions for first eligible advancement. A controlled resumption study shows how observation policy changes retained eligibility even with identical arithmetic and prescribed source histories. Independent rational oracles and recorded source reads check numerical boundaries and operation-level obligations. A composed retry client exercises 112 schedules across four finite models, while 128 programs compare a bounded common contract across five timing environments. Performance measurements separate timer-plan quality, synchronous promotion latency, and the costs of exact representation. The contribution is a specification and conformance case study grounded in established simulation and injectable-time practice. It offers a method for checking both how a time service acquires information and what it does with that information.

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

These decisions depend on an observation protocol: which operations
consult a source, which may defer consultation, and what a sample makes
persistent. Equal source trajectories need not produce equal admission
histories when these protocols differ. Resource ownership cuts across
all three decisions. Cancellation, suspension, closure, and reentrant
source calls must keep scheduled work and its delivery resources
consistent with the clock’s lifecycle. We use *virtual clock* in the
testing-library sense of a controllable time service. Simulation
research also distinguishes simulated, logical, and virtual event times;
those terms carry meanings beyond this use
\[[1](#ref-goldsteintaxonomy2017)\].

apack-clock exposes these choices through a small JavaScript interface.
Consumers receive time readings and scheduling operations; a separate
controller owns suspension, resumption, and closure. Its three profiles
each have a companion `TestClock` that drives the production controller
\[[2](#ref-apackclock), [3](#ref-apackcontract)\]. Sharing that
controller removes duplicated scheduling logic. It leaves a separate
question: does the test driver supply the right observations at the
right points in the execution?

## 1.1 When arithmetic changes the program

Choose `TestClock` from the testing entry point for the profile being
examined. Start with a fresh driver at elapsed zero:

``` typescript
const testClock = new TestClock({ wall: 0 })
const { clock } = testClock
const trace: string[] = []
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
produces `['nested', 'compound']`. Ordinary Number construction rounds
the two duration deadlines onto the same value, so the earlier
scheduling ticket wins. Exact construction preserves a strictly earlier
deadline for the nested sum of the two supplied binary64 inputs. The
choice of arithmetic changes which callback is cancelled.

Both outcomes follow their respective contracts. To substitute one
timing environment for another, we therefore need to know which
arithmetic and source properties the application relies on. Matching
method names cannot establish that relationship.

## 1.2 Conformance, adequacy, and usability

Three questions guide the analysis. **Conformance** asks whether an
implementation satisfies its specified behavior. **Adequacy** asks
whether that behavior preserves the obligations an application needs.
**Usability** asks whether the interface makes those obligations easy to
express and misuse apparent. A coherent policy can still be awkward or
unsuitable for an application; documenting it does not settle those
questions.

A duration-based retry client should express a timeout as `sleep(d)` or
`after(d)`. An expiry tied to the time of day should retain its absolute
target. The application’s lifecycle owner should decide when its shared
temporal domain pauses or closes. These choices let consumers express
their requirements without knowing the scheduler’s numerical
representation. Selecting the exact profile remains a semantic decision:
callers can still round an input before passing it to the clock.

A faithful test environment must preserve the application decisions
covered by its temporal contract. The scheduler, its time sources, and
the driver that advances them all contribute to that behavior. We
examine their interaction through controlled source histories, numerical
boundary checks, a composed request client, and comparison with an
independently designed clock.

## 1.3 Scope and contribution

The report develops a family of temporal contracts, explains numerical
and information limits through small counterexamples, and evaluates a
conformance method across three clock profiles and two other timing
environments. The proofs concern explicitly stated models and
assumptions. Executable checks test the implementations within declared
input and execution domains. Appendix A identifies the source revisions,
environments, scripts, and evidence for each result.

The aim is a method that other implementers can use: state the clock’s
laws, identify the source information and numerical operations on which
they depend, and check those boundaries independently. The related work
situates this method within established simulation, injectable-time, and
verification practice.

# 2. Related work and intellectual context

Injectable time services are established practice. .NET `TimeProvider`
combines date/time readings, timestamp measurement, and timer creation,
with `FakeTimeProvider` for controlled tests. Its optional automatic
advancement illustrates a deliberate choice about whether reading the
clock can change its trajectory \[[4](#ref-dotnettime),
[5](#ref-dotnettesting)\]. Twisted’s `IReactorTime` joins readings and
delayed calls; `task.Clock` supplies deterministic advancement
\[[6](#ref-twistedtime), [7](#ref-twistedclock)\]. Effect integrates
clock and test-clock services with its effect runtime; the inspected v4
API includes BigInt nanosecond readings \[[8](#ref-effectclock),
[9](#ref-effecttest)\]. Each brings the observation of time and the
execution of timed work under a common abstraction.

RxJS schedules observable computations through schedulers and supplies a
`TestScheduler`; its guide explains the limits of virtualizing
Promise-based activity \[[10](#ref-rxjsmarble)\]. Sinon fake-timers
supports isolated clocks as well as global installation. Its
asynchronous stepping operations allow Promise activity between timers
\[[11](#ref-sinon)\]. These systems provide close precedents for
controlled time, with different interfaces and execution contracts from
apack-clock’s ordinary callbacks.

Goldstein, Khan, Dalle, and Wainer make the relationship between
internal time and model behavior explicit in *Multiscale Representation
of Simulated Time*. Their representation lets models retain their chosen
temporal precision when composed with models operating at other scales.
They distinguish the simulator’s internal coordinate from the time
perceived by each model, and distinguish exact accumulation from
advancement that preserves a perceived increment
\[[12](#ref-goldstein2018)\]. This provides a numerical precedent for
treating advancement as part of a model’s semantics.

OMNeT++ provides another close precedent: authoritative `SimTime` values
use decimal fixed-point storage with a shared scale, while conversion to
`double` can lose precision. Its configured decimal quantum and bounded
integer representation differ from the binary64 millisecond lattice
examined here. Both designs separate the value used for scheduling from
an approximate observation of that value \[[13](#ref-omnetppsimtime)\].
In Ptolemy, Lee and Tripakis describe timed actors, suspension,
expiration-preserving transitions, and superdense time. A model-time
coordinate paired with a microstep distinguishes reactions at one time.
apack-clock’s scheduling ticket serves a different purpose: it breaks
ties when entries enter the admitted order \[[14](#ref-lee2010)\].

Stable event ordering also has a long history. SimPy processes
equal-time events deterministically using increasing identifiers and a
timestamp/identifier queue \[[15](#ref-simpy)\]. Java’s scheduled
executor specification distinguishes eligibility from actual
commencement, promises FIFO enabling for equal execution times, and
discusses retention of cancelled tasks \[[16](#ref-javapool)\]. libuv
defines timers against an event loop’s sampled notion of current time
\[[17](#ref-libuvtimers)\]. Together, these systems illustrate why
eligibility, delivery, ordering, and resource cost need separate
treatment.

Resumption policies expose a further distinction. Quartz applies
missed-fire handling when paused triggers resume, but defers that
handling when the scheduler restarts from standby. In its inspected
RAMJobStore implementation, trigger resumption reads wall time and
applies the configured policy before returning the trigger to its
scheduling queue \[[18](#ref-quartzresume), [19](#ref-quartzram)\].
APScheduler’s inspected asynchronous scheduler instead queues processing
on the event loop; that processing subsequently reads wall time
\[[20](#ref-apschedulerresume)\]. These are source-level precedents, not
cross-system executions of our experiment. Their missed-fire rules
differ from apack-clock’s retained eligibility, but both immediate
reconciliation and deferred observation are deliberate contracts. libuv
likewise caches its notion of current time and provides a separate
refresh operation \[[21](#ref-libuvloop)\]. No universal scheduling rule
requires every public operation to obtain a fresh sample.

Operating systems expose distinct clock domains. Linux distinguishes
clocks whose accounting does or does not include system suspension;
systemd distinguishes monotonic and calendar timers
\[[22](#ref-linuxclocks), [23](#ref-systemd)\]. An application-level
pause adds another policy: monotonicity alone says nothing about which
intervals count. FoundationDB’s deterministic simulation reuses
production execution machinery while controlling machines, networking,
time, and failure injection \[[24](#ref-foundationdb)\]. Its
whole-system reproducibility depends on that breadth of control. An
injected clock controls one part of such an environment.

The adequacy of simulated-time testing has also been studied directly.
Blom et al. examine host-based testing with TTCN-3, where simulation,
instrumentation, and execution on a different platform can distort
timing. Their framework coordinates the logical time of the system and
tester under stated assumptions about computation, communication, and
external delays. It addresses behavioral timing requirements, such as
how a system reacts when a stimulus fails to arrive before a timeout;
latency and throughput require a different assessment
\[[25](#ref-blom2008)\]. The connection to this report is the need to
preserve the temporal distinctions on which an application’s decisions
depend.

Hessel et al. give environmental assumptions a formal role in testing
real-time systems with UPPAAL. Their relativized timed input/output
conformance relation compares an implementation with its specification
under an explicit environment model \[[26, sec. 3](#ref-hessel2008)\].
For a time service, those assumptions include the source readings,
delivery opportunities, and lifecycle actions admitted by its contract.

The verification methods have equally clear precedents. Model-based
testing derives tests from models; metamorphic testing relates
executions when an ordinary oracle is inadequate; and refinement
connects an implementation’s behavior to an abstract specification
\[[27](#ref-utting2012)–[29](#ref-lamport1996)\].

# 3. Time domains and a small operational model

## 3.1 Sources, observations, and owners

The service reads raw monotonic time $r$ and raw wall time $w$ through
separate source calls. The calls are ordered; the samples need not be
physically simultaneous. An ordinary monotonic source must return
finite, nondecreasing binary64 milliseconds, with finite differences
between observed values. Negative origins are permitted. The wall source
may jump or become non-finite. Timer delivery is deferred and may be
early, late, or stale; turn requests are deferred and FIFO. The source
contract permits specified controller reentry during timer,
cancellation, and turn registration, but excludes arbitrary controller
mutation inside source readers \[[3](#ref-apackcontract)\].

Three objects must be distinguished. *Source behavior* describes the
values the environment makes available, whether as a time-dependent
trajectory or as responses to ordered reads. The *source-read trace*
records which reads the service actually performs, their results, and
their placement among other operations. The *program-observable trace*
contains the readings, callback identities, settlements, or resource
effects selected for comparison. Fixing a wall trajectory does not fix
the source-read trace: public operations and servicing decisions
determine when the service consults it. Equal current readings, or equal
collections of samples without their ordering, do not establish equal
admission histories.

The consumer receives `now`, `monotonic`, `after`, and `sleep`, plus
`until` in the deadline profiles. The owner controls `suspend`,
`resume`, and `close`. Lifecycle authority thus belongs to the owner.
Confining access to ambient global timers remains the surrounding
program’s responsibility.

ECMAScript specifies Promise reaction jobs; the host defines task and
microtask processing. HTML and Node timer APIs do not promise exact
physical delivery times
\[[30](#ref-ecma2026promises)–[32](#ref-nodeTimers)\]. Blom et al.’s
simulated-time semantics advances only when all components are idle and
no messages or timeout events remain to be processed at the current
simulated time \[[25, sec. 3](#ref-blom2008)\]. The test driver here
allows already-queued native reactions to settle between callbacks; this
limited barrier cannot resolve an external Promise or bring an infinite
microtask chain to rest.

The observed wall value $S$ retains the greatest finite wall value seen.
A wall observation fails until the first finite reading; afterward,
backward or non-finite readings do not reduce $S$. This high-water
policy makes observed deadline eligibility stable, but also preserves
forward errors. If an erroneous reading advances $S$ by a day,
correcting the source can leave `now()` on a day-long plateau.
Applications that need corrected civil time must account for this
policy. A wall deadline here denotes an absolute millisecond target;
recurring calendar rules and time zones lie outside the interface.

## 3.2 State and transitions

Use a state

$$\Sigma=(\pi,B,R,s,S,C,U,Q,j,L,H).$$

The profile $\pi$ fixes the numerical, observation, and admission rules.
The anchors $B,R$ define active time, and $s$ records whether and where
it is suspended. The observed wall value is $S$, and $C$ is the previous
observation boundary. Unresolved wall deadlines belong to $U$; admitted
entries belong to $Q$; and $j$ supplies scheduling tickets. Finally, $L$
records lifecycle and sleep settlement, while $H$ records timer and turn
ownership. A virtual driver adds an exact progression coordinate $T$, a
wall anchor, an operation endpoint, and a stepping guard. These
components describe the model without prescribing an object layout.

Each entry has an identifier, callback, status, and priority. An
admitted entry’s key is $(q,j)$, where $q$ is its effective due value in
the profile’s active-time domain. Unresolved deadlines retain a wall
target and registration ticket. These priorities can be implemented with
a sorted set, a tree, or heaps.

The principal transitions are:

- **Register duration:** validate, construct a due value with the
  selected arithmetic, and admit the entry.
- **Register wall deadline:** validate the target and observe wall time,
  promoting existing reached targets. Admit the new entry if its target
  is at or below $S$; otherwise retain it in $U$.
- **Observe wall:** update $S$, promote reached targets, assign
  priority, and update $C$.
- **Service turn:** if open and active, select the least eligible
  admitted entry and remove it before invoking its callback. Dispatch at
  most one callback per turn and reconcile afterward.
- **Cancel:** retire an existing entry idempotently; reconcile if
  ownership or the next wake changes.
- **Suspend:** freeze active accounting, observe unresolved wall
  deadlines in the deadline-capable profiles, and disarm delivery.
- **Resume:** restore active accounting and, on an actual transition
  with unresolved wall deadlines, establish the required
  wall-observation checkpoint before requesting servicing.
- **Close:** retire pending work, settle pending sleeps, and release
  owned delivery resources.
- **Advance:** validate and freeze the profile-specific endpoint, then
  service the relevant crossings in order up to that endpoint.

Callbacks are external transitions: they may enqueue work, cancel it,
throw, or change lifecycle state. The model leaves these effects open so
that its reasoning includes reentrancy.

In the reviewed resumption contract, an open controller that actually
resumes with unresolved wall deadlines observes wall time and performs
the admission transitions required by the updated retained wall value
before returning. A queued turn or executing callback does not suppress
this checkpoint; scheduled callbacks remain deferred. The guarantee
concerns a supported, normally completing transition. Subsequent
reentrant cancellation or closure can retire entries admitted at the
checkpoint. Ordinary reconciliation reuses its wall sample, while
supported reentrant changes or external cancellation can require fresh
samples. Thus the contract does not impose a global count of exactly one
read. Resuming an already-running controller remains a no-op
\[[3](#ref-apackcontract)\].

**Definition (contract-relative conformance).** For a profile $\pi$ and
admitted environment $E$, specify which source and program events the
monitor observes. Trace safety requires every finite observed execution
prefix to be permitted by the profile specification under $E$.
Conformance also requires the profile’s conditional progress
obligations: finite-prefix inclusion alone would allow an implementation
to stop producing events prematurely. Progress depends on continued
servicing, source delivery, terminating callbacks and asynchronous work,
and the absence of an interrupting lifecycle action or exhausted
servicing budget (§9.1).

A deterministic virtual driver selects particular environments and
traces. It need not reproduce every late host delivery, and equality
with a real execution requires additional coupling assumptions. Section
9 identifies the observations used in each study. These are refinement
obligations; a proof that the source satisfies them for all executions
remains beyond the results established here.

# 4. Observation, eligibility, and information limits

## 4.1 Historical order from incomplete information

Let $r(t)=t$, with no suspension, and suppose the service observes only
$(r,w)=(0,0)$ and $(100,200)$. Let wall history A be $w(t)=t$ before
$t=25$ and $w(t)=t+100$ afterward. Let history B have the same jump at
$t=75$. Both histories are nondecreasing and produce the same sampled
endpoints. A wall target of 125 is crossed at 25 in A and 75 in B; an
active-duration threshold of 50 lies between these times.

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

The second sample still establishes that the wall target has been
reached. A deterministic policy can assign it priority relative to
active-duration work using the information available. The policy cannot
recover when the jump occurred. Dispatch is a further question: no
callback may have been serviced between the samples, even though both
thresholds were crossed.

## 4.2 When observation changes the program

The same source history can yield different eligibility histories when a
service samples it differently. Consider a controller with `until(100)`
pending and a duration turn already queued. The owner suspends it,
changes the raw wall from 0 to 200, resumes, and changes the wall back
to 0 before allowing the queued turn to run. All quantities are small
integers; rounding plays no part.

| Resumption rule                                     | Effect of the transient crossing                                         |
|:----------------------------------------------------|:-------------------------------------------------------------------------|
| Defer the wall read to the queued turn              | That turn reads 0; the wall deadline remains unresolved.                 |
| Observe and admit reached targets during resumption | Resumption reads 200; retained eligibility survives the correction to 0. |

Neither rule dispatches the callback inside `resume()`. The difference
is when information enters the service and becomes persistent. The
reviewed implementation adopts the second rule for both deadline-capable
profiles. It gives an actual resumption a stable observation obligation
even when unrelated work has already queued a turn. It cannot capture a
crossing that disappears before that checkpoint, and its retained-wall
policy also retains an erroneous forward sample. Applications must
choose that policy knowingly.

Experiment R compares the two rules at adjacent source revisions using
ordinary Number sources and passive read records. It crosses four
servicing states (idle, live queued turn, cancelled queued turn, and
executing callback) with three wall histories (below target, persistent
crossing, and transient crossing), in both deadline-capable profiles.
All 24 pairs, or 48 executions, satisfy their declared expectations.
Eighteen pairs differ in source-read traces; six differ in deadline
outcome, precisely the transient crossings in the three states that
defer observation under the earlier rule. Twelve pairs change reads
without changing the deadline outcome. No callback runs inline during
resumption; owned timers and turns each peak at one, and final cleanup
leaves no retained work or delivery resources.

Proposition 1 holds the observations fixed and varies the hidden
history. This experiment holds the prescribed history fixed and varies
the observation policy. Together they locate two different obligations:
a scheduler must reason correctly from the information it has, and its
public contract must say when it is obliged to obtain that information.
The experiment establishes this distinction for the stated finite cases,
not the universal superiority of immediate observation.

# 5. Numerical contracts across three profiles

## 5.1 Representation and arithmetic

Let $u=2^{-1074}$ milliseconds. Every finite binary64 input $x$ has an
exact integer embedding $E(x)=x/u$, identifying the two zero signs for
arithmetic. Let $\operatorname{RN}$ round a real value to binary64,
nearest with ties to even, and let $\operatorname{RD}$ round downward
with an explicitly stated overflow policy. For exact coordinates define
$P_N(T)=\operatorname{RN}(uT)$ and $P_D(T)=\operatorname{RD}(uT)$. Exact
embedding preserves the supplied binary64 input; it does not recover an
intended decimal rational
\[[33](#ref-ecma2026numbers)–[35](#ref-goldberg1991)\].

At fixed anchors, the Number active-time map is

$$M(r)=\min\{\operatorname{RN}(B+\operatorname{RN}(r-R)),r\}.$$

Every operation rounds separately; algebraic reassociation is not valid.
Let $\hat r$ and $\hat T$ be the current source coordinates while
running and the recorded suspension samples while paused. The Number
active reading is $M(\hat r)$. With anchors in exact units and the
current suspension state, the exact profile has

$$A(T)=B+\hat T-R.$$

Its public `monotonic()` is $P_N(A)$, while duration construction and
eligibility use $A$ itself. `elapsed()` observes total virtual time,
including suspended spans; it is not the active-time reading after a
pause. Thus $T$ may advance while $\hat T$ and active time remain fixed.

| Property                       | Default Number             | Deadline Number            | Exact profile              |
|:-------------------------------|:---------------------------|:---------------------------|:---------------------------|
| Consumer scheduling            | Durations                  | Durations and wall targets | Durations and wall targets |
| Duration due value             | $M(\hat r)\oplus\max(0,d)$ | Same Number expression     | $A+E(\max(0,d))$           |
| Duration eligibility authority | Number $M(\hat r)$         | Number $M(\hat r)$         | Exact $A$                  |
| Public active reading          | $M(\hat r)$                | $M(\hat r)$                | $P_N(A)$                   |
| Running virtual advance        | Active-target extension    | Active-target extension    | Exact increment            |
| Virtual raw source             | Downward Number projection | Downward Number projection | Exact source adapter       |
| Scheduler heaps                | One indexed heap           | Two indexed heaps          | Two indexed heaps          |

Here $\oplus$ denotes ordinary rounded Number addition. Public duration
and deadline arguments remain Numbers in all profiles. The exact profile
therefore changes arithmetic after input conversion, not the caller’s
evaluation of an expression such as `0.1 + 0.2`
\[[3](#ref-apackcontract)\].

## 5.2 An incompatible combination of promises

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

The impossibility concerns this combination of deadline construction,
exact advancement, and projection. The Number and exact designs below
resolve the conflict by changing different premises.

## 5.3 Number advancement: preserve the rounded duration target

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

This policy preserves Number deadline construction and supports ordinary
relative-duration tests. Reaching the rounded target can require more
than the exact supplied increment, so advancement is not generally
partition invariant. At raw origin $2^{53}$, advancing by `1.1` can
require a raw reading of $2^{53}+2$. That extension belongs to the
active-target contract; it would be an overshoot under an
exact-increment contract.

## 5.4 Exact advancement: preserve the supplied increment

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

A pre-rounded expression supplies a different input. In the exact
profile, `after(0.1 + 0.2)` remains pending after separate advances of
`0.1` and `0.2`, but completes after one advance of the evaluated
expression. Both executions can report the same public elapsed Number.

![Two exact endpoints differ by one half-ULP at this magnitude while sharing a nearest-even observation. The wait is registered with the pre-rounded expression 0.1 + 0.2.](figures/equal-observations.png)

*Two exact endpoints differ by one half-ULP at this magnitude while sharing a nearest-even observation. The wait is registered with the pre-rounded expression 0.1 + 0.2.*

This does not contradict Proposition 4: the sums supplied to the driver
differ. Equal latent endpoints also do not imply identical traces if
partitions introduce different observations, lifecycle actions, or
callback effects.

These endpoint rules clarify the relationship to multiscale time
advancement. Goldstein et al. preserve an increment perceived at a
model’s chosen precision, which can require less internal movement than
the supplied duration \[[12, secs. 4.2.2–4.2.3](#ref-goldstein2018)\].
The Number drivers instead treat the exact supplied increment as a lower
bound and may move farther to reach the rounded active-time target. The
exact driver preserves that increment itself. Each rule follows from a
different preservation requirement; an exact internal coordinate alone
does not choose among them.

## 5.5 Relative wall expressions retain the caller’s rounding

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

The absolute argument is the already-rounded Number `1.1`. It lies
$3/2^{55}$ milliseconds beyond the exact sum represented by
$E(1)+E(0.1)$. The downward wall projection has therefore not reached
the target. The scheduler receives only the result of the caller’s
expression; exact arithmetic cannot recover the discarded sum. The
relative wait supplies the duration itself and completes under each
profile’s advancement contract. Executable checks reproduce both
outcomes, and independent rational arithmetic verifies the gap.

Snapping the virtual wall to the pending target would make the
expression convenient at the cost of observation independence: an
otherwise empty deadline could change the readings seen by unrelated
components. The wall trajectory remains fixed unless the caller
explicitly changes it. Relative waits express active-duration
requirements; retained wall targets express absolute-time requirements.

## 5.6 Equal input information can still produce different arithmetic

A richer adapter is not the only reason exact arithmetic can matter.
Give ordinary Number-only sources to two production controllers.
Register `after(0.16000000000000003)` at raw 0; suspend at 0.01; resume
at 0.05; deliver a wake at 0.2. The Number active expression evaluates
`0.01 + (0.2 - 0.05)` to `0.16000000000000003`, so the wait runs. Exact
accounting over the same supplied samples observes `0.16` and leaves it
pending.

The exact active value is $92233720368547763/2^{59}$ milliseconds; the
registered duration is larger by $13/2^{59}$ milliseconds. The
controllers receive precisely the same source information and preserve
different arithmetic. Both outcomes follow from their respective
deadline-construction and eligibility rules. Source capability and
arithmetic preservation are independent dimensions of a temporal
contract.

## 5.7 Finite domains and overflow

The exact scheduler caps admitted duration deadlines and virtual
monotonic endpoints at the exact embedding of `Number.MAX_VALUE`. Its
downward wall projection saturates positive overflow to that finite
maximum. The Number drivers use an explicitly different projection
extension: exact downward rounding through the finite range, saturation
between the maximum and $2^{1024}$, then positive infinity at and above
$2^{1024}$; their advance rejects a non-finite projected monotonic
endpoint. Once a finite wall high-water value exists, the controller
ignores subsequent non-finite wall readings \[[3](#ref-apackcontract)\].

A finite monotonic step can therefore produce a non-finite raw wall
reading under some anchors. The contract must specify behavior outside
the finite range as well as the rounding rule within it. The
first-crossing proofs below apply to the stated finite monotone segment,
with already-reached targets handled separately.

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

$$p_{\mathrm{Number}}=M(\hat r)\ominus(S\ominus w),\qquad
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

The field `order` holds an entry’s **current scheduling ticket**. A
boundary clamp may replace its registration ticket; once the entry
enters the admitted heap, its key is fixed. A clamped deadline follows
entries already assigned the same boundary, but can precede a duration
due strictly after that boundary. Similarly, `until(past)` can receive
the immediate placement of `after(0)` while also making a wall
observation that may promote other deadlines. Equal placement does not
make the two calls interchangeable in every program.

**Proposition 5 (stable admitted relative order).** Let $Q$ be a fixed
finite set of admitted entries with immutable comparable due values and
distinct tickets. Without insertion or key mutation, repeated
minimum-key selection orders the surviving entries identically whether
or not one other entry is removed before selection begins.

*Proof.* Lexicographic order on comparable due values and unique tickets
is a strict total order. Removing an element restricts this order
without changing either survivor’s key or comparison. Repeated minimum
selection enumerates that restriction. $\square$

For this ordering result to hold across program executions, their
observations and registrations must be coupled, and their callback
effects must introduce no scheduling or lifecycle differences.
Cancelling a head can itself trigger reconciliation and a wall read. A
cancellation-invariance test must therefore couple that observation or
establish that it cannot change admission.

Distinct wall targets can collapse onto the same unclamped Number
projection. Their tickets then determine the tie, even if that differs
from target order. Exact subtraction avoids this particular rounding
collision, but neither profile can recover an unseen wall history. These
facts belong to the admission policy and source model, not to the heap
proof.

# 7. Faithful virtual progression

## 7.1 Inversion does not establish the first crossing

Let $W=1{,}700{,}000{,}000{,}000$ and $w=W+0.5$. Under nearest-even
Number addition, `(w - W)` is `0.5`, yet `W + 0.4999 >= w` is true. The
inverse provides an eligible point, not the first eligible point of the
rounded forward mapping.

An independent exact-rational search finds the least nonnegative
binary64 offset satisfying that forward predicate:

$$x=0.4998779296875.$$

Its immediate predecessor, `0.49987792968749994`, fails. The ULP near
$W$ is $2^{-12}$, so the preceding rounding midpoint lies $2^{-13}$
before the target; ties-to-even selects the target in this case.
Independent calculation and execution agree on these values. The example
uses nearest-even wall addition; the virtual drivers use downward wall
projection.

First eligible progression matters because another callback can lie
between the first crossing and an algebraically inverted point. Choosing
the later point can change which callback observes eligibility first or
cancels another entry. “Never runs early” is only a safety property; it
does not establish this stronger progression contract.

## 7.2 Boundary certificates and closed-form crossings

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
bisection probes give a 65-evaluation upper bound. The result maps back
to the exact coordinate as $\max(T,E(r))$. The bound is constant because
binary64 has fixed width \[[2](#ref-apackclock)\].

On a running segment, the exact active-time crossing is $\max(T,R+q-B)$.
For a finite affine wall source with true downward projection and finite
representable target $w$,

$$\operatorname{RD}(x)\ge w\quad\Longleftrightarrow\quad x\ge w.$$

The forward direction follows from $\operatorname{RD}(x)\le x$; the
reverse follows because $w$ is itself a representable candidate below
$x$. Thus a wall anchor $(W_0,T_0)$ yields crossing coordinate
$T_0+E(w)-E(W_0)$, bounded below by the present coordinate. Existing
high-water eligibility and deliberately non-finite sources require
separate branches. The equivalence does not justify an inverse under a
different rounding policy.

## 7.3 Preserve the trajectory being searched

A locally correct search cannot repair an event-dependent source
trajectory. If a driver rebases floating anchors after each internal
event, inserted empty work can change subsequent arithmetic grouping.
Agreement at the rebasing instant does not imply agreement at future
instants.

The drivers retain an exact progression coordinate and change the wall
anchor only when explicitly asked to set wall time. Dispatch does not
rebase the coordinate \[[2](#ref-apackclock)\].

On resume from sample $r_s$ at sample $r_r$, Number accounting sets
$B'=M_{\mathrm{old}}(r_s)$ and $R'=r_r$ only if $r_r\ne r_s$; equal
samples retain both anchors and the entire future map $M(r)$. Exact
accounting uses the corresponding samples $T_s,T_r$ to set
$B'=B+(T_s-R)$ and $R'=T_r$. Both use the old anchors and then clear
suspension. Exact arithmetic preserves the map for a zero-span pause;
Number accounting needs the explicit equality case to avoid
reassociation.

The no-op law compares executions with the same explicit advancement and
wall-setting calls, compatible effects, and controlled relevant
observations. Source mappings are compared at the same exact coordinate;
surviving events are compared within a common endpoint. Inserted work
must leave the source mapping unchanged. A later empty event may still
extend `drain()`’s endpoint. These qualifications exclude an
unconditional promise about extra `until()` observations across wall
jumps or differently partitioned active-target advances.

## 7.4 Driver grouping and interruption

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

With a fixed source trajectory, identical next-event selection, and
these coupling assumptions, grouping changes only where control returns
to the caller. Induction on the finite servicing sequence preserves the
application callback trace and stopping state. This argument concerns
the driver transition model; the asynchronous implementation requires
separate validation. Experiment B checks grouping, continuation, and
predecessor conditions, distinguishing rejected operations from
committed partial progress.

## 7.5 Stateful numerical evidence

Experiment B exercises 210 duration-boundary histories: 70 per profile,
combining ten starting magnitudes and seven durations. Each history
includes two requested positive suspension increments and one
zero-increment pause. At coarse origins, a positive increment can leave
the raw Number reading unchanged; the oracle classifies these
source-visible zero spans separately. Magnitudes include subnormals,
exponent transitions, and origins up to $2^{970}$. Independent rational
evaluation finds 42 strictly future crossings and 28 already-eligible
lower bounds for each Number profile, and 70 strict crossings for the
exact profile. A retained corpus of 392 certificates was also rechecked:
it comprises 208 strict crossings and 184 already-satisfied lower
bounds.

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

A transparent wrapper of the authoritative adapter exposes exact
coordinates for measurement. The Number drivers’ private coordinates
remain hidden. Raw, active, and wall projections, together with
continuation probes, constrain those coordinates; the predecessor
certificate establishes the least eligible raw Number. These
observations do not uniquely identify every private Number-driver
coordinate.

Separate JavaScript checks exercise eighteen grouping families. Running
each with `drain` or repeated `next`, with and without empty work,
yields 72 executions with matching application traces. The relation
permits later work to extend the final horizon; none of the selected
empty-work cases does so. Thirty interruption cases cover ten operation
classes across three profiles. A thrown callback or dispatch limit stops
`advance(5)` at the first callback’s coordinate 1. Suspension or closure
at 1 still allows the call to commit its frozen total elapsed endpoint
5; suspension keeps active time at 1. A `drain` interrupted by
suspension stops at 1. Invalid or overflowing advancement and failed
admission preserve the tested prior state, while rejected reentrant
stepping leaves the outer operation able to continue. Recovery thus
depends on the operation and interruption, rather than on a uniform
rollback rule.

The maintained repository corpus carries these checks into regression
testing: eight duration histories across three profiles and twelve
competing histories across two, for 48 history/profile executions. A
separate exact-profile overflow history brings the positive black-box
total to 49 executions from 21 distinct histories per runtime. The
corpus exercises repeated suspension and continuation, distinguishes
strictly future crossings from already-eligible lower bounds, and checks
arbitration separately under coupled observations
\[[36](#ref-apacknumerical)\]. These executions supplement Experiment B;
their counts are kept separate.

Supplement S checks the observation protocol in a further 600 seeded
histories per deadline-capable profile, totaling 1,200 executions.
Immediate observations follow duration registration at unchanged source
coordinates. The refreshed study relies on the controller’s own
resumption checkpoint, without adding a public observation after
`resume()`. All runs agree with the independent oracle. Three additional
cases per profile passively record automatic wall observations during
reconciliation. Callbacks only record readings, and the generated
grammar excludes cancellation and arbitrary reentry. Appendix A
identifies the finite domains, source revisions, and results.

# 8. Source capability and lifecycle are part of fidelity

## 8.1 Public observations are not always scheduling authority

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

A source-adapter experiment reproduces this distinction. The exact
reader dispatches the quarter-millisecond wait without changing the
public reading. A Number-only reader cannot supply that intermediate
coordinate and dispatches at a later representable sample. The exact
adapter therefore supports an ideal model with more information. Sharing
controller code does not make its traces universally interchangeable
with production traces: arithmetic precision cannot supply missing
physical source information.

## 8.2 A correspondence that does preserve exact execution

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

This relation requires equal authoritative information, not just equal
public readings. Experiment A1 checks it with generated legal source
histories and independently computed embeddings. Alongside callback
order, it compares sleep settlement, cancellation, normalized
source-read traces, deferred and stale delivery, and ownership.
Normalization pairs each Number-reader invocation with the corresponding
exact-reader invocation without identifying the functions themselves. A
quarter-millisecond source at $2^{53}$ serves as a negative control: it
supplies richer information while retaining equal public observations.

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

The sign of zero matters to this correspondence. With a raw source
reading of `-0`, both Number controllers return `-0` and exact-clock
returns `+0`. `Object.is` or reciprocal computation distinguishes them,
although `Number.isInteger(-0)` and `-0 >= 0` are both true. The common
fragment therefore uses canonical positive zero. A weaker relation may
identify both zeros, provided consumers and their effects also respect
that equivalence. A2 starts at positive zero and remains within that
domain.

## 8.3 Generated correspondence evidence

Experiment A1 executes 64 seeded legal histories twice, once with
ordinary Number samples and once with independent radix-2 embeddings of
those same samples. Across 9,536 coupled action checkpoints, all
compared traces agree. Each side records 18,744 authoritative reads,
13,695 wall reads, 728 timer registrations, 698 stale notifications, and
747 settled sleeps. Delivered live notifications include 198 early, 19
late, and two nominal deliveries; turns remain deferred. Peak live timer
ownership is one. The generated domain includes fractional progression,
wall reversals, multiple pauses, nested callbacks, abort, closure, and
post-close rejection. A separate Python rational check confirms all 423
distinct sampled embeddings.

Sixteen supplemental paired histories in the maintained suite compare
the ordinary and exact source adapters under equal authoritative
information \[[36](#ref-apacknumerical)\]. They use the same controller
and conversion helper, extending adapter coverage without independently
validating that shared code.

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

## 8.4 Registration ownership and finite reentry

The controller guards reconciliation before disarming an existing timer
and throughout injected registration and cancellation. Nested controller
calls request another pass through the outer loop, which refreshes
cached observations after external cancellation. When registration
returns, the controller either takes ownership of the handle or cancels
it to respect an intervening lifecycle change. Identity tokens prevent
stale notifications from disarming a newer timer
\[[2](#ref-apackclock)\].

Ownership guarantees apply at supported normal-return boundaries. An
injected `timer()` may create a resource, synchronously call `close()`,
and only then return its handle. The controller cannot cancel a handle
it has not received; it reconciles ownership when registration returns.
The guarantee concerns ownership after that outer call completes, while
acknowledging the unavoidable interval before the handle is available.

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

Hessel et al. separate environment emulation, which supplies inputs,
from implementation monitoring, which judges observed behavior \[[26,
sec. 5.5](#ref-hessel2008)\]. For a virtual time service, the supplied
source states and delivery choices are themselves outputs that must
satisfy a contract. The conformance method combines four complementary
layers of evidence.

**First, define laws without container mechanics.** An ordering oracle
should sort all admitted eligible entries by their declared keys, not
reproduce a selection among production heap heads. Arithmetic
eligibility should be a forward predicate over independently represented
values. Public-operation properties should include observations and
lifecycle effects, not just callback order.

**Second, certify numerical boundaries.** A Python `Fraction` oracle
derives binary64 values from exact ratios. It generates adversarial
inputs and checks the library’s exact embedding, nearest-even
projection, and downward projection. It also checks the Number drivers’
returned first readings against the forward active-time predicate and
predecessor test. The oracle imports no production search or arithmetic
helper; both runtimes still rely on their documented conversion
semantics.

**Third, test relations between executions.** Useful transformations
include adding empty callbacks without changing explicit advancement,
deleting an admitted entry after a common observation, checking
active-time identity across a zero-span pause, and repartitioning exact
increments whose embedded sums are equal. Each relation needs a
coupling: identical relevant observations, compatible callback effects,
and the same numerical profile. A failing transformation must retain
these assumptions during reduction and replay, so that a trajectory
change is not confused with a legitimate changed observation.

**Fourth, exercise external boundaries.** Lifecycle matrices should
trigger abort, close, suspension, resume, head cancellation, and source
failure during registration and cancellation. Process-level tests should
establish that pending owned work keeps the host alive while idle
ownership does not. Callback exceptions, overflow rejection, and
step-limit recovery need stopping-state assertions, not merely an
expected thrown error.

Independent arithmetic must be paired with corresponding observations.
Timer reconciliation during registration, cancellation, or lifecycle
changes may read wall time, retain a new value, and admit a deadline
before any callback runs. The harness must record those reads or enforce
a protocol under which additional reads have no unmodeled effect. Equal
current readings do not imply equal admission histories. A history
outside that protocol remains outside the harness’s evidence, even when
it is a valid use of the clock.

This creates two verification obligations. **Protocol conformance**
checks that required observations occur at the specified operation
boundary. **Decision conformance** checks eligibility, admission, and
dispatch against the observations actually acquired. An oracle fed the
implementation’s reads can establish the second while missing an omitted
mandatory read. A monitor that calls `now()` to inspect the controller
can manufacture the very observation whose absence it should detect.
Experiment R therefore records source calls passively and labels their
phase. Explicit observation checkpoints remain useful for numerical
tests, but do not independently verify that the controller would create
those checkpoints itself.

Coverage requires checking each case’s premise. A future wall target
must exceed the retained observation; a tie must contain the claimed
competing minima. Already-eligible work is a separate case. Reduction
must preserve the history’s admissibility and failed obligation, and
replay must preserve its operations and exact input encodings. These
checks connect a boundary certificate to the behavior it claims to
establish. The maintained corpus applies them in routine regression
testing \[[36](#ref-apacknumerical)\].

The studies retain different observations and impose different relations
on them:

| Study | Observations retained                                                                                                              | Relation checked                                                                                                                  |
|:------|:-----------------------------------------------------------------------------------------------------------------------------------|:----------------------------------------------------------------------------------------------------------------------------------|
| S     | Callback identities and readings under an explicit observation protocol; source-read records in separate controller cases          | Profile-specific agreement with an independent oracle under the stated history grammar                                            |
| R     | Phase-labelled source reads, deadline outcome, callback order, and ownership under prescribed wall histories                       | Expectations for immediate and deferred resumption policies; paired differences in information acquisition and outcome            |
| A1    | Normalized source reads and resource events, callbacks, sleep settlements, and ownership checkpoints                               | Trace equality under coupled actions, delivery opportunities, and equal authoritative source information                          |
| A2    | Public readings, duration-program traces, sleep settlements, and pending counts                                                    | Agreement across profiles in the bounded integer fragment under matched ideal servicing                                           |
| C     | Application traces, outcomes, and monitor predicates; logical resources at settlement and rest in exploration and focused controls | Agreement in controlled profile runs; application and cleanup laws in exploration; equality of replay steps, traces, and outcomes |
| E     | Callback identities and wall/active times, cancellation effects on the trace, and final logical cleanup                            | Agreement with the declarative model across five environments in the shared bounded fragment                                      |

A1 normalizes fresh resource identities and the two authoritative reader
paths; both paths enter the same exact controller. A2 excludes concrete
host timer plans. C combines distinct comparisons and property checks
rather than pairing every explored schedule across all profiles. E
excludes orderings’ final coordinate, since the other drivers advance to
a fixed horizon. Each relation makes only the claims supported by its
observation mapping.

The repository also supplies seeded reference-model tests and bounded
exploration. Its proof tests search a finite action domain and
canonicalize relative-time states. Exact-profile exploration uses an
integer/half-integer lattice on which the reference model’s Number
arithmetic is exact. A fixed point establishes closure of the explored
quotient. Extending that result to every concrete binary64 state would
require proofs that the quotient is sound and the implementation refines
the model. The seeded exact model uses an independent representation,
with a projection helper defined for its generated range
\[[2](#ref-apackclock)\].

Mutation testing asks whether the checked observations detect configured
source changes; Stryker counts timeouts as detected
\[[37](#ref-strykermetrics)\]. Its interpretation depends on the
transformation scope and contract-relative equivalence claims (§11.2).
Specification completeness and oracle independence require separate
evidence.

## 9.1 Relational laws worth standardizing

| Law                                  | Required qualification                                                                                                                                      |
|:-------------------------------------|:------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Eligibility safety                   | Eligibility uses the authoritative domain                                                                                                                   |
| At-most-once and cancellation safety | Cancel before dispatch; re-registration creates a new entry                                                                                                 |
| Stable admitted priority             | Couple keys, observations and relevant callback effects                                                                                                     |
| Duration isolation                   | Wall reads preserve stored duration due values                                                                                                              |
| Resumption checkpoint                | Actual open transition; unresolved wall deadlines; supported normal completion; admission before return, with dispatch deferred                             |
| Advance completeness                 | Admitted endpoint; finite servicing; uninterrupted active interval                                                                                          |
| First crossing                       | Monotone predicate on the declared trajectory and domain                                                                                                    |
| Zero-span active-time identity       | Equal authoritative samples; preserve the future active-time map as well as the current reading                                                             |
| Exact partition endpoint             | Equal embedded sums; trace equality needs further coupling                                                                                                  |
| Cleanup and ownership                | Supported source behavior and reconciliation boundaries                                                                                                     |
| Conditional progress                 | Authoritative eligibility; continued fair servicing; finite callbacks, asynchronous work, and reconciliation; no cancellation, closure, or indefinite pause |

A `maxSteps` limit counts dispatched callbacks. It cannot preempt a
callback that never returns, unbounded Promise activity, or every
internal retry. Progress after a budget interruption requires a later
servicing operation; source or callback failure can also interrupt
servicing. A reusable conformance profile must state these limits on
progress.

# 10. Composition: a request client across temporal environments

## 10.1 The consumer and its contract

Experiment C asks whether one request client can retain its logic as the
environment changes how time and external events are controlled. The
client receives separate `Clock` and `RequestTransport` dependencies.
Each attempt races a transport Promise against
`clock.sleep(timeout, { signal })`: a reply or transport failure cancels
the timeout, while timeout, abort, or closure cancels the transport
attempt. The policy permits two attempts, with a 100 ms timeout and a 50
ms retry backoff. A separate wrapper turns an absolute `until` target
into an abort signal for the deadline-capable profiles.

The same consumer runs in every positive application case. It receives
only the four clock methods `now`, `monotonic`, `after`, and `sleep`.
Lifecycle control belongs to the harness: a TestClock controller in
controlled executions, or `schedule.clockControl` in orderings
exploration. The environment can therefore close or suspend the shared
temporal domain without changing the client or granting it those powers.

An independent trace monitor describes the application’s obligations
through idle, in-flight, expired, backoff, and terminal states. It
requires an expired and cancelled attempt before retry, checks the
backoff against policy, accepts success only from a reply eligible for
the active attempt, rejects overlapping attempts, and checks
non-earliness and single termination. Resource probes observe unsettled
consumer sleeps and pending clock registrations when the request
settles, before teardown, and again at rest. This timing distinguishes
prompt cleanup from abandoned waits that eventually expire. Six
deliberately invalid traces exercise the monitor’s rejection rules.
Together, these checks specify the application properties studied here;
arbitrary network behavior and other asynchronous consumers remain
outside their scope.

## 10.2 Controlled execution, replay, and exploration

Five controlled scenarios run under all three clocks: timeout followed
by retry success and a stale first reply; abort during backoff; closure
during an attempt; closure during backoff; and suspension followed by a
successful reply. All 15 executions agree across profiles and finish
with zero pending work. In the suspension case, P5, the driver advances
elapsed time by 500 ms while the active clock is paused. The reply then
arrives at active time 80 and wall time 10,580, from an initial wall
value of 10,000. These cases use bounded integer times for which the
three arithmetic contracts agree.

| Representative controlled trace               | Active ms | Observed wall ms |
|:----------------------------------------------|----------:|-----------------:|
| Start attempt 1                               |         0 |           10,000 |
| Timeout, cancel attempt 1, request backoff    |       100 |           10,100 |
| Start attempt 2                               |       150 |           10,150 |
| Deliver stale reply from attempt 1; ignore it |       160 |           10,160 |
| Deliver attempt-2 reply; succeed and clean up |       175 |           10,175 |

The orderings implementation supplies external reply, abort, and
owner-lifecycle lanes \[[38](#ref-apackorderings)\]. Complete
enumeration covers four finite scenario models:

| Model | Interactions explored                                                | Schedules |
|:------|:---------------------------------------------------------------------|----------:|
| O1    | Reply, timeout, retry, and late reply                                |         8 |
| O2    | Abort interleaved with the O1 interactions                           |        22 |
| O5    | Owner closure interleaved with the O1 interactions                   |        22 |
| O6    | Owner suspension and resumption interleaved with the O1 interactions |        60 |
| Total | Four finite models with the same two-attempt consumer                |       112 |

All 112 schedules satisfy the application monitor and resource checks.
Both pending consumer sleeps and `schedule.clockControl.waiting()` are
zero at settlement and at rest; active and wall readings are unchanged
between those checkpoints. This quiescence requirement applies to the
consumer-owned clock in these models, where the remaining external lanes
introduce no independent timed work. It concerns logical clock
registrations and unsettled sleeps, rather than every native handle,
transport resource, or retained object. O6 explores the placement of
suspension and resumption among replies and clock steps. P5 separately
tests positive elapsed advancement during suspension. The two methods
cover complementary parts of the lifecycle contract.

For O3, `onRun` captures a passing execution directly. Its choice vector
`[1, 0, 1]`, supplied to `replay()` twice, reproduces the selected
reply-during-backoff execution with equal steps, application trace, and
outcome. O4 uses a deliberately faulty late-reply consumer as a positive
control. Exploration detects it at the second schedule, `[1, 0, 0]`, and
replay reproduces the failure. Neither replays nor calibration runs are
added to the 112 positive schedules.

Each model uses unreduced exploration with a 50,000-schedule limit, and
all four searches report completion before that limit. Exhaustiveness
therefore refers to these finite models, their explicit event lanes, and
the fixed retry policy. The 112 schedules run in orderings; the 15
controlled executions compare the apack-clock profiles separately.
Neither study exhausts the Clock API or production event histories,
controls native I/O, or independently proves the explorer correct.

Three wall-deadline scenarios run under each of the deadline and exact
profiles, giving six executions: early success cancels the outer
deadline; a forward wall adjustment aborts retry backoff; and the wall
observation on resumption admits an expired deadline while the suspended
span remains excluded from duration accounting. The wrapper adds an
absolute wall requirement while the core consumer continues to express
its waits as active durations.

Two ambient-timer witnesses show why injecting readings alone is
insufficient. Moving an injected timestamp from 0 to 500 does not
deliver a still-live 100 ms host timeout. Conversely, an ambient timeout
can complete while the injected reading stays zero. The observed host
delay is variable and is not used as a benchmark. These behaviors follow
from leaving execution under an uncontrolled timing dependency.

The experiment gives a concrete example of adequacy: one temporal
capability supports component composition, controlled execution, replay,
and exploration over a declared fragment. Broader protocol correctness
and usability for a population of developers require different evidence.

# 11. Conformance and historical counterexamples

## 11.1 Implementation checks

At the current source revision, the source-matched verification records
report 415 passing Node tests and six skips on macOS with Node v24.16.0.
Chromium, Firefox, and WebKit runs, including Worker tests, report 1,236
passes and 27 Node-only skips. TypeScript checks, build, package checks,
installed-tarball smoke checks, package lint, and workflow validation
pass. These are local results, separately attributed from hosted CI. The
evidence audit verifies the archive checksums, source identities, and
raw summaries.

The original six studies support distinct claims. A checks source and
profile correspondence; B checks stateful numerical boundaries and
continuation; C checks a composed consumer; D checks ownership and
synchronous backlog cost; E compares a shared fragment with Sinon; and F
isolates representation costs. Each has its own input domain, oracle,
and limits. An accompanying corpus contains 7,995 arithmetic checks and
392 boundary certificates: 208 strict crossings and 184
already-satisfied lower bounds. Historical reproductions identify the
source revision for each witness. These counts describe different
evidence units and do not combine into a correctness percentage.

Independent Linux reruns at the current revision pass all 86 tests in
the three selected conformance suites and refresh A1, A2, C, D1, and S.
Experiment R runs against the two pinned resumption implementations.
Earlier full-suite, lifecycle-stress, subprocess, and browser/CI
evidence remains archived at its own revisions; Appendix A separates
these records. Test-runner totals, generated histories, boundary
certificates, and mutation outcomes are different evidence units.

## 11.2 What mutation testing establishes

Mutation evidence depends on the transformations generated and the
exceptions permitted \[[37](#ref-strykermetrics)\]. The maintained
workflow preserves Stryker’s raw statuses and score, then applies a
separate acceptance gate. Each equivalence claim identifies a file
fingerprint, source range, mutator, original expression, and
replacement, with a justification under the supported contract. The gate
checks those identities and report scope, rejecting unlisted survivors,
ignored mutations, errors, and nonterminal results
\[[39](#ref-apackmutation)\].

At the current revision, the three raw reports contain 2,004 mutants:
1,738 killed, 253 timed out, and 13 surviving mutations matched to the
equivalence ledger. All three acceptance gates pass, with no unlisted
survivor or ignored, uncovered, erroneous, or nonterminal result. The
gate verifies that an exception applies; it does not prove its
justification. Acceptance differs from a raw 100% score, and neither
establishes specification completeness or oracle independence. Appendix
A retains the per-profile statuses and scores.

## 11.3 Three failures that motivate the contract

These numerical reproductions compare the historical revisions with the
archived A–F baseline identified in Appendix A. They illustrate general
failure classes; they are not findings against the current revision.

An inverse calculation can miss a wait that is already eligible. In
revision `a0825f0`,
`advance(1); setWall(1000); after(0.1); advance(0.1)` leaves a duration
pending even though the public active reading reaches its stored
deadline. Both deadline-capable profiles at the A–F baseline dispatch
it. The example exposes the disagreement between inverse positioning and
the forward eligibility predicate.

Incompatible queue preferences can also destroy cancellation stability.
The same historical revision orders a wait and two reached deadlines as
`[wait, early, late]`. With sources held fixed, cancelling `early` after
promotion changes the survivors to `[late, wait]`. The baseline profiles
preserve `[wait, late]`, as their immutable admitted keys require in
Proposition 5. Non-transitivity was the defect; the choice of
boundary-ticket policy remains a separate question of semantics.

Internal rebasing can make irrelevant work affect the source trajectory.
In revision `f2c741c`, advance to $2^{53}$, reset wall to 1000, register
a duration of 2 and a wall target of 1001.5, then drain. Adding empty
deadlines at 1000.5 and 1001 changes both the meaningful callback order
and the final wall reading:

| Revision and added work                | Meaningful order   | Final wall |
|:---------------------------------------|:-------------------|-----------:|
| Historical, no empty deadlines         | duration, deadline |     1001.5 |
| Historical, two empty deadlines        | deadline, duration |     1002.5 |
| Baseline deadline profile, either case | deadline, duration |       1002 |
| Baseline exact profile, either case    | deadline, duration |       1002 |

When the deadline cancels the duration, the added work changes the
historical duration-action count from one to zero. Both baseline
profiles consistently cancel the duration before dispatch. Their fixed
trajectories remove the dependence on internal rebasing, which a locally
valid boundary search could not prevent. The profiles still have
different observation policies: floor and nearest-even projection can
give different public elapsed readings during callbacks.

The reproductions use unmodified Git blobs with recorded hashes. Their
assertions check the historical failures as well as the reviewed
outcomes, so a passing historical harness means that the failure was
reproduced. Independent lifecycle probes also pass at the A–F baseline,
as do extreme wall-overflow witnesses for both deadline-capable
profiles. The numerical artifact records the exact overflow operands.

## 11.4 Transfer to an independently designed time service

Experiment E compares the three apack-clock drivers, pinned orderings,
and an isolated `@sinonjs/fake-timers` 15.5.0 clock. Sinon uses
`createClock`, without global replacement. Before execution, a
descriptor records each implementation’s units, delay admission,
quantization, advancement, endpoint rules, ties, nested work, Promise
checkpoints, wall correction, lifecycle, and overflow behavior. It
distinguishes documented guarantees from behavior established by the
inspected source. For example, Sinon’s comparator preserves FIFO ties
for ordinary timeouts; this does not imply a README guarantee for every
mixture of timer kinds \[[40](#ref-sinonPinned)\].

The common corpus contains 128 generated programs. Each has 3–8 roots
due at integer offsets 1–40, cancellations, positive children registered
synchronously or through native Promises, and cancellation from
callbacks. All intermediates remain in $[0,50]$, where the compared
arithmetic is exact. A declarative model sorts live records by integer
due value and ticket, then applies each callback’s declared effects.
Across 640 implementation/program executions, callback identities,
callback times, and cancellation effects match this model. Its 987
reference callback events are compared in all five environments; 62
programs contain initial ties. Separate endpoint witnesses check
inclusion, and the orderings owner reports zero pending registrations at
the final check. Because orderings stops at its last callback, its final
coordinate is not compared with a driver advanced to 50.

Outside this fragment, the observations characterize different policies.
Sinon schedules the tested `0.5` timeout at 0: its pinned construction
uses `parseInt(String(delay))`, an operation that should not be
generalized as numeric truncation for all inputs. A zero-delay child
registered while ticking is deferred by one millisecond, while apack’s
child can remain at the same coordinate. Sinon permits backward wall
correction; apack retains the observed high-water value. Non-finite and
overflow admission rules differ as well. These differences are not Sinon
defects. Wall deadlines, suspension, and clock-closure settlement are
outside E’s shared five-environment fragment; C separately exercises
orderings lifecycle behavior.

The declarative properties also reject three deliberate model faults:
reversed equal-time priority, ignored cancellation, and omitted child
registration. These controls establish sensitivity to the selected
faults, not an effectiveness estimate on held-out defects. The
comparison shows how a conformance method can begin with explicit
contract descriptors and transfer to another implementation. Its
evidence is limited to one local engine and the stated common fragment.

# 12. Algorithmic and practical costs

Let $n$ denote live entries, $k$ the deadlines promoted during an
operation, $h$ environment-induced reconciliation retries, and $b$ exact
operand width. Indexed heap insertion and removal use $O(\log n)$
comparisons and moves; head inspection is constant time, and live
storage is $O(n)$ entries. Promotion removes an entry from one heap and
inserts it into another, giving $O(k\log n)$ queue work. Each unresolved
deadline is promoted at most once, but a large group can still impose
synchronous latency.

Whole operations can do more work than these primitives. `now`, `until`,
suspension/resumption, head cancellation, and some duration
registrations can observe and promote deadlines. Their queue cost can be
$O((k+1)\log n)$, in addition to source calls and work caused by
reentry. Constant-time active-anchor accounting therefore does not make
`resume()` constant time. Dispatch includes removal, reconciliation,
promotion, and user work. Closure is linear in retained entries and
pending sleep references. A finite $h$ can be arbitrarily large:
constant stack depth does not bound total reconciliation time
\[[2](#ref-apackclock)\].

Number arithmetic has constant cost under the fixed machine-format
model. Exact comparisons, additions, and projections depend on operand
width. Accepted source and endpoint bounds limit that width in this
implementation, but a 1,075-bit representation of one millisecond does
not determine an engine’s allocation layout. The full-scale BigInt
representation realizes the exact-duration contract; the contract does
not require that representation.

The bounds also depend on finite-state assumptions. Each assigned
scheduling ticket must satisfy $0\le j<2^{53}$, including tickets
consumed by promotion; the implementation does not dynamically enforce
exhaustion. Heap lengths must be below $2^{31}$. The loop uses
`length >> 1` and computes child shifts only for indices below that
half-length, so its shifts are safe under this bound without a stricter
$2^{30}$ limit.

## 12.1 Host wake plans and ownership

Experiment D1 delivers each controller’s own timer requests under two
models: at the requested raw deadline, or 0.25 ms later. Early and stale
notifications are additional explicit interventions; turns are deferred
and FIFO. Across 44 scenarios and 6,130 callbacks, the checked
predicates detect no early, cancelled, duplicate, inline, or suspended
dispatch. Live timers and queued turns each peak at one. Final entries
and resources are zero after closure and after servicing already
handed-out turn wrappers and selected stale notifications. Closure
cannot withdraw a turn already owned by an external provider. The
scenarios cover fractional plans, partial progress, wall changes,
cross-queue insertion, reentry, pauses, and immediate bursts. They
measure behavior under controlled delivery, not real host jitter.

Adequate timer plans can produce different delivery times. Register
`after(1.5)` at raw 0, then `after(0.125)` at raw 1.25. With each
controller’s requests delivered on time, the default replaces its timer
and dispatches at raw 2.25; deadline and exact retain the existing timer
and dispatch at 2. Both honor their eligibility and ordering
obligations. The example makes the contract’s distinction between
abstract duration behavior and concrete wake plans observable.

Retaining the original fractional horizon in `armed.left` also avoids
redundant replacements. In a known 1,000-insertion witness, each
deadline-capable controller makes one registration and no cancellations
before service. Removing only that coverage disjunct in isolated
experimental copies produces 1,001 registrations and 1,000
cancellations. Recorded source hashes identify the ablation. It isolates
the cause of the extra timer operations, but does not measure a
proportional speedup or detection of a held-out defect.

## 12.2 Synchronous promotion backlogs

Experiment D2 fixes its matrix before collection: pending counts
$n=128,4096,32768$, independently varied newly reached counts $k$, and
six invocation paths—`now`, `suspend`, `resume`, `until` registration,
controlling-head cancellation, and timer wake. The wake also records
first-callback latency. Each of the 132 matrix points runs in three
fresh processes, with two warmups and five measured repetitions per
process: 1,980 measured invocations. Setup, forced GC, assertions, and
cleanup are outside the timed interval. Read and lifecycle operations
execute no user callback during measurement; a wake executes one minimal
callback. The declared illustrative budgets are 1 ms for a small
synchronous operation and 16.7 ms for a nominal 60 Hz frame interval.
They represent possible application requirements, not universal service
limits. D2 and the representation study F retain their original source
revision and environment; their timings have not been recollected for
the resumption change.

Reported medians are the median of three process medians, each based on
five measurements. At $n=32768,k=32767$, median `now()` times are 7.305
ms for deadline-clock and 21.829 ms for exact-clock; `resume()` takes
7.019 and 21.346 ms. All 90 raw exact-profile samples across the six
saturated-backlog paths exceed 16.7 ms, ranging from 18.094 to 25.511
ms. At $n=4096,k=4095$, `now()` medians are 0.969 and 2.303 ms. At the
largest queue with only $k=16$, they are 0.036 and 0.126 ms. The
distinction between pending entries and newly reached deadlines is
therefore consequential in practice.

![Synchronous now() costs under full and small promotion backlogs. Points are medians of three process medians; vertical ranges show their minimum and maximum, not confidence intervals. Each process has five measurements after warmup. Both axes are logarithmic. Budgets were selected before collection.](figures/promotion-backlogs.png)

*Synchronous now() costs under full and small promotion backlogs. Points are medians of three process medians; vertical ranges show their minimum and maximum, not confidence intervals. Each process has five measurements after warmup. Both axes are logarithmic. Budgets were selected before collection.*

Medians are not latency bounds. The deadline profile’s largest
total-wake sample is 16.333 ms despite a saturated-wake median of 6.872
ms. The measurements alone do not attribute slow samples to garbage
collection or operating-system scheduling. Collection was sequential,
with no competing research workloads during the coordinated measurement
window, but other host activity was not eliminated.

The $O(k\log n)$ analysis and measurements both show that eager
promotion can impose substantial synchronous work, even during a read.
This is the cost of the present realization, not a lower bound imposed
by the observation contract. The revised resumption checkpoint also
applies when a turn is queued or a callback is running; those invocation
states were not separately timed in D2. A batched representation could
potentially establish the same eligibility and priority facts at the
checkpoint while delaying physical queue movement. It would need to
prove that later cancellation, registration, observation, and dispatch
see the same abstract state. Accurate cost documentation and
workload-based sizing are warranted; small backlogs alone do not call
for another architecture.

## 12.3 Representation and integrated workload costs

Experiment F separates embedding, exact arithmetic, projection, ordinary
and equal-information exact sources, repeated and changing observations,
queue operations, driver stepping, and retained values. Its 142 timing
points use the same three-process, two-warmup, five-repetition design,
yielding 2,130 measurements. Fourteen retention conditions use 42
separate fresh processes with explicit garbage collection. The
environment exposes an Intel Xeon Platinum 8370C; the results apply to
this Node/V8 configuration. The artifact includes complete process
medians, ranges, raw samples, source hashes, and the design fixed before
collection.

For 100,000 component operations on ordinary inputs, median loop times
are 15.976 ms for embedding, 43.280 ms for nearest projection of inexact
coordinates, 30.680 ms for downward projection, 8.936 ms for exact
addition, and 3.710 ms for comparison. Indexing and result consumption
are included, so these component measurements cannot be subtracted as
instruction-level costs. Nearest projection also varies with magnitude:
1.805 ms for subnormal values and 63.019 ms for the tested large inexact
coordinates.

The table reports total times in milliseconds, summarized as the median
of three process medians; the artifact retains their full ranges.

| Integrated workload                                                               | Default | Deadline |  Exact |
|:----------------------------------------------------------------------------------|--------:|---------:|-------:|
| 50,000 active reads; ordinary changing Number inputs                              |   1.845 |    2.242 | 32.507 |
| Register 4,096 waits; cancel alternate entries                                    |   1.074 |    1.025 |  2.588 |
| Dispatch 4,096 pre-registered due callbacks                                       |   1.155 |    1.198 |  5.070 |
| Drive 1,024 distinct fractional event times                                       |  20.450 |   20.212 |  5.616 |
| 1,000 request timeouts; cancel 80%; service remaining timeouts and retry backoffs |   0.594 |    0.675 |  1.465 |

Supplying precomputed exact embeddings of the same Number samples
reduces the exact read interval from 32.507 to 24.375 ms. Embedding is
then outside the timed interval, although an integration must still pay
for acquisition and conversion. The fifteen ordinary-source exact read
samples span 29.148–45.104 ms; the corresponding default samples span
1.284–3.171 ms. These observed ranges describe the workload and engine,
rather than confidence intervals or portable slowdown factors.

The virtual driver presents a different tradeoff. Exact authority
permits a direct crossing calculation, while the Number drivers use a
general search over the forward predicate. In this bounded dyadic
workload, where duration construction is exactly representable in all
three profiles, the complete exact driver is faster despite its more
expensive public readings: its fifteen samples span 4.680–7.190 ms,
compared with 19.054–26.767 ms for the default. Driver measurements
include native Promise and turn barriers. The request-shaped controller
workload models neither networking nor the full Experiment C consumer.
Profile substitution still depends on the temporal contract, regardless
of these timings.

The Number search also admits a possible optimization. While running
with identity anchors $B=R=0$, its map simplifies to $M(r)=r$, so the
first coordinate for a finite target is $\max(T,E(q))$ without
bisection. A proved fast path could use this case and retain the general
search after suspension. It has not been implemented or timed here. The
observed driver advantage therefore characterizes these implementations,
not an inherent lower bound on Number semantics.

For 20,000 pending entries sharing one callback, with cancellation
handles discarded, median retained-heap deltas are 1.432, 1.798, and
4.345 MiB for default, deadline, and exact: approximately 75.1, 94.3,
and 227.8 bytes per entry in this environment. Scalar arrays range from
31.7 bytes per embedded subnormal to 271.9 bytes per very large embedded
value, compared with approximately 7.8 bytes per Number. These
measurements include array layout, queue capacity, and runtime effects;
they do not give portable object sizes or allocation rates.

At the archived A–F baseline, package checks report runtime-module
concatenation gzip sizes of 4,347, 7,276, and 9,476 bytes. These are
level-9 compression results for emitted modules, rather than a minified,
tree-shaken application bundle. Testing modules and transitive runtime
dependencies must be included according to the intended use. Earlier
exploratory timings are archived as provenance and are separate from
this measurement study.

The measurements identify compact representations and faster projection
as useful engineering questions. They do not select a universal best
profile or justify another public clock. Different representations can
preserve exact semantics; each proposed replacement must establish that
preservation independently.

# 13. Implications, limitations, and research direction

## 13.1 Choosing a profile is part of program meaning

For ordinary duration-based application code, the default profile
exposes the narrowest capability and has the smallest measured
runtime-module gzip size. The deadline profile adds retained wall
targets while preserving the Number duration contract. It shares the
default’s abstract duration laws and ideal-driver behavior, although its
reuse of covering timers can produce different concrete wake plans under
host delivery. The exact profile serves models that require exact sums
of supplied binary64 durations. With a source that distinguishes the
relevant instants, it can also schedule below the spacing of public
Number readings. Those readings do not reveal its complete scheduling
state.

A useful API makes these choices clear: select the profile explicitly,
state units and lifecycle ownership, use relative waits for active
durations, and reserve wall targets for requirements tied to the time of
day. Alternative representations can be evaluated within the exact
contract, using the reference implementation for differential checks.
They need not become additional public profiles.

Observation policy is a separate choice from numerical representation.
Both deadline-capable profiles establish the same resumption checkpoint.
For this retained-deadline interface, that checkpoint makes the
lifecycle operation easier to reason about: an owner’s resumption
consults the wall even if unrelated work has already arranged delivery.
Deferred sampling remains a coherent policy for services that promise
processing only at their next servicing opportunity. These alternatives
should be judged against application requirements, rather than ranked as
levels of arithmetic precision or exposed as another profile without a
concrete need.

These lessons extend to simulators, replay systems, distributed-test
harnesses, and numerical services. Exact arithmetic can accompany a
richer source of information. A totally ordered queue can still receive
events at the wrong crossing. A correct local boundary search can sit on
a trajectory changed by rebasing. A correctly calculated wake can lose
its cancellation handle during reentrant registration. Correctness at
one boundary does not settle the next.

## 13.2 Exact scheduling, measurement, and units

An exact scheduler can dispatch between two instants whose public
`monotonic()` readings are identical. Subtracting those readings can
therefore return zero for a positive exact scheduling interval. An
opaque mark and an elapsed-since operation could postpone projection
until after subtraction. .NET TimeProvider already separates timestamp
capture from elapsed-time calculation \[[4](#ref-dotnettime)\]. Such a
capability would need explicit active/raw domain and lifecycle rules; it
is a possible extension, not a requirement of the present API.

The lattice is exact for finite binary64 **millisecond inputs**. Its
relationship to another unit must be established separately. In
particular,

$$1\text{ ns}=\frac{1}{10^6}\text{ ms}=\frac{1}{2^6\,5^6}\text{ ms},\qquad
\frac{1\text{ ns}}{2^{-1074}\text{ ms}}=\frac{2^{1068}}{5^6}\notin\mathbb{Z}.$$

A native integer-nanosecond source therefore needs a conversion policy.
Within the admitted range, counts divisible by $5^6=15625$ embed exactly
in this lattice; the denominator prevents exact embedding of the
remaining counts. Node’s `process.hrtime.bigint()` returns integer
nanosecond counts and permits subtraction before conversion
\[[41](#ref-nodeHrtime)\]. The public clock API accepts Numbers, so any
precision lost before admission remains lost. Exact representation,
source resolution, and physical accuracy are separate properties.

## 13.3 What the evidence establishes

The contribution is a specification and conformance case study at the
boundary where application code observes time and schedules work. It
connects numerical deadline construction, observation protocols,
admission order, and lifecycle ownership through explicit laws and
independent checks. Simulation research and timed conformance supply the
broader foundations. This study makes their interaction concrete for
JavaScript time services, where changes in arithmetic, source
capability, or the placement of a read can change an application’s
decisions.

The numerical and supported-source lifecycle checks reported here passed
within their recorded domains. Their finite coverage does not establish
universal conformance. Each study remains tied to its source revision
and environment in Appendix A; later verification results do not change
the provenance of earlier experiments.

The original A–F experiments and the current functional refresh use the
recorded Linux Node/V8 environment. Source-matched repository checks
have separately attributed macOS, Chromium, Firefox, and WebKit
evidence; they do not replicate the application or performance studies
across engines. Supplement S extends sampled histories, and R isolates a
finite set of observation-policy differences on Node. These corpora are
partly adversarial and are not probabilistic samples, so their passing
counts cannot estimate a general failure rate. Implementation and
specification coevolved. Independent rational arithmetic and declarative
models reduce the risk of shared mistakes, but the bounds, environmental
assumptions, and abstractions have not been mechanically proved against
every source transition.

The literature review is focused. Primary documents establish the
precedents, while pinned versions of orderings and Sinon participate in
executable comparisons. Quartz, APScheduler, and libuv supply documented
or source-level comparisons, not executions of R against those systems.
R does not establish a universally preferable sampling policy. The
shared executable fragment is deliberately small. Historical witnesses,
the deliberately faulty consumer, model-fault variants, and
timer-horizon ablation calibrate known cases; they do not measure
detection of independently selected, unseen faults. The request client
demonstrates one useful composition, not usability across a population
of developers.

Performance results describe synthetic workloads on one engine. Three
fresh processes and recorded sample ranges expose some variation, while
the quiet window removes known competing experiments. They do not
control all host interference. Retained-heap deltas depend on closure
capture, queue growth, allocation patterns, and engine representation.
Driver timings include native asynchronous barriers. Uncontrolled I/O
remains outside the tested relationship between timing environments.

## 13.4 Toward a research paper

An archival paper would be strengthened most by an independently
specified executable contract shared across implementations, an
auditable refinement mapping, and replication outside this
investigation. The application and multi-system experiments provide a
starting point. A mechanized proof of one central boundary or
source-correspondence property would give the argument a firmer
foundation. Held-out semantic faults, additional applications, and
multiple JavaScript engines would test how far the method transfers.

Promising narrower questions include automatic generation of
rounding-boundary witnesses, sound abstractions for bounded clock
exploration, and compact exact representations with independently
certified projection and admission operations.

# 14. Conclusion

A faithful virtual clock preserves a declared relationship among time
observations, eligibility, arbitration, progression, and owned execution
resources. The contract must also say when operations obtain the
information from which those decisions follow. Exact arithmetic is one
possible commitment within that relationship. It cannot supply an
unobserved crossing, and sharing production code cannot establish that a
virtual driver presents the right history.

The three apack-clock profiles make these choices concrete. Independent
numerical checks test when work first becomes eligible. Controlled
source histories test which decisions survive a change of adapter and
how a resumption checkpoint changes retained eligibility. A composed
consumer and a bounded comparison across timing environments connect
those laws to application behavior. Cost measurements expose the
practical consequences of the chosen representation and scheduling
policy.

The strongest lesson is methodological: state the law independently,
identify the representation and observation boundaries on which it
depends, and check both the required acquisition of information and the
decisions made from it. The evidence must not merely repeat the
implementation decision under examination.

# Appendix A. Reproducibility and evidence ledger

## A.1 Source identities and study scope

| Role                                                             | Full revision                              |
|:-----------------------------------------------------------------|:-------------------------------------------|
| Current implementation; R adopted policy; refreshed A1/A2/C/D1/S | `82bd825ee63f9f72c7a0f692b3aab0563c77f481` |
| R deferred-policy comparison                                     | `22c5e832e5eaf78f6ec083b1281fee13254db662` |
| Original A–F baseline, including B/E and all D2/F measurements   | `eaf482aba9478f06b5d1dfe776031f4682aa3807` |
| Earlier maintained conformance and S baseline                    | `14cfc5c0f04cff65029e3025b6400da8eb133dba` |
| Orderings for canonical C/E, including the current C refresh     | `625ed74e77a7a8bb56bd87fdca8a1590a1be3f64` |
| Orderings for the supplied repository C rerun                    | `d7f987bf98c8fa626bfd4025f72585178e6c72d3` |
| Early queue/boundary witness                                     | `a0825f0e26c5371e9df4cd1bdf93a52a3609fe8f` |
| Historical reanchor witness                                      | `f2c741cb6016c4bec458f37efcdc1d5082bf5851` |
| Sinon fake-timers 15.5.0 release                                 | `98201ac58e7ee89b7d0bb2c6617c4ec711f64db9` |

The current clock tree is `5f8aa171cf7629c44ab5e3931097c628e67b75f1`.
The original A–F baseline is the merge of PR \#20, with tree
`8a45dbc0eabb3b5698a5b000985b22d814b38e9d` \[[42](#ref-apackpr20)\].
Each study records its source revisions, environment, commands, and
hashes. Current functional reruns do not repin older numerical
certificates, cross-system comparisons, or performance measurements.

The original experiments and current independent refresh use Linux x64,
Node v24.22.3, and V8 13.6.233.17-node.63. Python rational checks use
the standard library. The supplied implementation checks use macOS arm64
and Node v24.16.0. Their browser results cover Chromium, Firefox, and
WebKit, including the configured Worker tests; package/cache identifiers
alone do not establish exact launched browser builds. The audit
validates the recorded evidence rather than claiming a fresh local
browser or mutation run.

## A.2 Current functional evidence

| Evidence                    | Result and unit                                                                                     |
|:----------------------------|:----------------------------------------------------------------------------------------------------|
| A1                          | 64 pairs, 128 executions, 9,536 coupled checkpoints; no mismatch                                    |
| A2                          | 32 histories in each of three profiles, 96 executions; 2,944 checkpoints per profile                |
| Independent A embeddings    | 423 exact values checked with Python rational arithmetic                                            |
| R                           | 24 pairs, 48 executions; 18 changed read traces, six changed deadline outcomes                      |
| S                           | 600 histories per deadline-capable profile; 1,200 executions; no extra observation after resumption |
| Maintained corpus           | 48 core history/profile executions; one additional exact-overflow execution                         |
| Selected conformance suites | 86 passing test-runner cases; sixteen paired adapter histories are a separately identified subset   |
| Canonical C                 | 112 schedules in four complete finite models; 11 specification tests; 15 focused controls           |
| D1                          | 44 scenarios, 6,130 callbacks; peak one live timer and one queued turn                              |

R uses four servicing states, three wall histories, and two profiles
under each policy. Raw monotonic time stays at zero; wall values are 0,
50, and 200, with target 100. Passive spies record the operation phase
of every source read. No public wall probe occurs before the deadline
outcome is determined. A separate audit reruns the study byte-for-byte
and checks all 1,854 recorded events. It does not extend R to positive
suspension spans, source-hook reentry, native timer jitter, Promises, or
browsers.

S retains its explicit observation checkpoint after duration
registration. Its current controller supplies the resumption checkpoint
itself. The six separate coupled-controller witnesses and sixteen paired
adapter histories are not added to S’s 1,200 generated executions.
Scope-rejection and reducer/replay calibration cases likewise remain
separate from positive clock histories.

The canonical C refresh uses the report’s consumer, runner, and
strengthened monitor at the pinned orderings revision. Its application
traces, outcomes, schedule counts, replay records, and cleanup checks
match the prior canonical evidence. An independently supplied repository
C rerun uses a different runner and newer orderings source; its eight
specification tests are recorded in the handoff, not substituted for the
canonical eleven. Ambient-timer negative-control elapsed samples are
incidental observations, not benchmark results.

## A.3 Supplied implementation and mutation evidence

The handoff contains 24 manifest-listed files; all checksums pass. All
24 identified apack-clock source files match the exact current Git
revision. The independently fetched orderings entry matches its supplied
source hash. Raw summaries record 415 Node passes and six skips, 1,236
browser passes and 27 skips, and passing type, build, package, workflow,
and mutation acceptance checks. Earlier 390- and 441-pass results belong
to different revisions and test inventories; they are preserved as
historical verification records, not treated as a change in coverage.

| Profile  | Killed | Timeout | Ledger-matched survivors | Total | Raw score |
|:---------|-------:|--------:|-------------------------:|------:|----------:|
| Default  |    427 |      89 |                        3 |   519 |    99.42% |
| Deadline |    621 |      83 |                        3 |   707 |    99.58% |
| Exact    |    690 |      81 |                        7 |   778 |    99.10% |

All thirteen surviving mutations match unique source-bound ledger
entries; all three acceptance gates pass. The audit checks recorded
identity, original text, and source fingerprints. It does not prove
equivalence, and timeouts remain distinct from assertion kills. Exact
statuses can vary between executions; the raw reports preserve this
run’s observations.

At the recorded evidence cutoff, current master CI run 48247735695 and
PR-head run 48246275046 were queued. They are not cited as passing. The
earlier completed run 48222415179 remains separately attributed to its
earlier revision \[[43](#ref-apackverification)\]. Local verification
and hosted CI are distinct evidence.

## A.4 Reproduction

The package contains report sources, figures, scripts, models, raw
traces, audit results, and manifests. It obtains Git checkouts and
locked dependencies separately. `REPRODUCING.md` gives the complete
procedure; `REPRODUCING-ARCHIVED.md` retains the original experiment
commands. Node must support native TypeScript imports. Figure generation
needs Matplotlib and NumPy; document generation uses Pandoc and either
Tectonic or XeLaTeX.

From the report root, with the specified clean checkouts and clock
lockfile dependencies prepared:

``` sh
# clock-after: 82bd825; clock-before: 22c5e83
# orderings: 625ed74 for the canonical application study
python scripts/refresh-v35.py \
  --clock /absolute/clock-after --orderings /absolute/orderings

node scripts/r-resumption-observations.mjs \
  /absolute/clock-before /absolute/clock-after evidence/R

python build_report.py --skip-figures
```

These commands replace their corresponding result files. Preserve the
delivered evidence if comparing a new run with the recorded one. The
refresh stages supplemental tests and the canonical application in
temporary directories; it does not edit the production implementation.
Reproducing D2/F requires the original baseline and a separate
measurement window without concurrent mutation or research workloads.

| Artifact                                  | Supported claim                                                                                     |
|:------------------------------------------|:----------------------------------------------------------------------------------------------------|
| `evidence/current/`                       | Current A1/A2/C/D1/S reruns, selected conformance tests, source/command manifests, and CI snapshots |
| `evidence/R/`                             | Paired resumption-policy traces, source delta, fixed design, results, and limitations               |
| `evidence/handoff/`                       | Supplied source-matched Node/browser/package evidence and raw mutation reports                      |
| `research/v3.5-audits/`                   | Independent handoff recount and R trace-consistency audit                                           |
| `evidence/A/` through `evidence/F/`       | Original functional and performance evidence, retained at its recorded revisions                    |
| `evidence/S/` and `evidence/maintenance/` | Earlier supplement, maintained-method review, and separately attributed CI records                  |
| `experiments/experiment-c/`               | Canonical consumer, runner, and specification used by the report                                    |
| `baseline-v2/`                            | Earlier numerical and historical witness evidence                                                   |
| `experiment-evidence-ledger.md`           | Claim-by-claim methods, results, provenance, and limits                                             |

Passing an expected-defect witness verifies its reproduction, not the
old implementation. A remote job status is not a local rerun. A live
JavaScript identity check is not preserved by JSON alone. Distributed
manifests and checksums identify the scripts and records supporting this
version.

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

This example isolates the inverse/forward distinction under nearest-even
Number addition. The virtual wall trajectory specified in the report
uses downward projection.

Run each driver example independently with a fresh `TestClock` at
elapsed zero. In the exact profile, elapsed time includes suspension
while active time excludes it:

``` typescript
const t = new TestClock({ wall: 0 })
await t.advance(10)
t.suspend()
await t.advance(20)
// elapsed() === 30; clock.monotonic() === 10
t.resume()
await t.advance(5)
// elapsed() === 35; clock.monotonic() === 15
```

The relative-duration completion comparison is:

``` typescript
const t = new TestClock({ wall: 0 })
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
and simulation*, Society for Modeling and Simulation International,
2017.
<https://www.research.autodesk.com/app/uploads/2023/03/a-taxonomy-of-event.pdf_rec9EtQL7GI1lnpYF.pdf>.
SpringSim-TMS/DEVS, 23–26 April 2017.</span>

</div>

<div id="ref-apackclock" class="csl-entry">

<span class="csl-left-margin">\[2\]
</span><span class="csl-right-inline">apack-clock contributors.
<span class="nocase">apack-clock</span>: Three clock implementations,
tests and build configuration. 2026.
<https://github.com/spankyed/apack-clock/tree/82bd825ee63f9f72c7a0f692b3aab0563c77f481>.
Current source revision 82bd825ee63f9f72c7a0f692b3aab0563c77f481;
earlier experimental revisions are identified separately in Appendix
A.</span>

</div>

<div id="ref-apackcontract" class="csl-entry">

<span class="csl-left-margin">\[3\]
</span><span class="csl-right-inline">apack-clock contributors. Temporal
contract and conformance profile. 2026.
<https://github.com/spankyed/apack-clock/blob/82bd825ee63f9f72c7a0f692b3aab0563c77f481/docs/temporal-contract.md>.
Temporal contract at revision 82bd825ee63f9f72c7a0f692b3aab0563c77f481,
including the resumption observation checkpoint.</span>

</div>

<div id="ref-dotnettime" class="csl-entry">

<span class="csl-left-margin">\[4\]
</span><span class="csl-right-inline">Microsoft. What is TimeProvider?
<https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-dotnettesting" class="csl-entry">

<span class="csl-left-margin">\[5\]
</span><span class="csl-right-inline">Microsoft. Testing with
FakeTimeProvider.
<https://learn.microsoft.com/en-us/dotnet/core/extensions/timeprovider-testing>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-twistedtime" class="csl-entry">

<span class="csl-left-margin">\[6\]
</span><span class="csl-right-inline">Twisted contributors.
<span class="nocase">twisted.internet.interfaces.IReactorTime</span>.
<https://docs.twisted.org/en/stable/api/twisted.internet.interfaces.IReactorTime.html>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-twistedclock" class="csl-entry">

<span class="csl-left-margin">\[7\]
</span><span class="csl-right-inline">Twisted contributors.
<span class="nocase">twisted.internet.task.Clock</span>.
<https://docs.twisted.org/en/stable/api/twisted.internet.task.Clock.html>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-effectclock" class="csl-entry">

<span class="csl-left-margin">\[8\]
</span><span class="csl-right-inline">Effect contributors. Clock API
reference. <https://effect.website/docs/v4/api/effect/Clock>. Official
documentation; accessed 7 December 2026; v4 API.</span>

</div>

<div id="ref-effecttest" class="csl-entry">

<span class="csl-left-margin">\[9\]
</span><span class="csl-right-inline">Effect contributors. TestClock.
<https://effect.website/docs/v4/testing/testclock>. Official
documentation; accessed 7 December 2026; v4 API.</span>

</div>

<div id="ref-rxjsmarble" class="csl-entry">

<span class="csl-left-margin">\[10\]
</span><span class="csl-right-inline">RxJS contributors. Testing RxJS
code with marble diagrams.
<https://github.com/ReactiveX/rxjs/blob/master/apps/rxjs.dev/content/guide/testing/marble-testing.md>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-sinon" class="csl-entry">

<span class="csl-left-margin">\[11\]
</span><span class="csl-right-inline">Sinon.JS contributors. FakeTimers:
Fake timers for JavaScript. <https://github.com/sinonjs/fake-timers>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-goldstein2018" class="csl-entry">

<span class="csl-left-margin">\[12\]
</span><span class="csl-right-inline">R. Goldstein, A. Khan, O. Dalle,
and G. Wainer. Multiscale representation of simulated time.
*SIMULATION*, vol. 94, no. 6, pp. 519–558, 2018.
<https://doi.org/10.1177/0037549717726868>.
<https://damassets.autodesk.net/content/dam/autodesk/research/publications-assets/pdf/multiscale-representation-of-simulated.pdf>.
Published online 28 September 2017; issue June 2018.</span>

</div>

<div id="ref-omnetppsimtime" class="csl-entry">

<span class="csl-left-margin">\[13\]
</span><span class="csl-right-inline">OMNeT++ contributors. Simulation
manual: Simulation time.
<https://doc.omnetpp.org/manual/ch-simple-modules>. Official
documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-lee2010" class="csl-entry">

<span class="csl-left-margin">\[14\]
</span><span class="csl-right-inline">E. A. Lee and S. Tripakis. Modal
models in Ptolemy. *3rd international workshop on equation-based
object-oriented modeling languages and tools*, vol. 47, pp. 11–21,
Linköping University Electronic Press, 2010.
<https://ptolemy.berkeley.edu/projects/chess/pubs/700/paper.pdf>.</span>

</div>

<div id="ref-simpy" class="csl-entry">

<span class="csl-left-margin">\[15\]
</span><span class="csl-right-inline">SimPy contributors. Time and
scheduling.
<https://simpy.readthedocs.io/en/latest/topical_guides/time_and_scheduling.html>.
Official documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-javapool" class="csl-entry">

<span class="csl-left-margin">\[16\]
</span><span class="csl-right-inline">Oracle.
ScheduledThreadPoolExecutor.
<https://docs.oracle.com/javase/8/docs/api/java/util/concurrent/ScheduledThreadPoolExecutor.html>.
Java SE 8 API specification; accessed 7 December 2026.</span>

</div>

<div id="ref-libuvtimers" class="csl-entry">

<span class="csl-left-margin">\[17\]
</span><span class="csl-right-inline">libuv contributors.
<span class="nocase">uv_timer_t</span>: Timer handle.
<https://docs.libuv.org/en/v1.x/timer.html>. Official v1.x
documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-quartzresume" class="csl-entry">

<span class="csl-left-margin">\[18\]
</span><span class="csl-right-inline">Quartz contributors. Scheduler:
Quartz enterprise job scheduler 2.4.1 API.
<https://www.quartz-scheduler.org/api/2.4.x/org/quartz/Scheduler.html>.
Official contracts for trigger resumption, start, and standby;
missed-fire handling differs between these operations.</span>

</div>

<div id="ref-quartzram" class="csl-entry">

<span class="csl-left-margin">\[19\]
</span><span class="csl-right-inline">Quartz contributors. RAMJobStore:
Trigger resumption and misfire handling.
<https://github.com/quartz-scheduler/quartz/blob/43a5e200a8a54c04babc4eaae335ae7feb32babf/quartz/src/main/java/org/quartz/simpl/RAMJobStore.java>.
Quartz 2.4.1 source, revision 43a5e200a8a54c04babc4eaae335ae7feb32babf;
resumeTrigger and applyMisfire.</span>

</div>

<div id="ref-apschedulerresume" class="csl-entry">

<span class="csl-left-margin">\[20\]
</span><span class="csl-right-inline">APScheduler contributors.
APScheduler 3.11.0: Base and asynchronous scheduler resumption.
<https://github.com/agronholm/apscheduler/tree/6c72a51416893eb0eebbe63d0f2a0151952cab59/src/apscheduler/schedulers>.
Source revision 6c72a51416893eb0eebbe63d0f2a0151952cab59; base.py resume
and process-jobs paths; asyncio.py run-in-event-loop and wakeup
paths.</span>

</div>

<div id="ref-libuvloop" class="csl-entry">

<span class="csl-left-margin">\[21\]
</span><span class="csl-right-inline">libuv contributors.
<span class="nocase">uv_loop_t</span>: Event loop.
<https://docs.libuv.org/en/v1.x/loop.html>. Official v1.x documentation;
cached uv_now and explicit uv_update_time.</span>

</div>

<div id="ref-linuxclocks" class="csl-entry">

<span class="csl-left-margin">\[22\]
</span><span class="csl-right-inline">Linux man-pages project.
<span class="nocase">clock_getres(2)</span>,
<span class="nocase">clock_gettime(2)</span>, and
<span class="nocase">clock_settime(2)</span>.
<https://www.man7.org/linux/man-pages/man2/clock_gettime.2.html>. Linux
man-pages 6.19; accessed 7 December 2026.</span>

</div>

<div id="ref-systemd" class="csl-entry">

<span class="csl-left-margin">\[23\]
</span><span class="csl-right-inline">systemd contributors.
<span class="nocase">systemd.timer</span>: Timer unit configuration.
<https://freedesktop.org/software/systemd/man/latest/systemd.timer.html>.
Official documentation displaying systemd 262; accessed 7 December
2026.</span>

</div>

<div id="ref-foundationdb" class="csl-entry">

<span class="csl-left-margin">\[24\]
</span><span class="csl-right-inline">FoundationDB contributors.
Simulation and testing.
<https://apple.github.io/foundationdb/testing.html>. Official
documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-blom2008" class="csl-entry">

<span class="csl-left-margin">\[25\]
</span><span class="csl-right-inline">S. Blom, T. Deiß, N. Ioustinova,
A. Kontio, J. van de Pol, A. Rennoch, and N. Sidorova. Simulated time
for host-based testing with TTCN-3. *Software Testing, Verification and
Reliability*, vol. 18, no. 1, pp. 29–49, 2008.
<https://doi.org/10.1002/stvr.372>.
<https://pure.tue.nl/ws/files/3002633/724123736090707.pdf>. Published
online 7 August 2007.</span>

</div>

<div id="ref-hessel2008" class="csl-entry">

<span class="csl-left-margin">\[26\]
</span><span class="csl-right-inline">A. Hessel, K. G. Larsen, M.
Mikucionis, B. Nielsen, P. Pettersson, and A. Skou. Testing real-time
systems using UPPAAL. *Formal methods and testing*, vol. 4949, pp.
77–117, Springer, 2008. <https://doi.org/10.1007/978-3-540-78917-8_3>.
<https://uppaal.org/texts/FMT2008.pdf>.</span>

</div>

<div id="ref-utting2012" class="csl-entry">

<span class="csl-left-margin">\[27\]
</span><span class="csl-right-inline">M. Utting, A. Pretschner, and B.
Legeard. A taxonomy of model-based testing approaches. *Software
Testing, Verification and Reliability*, vol. 22, no. 5, pp. 297–312,
2012. <https://doi.org/10.1002/stvr.456>.
<https://researchcommons.waikato.ac.nz/entities/publication/eb140299-43b5-4d35-8aae-5fcd8d519b90>.
Published online 12 April 2011; issue published August 2012.</span>

</div>

<div id="ref-chen1998" class="csl-entry">

<span class="csl-left-margin">\[28\]
</span><span class="csl-right-inline">T. Y. Chen, S. C. Cheung, and S.
M. Yiu. Metamorphic testing: A new approach for generating next test
cases. Department of Computer Science, The Hong Kong University of
Science and Technology, HKUST-CS98-01, 1998.
<https://www.cse.ust.hk/~scc/publ/CS98-01-metamorphictesting.pdf>. A
copy was deposited as arXiv:2002.12543 in 2020; the technical report is
dated 1998.</span>

</div>

<div id="ref-lamport1996" class="csl-entry">

<span class="csl-left-margin">\[29\]
</span><span class="csl-right-inline">L. Lamport. Refinement in
state-based formalisms. Digital Equipment Corporation, Systems Research
Center, 1996-001, 1996.
<https://lamport.azurewebsites.net/pubs/refinement.pdf>. Dated 18
December 1996; PDF copyright is 1997.</span>

</div>

<div id="ref-ecma2026promises" class="csl-entry">

<span class="csl-left-margin">\[30\]
</span><span class="csl-right-inline">Ecma International. ECMAScript
2026 language specification: Control abstraction objects. 2026.
<https://tc39.es/ecma262/2026/multipage/control-abstraction-objects.html>.
Promise objects and jobs; accessed 7 December 2026.</span>

</div>

<div id="ref-htmltimers" class="csl-entry">

<span class="csl-left-margin">\[31\]
</span><span class="csl-right-inline">WHATWG. HTML living standard:
timers.
<https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#timers>.
Living Standard; accessed 7 December 2026.</span>

</div>

<div id="ref-nodeTimers" class="csl-entry">

<span class="csl-left-margin">\[32\]
</span><span class="csl-right-inline">Node.js contributors. Timers:
<span class="nocase">Node.js</span> v24.22.3 documentation.
<https://nodejs.org/download/release/v24.22.3/docs/api/timers.html>.
Version-pinned official API documentation; accessed 7 December
2026.</span>

</div>

<div id="ref-ecma2026numbers" class="csl-entry">

<span class="csl-left-margin">\[33\]
</span><span class="csl-right-inline">Ecma International. ECMAScript
2026 language specification: ECMAScript data types and values. 2026.
<https://tc39.es/ecma262/2026/multipage/ecmascript-data-types-and-values.html>.
Number type and Number::add; accessed 7 December 2026.</span>

</div>

<div id="ref-ieee754" class="csl-entry">

<span class="csl-left-margin">\[34\]
</span><span class="csl-right-inline">IEEE. IEEE standard for
floating-point arithmetic. IEEE Std 754-2019, 2019.
<https://standards.ieee.org/ieee/754/6210/>. Accessed 7 December
2026.</span>

</div>

<div id="ref-goldberg1991" class="csl-entry">

<span class="csl-left-margin">\[35\]
</span><span class="csl-right-inline">D. Goldberg. What every computer
scientist should know about floating-point arithmetic. *ACM Computing
Surveys*, vol. 23, no. 1, pp. 5–48, 1991.
<https://doi.org/10.1145/103162.103163>.
<https://docs.oracle.com/cd/E19957-01/806-3568/ncg_goldberg.html>.
Original article March 1991; URL is an edited reprint in Oracle’s
Numerical Computation Guide.</span>

</div>

<div id="ref-apacknumerical" class="csl-entry">

<span class="csl-left-margin">\[36\]
</span><span class="csl-right-inline">apack-clock contributors.
Numerical conformance corpus and source-adapter tests. 2026.
<https://github.com/spankyed/apack-clock/tree/82bd825ee63f9f72c7a0f692b3aab0563c77f481/tests>.
Source revision 82bd825ee63f9f72c7a0f692b3aab0563c77f481; numerical
corpus, independent oracle, and exact-clock source-adapter
histories.</span>

</div>

<div id="ref-strykermetrics" class="csl-entry">

<span class="csl-left-margin">\[37\]
</span><span class="csl-right-inline">Stryker Mutator contributors.
Mutant states and metrics.
<https://stryker-mutator.io/docs/mutation-testing-elements/mutant-states-and-metrics/>.
Official metric definitions and treatment of timeouts and errors.</span>

</div>

<div id="ref-apackorderings" class="csl-entry">

<span class="csl-left-margin">\[38\]
</span><span class="csl-right-inline">apack-orderings contributors.
<span class="nocase">apack-orderings</span>: Source and documentation.
<https://github.com/spankyed/apack-orderings/tree/625ed74e77a7a8bb56bd87fdca8a1590a1be3f64>.
Lifecycle-control and passing-run-observation feature revision
625ed74e77a7a8bb56bd87fdca8a1590a1be3f64.</span>

</div>

<div id="ref-apackmutation" class="csl-entry">

<span class="csl-left-margin">\[39\]
</span><span class="csl-right-inline">apack-clock contributors. Mutation
acceptance gate and equivalence ledger. 2026.
<https://github.com/spankyed/apack-clock/blob/82bd825ee63f9f72c7a0f692b3aab0563c77f481/scripts/mutation-gate.mjs>.
Source revision 82bd825ee63f9f72c7a0f692b3aab0563c77f481; accompanying
ledger mutation-equivalents.json and Stryker configuration reviewed at
the same revision.</span>

</div>

<div id="ref-sinonPinned" class="csl-entry">

<span class="csl-left-margin">\[40\]
</span><span class="csl-right-inline">Sinon.JS contributors. FakeTimers
15.5.0: Source and documentation.
<https://github.com/sinonjs/fake-timers/tree/98201ac58e7ee89b7d0bb2c6617c4ec711f64db9>.
Release 15.5.0; revision
98201ac58e7ee89b7d0bb2c6617c4ec711f64db9.</span>

</div>

<div id="ref-nodeHrtime" class="csl-entry">

<span class="csl-left-margin">\[41\]
</span><span class="csl-right-inline">Node.js contributors. Process:
<span class="nocase">process.hrtime.bigint()</span>,
<span class="nocase">Node.js</span> v24.22.3 documentation.
<https://nodejs.org/download/release/v24.22.3/docs/api/process.html#processhrtimebigint>.
Node.js v24.22.3 API documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-apackpr20" class="csl-entry">

<span class="csl-left-margin">\[42\]
</span><span class="csl-right-inline">apack-clock contributors. Pull
request 20: Harden registration ownership, zero-span suspension
identity, and the canonical contract. 2026.
<https://github.com/spankyed/apack-clock/pull/20>. Merged as
eaf482aba9478f06b5d1dfe776031f4682aa3807.</span>

</div>

<div id="ref-apackverification" class="csl-entry">

<span class="csl-left-margin">\[43\]
</span><span class="csl-right-inline">apack-clock contributors.
Continuous integration run 48222415179. 2026.
<https://github.com/spankyed/apack-clock/actions/runs/48222415179>.
Recorded head 14cfc5c0f04cff65029e3025b6400da8eb133dba; completed jobs
and source attribution preserved in the accompanying evidence.</span>

</div>

</div>
