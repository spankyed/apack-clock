// Experiment C: Composed request/retry/timeout/abort/closure consumer and independent reference oracle.
//
// Depends ONLY on the common 4-method `Clock` interface (`now`, `monotonic`, `after`, `sleep`) for
// `runReliableRequest`, so the exact same consumer code runs unchanged across:
//   - `@apackdev/clock` (default Number profile)
//   - `@apackdev/clock/deadline-clock` (Number + wall deadlines)
//   - `@apackdev/clock/exact-clock` (exact BigInt + wall deadlines)
//   - `@apackdev/orderings` (interleaving exploration + replay)
//
// The optional `runWithWallDeadline` wrapper requires only the 5-method `DeadlineClock` (`until()`).

import type { Clock } from '../../../../src/index.ts'
import type { Clock as DeadlineClock } from '../../../../src/deadline-clock/index.ts'

export interface TransportAttempt {
  readonly attempt: number
  readonly promise: Promise<string>
  cancel(): void
}

export interface RequestTransport {
  send(attempt: number): TransportAttempt
}

export interface RetryPolicy {
  readonly maxAttempts: number
  readonly timeoutMs: number
  readonly backoffMs: readonly number[]
}

export const DEFAULT_POLICY: RetryPolicy = Object.freeze({
  maxAttempts: 2,
  timeoutMs: 100,
  backoffMs: Object.freeze([50]),
})

export type RequestOutcome =
  | { readonly kind: 'succeeded'; readonly value: string; readonly attempt: number; readonly elapsedMs: number }
  | { readonly kind: 'timed_out'; readonly attempts: number; readonly elapsedMs: number }
  | { readonly kind: 'aborted'; readonly reason: unknown; readonly attempts: number; readonly elapsedMs: number }
  | { readonly kind: 'failed'; readonly error: unknown; readonly attempt: number; readonly elapsedMs: number }
  | { readonly kind: 'closed'; readonly attempts: number; readonly elapsedMs: number }

export type TraceEvent =
  | { readonly type: 'attempt_start'; readonly attempt: number; readonly activeMs: number; readonly wallMs: number }
  | { readonly type: 'reply_delivered'; readonly attempt: number; readonly value: string; readonly activeMs: number; readonly wallMs: number }
  | { readonly type: 'attempt_timeout'; readonly attempt: number; readonly activeMs: number; readonly wallMs: number }
  | { readonly type: 'attempt_cancelled'; readonly attempt: number; readonly activeMs: number; readonly wallMs: number }
  | { readonly type: 'retry_scheduled'; readonly attempt: number; readonly delayMs: number; readonly activeMs: number; readonly wallMs: number }
  | { readonly type: 'abort_signaled'; readonly reason: string; readonly activeMs: number; readonly wallMs: number }
  | { readonly type: 'clock_closed'; readonly activeMs: number; readonly wallMs: number }
  | { readonly type: 'wall_deadline_fired'; readonly targetWall: number; readonly activeMs: number; readonly wallMs: number }
  | { readonly type: 'terminal'; readonly outcome: RequestOutcome; readonly activeMs: number; readonly wallMs: number }

type AttemptResult =
  | { readonly kind: 'reply'; readonly value: string }
  | { readonly kind: 'error'; readonly error: unknown }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'aborted'; readonly reason: unknown }
  | { readonly kind: 'closed' }

const isClockClosedError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'name' in error && error.name === 'ClockClosedError'

/**
 * Component A: Runs a single transport attempt bounded by `clock.sleep(timeoutMs)` and an optional `AbortSignal`.
 *
 * When `skipPostRegistrationRecheck` is `false` (the repaired consumer), checks `signal.aborted` again immediately
 * after `addEventListener('abort', ...)` so an abort triggered synchronously during `transport.send()` or
 * `emit('attempt_start')` is never missed. Setting `skipPostRegistrationRecheck: true` reproduces the preserved
 * pre-repair consumer defect (witnesses W1 and W2, strictly a consumer bug separate from `apack-clock`).
 */
