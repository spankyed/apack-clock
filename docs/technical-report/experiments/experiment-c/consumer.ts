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
  | { readonly type: 'error_delivered'; readonly attempt: number; readonly error: unknown; readonly activeMs: number; readonly wallMs: number }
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

/** One transport attempt bounded by the injected clock and caller abort. */
async function runSingleAttempt(
  clock: Clock,
  transport: RequestTransport,
  attemptNum: number,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  emit: (event: TraceEvent) => void,
): Promise<AttemptResult> {
  if (signal?.aborted) return { kind: 'aborted', reason: signal.reason }

  const attempt = transport.send(attemptNum)
  emit({ type: 'attempt_start', attempt: attemptNum, activeMs: clock.monotonic(), wallMs: clock.now() })

  const timerAborter = new AbortController()
  const onOuterAbort = (): void => {
    if (signal!.aborted) timerAborter.abort(signal!.reason)
  }
  signal?.addEventListener('abort', onOuterAbort)
  if (signal?.aborted) {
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
 * Component B: Retrying request coordinator built purely over `Clock`, `RequestTransport`, and `AbortSignal`.
 */
export function runReliableRequest(
  clock: Clock,
  transport: RequestTransport,
  policy: RetryPolicy,
  options: { readonly signal?: AbortSignal; readonly onEvent?: (event: TraceEvent) => void } = {},
): Promise<RequestOutcome> {
  return runRequestLoop(clock, transport, policy, options)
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
  let cancelUntil: (() => void) | undefined
  try {
    if (options.signal?.aborted) {
      aborter.abort(options.signal.reason)
    } else {
      options.signal?.addEventListener('abort', onOuter)
      if (options.signal?.aborted) aborter.abort(options.signal.reason)
    }
    cancelUntil = clock.until(wallDeadline, () => {
      options.onEvent?.({ type: 'wall_deadline_fired', targetWall: wallDeadline, activeMs: clock.monotonic(), wallMs: clock.now() })
      aborter.abort(new WallDeadlineError(wallDeadline))
    })
    return await run(aborter.signal)
  } finally {
    cancelUntil?.()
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
 * Independent state monitor for the bounded application study.
 * Checks state transitions, policy delays, eligible reply/error evidence,
 * terminal outcome identity, cancellation, finite observations and cleanup.
 * This is not a complete specification of every Clock consumer.
 */
export function checkReferenceOracle(
  trace: readonly TraceEvent[],
  policy: RetryPolicy,
  finalWaiting: number,
): OracleCheckResult {
  const violations: string[] = []
  const check = (condition: boolean, message: string): void => {
    if (!condition) violations.push(message)
  }
  type State = 'idle' | 'flight' | 'expired' | 'backoff' | 'terminal'
  let state: State = 'idle'
  let currentAttempt = 0
  let terminalCount = 0
  let terminalKind: RequestOutcome['kind'] | 'none' = 'none'
  let closed = false
  let aborted = false
  let backoffAt = 0
  let lastActive = -Infinity
  let lastWall = -Infinity
  let lateRepliesObserved = 0
  const starts = new Map<number, number>()
  const timeouts = new Set<number>()
  const cancelled = new Set<number>()
  const eligibleReplies = new Map<number, string>()
  const eligibleErrors = new Map<number, unknown>()

  for (const [i, event] of trace.entries()) {
    const at = event.activeMs
    check(Number.isFinite(at) && Number.isFinite(event.wallMs), `${i}: finite observations required`)
    check(at >= lastActive && event.wallMs >= lastWall, `${i}: observations regressed`)
    lastActive = at
    lastWall = event.wallMs
    switch (event.type) {
      case 'attempt_start':
        check(state === 'idle' || state === 'backoff', `${i}: attempt started in ${state}`)
        check(!closed && !aborted, `${i}: attempt started after close or abort`)
        check(event.attempt === currentAttempt + 1 && event.attempt <= policy.maxAttempts, `${i}: invalid attempt sequence or bound`)
        if (state === 'backoff') {
          check(at >= backoffAt + (policy.backoffMs[currentAttempt - 1] ?? 0), `${i}: retry started before configured backoff`)
        }
        currentAttempt = event.attempt
        starts.set(currentAttempt, at)
        state = 'flight'
        break
      case 'attempt_timeout':
        check(state === 'flight' && event.attempt === currentAttempt, `${i}: timeout in ${state}`)
        check(starts.has(event.attempt) && at >= starts.get(event.attempt)! + policy.timeoutMs, `${i}: timeout before configured duration`)
        timeouts.add(event.attempt)
        state = 'expired'
        break
      case 'attempt_cancelled':
        check(starts.has(event.attempt) && !cancelled.has(event.attempt), `${i}: cancellation of unknown or already cancelled attempt`)
        cancelled.add(event.attempt)
        break
      case 'retry_scheduled':
        check(state === 'expired' && timeouts.has(currentAttempt) && cancelled.has(currentAttempt), `${i}: retry without expired cancelled attempt`)
        check(!closed && !aborted && currentAttempt < policy.maxAttempts && event.attempt === currentAttempt + 1, `${i}: invalid retry`)
        check(event.delayMs === (policy.backoffMs[currentAttempt - 1] ?? 0), `${i}: retry delay differs from policy`)
        backoffAt = at
        state = 'backoff'
        break
      case 'reply_delivered':
        if (state === 'flight' && event.attempt === currentAttempt && !closed && !aborted) {
          if (!eligibleReplies.has(event.attempt)) eligibleReplies.set(event.attempt, event.value)
        } else {
          lateRepliesObserved++
        }
        break
      case 'error_delivered':
        if (state === 'flight' && event.attempt === currentAttempt && !closed && !aborted && !eligibleErrors.has(event.attempt)) {
          eligibleErrors.set(event.attempt, event.error)
        }
        break
      case 'clock_closed':
        closed = true
        break
      case 'abort_signaled':
      case 'wall_deadline_fired':
        aborted = true
        break
      case 'terminal': {
        terminalCount++
        check(terminalCount === 1, `${i}: multiple terminal outcomes`)
        const outcome = event.outcome
        if (!outcome || typeof outcome !== 'object') {
          check(false, `${i}: malformed terminal outcome`)
          state = 'terminal'
          break
        }
        check(['succeeded', 'failed', 'timed_out', 'aborted', 'closed'].includes(outcome.kind), `${i}: unknown terminal outcome kind`)
        check(outcome.elapsedMs === at - (starts.get(1) ?? at), `${i}: incorrect reported elapsed time`)
        switch (outcome.kind) {
          case 'succeeded':
            check(state === 'flight' && outcome.attempt === currentAttempt && eligibleReplies.has(currentAttempt) && Object.is(eligibleReplies.get(currentAttempt), outcome.value), `${i}: success without eligible matching reply`)
            break
          case 'failed':
            check(state === 'flight' && outcome.attempt === currentAttempt && eligibleErrors.has(currentAttempt) && Object.is(eligibleErrors.get(currentAttempt), outcome.error), `${i}: failure without eligible matching error`)
            break
          case 'timed_out':
            check(!closed && !aborted && state === 'expired' && currentAttempt === policy.maxAttempts && outcome.attempts === currentAttempt, `${i}: premature or invalid final timeout`)
            break
          case 'closed':
            check(closed && outcome.attempts === currentAttempt, `${i}: closure lacks matching evidence`)
            break
          case 'aborted':
            check(aborted && outcome.attempts === currentAttempt, `${i}: abort lacks matching evidence`)
            break
        }
        for (const attempt of starts.keys()) {
          if (attempt !== currentAttempt || !['succeeded', 'failed'].includes(outcome.kind)) {
            check(cancelled.has(attempt), `${i}: uncancelled attempt ${attempt}`)
          }
        }
        terminalKind = outcome.kind
        state = 'terminal'
        break
      }
      default:
        check(false, `${i}: unknown trace event`)
    }
  }
  check(terminalCount === 1, `expected exactly one terminal outcome, observed ${terminalCount}`)
  check(finalWaiting === 0, `outstanding temporal work at rest: ${finalWaiting}`)
  return {
    ok: violations.length === 0,
    violations,
    summary: {
      terminalKind,
      attemptsStarted: currentAttempt,
      lateRepliesObserved,
      attemptsCancelled: cancelled.size,
    },
  }
}
