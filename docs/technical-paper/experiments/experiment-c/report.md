# Experiment C: A Composed Consumer Under Controlled Execution, Replay, and Exploration

> **Evidence provenance:** Executed live on Node `v24.16.0` (`darwin`) against `apack-clock` (`f0892cf`, `master` clock source `eaf482a`) and `@apackdev/orderings` (`feat/clock-control-and-onrun` `625ed74`).
> **Reproducible artifacts:** [consumer.ts](./consumer.ts) · [run-experiment-c.ts](./run-experiment-c.ts) · [experiment-c.spec.ts](./experiment-c.spec.ts) · [evidence.json](./evidence.json)

---

## C.1 Research Question & Architectural Design

**Research question:** *Does the temporal contract provide practical compositional value to ordinary application code?*

We construct a realistic retrying request client composed of **two independent application components** plus **one optional wall-deadline wrapper**, receiving temporal authority (`Clock`) and external I/O (`RequestTransport`, `AbortSignal`) explicitly:

1. **Component A (`runSingleAttempt`)** — executes one transport attempt bounded by a per-attempt timeout (`clock.sleep(timeoutMs, { signal })`), cancels the pending timer when a reply arrives, and cancels the transport handle if timeout, caller abort, or host clock closure wins.
2. **Component B (`runReliableRequest`)** — coordinates retries with configured backoff (`clock.sleep(delayMs, { signal })`), isolates each attempt so late replies from superseded attempts cannot revive or overwrite a settled request, and stops cleanly on terminal settlement (`succeeded`, `timed_out`, `aborted`, `failed`, or `closed`).
3. **Optional Wall-Deadline Wrapper (`runWithWallDeadline`)** — layers an absolute wall-clock deadline (`clock.until(wallDeadline, run)`) onto **deadline-capable profiles only** (`@apackdev/clock/deadline-clock` and `@apackdev/clock/exact-clock`) by translating deadline expiry into an `AbortSignal` (`WallDeadlineError`), without requiring `until()` from the default `@apackdev/clock` profile or `@apackdev/orderings`.

The **exact same unchanged consumer** (`runReliableRequest` in [consumer.ts](./consumer.ts)) depends solely on the common 4-method `Clock` interface (`now`, `monotonic`, `after`, `sleep`) and structural `ClockClosedError` (`error.name === 'ClockClosedError'`), so it runs unmodified across all three `apack-clock` profiles and `@apackdev/orderings`.

---

## C.2 Concise Executable Consumer

Excerpted directly from [consumer.ts](./consumer.ts):

```ts
export interface TransportAttempt {
  readonly attempt: number
  readonly promise: Promise<string>
  cancel(): void
}
export interface RequestTransport { send(attempt: number): TransportAttempt }
export interface RetryPolicy {
  readonly maxAttempts: number
  readonly timeoutMs: number
  readonly backoffMs: readonly number[]
}

const isClockClosedError = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && 'name' in e && e.name === 'ClockClosedError'

async function runSingleAttempt(
  clock: Clock,
  transport: RequestTransport,
  attemptNum: number,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  emit: (event: TraceEvent) => void,
) {
  if (signal?.aborted) return { kind: 'aborted' as const, reason: signal.reason }

  const attempt = transport.send(attemptNum)
  emit({ type: 'attempt_start', attempt: attemptNum, activeMs: clock.monotonic(), wallMs: clock.now() })

  const timerAborter = new AbortController()
  const onOuterAbort = (): void => { if (signal!.aborted) timerAborter.abort(signal!.reason) }
  signal?.addEventListener('abort', onOuterAbort, { once: true })
  if (signal?.aborted) timerAborter.abort(signal.reason)

  let settled = false
  try {
    return await new Promise<AttemptResult>((resolve) => {
      const finish = (result: AttemptResult): void => {
        if (settled) return
        settled = true
        if (result.kind === 'reply' || result.kind === 'error') timerAborter.abort('attempt-settled')
        else attempt.cancel()
        resolve(result)
      }

      attempt.promise.then(
        (value) => finish({ kind: 'reply', value }),
        (error) => finish({ kind: 'error', error }),
      )

      clock.sleep(timeoutMs, { signal: timerAborter.signal }).then(
        () => {
          if (!settled) emit({ type: 'attempt_timeout', attempt: attemptNum, activeMs: clock.monotonic(), wallMs: clock.now() })
          finish({ kind: 'timeout' })
        },
        (error) => {
          if (settled) return
          if (isClockClosedError(error)) finish({ kind: 'closed' })
          else if (signal?.aborted) finish({ kind: 'aborted', reason: signal.reason })
          else finish({ kind: 'error', error })
        },
      )
    })
  } finally {
    signal?.removeEventListener('abort', onOuterAbort)
  }
}
```