async function runSingleAttempt(
  clock: Clock,
  transport: RequestTransport,
  attemptNum: number,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  emit: (event: TraceEvent) => void,
  skipPostRegistrationRecheck = false,
): Promise<AttemptResult> {
  if (signal?.aborted) return { kind: 'aborted', reason: signal.reason }

  const attempt = transport.send(attemptNum)
  emit({ type: 'attempt_start', attempt: attemptNum, activeMs: clock.monotonic(), wallMs: clock.now() })

  const timerAborter = new AbortController()
  const onOuterAbort = (): void => {
    if (signal!.aborted) timerAborter.abort(signal!.reason)
  }
  signal?.addEventListener('abort', onOuterAbort, { once: true })
  if (!skipPostRegistrationRecheck && signal?.aborted) {
    timerAborter.abort(signal.reason)
  }

  let settled = false
  try {
    return await new Promise<AttemptResult>((resolve) => {
      const finish = (result: AttemptResult): void => {
        if (settled) return
        settled = true
        if (result.kind === 'reply' || result.kind === 'error') {
          timerAborter.abort('attempt-settled')
        } else {
          attempt.cancel()
        }
        resolve(result)
      }

      attempt.promise.then(
        (value) => { finish({ kind: 'reply', value }) },
        (error) => { finish({ kind: 'error', error }) },
      )

      clock.sleep(timeoutMs, { signal: timerAborter.signal }).then(
        () => {
          if (!settled) {
            emit({ type: 'attempt_timeout', attempt: attemptNum, activeMs: clock.monotonic(), wallMs: clock.now() })
          }
          finish({ kind: 'timeout' })
        },
        (error) => {
          if (settled) return
          if (isClockClosedError(error)) {
            finish({ kind: 'closed' })
          } else if (signal?.aborted) {
            finish({ kind: 'aborted', reason: signal.reason })
          } else {
            finish({ kind: 'error', error })
          }
        },
      )
    })
  } finally {
    signal?.removeEventListener('abort', onOuterAbort)
  }
}

async function runRequestLoop(
  clock: Clock,
  transport: RequestTransport,
  policy: RetryPolicy,
  options: { readonly signal?: AbortSignal; readonly onEvent?: (event: TraceEvent) => void },
  skipPostRegistrationRecheck: boolean,
): Promise<RequestOutcome> {
  const startedAt = clock.monotonic()
  const emit = (event: TraceEvent): void => { options.onEvent?.(event) }
  const finalize = (outcome: RequestOutcome): RequestOutcome => {
    emit({ type: 'terminal', outcome, activeMs: clock.monotonic(), wallMs: clock.now() })
    return outcome
  }

  if (options.signal?.aborted) {
    return finalize({ kind: 'aborted', reason: options.signal.reason, attempts: 0, elapsedMs: 0 })
  }

  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    const res = await runSingleAttempt(
      clock,
      transport,
      attempt,
      policy.timeoutMs,
      options.signal,
      emit,
      skipPostRegistrationRecheck,
    )
    const elapsedMs = clock.monotonic() - startedAt

    if (res.kind === 'reply') {
      return finalize({ kind: 'succeeded', value: res.value, attempt, elapsedMs })
    }
    if (res.kind === 'aborted') {
      return finalize({ kind: 'aborted', reason: res.reason, attempts: attempt, elapsedMs })
    }
    if (res.kind === 'closed') {
      return finalize({ kind: 'closed', attempts: attempt, elapsedMs })
    }
    if (res.kind === 'error') {
      return finalize({ kind: 'failed', error: res.error, attempt, elapsedMs })
    }

    if (attempt === policy.maxAttempts) {
      return finalize({ kind: 'timed_out', attempts: attempt, elapsedMs })
    }

    const delayMs = policy.backoffMs[attempt - 1] ?? 0
    emit({ type: 'retry_scheduled', attempt: attempt + 1, delayMs, activeMs: clock.monotonic(), wallMs: clock.now() })
    try {
      await clock.sleep(delayMs, { signal: options.signal })
    } catch (error) {
      const postElapsed = clock.monotonic() - startedAt
      if (isClockClosedError(error)) {
        return finalize({ kind: 'closed', attempts: attempt, elapsedMs: postElapsed })
      }
      return finalize({
        kind: 'aborted',
        reason: options.signal?.aborted ? options.signal.reason : error,
        attempts: attempt,
        elapsedMs: postElapsed,
      })
    }
  }

  return finalize({ kind: 'timed_out', attempts: 0, elapsedMs: clock.monotonic() - startedAt })
}

