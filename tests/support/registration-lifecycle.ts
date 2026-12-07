// Shared registration-reentrancy regression suite across all three clock controllers
// (`@apackdev/clock`, `@apackdev/clock/deadline-clock`, `@apackdev/clock/exact-clock`).
import { describe, expect, it } from 'vitest'
import type { ClockSources } from '../../src/index.ts'
import type { VariantClockController } from './conformance.ts'

const isClockClosedError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'name' in error && error.name === 'ClockClosedError'

export const defineRegistrationLifecycleTests = (
  name: string,
  createController: (sources?: Partial<ClockSources>) => VariantClockController,
): void => {
  describe(`${name} — registration reentrancy & ownership`, () => {
    it('settles sleep with exact abort reason and leaks no timer, wait, or listener when aborted during timer or turn registration', async () => {
      // 1. Abort during timer registration (`sleep(1, { signal })`).
      {
        const aborter = new AbortController()
        const reason = new Error('abort-during-timer')
        let added = 0
        let removed = 0
        const origAdd = aborter.signal.addEventListener.bind(aborter.signal)
        const origRemove = aborter.signal.removeEventListener.bind(aborter.signal)
        aborter.signal.addEventListener = ((...args: Parameters<AbortSignal['addEventListener']>) => {
          added++
          return origAdd(...args)
        }) as AbortSignal['addEventListener']
        aborter.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
          removed++
          return origRemove(...args)
        }) as AbortSignal['removeEventListener']

        let liveTimers = 0
        let cancelCalls = 0
        let lastRun: (() => void) | undefined
        const host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          timer: (_ms, run) => {
            liveTimers++
            lastRun = run
            aborter.abort(reason)
            let cancelled = false
            return () => {
              if (!cancelled) {
                cancelled = true
                liveTimers--
                cancelCalls++
              }
            }
          },
          turn: () => {},
        })

        let caught: unknown
        await host.clock.sleep(1, { signal: aborter.signal }).catch((err) => { caught = err })
        expect(caught).toBe(reason)
        expect(host.waiting()).toBe(0)
        expect(liveTimers).toBe(0)
        expect(cancelCalls).toBe(1)
        expect(removed).toBe(added)
        // Stale timer firing does nothing.
        lastRun?.()
        host.close()
      }

      // 2. Abort during turn registration (`sleep(0, { signal })`).
      {
        const aborter = new AbortController()
        const reason = new Error('abort-during-turn')
        const turns: Array<() => void> = []
        const host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          timer: () => () => {},
          turn: (run) => {
            turns.push(run)
            aborter.abort(reason)
          },
        })

        let caught: unknown
        await host.clock.sleep(0, { signal: aborter.signal }).catch((err) => { caught = err })
        expect(caught).toBe(reason)
        expect(host.waiting()).toBe(0)
        while (turns.length > 0) turns.shift()!()
        expect(host.waiting()).toBe(0)
        host.close()
      }
    })

    it('cancels timer and settles sleep with ClockClosedError when closed during timer or turn registration', async () => {
      // 1. Close during timer registration (`sleep(1)`).
      {
        let liveTimers = 0
        let cancelCalls = 0
        let host!: VariantClockController
        host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          timer: () => {
            liveTimers++
            host.close()
            let cancelled = false
            return () => {
              if (!cancelled) {
                cancelled = true
                liveTimers--
                cancelCalls++
              }
            }
          },
          turn: () => {},
        })

        let caught: unknown
        await host.clock.sleep(1).catch((err) => { caught = err })
        expect(isClockClosedError(caught)).toBe(true)
        expect(host.waiting()).toBe(0)
        expect(liveTimers).toBe(0)
        expect(cancelCalls).toBe(1)
        expect(() => host.clock.after(1, () => {})).toThrow()
      }

      // 2. Close during turn registration (`sleep(0)`).
      {
        const turns: Array<() => void> = []
        let host!: VariantClockController
        host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          timer: () => () => {},
          turn: (run) => {
            turns.push(run)
            host.close()
          },
        })

        let caught: unknown
        await host.clock.sleep(0).catch((err) => { caught = err })
        expect(isClockClosedError(caught)).toBe(true)
        expect(host.waiting()).toBe(0)
        while (turns.length > 0) turns.shift()!()
      }
    })

    it('handles suspend, suspend-then-resume, and head cancel during timer registration without ever holding two live timers', () => {
      // 1. Suspend during timer registration cancels timer immediately and retains wait for later resume.
      {
        let mono = 0
        let liveTimers = 0
        let cancelCalls = 0
        let armedRun: (() => void) | undefined
        let didSuspend = false
        let host!: VariantClockController
        host = createController({
          monotonic: () => mono,
          wall: () => 1_000,
          timer: (_ms, run) => {
            liveTimers++
            armedRun = run
            if (!didSuspend) {
              didSuspend = true
              host.suspend()
            }
            let cancelled = false
            return () => {
              if (!cancelled) {
                cancelled = true
                liveTimers--
                cancelCalls++
              }
            }
          },
          turn: () => {},
        })

        let ran = false
        host.clock.after(10, () => { ran = true })
        expect(liveTimers).toBe(0)
        expect(cancelCalls).toBe(1)
        expect(host.waiting()).toBe(1)

        // Resume arms a fresh timer and dispatches when monotonic advances.
        mono = 100
        host.resume()
        expect(liveTimers).toBe(1)
        mono = 110
        armedRun!()
        expect(ran).toBe(true)
        expect(host.waiting()).toBe(0)
        host.close()
      }

      // 2. Suspend then resume during timer registration cancels old timer BEFORE creating replacement (maxLiveTimers === 1).
      {
        let mono = 0
        let liveTimers = 0
        let maxLiveTimers = 0
        let nextTimerId = 0
        const events: string[] = []
        let armedRun: (() => void) | undefined
        let host!: VariantClockController
        host = createController({
          monotonic: () => mono,
          wall: () => 1_000,
          timer: (_ms, run) => {
            const id = ++nextTimerId
            liveTimers++
            maxLiveTimers = Math.max(maxLiveTimers, liveTimers)
            events.push(`create:${id}`)
            armedRun = run
            if (id === 1) {
              host.suspend()
              mono = 5
              host.resume()
            }
            let cancelled = false
            return () => {
              if (!cancelled) {
                cancelled = true
                liveTimers--
                events.push(`cancel:${id}`)
              }
            }
          },
          turn: () => {},
        })

        let ran = false
        host.clock.after(10, () => { ran = true })
        expect(maxLiveTimers).toBe(1)
        expect(liveTimers).toBe(1)
        expect(events).toEqual(['create:1', 'cancel:1', 'create:2'])
        mono = 15
        armedRun!()
        expect(ran).toBe(true)
        expect(host.waiting()).toBe(0)
        host.close()
      }

      // 3. Cancelling head during resume()'s timer registration cancels the timer and leaves 0 live timers.
      {
        let liveTimers = 0
        let cancelCalls = 0
        let cancelHead: (() => void) | undefined
        const host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          timer: () => {
            liveTimers++
            cancelHead?.()
            let cancelled = false
            return () => {
              if (!cancelled) {
                cancelled = true
                liveTimers--
                cancelCalls++
              }
            }
          },
          turn: () => {},
        })

        host.suspend()
        cancelHead = host.clock.after(10, () => {})
        host.resume()
        expect(liveTimers).toBe(0)
        expect(cancelCalls).toBe(1)
        expect(host.waiting()).toBe(0)
        host.close()
      }

      // 4. Arming guard remains active while reconciling cancel(): a reentrant resume() inside cancel() defers replacement until cancel() returns.
      {
        let mono = 0
        let liveTimers = 0
        let maxLiveTimers = 0
        let nextTimerId = 0
        const events: string[] = []
        let armedRun: (() => void) | undefined
        let host!: VariantClockController
        host = createController({
          monotonic: () => mono,
          wall: () => 1_000,
          timer: (_ms, run) => {
            const id = ++nextTimerId
            liveTimers++
            maxLiveTimers = Math.max(maxLiveTimers, liveTimers)
            events.push(`create:${id}`)
            armedRun = run
            if (id === 1) host.suspend()
            let cancelled = false
            return () => {
              if (!cancelled) {
                cancelled = true
                liveTimers--
                events.push(`cancel-start:${id}`)
                if (id === 1) host.resume()
                events.push(`cancel-end:${id}`)
              }
            }
          },
          turn: () => {},
        })

        let ran = false
        host.clock.after(10, () => { ran = true })
        expect(maxLiveTimers).toBe(1)
        expect(liveTimers).toBe(1)
        expect(events).toEqual(['create:1', 'cancel-start:1', 'cancel-end:1', 'create:2'])
        mono = 10
        armedRun!()
        expect(ran).toBe(true)
        expect(host.waiting()).toBe(0)
        host.close()
      }
    })

    it('enforces first-event-wins precedence for abort+close and close+abort during registration and cleans up on failed admission', async () => {
      // 1. Abort then close during timer registration -> abort reason wins.
      {
        const aborter = new AbortController()
        const reason = new Error('abort-first')
        let liveTimers = 0
        let host!: VariantClockController
        host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          timer: () => {
            liveTimers++
            aborter.abort(reason)
            host.close()
            let cancelled = false
            return () => { if (!cancelled) { cancelled = true; liveTimers-- } }
          },
          turn: () => {},
        })
        let caught: unknown
        await host.clock.sleep(1, { signal: aborter.signal }).catch((err) => { caught = err })
        expect(caught).toBe(reason)
        expect(liveTimers).toBe(0)
        expect(host.waiting()).toBe(0)
      }

      // 2. Close then abort during timer registration -> ClockClosedError wins.
      {
        const aborter = new AbortController()
        const reason = new Error('abort-second')
        let liveTimers = 0
        let host!: VariantClockController
        host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          timer: () => {
            liveTimers++
            host.close()
            aborter.abort(reason)
            let cancelled = false
            return () => { if (!cancelled) { cancelled = true; liveTimers-- } }
          },
          turn: () => {},
        })
        let caught: unknown
        await host.clock.sleep(1, { signal: aborter.signal }).catch((err) => { caught = err })
        expect(isClockClosedError(caught)).toBe(true)
        expect(liveTimers).toBe(0)
        expect(host.waiting()).toBe(0)
      }

      // 3. Failed admission (overflowing deadline or closed clock) cleans up abort listener, preserves queued work, and ignores later abort/close.
      {
        const aborter = new AbortController()
        let added = 0
        let removed = 0
        const origAdd = aborter.signal.addEventListener.bind(aborter.signal)
        const origRemove = aborter.signal.removeEventListener.bind(aborter.signal)
        aborter.signal.addEventListener = ((...args: Parameters<AbortSignal['addEventListener']>) => {
          added++
          return origAdd(...args)
        }) as AbortSignal['addEventListener']
        aborter.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
          removed++
          return origRemove(...args)
        }) as AbortSignal['removeEventListener']

        const turns: Array<() => void> = []
        const host = createController({
          monotonic: () => Number.MAX_VALUE,
          wall: () => 0,
          timer: () => () => {},
          turn: (run) => { turns.push(run) },
        })
        let priorRan = false
        host.clock.after(0, () => { priorRan = true })
        expect(host.waiting()).toBe(1)
        await expect(host.clock.sleep(Number.MAX_VALUE, { signal: aborter.signal })).rejects.toThrow(RangeError)
        expect(removed).toBe(added)
        expect(host.waiting()).toBe(1)
        // A later abort cannot disturb the previously queued wait or revive cleanup for the failed registration.
        aborter.abort(new Error('late-abort'))
        expect(host.waiting()).toBe(1)
        while (turns.length > 0) turns.shift()!()
        expect(priorRan).toBe(true)
        expect(host.waiting()).toBe(0)

        host.close()
        const aborter2 = new AbortController()
        let closedErr: unknown
        await host.clock.sleep(1, { signal: aborter2.signal }).catch((err) => { closedErr = err })
        expect(isClockClosedError(closedErr)).toBe(true)
        aborter2.abort(new Error('post-close-abort'))
      }
    })
  })
}
