# What a Virtual Clock Must Preserve

## Contracts and Conformance for JavaScript Time Services

Angel J Santiago

Technical report, research draft v1.0. 7 December 2026. Not peer reviewed.

## Abstract

A controllable timestamp does not by itself provide faithful virtual execution of a time-dependent program. A time service also decides when callbacks are eligible, how eligible callbacks are ordered, and where its environment presents the next clock observation. This report separates these obligations and studies their interaction in apack-clock, a JavaScript service with active-duration waits, retained wall deadlines, explicit suspension, and a virtual driver using the production scheduling core. We define an operational contract, prove limited results about observational ambiguity and stable admitted priority, and give a binary64 counterexample to an unconditional relative-wall completion guarantee. An independently implemented lower-bound oracle identifies first eligible representable offsets. Reproductions across four source revisions distinguish historical defects from repairs and a remaining event-dependent reanchoring failure. The latest inspected revision passes 128 Node tests and repairs four earlier counterexample traces, yet empty callbacks within one drain can still change existing callback order and effects. The resulting contribution is a specification and verification case study: a correct local boundary search does not establish preservation of the trajectory being searched. It is not a proof of the entire implementation or a claim of a new general scheduling algorithm.

# 1. Scope, evidence, and research questions

Time is both an input and a means of arranging future execution. A
program that accepts an injected timestamp function but schedules
through an unrelated global timer still depends on an uncontrolled
temporal environment. Replacing that timestamp can change what the
program believes without changing when it executes. A useful time
dependency therefore needs a contract connecting observations, waits,
cancellation, lifecycle, and delivery.