/**
 * Component B (repaired): Retrying request coordinator built purely over `Clock`, `RequestTransport`, and `AbortSignal`.
 */
export function runReliableRequest(
  clock: Clock,
  transport: RequestTransport,
  policy: RetryPolicy,
  options: { readonly signal?: AbortSignal; readonly onEvent?: (event: TraceEvent) => void } = {},
): Promise<RequestOutcome> {
  return runRequestLoop(clock, transport, policy, options, false)
}

/**
 * Preserved pre-repair consumer variant (omits post-registration `if (signal?.aborted)` recheck).
 * Retained solely to reproduce failing consumer witnesses W1 and W2 alongside the repaired consumer.
 */
export function runUnrepairedRegistrationRequest(
  clock: Clock,
  transport: RequestTransport,
  policy: RetryPolicy,
  options: { readonly signal?: AbortSignal; readonly onEvent?: (event: TraceEvent) => void } = {},
): Promise<RequestOutcome> {
  return runRequestLoop(clock, transport, policy, options, true)
}

/**
 * Deliberately buggy consumer mutant (for fault-detection bite verification O4):
 * shares one unguarded outer settlement across attempts so a late reply from attempt 1 can double-settle.
 */
export async function runBuggyLateReplyConsumer(
  clock: Clock,
  transport: RequestTransport,
  policy: RetryPolicy,
  options: { readonly signal?: AbortSignal; readonly onEvent?: (event: TraceEvent) => void } = {},
): Promise<RequestOutcome> {
  const startedAt = clock.monotonic()
  const emit = (e: TraceEvent): void => { options.onEvent?.(e) }
  let terminalSet = false
  return await new Promise<RequestOutcome>((resolve) => {
    const settle = (outcome: RequestOutcome): void => {
      terminalSet = true
      emit({ type: 'terminal', outcome, activeMs: clock.monotonic(), wallMs: clock.now() })
      resolve(outcome)
    }
    void (async () => {
      let currentAttempt = 0
      for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
        currentAttempt = attempt
        const req = transport.send(attempt)
        emit({ type: 'attempt_start', attempt, activeMs: clock.monotonic(), wallMs: clock.now() })
        void req.promise.then((value) => {
          settle({ kind: 'succeeded', value, attempt: currentAttempt, elapsedMs: clock.monotonic() - startedAt })
        })
        const aborter = new AbortController()
        void req.promise.then(() => aborter.abort('done'))
        try {
          await clock.sleep(policy.timeoutMs, { signal: aborter.signal })
        } catch {
          if (terminalSet) return
        }
        emit({ type: 'attempt_timeout', attempt, activeMs: clock.monotonic(), wallMs: clock.now() })
        req.cancel()
        if (attempt < policy.maxAttempts) {
          const delayMs = policy.backoffMs[attempt - 1] ?? 0
          emit({ type: 'retry_scheduled', attempt: attempt + 1, delayMs, activeMs: clock.monotonic(), wallMs: clock.now() })
          await clock.sleep(delayMs)
        }
      }
      if (!terminalSet) {
        settle({ kind: 'timed_out', attempts: policy.maxAttempts, elapsedMs: clock.monotonic() - startedAt })
      }
    })()
  })
}

// ============================================================================
// Optional Wall-Deadline Wrapper (for deadline-clock & exact-clock ONLY)
// ============================================================================

export class WallDeadlineError extends Error {
  readonly targetWall: number
  constructor(targetWall: number) {
    super(`Wall deadline ${targetWall} reached`)
    this.name = 'WallDeadlineError'
    this.targetWall = targetWall
  }
}