---

## C.3 Independent Declarative Reference Model & Obligations

An independent reference state machine (`checkReferenceOracle` in [consumer.ts](./consumer.ts)) shares **no code** with the consumer and evaluates every recorded event trace and final queue state against six obligations:

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> TERMINAL: pre-aborted
  IDLE --> IN_FLIGHT: attempt_start(1)
  IN_FLIGHT --> TERMINAL: reply(k) / abort / close / error / final timeout
  IN_FLIGHT --> BACKOFF: timeout(k < maxAttempts) + cancel(k) + retry_scheduled(k+1)
  BACKOFF --> IN_FLIGHT: attempt_start(k+1) [activeMs >= start + backoffMs]
  BACKOFF --> TERMINAL: abort / close
  IN_FLIGHT --> IN_FLIGHT: late reply(j != k) [ignored]
  BACKOFF --> BACKOFF: late reply(j) [ignored]
  TERMINAL --> TERMINAL: late reply(j) [ignored, no new terminal]
```

| ID | Obligation | Independently Checked Predicate |
|---|---|---|
| **OBL-1** | At most one terminal outcome | Exactly one `terminal` event per run; state never leaves `TERMINAL`. |
| **OBL-2** | No retry after success, abort, failure, or closure | No `attempt_start` or `retry_scheduled` after `TERMINAL`, `clock_closed`, or `abort_signaled`; attempts strictly increment 1, 2, …, ≤ `maxAttempts`. |
| **OBL-3** | Late reply cannot revive or overwrite a request | A `reply_delivered(j)` after `TERMINAL`, during `BACKOFF`, or with `j ≠ k` leaves state unchanged; `succeeded(value, k)` must match `reply_delivered(k, value)`. |
| **OBL-4** | Exact cancellation & zero dangling temporal work | Every timed-out, aborted, or closed in-flight attempt emits `attempt_cancelled(k)`; at rest, `waiting() === 0`. |
| **OBL-5** | Temporal monotonicity & non-earliness | `activeMs` and `wallMs` never decrease; `attempt_timeout(k)` satisfies `activeMs ≥ start_k + timeoutMs`; retry `attempt_start(k+1)` satisfies `activeMs ≥ backoffStart_k + backoffMs[k-1]`. |
| **OBL-6** | Appropriate cleanup on closure & abort | After `clock_closed`, no retry is scheduled, active attempts cancel, terminal outcome is `closed`, and `waiting() === 0`; after `abort_signaled` before settlement, the request cannot silently time out. |

---

## C.4 Applicable Temporal Laws & `@apackdev/orderings` Fragment Boundaries

| Environment | Supported Fragment | Applicable Contract Laws Exercised | Explicit Limitation / Exclusion |
|---|---|---|---|
| **`@apackdev/clock` (`TestClock`)** | `now`, `monotonic`, `after`, `sleep`, `suspend`/`resume`, `close` | Active-time duration non-earliness, `AbortSignal` cancellation, structural `ClockClosedError`, suspension exclusion, `waiting() === 0` at rest | No `until()` wall deadlines; excluded from Part 4 wall-deadline scenario |
| **`@apackdev/clock/deadline-clock` (`TestClock`)** | Above + `until(time, run)` | All above + wall-deadline promotion across wall jumps and `suspend()`/`resume()`, cancellation of `until()` on early success | Binary64 `Number` duration/projection arithmetic |
| **`@apackdev/clock/exact-clock` (`TestClock`)** | Above + exact 2⁻¹⁰⁷⁴ ms core | All above with exact active-time & deadline arithmetic (projected `monotonic()`) | Identical to `Number` profiles on integer-ms policy `{100, 50}` |
| **`@apackdev/orderings`** (`625ed74`) | `schedule.clock` (`now`, `monotonic`, `after`, `sleep`), `schedule.clockControl` (`waiting`, `suspend`, `resume`, `close`), cancellable `later()`, `does`, `explore({ onRun })`, `replay` | Zero-jitter single-callback-per-turn dispatch, FIFO ties, `AbortSignal` timer cancellation, structural `ClockClosedError`, `suspend()`/`resume()`, `waiting() === 0` at rest, microtask settlement between steps | **No `until()` or wall-clock jumps** (`now() === monotonic()` starting at `0`); timer and cross-lane cancellation operations are globally conflicting under DPOR for soundness |

Because `@apackdev/orderings` intentionally omits `until()` and wall-clock jumps, Experiment C places only the wall-deadline extension on the deadline-capable `apack-clock` profiles, while **exhaustive interleaving exploration and `onRun`-captured replay** cover reply-vs-timeout (**O1**), abort-vs-retry (**O2**), host closure (**O5**), and power suspension (**O6**) directly inside `@apackdev/orderings` on the unchanged consumer.

---

## C.5 Experimental Results (Policy: `maxAttempts = 2`, `timeoutMs = 100`, `backoffMs = [50]`)

### Part 1: Cross-Profile Controlled Execution (`default`, `deadline-clock`, `exact-clock`)

All five scenarios produced **byte-for-byte identical traces and outcomes** across `@apackdev/clock`, `@apackdev/clock/deadline-clock`, and `@apackdev/clock/exact-clock`, with **0 oracle violations** and `waiting() === 0` at rest:

| Scenario | Terminal Outcome | `activeMs` | `wallMs` | Late Replies Ignored | Final `waiting()` |
|---|---|---:|---:|---:|---:|
| **P1.** Timeout → backoff → retry success + late attempt-1 reply at `160 ms` | `succeeded` (`fresh-reply-2`, attempt 2) | `175` | `10175` | 1 | `0` |
| **P2.** Abort halfway through backoff (`120 ms`) | `aborted` (`user-cancel`, attempts: 1) | `120` | `10120` | 0 | `0` |
| **P3.** Host `close()` during in-flight attempt 1 (`40 ms`) + post-close reply | `closed` (attempts: 1) | `40` | `10040` | 1 | `0` |
| **P4.** Host `close()` during retry backoff (`125 ms`) | `closed` (attempts: 1) | `125` | `10125` | 0 | `0` |
| **P5.** OS `suspend()` (`500 ms`) during attempt 1 → reply at active `80 ms` | `succeeded` (`post-resume-reply`, attempt 1) | `80` | `10580` | 0 | `0` |

Representative trace (**P1**, identical across all three `apack-clock` profiles):

```text
t_active=  0, wall=10000  attempt_start(1)
t_active=100, wall=10100  attempt_timeout(1) -> attempt_cancelled(1) -> retry_scheduled(attempt=2, delay=50ms)
t_active=150, wall=10150  attempt_start(2)
t_active=160, wall=10160  reply_delivered(attempt=1, "stale-reply-1")   [ignored; state remains IN_FLIGHT(2)]
t_active=175, wall=10175  reply_delivered(attempt=2, "fresh-reply-2")
t_active=175, wall=10175  terminal(succeeded, value="fresh-reply-2", attempt=2, elapsedMs=175)   [waiting()=0]
```

### Part 2: Preserved Consumer Synchronous-Abort Witnesses (`W1` & `W2` — Separate From `apack-clock`)

Adversarial review of the initial Experiment C consumer uncovered a **consumer-side registration-window defect** (completely separate from `apack-clock` and `@apackdev/orderings`): in `runSingleAttempt()`, `signal?.aborted` was checked *before* `transport.send()` and `emit('attempt_start')`, while `signal?.addEventListener('abort', onOuterAbort)` was registered *afterward*. If an abort fired synchronously during either callback, `onOuterAbort` never ran and the request fell through to a `100 ms` timeout instead of aborting immediately.

We preserve both failing witnesses (`runUnrepairedRegistrationRequest` in [consumer.ts](./consumer.ts)) alongside the repaired consumer (`runReliableRequest`, adding a single post-registration `if (signal?.aborted) timerAborter.abort(signal.reason)` recheck) across all three `apack-clock` profiles and `@apackdev/orderings`:

| Witness | Trigger Point | Unrepaired Consumer (Preserved Witness) | Repaired Consumer (Post-Registration Recheck) |
|---|---|---|---|
| **W1** | Synchronous `ac.abort()` inside `transport.send()` | `timed_out` at `100 ms` — **OBL-6 violated** (`timed_out despite abort_signaled before settlement`) | `aborted` at `0 ms`, transport cancelled, `waiting() === 0`, **0 violations** (all 3 profiles + `orderings`) |
| **W2** | Synchronous `ac.abort()` inside `onEvent('attempt_start')` | `timed_out` at `100 ms` — **OBL-6 violated** (`timed_out despite abort_signaled before settlement`) | `aborted` at `0 ms`, transport cancelled, `waiting() === 0`, **0 violations** (all 3 profiles + `orderings`) |

This finding is explicitly kept separate from `apack-clock` implementation results and serves as a concrete methodological reminder that a passing oracle on happy-path registration schedules still requires adversarial scrutiny of callback reentry windows.

### Part 3: Exhaustive Schedule Exploration, Replay & Oracle Bite (`@apackdev/orderings` `625ed74`)

| Experiment | Complete? | Orderings Explored | Reachable Terminal Outcome Breakdown | Final `clockControl.waiting()` | Oracle Violations |
|---|---|---:|---|---:|---:|
| **O1.** Reply vs. timeout + late reply (2 attempts) | `true` | **8** *(DPOR `reduce: true` = 8)* | `succeeded:attempt-1`: 1, `succeeded:attempt-2`: 3, `timed_out`: 4 *(7/8 with late reply-1)* | `0` | **0** |
| **O2.** Abort vs. retry backoff vs. timeout + reply | `true` | **22** | `aborted:during-attempt-1`: 1, `succeeded:attempt-1`: 1, `aborted:during-backoff`: 2, `aborted:during-attempt-2`: 4, `succeeded:attempt-2`: 4, `timed_out`: 10 *(20/22 with late reply-1)* | `0` | **0** |
| **O3.** Deterministic replay via `onRun` (`choices = [1, 0, 1]`) | `true` | 1 (replayed ×2) | `succeeded` (`ok-2`, attempt 2, `elapsedMs = 150`); captured directly from passing `onRun` record, byte-for-byte identical across replays | `0` | **0** |
| **O4.** Buggy mutant bite (missing per-attempt isolation / terminal guard) | stopped at bug | Caught at **ordering 2** (`choices = [1, 0, 0]`) | Violated **OBL-2** (`attempt_start(2)` after `terminal(succeeded)`) and **OBL-1** (2 terminal outcomes); `replay([1, 0, 0])` reproduced identical `taken` steps and error | — | **3 violations caught** |
| **O5.** Host `clockControl.close()` racing reply, timeout & retry backoff | `true` | **22** | `closed:during-attempt-1`: 1, `succeeded:attempt-1`: 1, `closed:during-backoff`: 2, `closed:during-attempt-2`: 4, `succeeded:attempt-2`: 4, `timed_out`: 10 | `0` | **0** |
| **O6.** Power `clockControl.suspend()`/`resume()` racing reply, timeout & retry | `true` | **60** | `succeeded:attempt-1`: 3, `succeeded:attempt-2`: 23, `timed_out`: 34 | `0` | **0** |

Across **112 exhaustively explored schedules** (**O1** + **O2** + **O5** + **O6**), the unchanged consumer passed every independent oracle obligation (**OBL-1** through **OBL-6**) and left `schedule.clockControl.waiting() === 0` at rest.

Representative replayed trace (**O3**, `orderings.replay(scenario, [1, 0, 1])`, steps `["the clock: 100 ms", "net-1: reply-1", "the clock: 150 ms", "net-2: reply-2"]`):

```text
t=  0  attempt_start(1)
t=100  [the clock: 100 ms]  attempt_timeout(1) -> attempt_cancelled(1) -> retry_scheduled(attempt=2, delay=50ms)
t=100  [net-1: reply-1]     reply_delivered(attempt=1, "ok-1")  [arrived during backoff; ignored]
t=150  [the clock: 150 ms]  attempt_start(2)
t=150  [net-2: reply-2]     reply_delivered(attempt=2, "ok-2") -> terminal(succeeded, value="ok-2", attempt=2, elapsedMs=150)
```

### Part 4: Optional Wall-Deadline Extension (`deadline-clock` & `exact-clock` Only)

Both deadline-capable profiles produced **identical traces and outcomes** with `waiting() === 0` and 0 oracle violations across all three wall-deadline scenarios (`wallDeadline = 10200`, initial `wall = 10000`):

- **D1 (Early success at `40 ms`):** `runWithWallDeadline`'s `finally` cancels `until(10200)`; `waiting() === 0`; outcome `succeeded` (`fast-ok`).
- **D2 (Forward wall jump to `10250` mid-backoff at `t = 110 ms`):** `until(10200)` fires immediately, aborts the retry backoff with `WallDeadlineError`, schedules zero Attempt 2, and leaves `waiting() === 0`.
- **D3 (OS `suspend()` for `300 ms` from `active = 50 ms`, `wall = 10050` → `wall = 10350`):** Duration timeout pauses during suspension (`active = 50 < 100`), while `until(10200)` becomes eligible upon `resume()`, cancels Attempt 1 immediately, and aborts cleanly with `WallDeadlineError`.

### Part 5: Fair Negative Comparison — Injecting Only `now()` With Ambient `setTimeout`

| Witness | Setup | Observed Result | Structural Cause |
|---|---|---|---|
| **N1. Observation advances without scheduling** | `timeoutMs = 100`; advance injected `now()` from `0` to `500 ms` and yield a turn (`setImmediate`) | `settledAfterVirtualJump = false` while `now() === 500` | Advancing the timestamp function does not advance the ambient host timer queue; observation and eligibility are decoupled. |
| **N2. Ambient timer fires without observation** | `timeoutMs = 15`; keep injected `now() === 0`; await ambient `setTimeout(15)` | Timeout fired after `16.64 ms` real host time while `observedInjectedElapsedMs === 0` | Scheduling still obeys OS wall time and scheduler jitter; the timeout fires while the injected clock reports zero elapsed time. |

---

## C.6 Scope of Claims: What This Establishes—and What It Does Not

**What Experiment C establishes:**
1. **Contract portability:** Unchanged application code written against the 4-method common `Clock` contract executes identically across all three `apack-clock` profiles (`default`, `deadline-clock`, `exact-clock`) and plugs directly into `@apackdev/orderings` (`625ed74`) for exhaustive interleaving exploration (including host closure and power suspension races) and `onRun`-captured deterministic replay.
2. **Separability of capabilities:** Wall-clock deadline enforcement (`until()`) composes cleanly as an outer wrapper via `AbortSignal` on deadline-capable profiles without forcing wall-deadline assumptions onto duration-only consumers or external schedule explorers.
3. **Practical defect detection & clean attribution:** Combining the temporal contract with external-lane modeling and an independent reference state machine systematically explores 112 modeled schedules, catches both injected late-reply bugs (**O4**, `choices = [1, 0, 0]`) and real consumer-side callback-reentry bugs (**W1**/**W2**), and cleanly separates consumer defects from clock-implementation behavior.

**What Experiment C does *not* establish:**
1. **No guarantee over uncontrolled asynchronous dependencies:** If application code or a transitive dependency calls ambient `setTimeout`, `Date.now()`, `performance.now()`, or relies on real TCP sockets or worker threads outside injected `Clock` and `RequestTransport` boundaries, neither `TestClock` nor `@apackdev/orderings` controls those events.
2. **No proof of arbitrary distributed protocols:** Our model covers a single client interacting with a modeled request/reply transport. It does not model network partitions, multi-node consensus, clock skew across independent hosts, crash-recovery persistence, or server-side idempotency.
3. **Bounded exploration scope:** Exhaustive exploration in `@apackdev/orderings` verifies all obligations for the modeled finite scenario (`maxAttempts = 2`, explicit external lanes, without wall-clock jumps inside `orderings`); wall-clock jump and absolute wall-deadline behaviors are established on `deadline-clock` and `exact-clock` virtual drivers.

---

## C.7 Reproduction Commands

From the `apack-clock` repository root (with sibling `../apack-orderings` checked out, or overriding `APACK_ORDERINGS_PATH`):

```bash
# Re-run Experiment C and regenerate evidence.json
node docs/technical-paper/experiments/experiment-c/run-experiment-c.ts

# Run the standalone Experiment C regression & witness suite (8 tests)
node --test docs/technical-paper/experiments/experiment-c/experiment-c.spec.ts
```