apack-clock provides a compact case study. Its consumer interface
contains `now`, `monotonic`, `after`, `until`, and `sleep`; a separate
controller owns suspension, resumption, and closure. Its test driver
replaces clock sources and delivery facilities while retaining the
production scheduling implementation. These choices make several subtle
obligations visible in a small implementation \[[1](#ref-apackclock)\].

This report asks four questions. **RQ1:** Which temporal properties can
be stated independently of a queue implementation? **RQ2:** Which
properties are limited by sampled observations and machine arithmetic?
**RQ3:** How can independent checks expose violations that ordinary
implementation tests miss? **RQ4:** What can this design establish about
composition with another deterministic execution environment?

The investigation supports a precise synthesis and engineering case
study. It supplies a proposed contract, short proofs under stated
assumptions, executable numerical checks, and versioned counterexamples.
It does not establish priority over all prior work, broad cross-library
defect prevalence, or unrestricted production/virtual equivalence. The
current implementation is an object of evaluation, not an assumed
conforming reference.

## Examined artifacts

GitHub PR \#16 remained open at inspection on 7 December 2026. The
initial tracked working tree matched C. A final remote check found the
newer revision D, which was fetched, inspected, and tested in an
isolated detached worktree before the source cut-off. Public issue
comments, inline review comments, and submitted reviews were empty in
the retrieved API responses; the PR description, commits, source,
documentation, and local review leads supplied the project evidence.
Significant leads were rerun against unmodified source snapshots. Full
identifiers, recorded retrieval times, and commands appear in the
accompanying evidence and Appendix A. Claims about the latest revision
mean D, not subsequent changes to the live PR.

| Label | Revision  | Role                                                                                                        |
|:------|:----------|:------------------------------------------------------------------------------------------------------------|
| B     | `5ead3a1` | PR base, before `until` support                                                                             |
| H     | `a0825f0` | Historical three-queue and wall-snapping design                                                             |
| C     | `00f84cc` | Intermediate head: two heaps, no implicit wall snapping, nearest-even anchored wall arithmetic              |
| D     | `f2c741c` | Latest inspected head: decoupled step origins, directed outer wall addition, bit-ordered lower-bound search |

All fresh execution reported here used Node v24.22.3 on Linux x64. The
evidence distinguishes **derived** statements, **reproduced**
observations, **inspected** implementation properties, and **proposed**
conformance obligations. A passing reproduction harness can confirm an
expected defect; it must not be mistaken for a passing conformance
suite.

# 2. Motivating examples

## A calendar deadline is not an active duration

Consider a job registered at 22:00 for 09:00 the following day.
Converting its wall target into `after(target - now())` asks for eleven
hours of active time. If the application explicitly suspends counting
from 23:00 until 08:00, only one active hour has elapsed on resumption.
The converted duration finishes at 18:00. A retained wall deadline
instead becomes eligible at 09:00.

The reproduction artifact executes this scenario at C and D using
numeric wall hours, without time-zone or daylight-saving calculations.
It also resumes at 10:00: the wall deadline runs on the next serviced
turn at 10:00, whereas the converted duration finishes at 20:00. These
are synthetic consumers, not observations of a deployed cron
integration. They demonstrate that the choice of temporal domain is part
of application meaning.

## A correct endpoint can conceal a different execution

Let the initial wall reading be `W = 1_700_000_000_000`. Register a
duration callback at offset `0.49995` and a wall deadline at `W + 0.5`.
At C, advancing by one millisecond runs the duration first. Adding an
empty duration callback at `0.4999` makes the wall deadline run first.
Both executions end at elapsed `1` and wall `W + 1`.

The difference becomes consequential when the wall callback cancels the
duration callback. A synthetic consumer increments a counter to
represent an action: at C, the count is one without the empty callback
and zero with it. No external request is sent. The heap comparator
remains a total order; the difference originates in when the driver
makes the core observe the wall source. D repairs this trace while
changing the wall arithmetic policy. Section 8 explains that repair and
a separate D counterexample in which internal reanchoring during one
drain again changes order and effects.

# 3. Related work and intellectual context

## Time services and controlled scheduling

.NET’s `TimeProvider` unifies date/time readings, elapsed-time
measurement, and timer creation, with `FakeTimeProvider` for controlled
tests \[[2](#ref-dotnettime)\]. Effect exposes clock services and a test
clock within its effect runtime \[[3](#ref-effectclock),
[4](#ref-effecttest)\]. Twisted’s `IReactorTime` combines time readings
and delayed calls; `task.Clock` provides a deterministic, controllable
implementation \[[5](#ref-twistedtime), [6](#ref-twistedclock)\]. These
are direct precedents for replacing a temporal dependency. apack-clock’s
small ordinary-JavaScript interface and explicit lifecycle owner are a
particular realization, not the invention of that principle.

RxJS schedulers combine execution context, scheduling, and a notion of
time; `TestScheduler` supports virtual execution of scheduled observable
behavior. Its official testing guidance identifies limits involving
native Promise-based work \[[7](#ref-rxjs), [8](#ref-rxjsmarble)\].
Sinon fake-timers supplies a standalone clock as well as optional
installation into global facilities, asynchronous stepping, and
system-time adjustment \[[9](#ref-sinon)\]. It would be inaccurate to
classify every fake-timer approach as global monkey-patching, or to
infer that a larger API has weaker semantics.

Java’s `ScheduledExecutorService` accepts relative delays and warns that
date-to-delay conversion does not guarantee continued alignment with an
absolute date \[[10](#ref-javaexec)\]. `ScheduledThreadPoolExecutor`
distinguishes enablement from actual execution, specifies FIFO
enablement for exact-time ties, and offers a cancellation-removal policy
\[[11](#ref-javapool)\]. Thread-pool completion order is not the same
property as a single-threaded callback dispatch order.

## Clock domains, stable queues, and timed systems

POSIX specifies that changing realtime changes expiration of absolute
realtime services while leaving relative waits and timers unaffected
\[[12](#ref-posixclocks)\]. Linux further distinguishes adjustable
realtime, monotonic time, and suspend-inclusive boottime. Explicit
application suspension is a separate policy from kernel accounting of
machine sleep \[[13](#ref-linuxclocks)\]. systemd provides monotonic and
calendar timers and documents suspension-related behavior
\[[14](#ref-systemd)\]. Thus retained wall targets and duration-based
waits have systems precedents. apack-clock’s nondecreasing *observed*
wall policy is an additional choice.

SimPy’s event heap includes time and an increasing event identifier to
resolve equal-time order \[[15](#ref-simpy)\]. libuv compares timer
timeout and a start identifier \[[16](#ref-libuv)\]. These establish
direct precedent for timestamp tie-breakers. They do not determine
apack-clock’s conditional reassignment of an ordering ticket when a wall
deadline is admitted.

Timed automata formalize systems with real-valued clocks and timed
transitions \[[17](#ref-alur1994)\]. Lee and Tripakis describe
dynamically created timers that can freeze and resume, an environment
constrained not to skip expiration, and superdense time for ordered
events at one real-time instant \[[18](#ref-lee2010)\]. This is a close
conceptual predecessor. A superdense microstep represents a semantic
step at the same real-valued model-time coordinate; apack-clock’s ticket
instead encodes its chosen admission priority. They must not be
identified merely because both add an ordering dimension.

## Numerical simulation and verification

Goldberg explains the system-design consequences of floating-point
representation and rounding \[[19](#ref-goldberg1991)\]. Goldstein and
colleagues directly study time-representation errors, including event
reordering and interactions between model and simulator arithmetic, and
propose a multiscale representation \[[20](#ref-goldstein2018)\]. Their
work substantially anticipates the numerical problem. The narrower
concern here is a contract realized through JavaScript’s existing
`number` interface, rather than a new representation for simulated time.

FoundationDB’s Flow runtime supports production and deterministic
simulated execution within an environment that models far more than a
clock \[[21](#ref-foundationdb)\]. CHESS systematically explores and
replays concurrent schedules \[[22](#ref-musuvathi2008)\]. These
precedents demonstrate the importance of controlling the execution
environment. A time service alone does not control network responses,
randomness, or all native asynchronous completions.

Model-based testing and metamorphic testing provide established
foundations for the verification proposed here \[[23](#ref-utting2012),
[24](#ref-chen1998)\]. Relations such as removing an unrelated entry or
changing only a wall anchor are domain-specific test obligations within
those methods. State-based refinement provides a language for comparing
implementations while hiding internal steps, but the appropriate
relation still has to be defined for the particular environment
\[[25](#ref-lamport1996)\]. The report’s contribution is therefore the
contract and evidence assembled around these obligations, not ownership
of the underlying techniques.

# 4. Foundations: sources, observations, and arithmetic

## Four temporal quantities

Let $M$ denote the raw monotonic source and $W$ the raw wall source. An
observation is an actual source answer at a particular position in an
execution. It is not an assumption that the environment continuously
informs the scheduler of every change. The implementation’s look reads
monotonic time before wall time; the ordered answers should remain
visible in an execution trace rather than being silently treated as a
physically atomic sample.

The service exposes two derived quantities. Its observed wall value $H$
is the maximum finite wall reading observed so far; non-finite readings
are ignored after a finite value exists. Operations requiring wall time
fail if no finite reading has ever been observed. Active time $A$
follows raw monotonic time while counting is enabled and freezes during
explicit suspension.

Monotonicity and suspension accounting are different properties. A
counter can be monotone whether or not it includes suspended intervals.
A clock service must state both which source changes it rejects and
which intervals it counts. apack-clock relies on a nondecreasing finite
raw monotonic source with finite relevant differences; it does not infer
sleep from a late wake.

## Consequences of the high-water wall policy

If the service once observes a wall reading one day in the future,
correcting the raw source backward does not lower $H$. A newly
registered deadline inside that observed day is immediately eligible.
The policy gives irreversible observed eligibility, but sacrifices
agreement with a subsequently corrected civil clock. It cannot retract
callbacks already executed during the error.

This is a product tradeoff. A retained raw-wall policy, a high-water
policy, and a policy that revokes eligibility after correction describe
different services. Conformance tests must identify which is intended.
The phrase “never early” must refer to the selected policy; under C it
does not mean “never before the currently corrected raw wall reading
reaches the target.”

## Machine arithmetic is part of the contract

Let $\mathbb F$ be binary64 numbers and write $x\oplus y$ and
$x\ominus y$ for rounded addition and subtraction. Parentheses fix the
operation tree. ECMAScript specifies these operations using IEEE 754
binary double-precision arithmetic and explicitly notes that addition is
not always associative \[[26](#ref-ecma2026numbers),
[27](#ref-ieee754)\]. Mathematical real-number identities do not
authorize reassociation of a machine program.

At active reading $a$, C registers a duration $d$ using

$$d_A=a\oplus\max(0,d).$$

Its duration safety condition is $A\geq d_A$, with finite-input and
finite-result validation. A positive duration can round to $d_A=a$ at a
coarse origin and become eligible for a later turn immediately. This is
safety relative to the rounded threshold, not a lower bound of $d$ exact
real milliseconds. An upward-rounded deadline would define a different
contract.

The report uses real-valued histories only for information-limit
arguments and uses explicit rounded expressions for implementation
conformance. It does not transfer a theorem from one level to the other
without stating the connection.

# 5. A small operational model

## State and environment

The following scheduler model describes the core policy retained in C
and D; their different virtual source mappings are treated separately in
Section 8. Define core state

$$S=(b,r,s,H,c,P,D,q,L,T,U,R).$$

Here $b$ is the active-time base, $r$ the raw resume anchor, and $s$
either absent or the raw reading captured at suspension. $H$ is the
observed wall value or undefined. $c$ is the active coordinate of the
preceding deadline look. $P$ is a finite set of admitted entries,
including duration entries whose active deadlines are still in the
future; $D$ is a finite set of unresolved wall deadlines. $q$ supplies
fresh natural-number tickets in the abstract model. $L$ is open or
closed. $T$ is the logically current host timer plan, $U$ records a
requested dispatch turn, and $R$ records execution of user callback
code.

An entry has a distinct identity, callback, lifecycle status, and either
an unresolved wall target or an admitted key $(d,o)$. Heap indices are
representation details and do not belong in the abstract state. Sleep
promises add settlement obligations associated with live entries; their
resolution or rejection does not imply termination of arbitrary tasks
waiting on them.

The environment supplies commands, ordered source answers, and delivery
notifications. A complete input trace also accounts for callback actions
and relevant asynchronous completions. Determinism is conditional on
fixing these inputs. Native I/O or global clock reads outside the
interface invalidate that premise.

When active, define

$$A_F(m)=b\oplus(m\ominus r).$$

While suspended, replace $m$ by $s$. The implementation initializes
$b=r=0$, so an arbitrary nonzero raw origin remains visible; the core
does not promise that every custom controller begins at zero. A virtual
driver may choose a zero origin for its own sources.

The source contracts require finite nondecreasing monotonic answers,
suitable finite differences, non-inline timer and turn delivery, and
FIFO requested turns. Timer notifications may be early, late, or stale.
Finite-result and fresh-ticket assumptions must additionally be stated
where proofs require them. The abstract model does not grant infinite
precision to the concrete implementation.

## Principal transitions

**Register duration.** Validate the duration and lifecycle state, obtain
$a=A_F(m)$, calculate $d_A$, reject a non-finite result, allocate a
fresh ticket, and insert the entry into $P$. Arrange non-inline delivery
if it is eligible.

**Observe wall.** A finite reading $w$ updates $H$ to $\max(H,w)$, or
initializes it. A non-finite reading leaves a defined $H$ unchanged. A
simple `now()` read without unresolved deadlines need not update $c$. A
*look* additionally performs admission and updates that observation
frontier.

**Register wall deadline.** Validate a finite target and open lifecycle
before observing sources, then perform a look. A target $z\leq H$ enters
$P$ at the current active coordinate with a fresh ticket; a later target
enters $D$. Immediate `until` therefore has the same queue placement as
`after(0)` at that observation. They are not whole-program equivalents:
`until` also observes wall time and can admit other deadlines.

**Admit wall deadlines.** During a look at active reading $a$, process
every $z\leq H$ in unresolved $(z,o)$ order. For the selected
apack-clock policy, compute

$$p=a\ominus(H\ominus z).$$

If $p\leq c$, assign $(c,q)$ and consume a fresh ticket. Otherwise
assign $(p,o)$, retaining the registration ticket. Move the entry from
$D$ to $P$ and keep that key fixed thereafter. Finally set $c=a$. This
rule specifies arbitration; it is not a measurement of a hidden
historical crossing instant.

**Dispatch.** If open and active, perform required observations and
select the least key in $P$. Dispatch only if its active due predicate
holds. Remove the entry and mark it dispatched before invoking its
callback. User code may register, cancel, observe, suspend, or close;
those actions become subsequent transitions. Reconcile delivery after
the callback returns or throws.

**Cancel.** Remove a live entry from whichever set currently owns it and
mark it cancelled. Repeated cancellation has no effect. Reconciliation
may cause new observations, which remain part of the input trace.
Cancellation cannot undo effects of a callback already executing.

**Suspend and resume.** Suspend captures $s=m$, performs any required
boundary look, and disarms the logical timer. Resume assigns

$$b:=b\oplus(s\ominus r),\qquad r:=m,$$

then clears $s$ and reconciles delivery. The updated $b$ uses exactly
the expression supplying the suspended active reading. Subject to finite
values, this establishes continuity at resume. Wall eligibility can
change while active counting is frozen.

**Close.** If suspended, first apply the same active-base/resume-anchor
update using the current raw reading and clear $s$, as the
implementation does. Mark closed, disarm delivery, remove waiting
entries and callback references, reject pending sleeps, and release
owned turn resources. Later scheduling fails. Late deliveries from
external sources become inert. Closure is not a join operation for
external work started by an earlier callback, and it does not freeze
later readable active time.

## Traces and behavioral substitution

Let $\tau$ be a finite or infinite execution trace. Its observation
projection records ordered source answers; a public projection
$\pi(\tau)$ records selected externally visible events, such as returned
time values, callback identities and order, promise settlement, and
errors. The projection must be stated before comparing implementations.
It must not erase a counterexample’s observable difference merely to
make a relation hold.

For a declared input fragment $\Gamma$, say implementation $V$ refines
abstract service $S$ under $\pi$ when every permitted execution of $V$
on an input in $\Gamma$ projects to an execution allowed by $S$.
Internal timer hops may become unobservable steps, while chosen clock
readings and callback order remain visible. Two adapters can each refine
a common service without having identical concrete executions. This
report defines that comparison target but does not prove refinement of
the complete TypeScript implementation. Its fixed-input determinism
claim follows only for the defined deterministic transition map, by
induction over equal commands, answers, deliveries, and callback
actions.

## What the abstract model does and does not establish

The model separates the temporal policy from its indexed-heap
representation. Its transition rules make a set-based oracle possible.
They also expose missing premises: uniqueness of tickets, finite
arithmetic, and treatment of callback effects. This is an
implementation-independent specification of the selected policy, not a
mechanically checked refinement proof for the TypeScript source.

The exact observations caused by an operation are part of the adapter’s
behavior. A successful dispatch may read before the callback and again
while rearming afterward. Treating the entire operation as one timeless
atomic sample would erase legitimate changes introduced by callback
execution.

# 6. Contract laws and their scope

The following laws form a proposed conformance profile. Some are
supported by the inspected core and existing tests; others expose driver
violations across the examined revisions. The profile must not be read
as a blanket claim that C or D satisfies every law.

| Law                                  | Required behavior and qualification                                                                                                                                           |
|:-------------------------------------|:------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Eligibility safety                   | Dispatch requires open, active, live status and the authoritative eligibility condition. Duration thresholds use declared rounding; wall admission uses observed-wall policy. |
| At-most-once and cancellation safety | A pending identity cancelled successfully cannot dispatch later. Removal precedes callback invocation. Already-running effects are outside cancellation’s scope.              |
| Domain isolation                     | With advancement, lifecycle actions, and controlled callback effects fixed, wall-only changes preserve the active trajectory and existing duration thresholds.                |
| Suspension continuity                | Active readings remain constant while suspended and resume from that value without counting the suspended interval.                                                           |
| Stable admitted priority             | With admitted keys fixed, deleting an unrelated identity preserves survivors’ relative priority.                                                                              |
| Fixed-input determinism              | Equal initial states and complete equal input traces produce equal output traces. Uncontrolled dependencies are excluded.                                                     |
| Advance completeness                 | Successful bounded advancement services work required through its declared endpoint, subject to lifecycle state, finite generated work, and the error contract.               |
| First eligible progression           | On a fixed source segment, an earliest-event driver selects the least representable eligible offset in range.                                                                 |
| Trajectory independence              | Irrelevant queued work does not alter the declared source mapping or endpoint when explicit driver operations are fixed.                                                      |
| Finite-state preservation            | The committed numerical state satisfies the finite-value conditions actually validated.                                                                                       |
| Conditional liveness                 | Eligible work eventually progresses given suitable delivery fairness, activation, terminating callbacks, and no infinite higher-priority work.                                |
| Bounded ownership and cleanup        | At most one timer plan and one requested scheduler turn are logically current; dead entries release callbacks; closure releases owned resources.                              |

These are not all unconditional trace-equivalence statements. Deleting a
callback can remove future registrations. Cancelling a head can change
timer rearming and therefore the wall samples obtained. Holding
observations fixed is essential when testing priority independently from
observation policy. Similarly, a wall-dependent callback may
legitimately change other application behavior even when the underlying
active source is isolated.

There is also no universal associative stepping law. `advance(a + b)`
and two successive advances evaluate different arithmetic trees unless
the driver contract defines a common accumulation scheme. A useful
relation compares executions under the *same declared numerical
trajectory*, rather than assuming real arithmetic for all partitions.

**Proposition 1 (fixed-key deletion stability).** Let $E$ be a finite
set of entries with immutable, injective keys in a total order, and let
$F\subseteq E$. Sorting $F$ yields the subsequence of the sorted $E$
containing exactly $F$.

*Proof.* For any distinct $x,y\in F$, their comparison depends only on
their unchanged keys. It has the same outcome in $E$ and $F$. The total
order therefore fixes the same pairwise precedence for every surviving
pair; the unique sorted sequence is the stated subsequence. $\square$

The result applies to priority, independent of whether the
implementation uses heaps, trees, or a sorted array. It does not prove
that callback effects or later observations remain equal. The concrete
counter supplies distinct tickets only within its supported allocation
range; the representation-limits discussion revisits that premise.

# 7. Observations cannot recover unobserved history

Historical occurrence, observable eligibility, assigned priority, and
actual dispatch are different events. A wall threshold may cross between
observations. Its next observation can establish eligibility without
locating the crossing exactly. A priority policy can then assign an
order, while actual callback execution waits for host delivery.

**Proposition 2 (historical-order ambiguity).** A deterministic
scheduler receiving only endpoint samples cannot always recover the
historical order of a duration expiry and a wall-target crossing when an
unobserved wall discontinuity is permitted.

*Proof.* Let active and raw monotonic time equal real parameter $t$,
with observations only at $t=0$ and $t=10$. A duration expires at $t=5$
and a wall deadline targets $10$. Construct two nondecreasing wall
histories:

$$W_1(t)=t+10\mathbf{1}_{t\geq2},\qquad
W_2(t)=t+10\mathbf{1}_{t\geq8}.$$

Both yield samples $(M,W)=(0,0)$ and $(10,20)$. In the first history the
wall target crosses at $t=2$, before the duration. In the second it
crosses at $t=8$, after the duration. Commands, samples, and delayed
host delivery can be identical. A deterministic scheduler consequently
returns the same ordering for both histories, and cannot match both
historical orders. $\square$

![Two constructed wall histories with identical observed endpoints and opposite historical order relative to a duration expiry. The curves are a proof construction, not measurements.](figures/indistinguishable-histories.png)

*Two constructed wall histories with identical observed endpoints and opposite historical order relative to a duration expiry. The curves are a proof construction, not measurements.*

The limitation holds even without wall rollback. More observations can
distinguish some histories, but unavailable information cannot be
recovered by a better heap. This elementary argument motivates a stated
arbitration policy; it does not uniquely justify apack-clock’s
projection formula. A policy could instead prioritize registration order
at admission or use another declared boundary rule, with different
consequences.

In C, a boundary-clamped deadline is placed at $c$. It follows entries
already assigned the same $c$ because it receives a fresh ticket. It may
nevertheless precede a duration whose due coordinate lies strictly
between $c$ and the current $a$. Therefore “behind everything already
overdue” would overstate the guarantee. Equality $p=c$ takes the
boundary branch; this includes suspension, coarse source readings, and
rounding, not merely a detected wall jump.

# 8. Faithful numerical progression

## A source trajectory is more than its current reading

The intermediate driver C represents raw monotonic and wall values using
anchors and an offset $x$:

$$M_F(x)=m_0\oplus x,\qquad
W_F(x)=w_0\oplus(x\ominus x_0).$$

It computes active time through the core’s additional anchors. A driver
therefore has two numerical obligations: preserve its declared source
trajectory across representation changes, and choose observations along
that trajectory correctly. Matching one currently visible reading does
not prove that two anchor states have identical future behavior.

At C, `setWall` outside advancement resets the monotonic base and
offset; inside advancement it changes only wall anchors. A no-op wall
reset can consequently change future active progression. At an origin of
$2^{53}$, the two contexts also retain different sub-ULP progress in
subsequent wall readings. D repairs these specific traces by separating
wall updates from monotonic state. Its new accumulation and commitment
policy must nevertheless be evaluated separately, as shown below.

## Inverting an expression is not inverting its rounded predicate

For an unresolved target $z>H$ at the start of a segment with finite,
nondecreasing wall readings, define the forward eligibility predicate

$$P_z(x)=[W_F(x)\geq z].$$

An entry already eligible through $H$ needs no future crossing search.
For the unresolved case, an algebraic candidate such as
$x_0\oplus(z\ominus w_0)$ may be useful, but does not establish the
first representable $x$ satisfying $P_z$. The mapping can be constant
over a long interval of representable offsets.

For `W = 1_700_000_000_000` and `z = W + 0.5`, the inverse is `0.5`, yet
`W + 0.4999 >= z` is true. This example admits an exact derivation. $W$
lies in $[2^{40},2^{41})$, so neighboring wall values are spaced by
$2^{-12}$ milliseconds. The target’s low significand bit is even. Its
included lower rounding midpoint is therefore reached at

$$x_* = 0.5-2^{-13}=0.4998779296875.$$

The preceding representable offset, `0.49987792968749994`, fails the
predicate. Both the direct derivation and an independent bit-ordered
oracle establish this boundary. An upward correction loop can prevent
early selection after a low inverse estimate, but cannot repair an
estimate that lands inside an already-eligible plateau.

![Nearest-even wall eligibility in C’s source model. The first eligible offset precedes the algebraic inverse; choosing the inverse can change which other callback is observed first. Values are computed from the stated binary64 expression.](figures/rounding-boundary.png)

*Nearest-even wall eligibility in C’s source model. The first eligible offset precedes the algebraic inverse; choosing the inverse can change which other callback is observed first. Values are computed from the stated binary64 expression.*

This separates three properties. *Safety* requires $P_z(x)$ at dispatch.
*Endpoint completeness* requires servicing work whose predicate holds at
the accepted limit. *First eligibility* requires the least representable
satisfying offset. C’s forward checks at an advance limit improve
completeness but do not prove first eligibility. A sole deadline runs at
`0.5` under `next()` and at `0.4999` under `advance(0.4999)`. The
extra-work counterexample follows because earlier observations can admit
that deadline before another callback executes.

A weaker contract allowing arbitrary late observations could permit both
traces. At C, the reproduced issue is failure of the stronger
earliest-event ambition and the resulting driver-dependent order, not a
renewed failure of its total comparator. The numerical boundary above
belongs to the stated nearest-even expression; D chooses a different
wall predicate.

## An incompatible set of convenience guarantees

**Proposition 3 (anchored relative-wall incompatibility).** Under
JavaScript binary64 arithmetic, the following three guarantees cannot
all hold for every finite $W$ and nonnegative finite $x,d$ with an
accepted finite endpoint: (i) wall time follows the fixed anchor
expression $W_F(x)=W\oplus x$; (ii) an advance by $d$ ends at
$x\oplus d$ without extending that endpoint; and (iii) a newly
registered `until(now() + d)` always dispatches by that endpoint while
respecting its forward wall predicate.

*Proof by counterexample.* Choose `W = 1000.3`, `x = 0.1`, and
`d = 0.2`, with no prior observed high-water value above the starting
reading. The registered target is

$$z=(W\oplus x)\oplus d=1000.6,$$

while the endpoint reading is

$$W\oplus(x\oplus d)=1000.5999999999999<z.$$

The fixed wall trajectory is nondecreasing over the relevant finite
segment, so no earlier point through that endpoint satisfies the
predicate. Dispatch would violate safety; moving wall time or extending
advancement would violate another premise. $\square$

This is a limitation of the stated combination, not a theorem against
all relative-wall APIs or all representations. A different accumulation
scheme, integer units, an explicit duration operation, or a changed
completion promise can define a different contract. An arbitrary epsilon
does not establish which one is intended.

Historical H enforced the convenience pattern through snapping. In a
reproduced 100-step experiment at epoch scale, optional empty deadlines
changed wall advancement from `10` to `10.009765625` milliseconds. C
removes that scheduling-dependent drift and deliberately leaves the
counterexample’s target pending. That pending result is consistent with
C’s no-snapping policy and is not itself a defect. D changes the
requested target in this example because its preceding wall reading uses
different rounding; the proposition remains a theorem about its
explicitly stated anchored expression.

## Anchor preservation and validated endpoints

Reanchoring must preserve an entire forward mapping on the supported
future interval, not just equality at the present point. With advances
`0.1`, `0.2`, and `0.3`, a no-op `setWall(now())` at C changes the final
elapsed value from `0.6000000000000001` to `0.6`. A duration registered
for the former value then remains pending. The operation has crossed a
domain boundary through arithmetic regrouping.

Overflow checks face the same obligation. The reproduced inputs

``` javascript
const a = 1.7976931348623155e308;
const b = 9.9792015476736e291;
const c = 1.99584030953472e292;
```

satisfy `Number.isFinite((a + b) + c)`, while `a + (b + c)` is
`Infinity`. C checks an elapsed-plus-duration expression but commits a
separately grouped offset/base expression. The trace
`advance(a); setWall(0); advance(b); advance(c)` accepts all operations
and reaches infinity. Validating the actual committed expression,
preferably computing it once and reusing it, is a concrete proof
obligation rather than a stylistic preference.

The analysis does not require ordinary applications to run near the
largest finite number. An API that explicitly accepts finite numbers and
rejects overflowing advancement needs a consistent boundary rule across
its advertised domain.

## An independent first-eligible oracle

For nonnegative finite binary64 values, unsigned bit encodings preserve
numerical order when negative zero is normalized to positive zero. The
artifact searches these encodings rather than repeating the driver’s
inverse arithmetic. Given a pure predicate $P$ that is false-to-true
monotone on a closed finite interval $[l,u]$, it first checks the
endpoints and then performs integer lower-bound bisection.

``` text
if P(l): return l
if l = u or not P(u): return no solution
lo := bits(l) + 1; hi := bits(u)
while lo < hi:
    mid := lo + floor((hi - lo) / 2)
    if P(value(mid)): hi := mid
    else: lo := mid + 1
return value(lo)
```

**Proposition 4 (oracle correctness and bound).** Under those premises,
the algorithm returns the least representable satisfying value, or
correctly reports none. It requires at most 65 predicate evaluations,
including endpoint checks.

*Proof.* A true lower endpoint is minimal; a false upper endpoint
excludes a solution by monotonicity. Otherwise the first satisfying
encoding lies in the maintained interval. A true midpoint keeps it at or
below the midpoint; a false midpoint places it strictly above. Each
update preserves the invariant and strictly reduces the integer
interval. There are fewer than $2^{63}$ nonnegative finite encodings, so
at most 63 bisection probes remain after the two endpoint probes. At
termination the sole candidate is the first satisfying encoding.
$\square$

The oracle’s test harness additionally checks that the selected point
satisfies $P$ and that its predecessor fails when in range. It passed
1,009 lower-bound cases: 1,000 generated exactly known representable
thresholds and nine boundary cases, including subnormal, extreme, epoch,
and coarse-origin examples. These tests check the oracle implementation;
the proposition depends on its premises, not on treating those samples
as exhaustive. The 65-evaluation search bound excludes optional
post-search assertions.

Purity and monotonicity are caller obligations. In particular, a wall
source that overflows to infinity is ignored by the core’s
finite-reading policy. Searching the raw predicate `wallAt(x) >= target`
across such a region would misrepresent eligibility. The oracle must
operate within a valid finite source segment or use a separately proved
predicate for the chosen observation policy. Binary search itself is
established; the useful role here is methodological independence.

## The latest revision: local search and global trajectory preservation

D replaces inverse correction with bit-ordered lower-bound search and
changes the wall model. Write $\operatorname{RN}$ for nearest-even
rounding and $\operatorname{RD}$ for downward rounding in the supported
finite, nonoverflowing domain. With a step offset $u$, the new mappings
are

$$M_D(u)=m\oplus u,\qquad
W_D(u)=\operatorname{RD}\bigl(B+(\omega\oplus u)\bigr).$$

Only the outer wall addition is directed; the offset addition still
rounds to nearest. The helper uses TwoSum to obtain a sum and an exact
residual, then selects the predecessor when the residual is negative.
This is established numerical work: Ogita, Rump, and Oishi give the
transform and its error-free property under a no-overflow premise,
including underflow and opposite-sign cancellation
\[[28](#ref-ogita2005)\]. It is not a new summation algorithm.

The finite-domain qualification matters. With both arguments equal to
`Number.MAX_VALUE`, the extracted helper returns infinity. Mathematical
downward rounding would select that finite maximum. Eight illustrative
finite cases, including cancellation and subnormals, agree with an
independent exact-rational oracle; two positive-overflow checks expose
the unqualified floor claim. These check the helper’s stated scope, not
an additional controller safety defect. “Like a real wall clock” is
insufficient specification: binary64 downward spacing does not identify
a particular clock’s resolution or behavior.

D repairs the original wall-reset, grouped-overflow, fixed-advance no-op
ordering, and stationary timer-churn traces. At epoch origin, its
downward wall predicate stays below the `W + 0.5` target at offset
`0.4999` and first reaches it at `0.5`. This is a changed source
trajectory as well as an improved search. The helper’s advertised
63-evaluation bound omits two endpoint probes: an instrumented
extraction makes 65 calls for the threshold `Number.MAX_VALUE` from
zero, consistent with Proposition 4.

The convenience pattern still has limits. With initial wall
`1_700_000_000_000`, a target formed as `now() + 0.1` lies
`0.10009765625` above that wall origin. After `advance(0.1)`, D’s wall
increment is only `0.099853515625`; the target correctly remains
pending. `next()` reaches it at elapsed `0.10009765625`. The earlier
nearest-even witness is therefore not a universal example, while the
obligation to state the rounding policy survives the repair.

A further compositional failure is reproduced at D. It commits

$$(m,\omega):=(m\oplus u,\omega\oplus u)$$

at the end of a bounded `advance`, but before each advancing timer
delivery in `next` and `drain`. Internal event boundaries consequently
change later arithmetic grouping. The following pair uses the same
single public `drain()` call, not different user-requested advance
partitions:

``` typescript
const t = new TestClock({ wall: 1000 });
await t.advance(2 ** 53);
t.setWall(1000);
t.clock.after(2, duration);
t.clock.until(1001.5, deadline);
if (extraWork) {
  t.clock.until(1000.5, () => {});
  t.clock.until(1001, () => {});
}
await t.drain();
```

With callbacks that only record observations, the outcomes are:

| Added empty deadlines | Meaningful callback order | Final elapsed | Final wall |
|:----------------------|:--------------------------|:--------------|:-----------|
| None                  | Duration, deadline        | $2^{53}+2$    | `1001.5`   |
| Two                   | Deadline, duration        | $2^{53}+2$    | `1002.5`   |

Small offsets are lost when each is committed into the coarse monotonic
origin, while the small wall-offset accumulator retains them. If the
deadline callback also cancels the duration, the synthetic action count
changes from one to zero. The first pair already isolates a trajectory
and order difference with the same elapsed endpoint; the cancellation
variant demonstrates its program-level consequence.

This remains a driver failure, not a non-transitive comparator. A
correct lower bound for each local mapping cannot establish independence
of that mapping from irrelevant internal events. Preservation must be
proved across commitment boundaries as well as within each search
interval. The D artifact reproduces the behavior without altering
production source; helper instrumentation only appends exports in a
separate snapshot.

# 9. Scheduler architecture and implementation experience

## Two domains, one admitted order

The two heaps implement the abstract sets $D$ and $P$. Future wall
deadlines remain ordered by target until an observation admits them.
Duration entries and admitted wall entries share a fixed
active-coordinate key. An entry stores its current heap and index,
enabling direct removal without tombstones. This is conventional
priority-queue engineering with a specific admission policy.

The policy deliberately uses tickets with two possible assignment
moments. A strictly later projection retains its registration ticket; a
boundary projection receives a fresh ticket in unresolved target order.
Equal wall targets therefore retain their order within a boundary group.
Distinct targets that round to the same projected coordinate strictly
beyond the boundary retain registration priority. Neither universal
target ordering nor immutable registration FIFO describes every tie.

## The historical non-transitive merge

H kept waits, future deadlines, and reached deadlines in separate
queues. A reproduced trace registers a late wall target, an immediate
duration wait, and an earlier wall target, then jumps the wall source
and performs an explicit observation. With all entries present, dispatch
order is `[wait, earlyTarget, lateTarget]`. Cancelling `earlyTarget`
after the same observation changes surviving order to
`[lateTarget, wait]`. The wall observation arrays are identical in the
two executions.

The incompatible preferences are: `wait` precedes `earlyTarget`, target
order places `earlyTarget` before `lateTarget`, and removing the hiding
head exposes `lateTarget` before `wait`. A local choice among queue
heads does not necessarily define a transitive global relation. A sorted
reference model reproducing the same head-selection rule would share the
error.

C returns `[wait, lateTarget]` in the cancellation case. Fixed admitted
keys make Proposition 1 applicable, subject to valid representation and
unchanged inputs. This resolves that ordering failure without claiming
that the chosen admission policy is uniquely correct.

## Delivery, reentrancy, and closure

A timer notification requests another observation; it does not certify
that a callback is due. The core rechecks eligibility after early or
late delivery. An armed token prevents a stale notification from
disarming a replacement timer. A `running` guard coalesces registrations
and cancellations performed inside a callback, with reconciliation in
`finally`. One callback is removed before invocation, preserving
at-most-once behavior even if it schedules or cancels more work.

The logical resource bound is one current timer plan and one requested
scheduler turn. A host may still contain obsolete deliveries, and user
callbacks may own unrelated resources. Closure clears waiting entries,
callback references, and owned delivery facilities, and rejects pending
sleeps. These are bounded ownership claims; they do not mean that
closing a clock cancels every asynchronous operation previously started
by its consumers.

## Concrete representation limits

The abstract fresh-ticket counter ranges over natural numbers. The
implementation uses `number`; incrementing at $2^{53}$ ceases to produce
distinct integers. The artifact verifies the arithmetic collision
directly, but does not simulate quadrillions of registrations. A
complete implementation theorem needs a supported lifetime-allocation
bound or a strategy for maintaining uniqueness. Heap index calculations
also use signed 32-bit shifts, so their correctness argument requires a
compatible queue-size bound. These are theoretical domain limits, not
reproduced practical queue workloads.

Source-read claims need similar precision. A successful wake with
remaining work reads monotonic time before dispatch and while rearming
afterward. This was reproduced as two reads. Reading again after user
code is reasonable. D corrects C’s overly broad whole-operation wording,
along with its stale three-heap header, resume-complexity statement, and
arbitration comments.

# 10. Independent verification and reproduced results

## Evidence layers

The repository contains examples, controlled-source contract checks,
randomized traces, bounded state exploration, mutation testing
configuration, and packaging checks. Each supplies different evidence.
The current core reference models declaratively sort admitted entries,
improving independence from heap mechanics, but encode the same
admission policy. Their agreement cannot establish that policy’s
desirability or uniqueness.

The bounded explorer uses small action alphabets and two- or
three-registration limits for different scenarios. Its state abstraction
and finite numeric choices do not cover the binary64 domain. Its drain
checks establish progress within the explored model, not liveness under
arbitrary hostile delivery or unbounded reentrant work. The randomized
driver test checks eligibility and endpoint completeness; D adds
relative-priority assertions for duration waits. It still does not
independently predict the complete mixed order of surviving callbacks.

Mutation testing measures whether selected syntactic perturbations are
detected. It is compatible with a missing temporal law, a shared oracle
error, or an ungenerated numeric boundary. The PR reports 526 killed
mutants, 77 timeouts, and no survivors at H. Those historical counts
were not independently rerun here \[[29](#ref-apackclockpr)\]. A timeout
may expose nontermination, but must not automatically be interpreted as
a precise assertion of the intended behavior. The configured 100%
threshold is not evidence that all contracts hold.

## Historical and current counterexamples

The reproduction harness extracts source blobs directly from Git,
leaving tracked files unchanged. It records commands, source
identifiers, environment, and observations in JSON. The following table
summarizes the results; “repaired” means the specific reproduced trace
no longer violates its property, not that every case in the class is
proved correct.

| Case                                           | Historical H                      | Intermediate C           | Latest inspected D                                    |
|:-----------------------------------------------|:----------------------------------|:-------------------------|:------------------------------------------------------|
| Duration reached after wall reset              | Pending at elapsed `1.1`          | Runs                     | Runs                                                  |
| Empty deadline changes duration completion     | Pending only with empty deadline  | Runs in both             | Runs in both                                          |
| Three-queue cancellation reversal              | Surviving priority reverses       | Survivor priority stable | Survivor priority stable                              |
| Repeated deadline snapping                     | Different wall totals             | Wall delta `10` in both  | Wall delta `9.999755859375` in both; changed rounding |
| No-op wall reset changes duration path         | Elapsed grouping changes          | Still changes            | Original trace repaired                               |
| First eligible wall progression                | `next` and bounded advance differ | Still differ             | Original trace repaired under new wall predicate      |
| Grouped overflow validation                    | Infinity accepted                 | Infinity accepted        | Original trace stays finite                           |
| Stationary fractional timer churn              | Redundant replacements            | Redundant replacements   | Original cases use one timer setting                  |
| Empty deadlines inside one coarse-origin drain | Not evaluated                     | Not evaluated            | Source, order, and action-count differences           |

At C, with controlled monotonic and wall sources initially zero, a
duration at `10.1` followed by a wall deadline at `10.5` produces two
11-ms timer settings and one cancellation, although the controlling wake
is unchanged. A synthetic sequence of 1,000 later wall registrations
produces 1,001 settings and 1,000 cancellations, all for 11 ms. D
compares the rounded candidate plan and repairs these stationary cases.

A broader cost promise still needs qualification. After `after(10.1)` at
zero, move both raw sources to `0.2` without delivering the timer, then
register `until(10.15)`. D replaces the 11-ms plan with a 10-ms plan
even though the duration remains the earliest entry. This advances the
planned wake and can be an intentional latency optimization. It is not
the original stationary churn or a safety failure; it contradicts only a
stronger promise that later work never replaces a timer while the
globally controlling entry remains unchanged.

## Application-visible examples and existing checks

The calendar example in Section 2 verifies the distinction between
retained wall targets and active-duration conversion at both C and D.
The historical cancellation consumer and the D drain consumer show that
numerical progression can change whether an action occurs. They are
deliberately small illustrative programs, not measurements of
application adoption or production defect frequency.

Fresh repository checks at both revisions produced:

| Check                                               | Intermediate C                | Latest inspected D        |
|:----------------------------------------------------|:------------------------------|:--------------------------|
| Node test suite                                     | 127 passed; 2 skipped         | 128 passed; 2 skipped     |
| TypeScript checks, including TS 5.7 floor           | Passed                        | Passed                    |
| Build, package lint, consumer smoke, workflow check | Passed                        | Passed                    |
| Package reproducibility check                       | Nine files byte-identical     | Nine files byte-identical |
| Clock JavaScript, raw / gzip bytes                  | 22,772 / 6,587                | 23,231 / 6,789            |
| Testing JavaScript, raw / gzip bytes                | 13,319 / 4,034                | 13,799 / 4,316            |
| Browser suite                                       | Not rerun; executables absent | Not rerun                 |
| Mutation run                                        | Not rerun                     | Not rerun                 |

Passing these checks and reproducing defects are consistent: the checks
do not instantiate every proposed law. Browser absence and lack of a
fresh mutation run limit the evidence; neither is reported as a
successful result.

## A reusable conformance procedure

A conformance effort should first declare a policy profile: wall
observation behavior, active-time accounting, numerical expressions,
tie-break rules, advancement semantics, and environmental assumptions.
It should then test a declarative transition model independently from
queue mechanics. For virtual progression, it should evaluate actual
forward predicates with a separately implemented boundary oracle.

D now uses the same established bisection strategy as the independent
oracle. Agreement between two implementations is therefore weaker
evidence against a shared search-design error than it was against C’s
inverse calculation. Analytically derived boundaries, exact-rational
checks of source arithmetic, and relational tests across internal
commits supply different evidence. The same-drain witness is independent
of the search implementation: it compares observable trajectories and
callback effects under an otherwise unchanged public operation.

Relational tests compare carefully controlled executions: remove an
already-admitted entry while preserving observations; insert an empty
callback while holding the declared source trajectory fixed; alter a
wall anchor without changing raw monotonic actions; or compare `next`
with a bounded advance at an independently identified first boundary.
The relation’s premises are part of the test. Arbitrary cancellation and
arbitrary additional observations are not interchangeable with
irrelevant transformations.

Generators should concentrate on representable neighbors, ordinary
fractions, epoch magnitudes, coarse origins, anchor transitions, and
finite extremes. Minimized traces should retain actual source
observations, not only callback logs. Counterexamples should identify
whether the failure concerns source evolution, admission, priority,
dispatch, or resource planning. This decomposition is reusable even when
another service intentionally chooses different policies.

# 11. Complexity and practical tradeoffs

Let $n$ be the number of live entries and $k$ the number of deadlines
promoted during an operation, excluding arbitrary work performed by user
callbacks. Indexed binary heaps give $O(\log n)$ insertion and direct
removal, with $O(n)$ live-entry storage. Every wall entry is promoted at
most once, but a single observation can promote many entries
synchronously.

| Operation or mechanism                           | Bound and qualification                                                          |
|:-------------------------------------------------|:---------------------------------------------------------------------------------|
| Heap insertion, extraction, direct cancellation  | $O(\log n)$ queue work                                                           |
| Observation promoting $k$ wall entries           | $O(k\log n)$ synchronous work                                                    |
| `monotonic`, `waiting`, anchor accounting alone  | $O(1)$                                                                           |
| `now`, `suspend`, `resume`                       | Can incur promotion cost; `resume` is not unconditionally $O(1)$                 |
| Registration or cancellation with reconciliation | Heap cost plus any observation/promotion caused by reconciliation                |
| Dispatch                                         | Heap removal and observation costs, plus excluded callback and asynchronous work |
| Closure                                          | Linear in pending entries and sleep-cleanup obligations                          |
| Long production wait                             | Potentially multiple bounded host-timer hops before final eligibility            |
| Independent binary64 oracle                      | At most 65 search-predicate evaluations on its stated finite monotone domain     |

The driver stores $O(1)$ state beyond the core’s queues. C’s
floating-point correction loops lacked a stated bound over supported
inputs. D replaces them with a finite bit-ordered search: each
invocation uses at most 65 predicate evaluations, and one candidate
selection can search both temporal domains. This is constant with
respect to delay magnitude at fixed binary64 precision, not one
arithmetic operation or a bound on total advancement. It does not
establish a fastest production algorithm or preservation across
event-dependent commits.

Eager promotion keeps state and policy straightforward but permits
synchronous latency proportional to a large expiration backlog. Lazy
batches could change the cost distribution while requiring additional
history and ordering invariants. This report has no workload evidence
that such machinery is necessary. Similarly, one timer is a clear
ownership property, not a demonstrated speed advantage over runtime
timer facilities.

Package byte counts and deterministic timer-call counts are reproduced
measurements. The package script’s elapsed timings are single
uncontrolled runs, not comparative benchmark results. No claim of better
throughput, latency, allocation behavior, or cache behavior is
supported. A further performance study should normalize semantics,
measure backlog latency and retention, and compare realistic consumers
under the same promised behavior.

# 12. Composition with deterministic execution environments

## Structural substitution and temporal substitution

The relationship with `@apackdev/orderings` is instructive. Its
inspected default revision `65dda86` provides `now`, `monotonic`,
`after`, and `sleep`. Open PR \#10, head `ff73d9b`, adds `until`.
Therefore the five-method compatibility described by the clock README is
prospective unless a consumer explicitly uses that PR revision
\[[30](#ref-apackorderings), [31](#ref-apackorderings10)\].

Orderings implements a separate scheduler. At the PR revision, a scalar
time begins at zero, both readings return that scalar, and a due-sorted
array supplies a clock lane. It has no independent wall-source
adjustment or clock-controller suspension. Its `until` inserts an
absolute scalar due value rather than converting it through a duration.
This is a deliberately smaller temporal environment, not an
implementation of every clock-controller policy.

An unchanged synthetic consumer was executed under TestClock C and the
orderings PR: with zero origin, integer times, no wall correction, and
no suspension, both log sleep at `1`, wall-style `until` at `2`, and
duration `after` at `3`. This is one positive example for a common
fragment. It does not establish equivalence for all fractions, wall
policies, or lifecycle operations.

An interface shape makes substitution expressible. A behavioral contract
specifies the fragment in which substitution is sound. This distinction
matters for any ecosystem combining time services and deterministic
runners.

## Schedule exploration requires a declared environment

Orderings explores choices among modeled asynchronous lanes. Its
inspected implementation conservatively marks timer registration,
cancellation, and firing as globally conflicting. That limits reductions
but avoids assuming their independence from other scheduling choices.
TestClock instead follows a selected temporal trajectory. These modes
are complementary: controlling a trajectory and exploring interleavings
answer different questions.

Source-set and wakeup-tree methods provide established dynamic
partial-order reduction techniques \[[32](#ref-abdulla2017)\]. The
literature includes models with disabling operations; it would be
incorrect to claim that DPOR categorically cannot handle cancellation.
Whether a particular timer-lane adaptation satisfies its reduction
assumptions requires its own argument. This report does not prove the
orderings algorithm sound.

The inspected apack-state RFC records calendar scheduling as a
motivating integration need, but its proposed migration steps do not
establish that the whole ecosystem has adopted the new contract
\[[33](#ref-apackstate187)\]. Likewise, neither clock injection nor
modeled lanes control future native Promise settlements or external I/O
automatically. ECMAScript jobs and host event-loop rules remain relevant
\[[34](#ref-ecma2026promises), [35](#ref-htmleventloop)\]. A
MessageChannel barrier permits preceding finite microtask work to drain;
it cannot guarantee quiescence of every future dependency or an infinite
microtask chain.

# 13. Discussion: what the case study contributes

The investigation supports the central hypothesis in a qualified form.
The reproductions show that stable queue order, successful endpoint
advancement, and shared production code are each insufficient to
establish faithful intermediate execution. The formal model explains
why: source evolution, observation placement, admission, and dispatch
are distinct transitions with different premises.

Three results are transferable. First, sampled observations limit
recoverable history, so arbitration must be presented as a policy.
Second, numerical representation belongs in the temporal contract: an
inverse estimate, a rounded threshold, and a committed endpoint are
observable design decisions. Third, independent checking should target
relations between executions and actual forward predicates, rather than
duplicate the implementation’s queue or inverse calculation.

The short propositions are elementary results used to expose
obligations. Stable sorting, indistinguishable-input reasoning, and
lower-bound bisection are established techniques. The report’s strongest
defensible contribution is their careful application in an executable
conformance case study for mixed-domain JavaScript time services. A
broader research contribution would require evidence of general
applicability, a stronger adapter correspondence theorem, or a
substantially evaluated testing method.

This assessment also constrains implementation advice. A report does not
justify adding machinery for novelty. The unresolved drain-trajectory
problem warrants a repair; a complex queue architecture or a new
numerical type warrants evidence that the selected contract needs it. D
illustrates the distinction especially clearly: improving local boundary
selection and changing the source’s rounding do not by themselves
preserve the source across internal steps. Exactness should describe a
stated model and domain, not an aspiration detached from machine
behavior.

# 14. Limitations and future research

The implementation study is pinned to four revisions, including the new
head discovered during final verification. It reproduces specific
counterexamples and small synthetic consumers; it does not estimate
defect frequency in real deployments. The ordinary Node checks were
rerun at C and D, but browser binaries were unavailable and mutation
execution was not repeated. The prior-art review covers close systems
and research precedents without claiming an exhaustive novelty search.

The operational model is a proposed specification. The source has not
been mechanically proved to refine it. Ticket and index bounds,
intermediate arithmetic, error-state behavior, adapter observations, and
asynchronous interactions require further treatment for a complete
implementation proof. The oracle’s monotonicity and finite-segment
premises are not established by testing a few predicate samples.

A production/virtual comparison must define observable events and
permitted environment behavior. One possible target is a common abstract
contract that permits host lateness while the driver selects a canonical
idealized schedule. This does not imply that each virtual
sub-millisecond timestamp is physically realizable by a native timer.
Node disclaims exact timing and callback ordering, while HTML specifies
host timer behavior and minimum-delay rules \[[36](#ref-nodeTimers),
[37](#ref-htmltimers)\]. The correspondence relation should abstract
precisely the differences intended, and no more.

Further work should prioritize: repairing the reproduced violations;
proving trajectory preservation under the chosen anchor model;
connecting the driver to the abstract contract; expanding the
conformance profile to independently implemented services; and
evaluating realistic consumers under multiple allowed observation
schedules. A study of the policy space could characterize which
fairness, stability, and historical approximation goals coexist, rather
than assuming one projection is optimal. A numerical study could compare
bounded predicate search with a proved specialized inverse while
retaining a separate oracle.

# 15. Conclusion

A faithful virtual clock is defined by what it preserves. Its
timestamps, source observations, eligibility rules, admitted priorities,
and progression method jointly determine what a program can observe.
Sharing the production scheduler is valuable, but the driver still
supplies an environment whose arithmetic and observation choices require
independent justification.

apack-clock provides a compact and instructive case: a common admitted
queue repairs a reproduced ordering defect; removing snapping eliminates
a reproduced drift; exact local search and decoupled step origins repair
further traces. Yet D’s internal drain commits can still change the
future trajectory when empty work is inserted. This sequence
demonstrates why queue correctness, numerical search correctness, and
compositional preservation require distinct evidence.

The reusable outcome is a temporal contract with scoped laws, a method
for independently locating representable eligibility boundaries, and a
counterexample corpus that connects numerical choices to application
behavior. These materials remain useful even if another implementation
chooses different queues, interfaces, or wall-clock policies.

# References

<div id="refs" class="references csl-bib-body" entry-spacing="1">

<div id="ref-apackclock" class="csl-entry">

<span class="csl-left-margin">\[1\]
</span><span class="csl-right-inline">apack-clock project.
<span class="nocase">apack-clock</span>: Source, tests, and design
documentation. 2026.
<https://github.com/spankyed/apack-clock/tree/f2c741cb6016c4bec458f37efcdc1d5082bf5851>.
Latest inspected head f2c741cb6016c4bec458f37efcdc1d5082bf5851;
intermediate and historical revisions identified in the report; tracked
source unchanged.</span>

</div>

<div id="ref-dotnettime" class="csl-entry">

<span class="csl-left-margin">\[2\]
</span><span class="csl-right-inline">Microsoft. What is TimeProvider?
<https://learn.microsoft.com/en-us/dotnet/standard/datetime/timeprovider-overview>.
Official .NET documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-effectclock" class="csl-entry">

<span class="csl-left-margin">\[3\]
</span><span class="csl-right-inline">Effect contributors. Clock API
reference. <https://effect.website/docs/v4/api/effect/Clock>. Official
documentation, v4, displaying effect 4.2.1; accessed 7 December
2026.</span>

</div>

<div id="ref-effecttest" class="csl-entry">

<span class="csl-left-margin">\[4\]
</span><span class="csl-right-inline">Effect contributors. TestClock.
<https://effect.website/docs/v4/testing/testclock>. Official v4
documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-twistedtime" class="csl-entry">

<span class="csl-left-margin">\[5\]
</span><span class="csl-right-inline">Twisted contributors.
<span class="nocase">twisted.internet.interfaces.IReactorTime</span>.
<https://docs.twisted.org/en/stable/api/twisted.internet.interfaces.IReactorTime.html>.
Official API documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-twistedclock" class="csl-entry">

<span class="csl-left-margin">\[6\]
</span><span class="csl-right-inline">Twisted contributors.
<span class="nocase">twisted.internet.task.Clock</span>.
<https://docs.twisted.org/en/stable/api/twisted.internet.task.Clock.html>.
Official API documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-rxjs" class="csl-entry">

<span class="csl-left-margin">\[7\]
</span><span class="csl-right-inline">RxJS contributors. Scheduler.
<https://rxjs.dev/api/index/class/Scheduler>. Official API
documentation; accessed through its indexed primary-source text on 7
December 2026.</span>

</div>

<div id="ref-rxjsmarble" class="csl-entry">

<span class="csl-left-margin">\[8\]
</span><span class="csl-right-inline">RxJS contributors. Testing RxJS
code with marble diagrams.
<https://github.com/ReactiveX/rxjs/blob/master/apps/rxjs.dev/content/guide/testing/marble-testing.md>.
Official documentation source; accessed 7 December 2026.</span>

</div>

<div id="ref-sinon" class="csl-entry">

<span class="csl-left-margin">\[9\]
</span><span class="csl-right-inline">Sinon.JS contributors. FakeTimers:
Fake timers for JavaScript. <https://github.com/sinonjs/fake-timers>.
Project README and API documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-javaexec" class="csl-entry">

<span class="csl-left-margin">\[10\]
</span><span class="csl-right-inline">Oracle. ScheduledExecutorService.
<https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/ScheduledExecutorService.html>.
Java SE 25 API specification; accessed 7 December 2026.</span>

</div>

<div id="ref-javapool" class="csl-entry">

<span class="csl-left-margin">\[11\]
</span><span class="csl-right-inline">Oracle.
ScheduledThreadPoolExecutor.
<https://docs.oracle.com/en/java/javase/25/docs/api/java.base/java/util/concurrent/ScheduledThreadPoolExecutor.html>.
Java SE 25 API specification; accessed 7 December 2026.</span>

</div>

<div id="ref-posixclocks" class="csl-entry">

<span class="csl-left-margin">\[12\]
</span><span class="csl-right-inline">IEEE and The Open Group. The open
group base specifications issue 8:
<span class="nocase">clock_getres</span>,
<span class="nocase">clock_gettime</span>,
<span class="nocase">clock_settime</span>. 2024.
<https://pubs.opengroup.org/onlinepubs/9799919799/functions/clock_getres.html>.
IEEE Std 1003.1-2024; official HTML retrieved directly and inspected 7
December 2026.</span>

</div>

<div id="ref-linuxclocks" class="csl-entry">

<span class="csl-left-margin">\[13\]
</span><span class="csl-right-inline">Linux man-pages project.
<span class="nocase">clock_getres(2)</span>,
<span class="nocase">clock_gettime(2)</span>, and
<span class="nocase">clock_settime(2)</span>.
<https://www.man7.org/linux/man-pages/man2/clock_gettime.2.html>. Linux
man-pages 6.19; accessed 7 December 2026.</span>

</div>

<div id="ref-systemd" class="csl-entry">

<span class="csl-left-margin">\[14\]
</span><span class="csl-right-inline">systemd contributors.
<span class="nocase">systemd.timer</span>: Timer unit configuration.
<https://freedesktop.org/software/systemd/man/latest/systemd.timer.html>.
Official documentation displaying systemd 262; accessed 7 December
2026.</span>

</div>

<div id="ref-simpy" class="csl-entry">

<span class="csl-left-margin">\[15\]
</span><span class="csl-right-inline">SimPy contributors. Time and
scheduling.
<https://simpy.readthedocs.io/en/latest/topical_guides/time_and_scheduling.html>.
Official SimPy documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-libuv" class="csl-entry">

<span class="csl-left-margin">\[16\]
</span><span class="csl-right-inline">libuv contributors.
<span class="nocase">libuv</span> timer implementation.
<https://github.com/libuv/libuv/blob/9bfe869b1774371e09a2bbf3d8a07f3a607e352c/src/timer.c>.
Last commit affecting src/timer.c on v1.x at inspection:
9bfe869b1774371e09a2bbf3d8a07f3a607e352c; accessed 7 December
2026.</span>

</div>

<div id="ref-alur1994" class="csl-entry">

<span class="csl-left-margin">\[17\]
</span><span class="csl-right-inline">R. Alur and D. L. Dill. A theory
of timed automata. *Theoretical Computer Science*, vol. 126, no. 2, pp.
183–235, 1994. <https://doi.org/10.1016/0304-3975(94)90010-8>.
<https://www.cis.upenn.edu/~alur/TCS94.pdf>.</span>

</div>

<div id="ref-lee2010" class="csl-entry">

<span class="csl-left-margin">\[18\]
</span><span class="csl-right-inline">E. A. Lee and S. Tripakis. Modal
models in Ptolemy. *Proceedings of the 3rd international workshop on
equation-based object-oriented modeling languages and tools (EOOLT
2010)*, pp. 11–21, Linkoping University Electronic Press, 2010.
<https://ptolemy.berkeley.edu/projects/chess/pubs/700/paper.pdf>.</span>

</div>

<div id="ref-goldberg1991" class="csl-entry">

<span class="csl-left-margin">\[19\]
</span><span class="csl-right-inline">D. Goldberg. What every computer
scientist should know about floating-point arithmetic. *ACM Computing
Surveys*, vol. 23, no. 1, pp. 5–48, 1991.
<https://doi.org/10.1145/103162.103163>.
<https://docs.oracle.com/cd/E19957-01/806-3568/ncg_goldberg.html>.
Original article March 1991; URL is an edited reprint in Oracle’s
Numerical Computation Guide.</span>

</div>

<div id="ref-goldstein2018" class="csl-entry">

<span class="csl-left-margin">\[20\]
</span><span class="csl-right-inline">R. Goldstein, A. Khan, O. Dalle,
and G. Wainer. Multiscale representation of simulated time.
*SIMULATION*, vol. 94, no. 6, pp. 519–558, 2018.
<https://doi.org/10.1177/0037549717726868>.
<https://damassets.autodesk.net/content/dam/autodesk/research/publications-assets/pdf/multiscale-representation-of-simulated.pdf>.
Published online 28 September 2017; issue published June 2018.</span>

</div>

<div id="ref-foundationdb" class="csl-entry">

<span class="csl-left-margin">\[21\]
</span><span class="csl-right-inline">FoundationDB contributors.
Simulation and testing.
<https://apple.github.io/foundationdb/testing.html>. Official
FoundationDB documentation; accessed 7 December 2026.</span>

</div>

<div id="ref-musuvathi2008" class="csl-entry">

<span class="csl-left-margin">\[22\]
</span><span class="csl-right-inline">M. Musuvathi, S. Qadeer, T. Ball,
G. Basler, P. A. Nainar, and I. Neamtiu. Finding and reproducing
heisenbugs in concurrent programs. *8th USENIX symposium on operating
systems design and implementation (OSDI 08)*, USENIX Association, 2008.
<https://www.usenix.org/conference/osdi-08/finding-and-reproducing-heisenbugs-concurrent-programs>.</span>

</div>

<div id="ref-utting2012" class="csl-entry">

<span class="csl-left-margin">\[23\]
</span><span class="csl-right-inline">M. Utting, A. Pretschner, and B.
Legeard. A taxonomy of model-based testing approaches. *Software
Testing, Verification and Reliability*, vol. 22, no. 5, pp. 297–312,
2012. <https://doi.org/10.1002/stvr.456>.
<https://researchcommons.waikato.ac.nz/entities/publication/eb140299-43b5-4d35-8aae-5fcd8d519b90>.
Published online 12 April 2011; issue published August 2012.</span>

</div>

<div id="ref-chen1998" class="csl-entry">

<span class="csl-left-margin">\[24\]
</span><span class="csl-right-inline">T. Y. Chen, S. C. Cheung, and S.
M. Yiu. Metamorphic testing: A new approach for generating next test
cases. Department of Computer Science, The Hong Kong University of
Science; Technology, HKUST-CS98-01, 1998.
<https://www.cse.ust.hk/~scc/publ/CS98-01-metamorphictesting.pdf>. A
copy was deposited as arXiv:2002.12543 in 2020; the technical report is
dated 1998.</span>

</div>

<div id="ref-lamport1996" class="csl-entry">

<span class="csl-left-margin">\[25\]
</span><span class="csl-right-inline">L. Lamport. Refinement in
state-based formalisms. Digital Equipment Corporation, Systems Research
Center, 1996-001, 1996.
<https://lamport.azurewebsites.net/pubs/refinement.pdf>. Dated 18
December 1996; PDF copyright is 1997.</span>

</div>

<div id="ref-ecma2026numbers" class="csl-entry">

<span class="csl-left-margin">\[26\]
</span><span class="csl-right-inline">Ecma International. ECMAScript
2026 language specification: ECMAScript data types and values. 2026.
<https://tc39.es/ecma262/2026/multipage/ecmascript-data-types-and-values.html>.
Number type and Number::add; accessed 7 December 2026.</span>

</div>

<div id="ref-ieee754" class="csl-entry">

<span class="csl-left-margin">\[27\]
</span><span class="csl-right-inline">IEEE. IEEE standard for
floating-point arithmetic. IEEE Std 754-2019, 2019.
<https://doi.org/10.1109/IEEESTD.2019.8766229>.
<https://standards.ieee.org/ieee/754/6210/>. IEEE Std 754-2019; official
metadata accessed 7 December 2026.</span>

</div>

<div id="ref-ogita2005" class="csl-entry">

<span class="csl-left-margin">\[28\]
</span><span class="csl-right-inline">T. Ogita, S. M. Rump, and S.
Oishi. Accurate sum and dot product. *SIAM Journal on Scientific
Computing*, vol. 26, no. 6, pp. 1955–1988, 2005.
<https://doi.org/10.1137/030601818>.
<https://www.tuhh.de/ti3/paper/rump/OgRuOi05.pdf>. Algorithm 3.1 and
Theorem 3.4; section 2 excludes overflow but permits underflow.</span>

</div>

<div id="ref-apackclockpr" class="csl-entry">

<span class="csl-left-margin">\[29\]
</span><span class="csl-right-inline">apack-clock project. Pull request
16: Add until(time, run): A deadline held to the time of day. 2026.
<https://github.com/spankyed/apack-clock/pull/16>. Open at inspection;
historical verification claims in its description are attributed rather
than treated as rerun evidence.</span>

</div>

<div id="ref-apackorderings" class="csl-entry">

<span class="csl-left-margin">\[30\]
</span><span class="csl-right-inline">apack-orderings contributors.
<span class="nocase">apack-orderings</span>: Source and documentation.
<https://github.com/spankyed/apack-orderings/tree/65dda86e8e69679dd420ed32d8c3b5df171cbe2c>.
Default-branch revision 65dda86e8e69679dd420ed32d8c3b5df171cbe2c,
inspected locally from git.</span>

</div>

<div id="ref-apackorderings10" class="csl-entry">

<span class="csl-left-margin">\[31\]
</span><span class="csl-right-inline">apack-orderings contributors.
<span class="nocase">apack-orderings</span> pull request 10: Absolute
deadline support. <https://github.com/spankyed/apack-orderings/pull/10>.
Open and unmerged at inspection; head
ff73d9bb65c3f321bc748fe7461c7c48b49fe989. Source inspected from fetched
git objects.</span>

</div>

<div id="ref-abdulla2017" class="csl-entry">

<span class="csl-left-margin">\[32\]
</span><span class="csl-right-inline">P. A. Abdulla, S. Aronis, B.
Jonsson, and K. Sagonas. Source sets: A foundation for optimal dynamic
partial order reduction. *Journal of the ACM*, vol. 64, no. 4, pp.
25:1–25:49, 2017. <https://doi.org/10.1145/3073408>.
<https://user.it.uu.se/~parosha/publications/papers/jacm17.pdf>.
Author-hosted manuscript has provisional article numbering; final
bibliographic numbering is article 25.</span>

</div>

<div id="ref-apackstate187" class="csl-entry">

<span class="csl-left-margin">\[33\]
</span><span class="csl-right-inline">apack-state contributors.
<span class="nocase">apack-state</span> pull request 187: Settled-writes
request for comments.
<https://github.com/spankyed/apack-state/pull/187>. Merged PR with head
270a509bff189c84f974e5f275cad77fa7f74638; PR description inspected
through the GitHub API. Its future direction must not be read as
implemented integration.</span>

</div>

<div id="ref-ecma2026promises" class="csl-entry">

<span class="csl-left-margin">\[34\]
</span><span class="csl-right-inline">Ecma International. ECMAScript
2026 language specification: Control abstraction objects. 2026.
<https://tc39.es/ecma262/2026/multipage/control-abstraction-objects.html>.
Promise objects and jobs; accessed 7 December 2026.</span>

</div>

<div id="ref-htmleventloop" class="csl-entry">

<span class="csl-left-margin">\[35\]
</span><span class="csl-right-inline">WHATWG. HTML living standard:
Event loops.
<https://html.spec.whatwg.org/multipage/webappapis.html#event-loops>.
Living Standard; accessed 7 December 2026.</span>

</div>

<div id="ref-nodeTimers" class="csl-entry">

<span class="csl-left-margin">\[36\]
</span><span class="csl-right-inline">Node.js contributors. Timers:
<span class="nocase">Node.js</span> v24.22.3 documentation.
<https://nodejs.org/download/release/v24.22.3/docs/api/timers.html>.
Version-pinned official API documentation; accessed 7 December
2026.</span>

</div>

<div id="ref-htmltimers" class="csl-entry">

<span class="csl-left-margin">\[37\]
</span><span class="csl-right-inline">WHATWG. HTML living standard:
timers.
<https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#timers>.
Living Standard; accessed 7 December 2026.</span>

</div>

</div>

# Appendix A. Reproducibility and revision ledger

The accompanying source bundle includes `repro/`, `evidence/`,
`references.bib`, editable manuscript and LaTeX sources, build
instructions, and separate contribution/readiness and issue assessments.
The main implementation was not modified. Git snapshots are extracted
locally by the reproduction script; the report bundle does not require
replacing the checked-out source.

## Exact revisions

| Artifact                 | Full revision                              |
|:-------------------------|:-------------------------------------------|
| Clock latest inspected D | `f2c741cb6016c4bec458f37efcdc1d5082bf5851` |
| Clock intermediate C     | `00f84cca6d56c694ba5808a31795ecf118e76372` |
| Clock historical H       | `a0825f0e26c5371e9df4cd1bdf93a52a3609fe8f` |
| Clock base B             | `5ead3a1c0973bbda995d48d249aa9eeb3f70feaf` |
| Orderings default        | `65dda86e8e69679dd420ed32d8c3b5df171cbe2c` |
| Orderings PR \#10        | `ff73d9bb65c3f321bc748fe7461c7c48b49fe989` |

The D source blobs are `6d42b8072bde8ec931e3dc95f88d16b362cdb41a` for
`clock.ts` and `8d180279816f52eba783eb40fb681be9f732fda2` for
`testing.ts`. JSON evidence records other revision blobs, file SHA-256
values, and retrieval timestamps. Access date is 7 December 2026; later
PR changes are outside this report’s source cut-off.

## Execution

Use Node v24.22.3, or record any substituted runtime. Obtain the
repository and its PR history, then run the scripts from the bundle as
described in its README. Paths below are illustrative and must point to
the actual checkout:

``` bash
git clone https://github.com/spankyed/apack-clock.git
git -C apack-clock fetch origin pull/16/head
node repro/reproduce.mjs /absolute/path/to/apack-clock evidence/results-rerun.json
node repro/verify-results.mjs evidence/results-rerun.json
node repro/verify-latest.mjs evidence/results-rerun.json
node repro/binary64-oracle.mjs
node repro/consumer-cases.mjs /absolute/path/to/apack-clock evidence/consumer-rerun.json
node repro/latest-contracts.mjs /absolute/path/to/apack-clock evidence/contracts-rerun.json
```

The pinned revisions must remain available in Git. `reproduce.mjs` uses
`git show` to write isolated source snapshots beside the script in
`repro/snapshots/` and imports those snapshots through Node’s supported
TypeScript syntax handling. The comparison script for orderings uses a
separately fetched PR snapshot; its setup is documented in the bundle.
No npm installation is needed for the standalone clock counterexamples
or numerical oracle. Repository gates require the repository’s
development dependencies.

To rerun repository gates, use `git checkout --detach` with the chosen C
or D revision from the ledger, then install its locked development
dependencies with `npm ci`. A default clone need not check out the PR
head. D’s isolated checkout reused C’s unchanged locked dependency
installation. The eight commands executed at both revisions were
`npm test`, `npm run typecheck`, `npm run typecheck:floor`,
`npm run build`, `npm run package:check`, `npm run package:lint`,
`npm run package:smoke`, and `npm run workflows:check`. Logs and exit
codes accompany the report. Browser-executable absence is recorded
separately. No freshly observed mutation score is claimed.

## Evidence interpretation

The verification scripts assert that archived observations match the
reproduced successes and failures. A successful exit verifies those
observations, including known violations; it does not certify the
library. `latest-contracts.mjs` records the D drain witness and
helper-probe instrumentation. The directed-rounding check uses Python’s
exact rational arithmetic as an independent reference. Oracle self-tests
exercise the search implementation, not every possible source predicate.
Consumer examples use counters and synthetic numeric hours. They neither
send network traffic nor establish deployed ecosystem adoption.

# Appendix B. Minimal counterexamples and boundary checks

## Wall-only reset affects a duration

``` typescript
const t = new TestClock();
let ran = false;
t.clock.after(0.1 + 0.2 + 0.3, () => { ran = true; });
await t.advance(0.1);
t.setWall(t.clock.now()); // omit for the comparison
await t.advance(0.2);
await t.advance(0.3);
console.log(t.elapsed(), ran, t.waiting());
t.close();
```

At C, including the reset yields `0.6, false, 1`; omitting it yields
`0.6000000000000001, true, 0`. D gives the latter result in both cases.
The wall operation is compared with identical advancement and no
wall-dependent callback effects.

## First eligibility versus an inverse candidate

``` javascript
const wall = 1_700_000_000_000;
const target = wall + 0.5;
const first = 0.4998779296875;
const previous = 0.49987792968749994;
console.assert(target - wall === 0.5);
console.assert(wall + first >= target);
console.assert(!(wall + previous >= target));
```

The included oracle uses `DataView` and `BigInt` to bisect ordered
encodings, normalizes negative zero, rejects invalid bounds, and exposes
probe counts. Its proof assumes a pure false-to-true predicate on the
selected interval.

## Safe non-completion under a fixed wall trajectory

``` typescript
const t = new TestClock({ wall: 1000.3 });
await t.advance(0.1);
const target = t.clock.now() + 0.2; // 1000.6
let ran = false;
t.clock.until(target, () => { ran = true; });
await t.advance(0.2);
console.log(t.clock.now(), ran);
// 1000.5999999999999, false under the fixed-trajectory policy
t.close();
```

This C example is the witness for Proposition 3. It is deliberately
separated from the defect reproductions because preserving that anchored
trajectory and safety requires the pending result. D’s different wall
policy changes this example’s initial target; its separate epoch-origin
`0.1` witness and drain counterexample appear in Section 8 and the
latest-contracts artifact.

# Appendix C. Contribution and evidence summary

| Contribution claim                                                            | Evidence and status                                                                         |
|:------------------------------------------------------------------------------|:--------------------------------------------------------------------------------------------|
| Eligibility, arbitration, and progression must be distinguished               | Proposed framework supported by reproduced failures and prior timed-systems/simulation work |
| Endpoint observations cannot recover all historical crossing orders           | Proposition 2, proved by indistinguishable constructed histories                            |
| Fixed keys preserve surviving relative priority                               | Proposition 1, proved for a finite set with immutable injective keys                        |
| Anchored progression conflicts with unconditional relative-wall completion    | Proposition 3, exact binary64 witness independently executed                                |
| A forward-predicate oracle can check first eligible offsets independently     | Proposition 4 plus 1,009 implementation checks under explicit premises                      |
| A locally correct boundary search preserves the complete virtual trajectory   | Not implied; D’s internal drain commits provide a reproduced counterexample                 |
| Current implementation satisfies the full proposed profile                    | Not established; reproduced discrepancies remain                                            |
| Five-method ecosystem compatibility establishes complete temporal equivalence | Not established; one restricted positive comparison and known semantic differences          |
| A new general scheduling algorithm or foundational historical advance         | Not supported by this investigation                                                         |