export async function runWithWallDeadline<T>(
  clock: DeadlineClock,
  wallDeadline: number,
  run: (signal: AbortSignal) => Promise<T>,
  options: { readonly signal?: AbortSignal; readonly onEvent?: (event: TraceEvent) => void } = {},
): Promise<T> {
  const aborter = new AbortController()
  const onOuter = (): void => { if (options.signal!.aborted) aborter.abort(options.signal!.reason) }
  if (options.signal?.aborted) {
    aborter.abort(options.signal.reason)
  } else {
    options.signal?.addEventListener('abort', onOuter, { once: true })
    if (options.signal?.aborted) aborter.abort(options.signal.reason)
  }
  const cancelUntil = clock.until(wallDeadline, () => {
    options.onEvent?.({ type: 'wall_deadline_fired', targetWall: wallDeadline, activeMs: clock.monotonic(), wallMs: clock.now() })
    aborter.abort(new WallDeadlineError(wallDeadline))
  })
  try {
    return await run(aborter.signal)
  } finally {
    cancelUntil()
    options.signal?.removeEventListener('abort', onOuter)
  }
}

// ============================================================================
// Independent Declarative Reference State Machine (Zero Shared Code)
// ============================================================================

export interface OracleCheckResult {
  readonly ok: boolean
  readonly violations: readonly string[]
  readonly summary: {
    readonly terminalKind: RequestOutcome['kind'] | 'none'
    readonly attemptsStarted: number
    readonly lateRepliesObserved: number
    readonly attemptsCancelled: number
  }
}

/**
 * Evaluates a recorded event trace against 6 implementation-independent obligations:
 *   OBL-1: Exactly one terminal outcome.
 *   OBL-2: No retry (`attempt_start` or `retry_scheduled`) after terminal settlement.
 *   OBL-3: Late reply (for an earlier attempt or after terminal) never revives or alters outcome.
 *   OBL-4: Every timed-out, aborted, or closed in-flight attempt cancels its transport handle; zero pending work at rest.
 *   OBL-5: Temporal monotonicity & non-early timeout / backoff firing.
 *   OBL-6: Closure settles cleanly to `closed` without further attempts; explicit abort before settlement settles to `aborted`.
 */
export function checkReferenceOracle(
  trace: readonly TraceEvent[],
  policy: RetryPolicy,
  finalWaiting: number,
): OracleCheckResult {
  const violations: string[] = []
  type State = 'IDLE' | 'IN_FLIGHT' | 'BACKOFF' | 'TERMINAL'
  let state: State = 'IDLE'
  let currentAttempt = 0
  let terminalCount = 0
  let terminalOutcome: RequestOutcome | undefined
  let lastActive = -Infinity
  let lastWall = -Infinity
  const attemptStartActive = new Map<number, number>()
  const attemptCancelled = new Set<number>()
  let backoffStartActive: number | undefined
  let expectedBackoffMs = 0
  let lateRepliesObserved = 0
  let closedObserved = false
  let abortSignaledBeforeTerminal = false

  for (let i = 0; i < trace.length; i++) {
    const ev = trace[i]!
    if (ev.activeMs < lastActive) {
      violations.push(`step ${i}: activeMs regressed ${lastActive} -> ${ev.activeMs}`)
    }
    if (ev.wallMs < lastWall) {
      violations.push(`step ${i}: wallMs regressed ${lastWall} -> ${ev.wallMs}`)
    }
    lastActive = ev.activeMs
    lastWall = ev.wallMs

    switch (ev.type) {
      case 'attempt_start': {
        if (state === 'TERMINAL') {
          violations.push(`step ${i}: OBL-2 violated — attempt_start(${ev.attempt}) after terminal(${terminalOutcome?.kind})`)
        }
        if (ev.attempt !== currentAttempt + 1) {
          violations.push(`step ${i}: attempt sequence broken — expected ${currentAttempt + 1}, got ${ev.attempt}`)
        }
        if (ev.attempt > policy.maxAttempts) {
          violations.push(`step ${i}: attempt ${ev.attempt} exceeds maxAttempts ${policy.maxAttempts}`)
        }
        if (state === 'BACKOFF' && backoffStartActive !== undefined) {
          if (ev.activeMs < backoffStartActive + expectedBackoffMs) {
            violations.push(`step ${i}: OBL-5 violated — retry started early at ${ev.activeMs} < ${backoffStartActive + expectedBackoffMs}`)
          }
        }
        currentAttempt = ev.attempt
        attemptStartActive.set(ev.attempt, ev.activeMs)
        state = 'IN_FLIGHT'
        break
      }
      case 'reply_delivered': {
        if (state === 'TERMINAL' || state === 'BACKOFF' || ev.attempt !== currentAttempt) {
          lateRepliesObserved++
        }
        break
      }
      case 'attempt_timeout': {
        if (state !== 'IN_FLIGHT' || ev.attempt !== currentAttempt) {
          violations.push(`step ${i}: attempt_timeout(${ev.attempt}) in invalid state ${state} (current=${currentAttempt})`)
        }
        const started = attemptStartActive.get(ev.attempt)
        if (started !== undefined && ev.activeMs < started + policy.timeoutMs) {
          violations.push(`step ${i}: OBL-5 violated — attempt_timeout(${ev.attempt}) early at ${ev.activeMs} < ${started + policy.timeoutMs}`)
        }
        break
      }
      case 'attempt_cancelled': {
        attemptCancelled.add(ev.attempt)
        break
      }
      case 'retry_scheduled': {
        if (state === 'TERMINAL') {
          violations.push(`step ${i}: OBL-2 violated — retry_scheduled after terminal(${terminalOutcome?.kind})`)
        }
        if (closedObserved) {
          violations.push(`step ${i}: OBL-6 violated — retry_scheduled after clock_closed`)
        }
        if (abortSignaledBeforeTerminal) {
          violations.push(`step ${i}: OBL-2 violated — retry_scheduled after abort_signaled`)
        }
        state = 'BACKOFF'
        backoffStartActive = ev.activeMs
        expectedBackoffMs = ev.delayMs
        break
      }
      case 'clock_closed': {
        closedObserved = true
        break
      }
      case 'abort_signaled': {
        if (state !== 'TERMINAL') abortSignaledBeforeTerminal = true
        break
      }
      case 'wall_deadline_fired':
        break
      case 'terminal': {
        terminalCount++
        if (terminalCount > 1) {
          violations.push(`step ${i}: OBL-1 violated — multiple terminal outcomes (${terminalOutcome?.kind}, ${ev.outcome.kind})`)
        }
        if (ev.outcome.kind === 'succeeded') {
          const succeeded = ev.outcome
          const hadMatchingReply = trace.slice(0, i).some(
            (prev) => prev.type === 'reply_delivered' && prev.attempt === succeeded.attempt && prev.value === succeeded.value,
          )
          if (!hadMatchingReply) {
            violations.push(`step ${i}: OBL-3 violated — succeeded with unmatched reply (${succeeded.value} on attempt ${succeeded.attempt})`)
          }
          for (let prev = 1; prev < succeeded.attempt; prev++) {
            if (!attemptCancelled.has(prev)) {
              violations.push(`step ${i}: OBL-4 violated — prior attempt ${prev} was never cancelled`)
            }
          }
        } else if (ev.outcome.kind === 'timed_out' || ev.outcome.kind === 'aborted' || ev.outcome.kind === 'closed') {
          for (let a = 1; a <= currentAttempt; a++) {
            if (!attemptCancelled.has(a)) {
              violations.push(`step ${i}: OBL-4 violated — attempt ${a} not cancelled on ${ev.outcome.kind}`)
            }
          }
        }
        if (closedObserved && ev.outcome.kind !== 'closed' && state !== 'TERMINAL') {
          violations.push(`step ${i}: OBL-6 violated — expected closed outcome after clock_closed, got ${ev.outcome.kind}`)
        }
        if (abortSignaledBeforeTerminal && ev.outcome.kind === 'timed_out') {
          violations.push(`step ${i}: OBL-6 violated — timed_out despite abort_signaled before settlement`)
        }
        terminalOutcome = ev.outcome
        state = 'TERMINAL'
        break
      }
    }
  }

  if (terminalCount !== 1) {
    violations.push(`OBL-1 violated — expected exactly 1 terminal outcome, saw ${terminalCount}`)
  }
  if (finalWaiting !== 0) {
    violations.push(`OBL-4 violated — final waiting() === ${finalWaiting}, expected 0`)
  }

  return {
    ok: violations.length === 0,
    violations,
    summary: {
      terminalKind: terminalOutcome?.kind ?? 'none',
      attemptsStarted: currentAttempt,
      lateRepliesObserved,
      attemptsCancelled: attemptCancelled.size,
    },
  }
}
