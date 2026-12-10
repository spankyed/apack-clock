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

    it('guards disarm() reentrancy against timer leaks, suspended calls, deep rearm chains, and throwing timer/turn sources', async () => {
      // 1. Reentrant after() inside disarm()'s cancel() keeps maxLive === 1 and leaks no timer on close().
      {
        let nextId = 0
        const live = new Set<number>()
        let maxLive = 0
        let armedId = 0
        let armedRun: (() => void) | undefined
        let mono = 0
        let host!: VariantClockController
        host = createController({
          monotonic: () => mono,
          wall: () => 1_000,
          turn: () => {},
          timer: (_ms, run) => {
            const id = ++nextId
            live.add(id)
            maxLive = Math.max(maxLive, live.size)
            armedId = id
            armedRun = run
            return () => {
              if (id === 1) host.clock.after(5, () => {})
              live.delete(id)
            }
          },
        })
        host.clock.after(20, () => {})
        host.clock.after(10, () => {})
        expect(maxLive).toBe(1)
        expect([...live]).toEqual([2])
        mono = 5
        live.delete(armedId)
        armedRun!()
        expect(host.waiting()).toBe(2)
        host.close()
        expect([...live]).toEqual([])
      }

      // 1b. Reentrant suspend(); resume() inside disarm()'s cancel() keeps maxLive === 1 and loses no timer ownership on close().
      {
        let nextId = 0
        const live = new Set<number>()
        let maxLive = 0
        let host!: VariantClockController
        host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {},
          timer: () => {
            const id = ++nextId
            live.add(id)
            maxLive = Math.max(maxLive, live.size)
            let cancelled = false
            return () => {
              if (!cancelled) {
                cancelled = true
                if (id === 1) {
                  host.suspend()
                  host.resume()
                }
                live.delete(id)
              }
            }
          },
        })
        host.clock.after(20, () => {})
        host.clock.after(10, () => {})
        expect(maxLive).toBe(1)
        expect([...live]).toEqual([2])
        host.close()
        expect([...live]).toEqual([])
      }

      // 1c. Top-level suspend() -> cancel() calling resume() (and resume + after/close/suspend) before cancelling the host timer keeps maxLive === 1.
      for (const mode of ['resume', 'resume-after', 'resume-close', 'resume-suspend'] as const) {
        let nextId = 0
        const live = new Set<number>()
        const trace: string[] = []
        let maxLive = 0
        let armedMs = 0
        let armedRun: (() => void) | undefined
        let mono = 0
        let ran = 0
        let host!: VariantClockController
        host = createController({
          monotonic: () => mono,
          wall: () => 1_000,
          turn: () => {},
          timer: (ms, run) => {
            const id = ++nextId
            live.add(id)
            maxLive = Math.max(maxLive, live.size)
            trace.push(`create:${id}:live=${live.size}`)
            armedMs = ms
            armedRun = run
            let cancelled = false
            return () => {
              if (cancelled) return
              cancelled = true
              trace.push(`cancel-start:${id}:live=${live.size}`)
              if (id === 1) {
                host.resume()
                if (mode === 'resume-after') host.clock.after(5, () => { ran++ })
                else if (mode === 'resume-close') host.close()
                else if (mode === 'resume-suspend') host.suspend()
              }
              live.delete(id)
              trace.push(`cancel-end:${id}:live=${live.size}`)
            }
          },
        })
        host.clock.after(20, () => { ran++ })
        host.suspend()
        expect(maxLive).toBe(1)
        if (mode === 'resume' || mode === 'resume-after') {
          expect(trace).toEqual(['create:1:live=1', 'cancel-start:1:live=1', 'cancel-end:1:live=0', 'create:2:live=1'])
          expect([...live]).toEqual([2])
          expect(armedMs).toBe(mode === 'resume-after' ? 5 : 20)
          mono = armedMs
          live.delete(2)
          armedRun!()
          expect(ran).toBe(1)
        } else {
          expect(trace).toEqual(['create:1:live=1', 'cancel-start:1:live=1', 'cancel-end:1:live=0'])
          expect([...live]).toEqual([])
        }
        host.close()
        expect([...live]).toEqual([])
      }

      // 1d. Nested suspend(); resume() inside from.timer() preserves the enclosing arming guard so maxLive === 1.
      {
        let nextId = 0
        const live = new Set<number>()
        let maxLive = 0
        let host!: VariantClockController
        host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {},
          timer: () => {
            const id = ++nextId
            live.add(id)
            maxLive = Math.max(maxLive, live.size)
            if (id === 1) {
              host.suspend()
              host.resume()
            }
            let cancelled = false
            return () => {
              if (!cancelled) {
                cancelled = true
                live.delete(id)
              }
            }
          },
        })
        host.clock.after(20, () => {})
        expect(maxLive).toBe(1)
        expect([...live]).toEqual([2])
        host.close()
        expect([...live]).toEqual([])
      }

      // 1e. Throwing cancel() during top-level suspend() after reentrant resume() resets arming and rearm cleanly.
      {
        let nextId = 0
        let monoReads = 0
        let host!: VariantClockController
        host = createController({
          monotonic: () => { monoReads++; return 0 },
          wall: () => 1_000,
          turn: () => {},
          timer: () => {
            const id = ++nextId
            return () => {
              if (id === 1) {
                host.resume()
                throw new Error('suspend-cancel-boom')
              }
            }
          },
        })
        const readsBeforeFirst = monoReads
        host.clock.after(20, () => {})
        const baselineAfterReads = monoReads - readsBeforeFirst
        expect(() => host.suspend()).toThrow('suspend-cancel-boom')
        const readsBefore = monoReads
        host.clock.after(10, () => {})
        // Controller recovered cleanly (armed timer 2) and did not re-read monotonic() due to a poisoned rearm flag.
        expect(nextId).toBe(2)
        expect(monoReads - readsBefore).toBe(baselineAfterReads)
        host.close()
      }
      for (const action of ['suspend', 'close'] as const) {
        for (const secondDelay of [0, 10]) {
          let blocked = false
          let turnsWhileBlocked = 0
          let timersWhileBlocked = 0
          let nextId = 0
          let host!: VariantClockController
          host = createController({
            monotonic: () => 0,
            wall: () => 1_000,
            turn: () => { if (blocked) turnsWhileBlocked++ },
            timer: () => {
              const id = ++nextId
              if (blocked) timersWhileBlocked++
              return () => {
                if (id === 1) {
                  blocked = true
                  if (action === 'suspend') host.suspend()
                  else host.close()
                }
              }
            },
          })
          host.clock.after(20, () => {})
          host.clock.after(secondDelay, () => {})
          expect(turnsWhileBlocked).toBe(0)
          expect(timersWhileBlocked).toBe(0)
          host.close()
        }
      }

      // 3. Deep reentrant rearm chain runs iteratively in O(1) stack space without overflowing.
      {
        let depth = 0
        const LIMIT = 5_000
        let host!: VariantClockController
        host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {},
          timer: () => {
            if (depth++ < LIMIT) host.clock.after(LIMIT - depth + 1, () => {})
            return () => {}
          },
        })
        host.clock.after(LIMIT + 5, () => {})
        expect(depth).toBe(LIMIT + 1)
        host.close()
      }

      // 4. Throwing from.timer() resets poisoned rearm flag and rolls back the unadmitted wait (even if clock closed first).
      {
        let calls = 0
        let cancels = 0
        let host!: VariantClockController
        host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {},
          timer: () => {
            calls++
            if (calls === 1) {
              host.clock.after(5, () => {})
              throw new Error('timer-boom')
            }
            return () => { cancels++ }
          },
        })
        expect(() => host.clock.after(10, () => {})).toThrow('timer-boom')
        // The nested after(5) remains queued; the throwing outer after(10) was rolled back.
        expect(host.waiting()).toBe(1)
        const callsBefore = calls
        const cancelsBefore = cancels
        host.clock.after(1, () => {})
        expect(calls - callsBefore).toBe(1)
        expect(cancels - cancelsBefore).toBe(0)
        host.close()

        // If from.timer() closes the clock before throwing, rollback handles empty queues cleanly.
        let closingHost!: VariantClockController
        closingHost = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {},
          timer: () => {
            closingHost.close()
            throw new Error('close-then-throw')
          },
        })
        expect(() => closingHost.clock.after(10, () => {})).toThrow('close-then-throw')
        expect(closingHost.waiting()).toBe(0)
      }

      // 5. Throwing from.turn() resets turning flag and rolls back the unadmitted wait so future turns and timers work.
      {
        let failOnce = true
        let timersAfter = 0
        let turnsAfter = 0
        const host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {
            if (failOnce) { failOnce = false; throw new Error('turn-boom') }
            turnsAfter++
          },
          timer: () => { timersAfter++; return () => {} },
        })
        expect(() => host.clock.after(0, () => {})).toThrow('turn-boom')
        expect(host.waiting()).toBe(0)
        host.clock.after(10, () => {})
        expect(timersAfter).toBe(1)
        host.clock.after(0, () => {})
        expect(turnsAfter).toBe(1)
        host.close()
      }

      // 6. close() clears waiting state before disarm() and still rejects pending sleeps when disarm() throws.
      {
        let waitingInsideCancel = -1
        let afterThrewInsideCancel = false
        let host!: VariantClockController
        host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {},
          timer: () => () => {
            waitingInsideCancel = host.waiting()
            try { host.clock.after(1, () => {}) } catch { afterThrewInsideCancel = true }
            throw new Error('cancel-boom')
          },
        })
        let sleepErr: unknown
        const pending = host.clock.sleep(100).catch((err) => { sleepErr = err })
        expect(() => host.close()).toThrow('cancel-boom')
        await pending
        expect(waitingInsideCancel).toBe(0)
        expect(afterThrewInsideCancel).toBe(true)
        expect(host.waiting()).toBe(0)
        expect(isClockClosedError(sleepErr)).toBe(true)
      }

      // 7. sleep() rejects immediately and cleans up when an earlier abort listener calls stopImmediatePropagation() during timer registration.
      {
        const aborter = new AbortController()
        const reason = new Error('stopped-abort')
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

        aborter.signal.addEventListener('abort', (event) => { event.stopImmediatePropagation() })
        let liveTimers = 0
        const host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {},
          timer: () => {
            liveTimers++
            aborter.abort(reason)
            let cancelled = false
            return () => { if (!cancelled) { cancelled = true; liveTimers-- } }
          },
        })
        let caught: unknown
        await host.clock.sleep(100, { signal: aborter.signal }).catch((err) => { caught = err })
        expect(caught).toBe(reason)
        expect(host.waiting()).toBe(0)
        expect(liveTimers).toBe(0)
        // Sleep's own listener was removed (only the test's stopImmediatePropagation listener remains).
        expect(removed).toBe(added - 1)
        host.close()

        // If close() happened before a suppressed abort during registration, ClockClosedError still wins (`if (settled)` precedes `signal?.aborted`).
        const aborter2 = new AbortController()
        aborter2.signal.addEventListener('abort', (event) => { event.stopImmediatePropagation() })
        let closingHost!: VariantClockController
        closingHost = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {},
          timer: () => {
            closingHost.close()
            aborter2.abort(new Error('suppressed-after-close'))
            return () => {}
          },
        })
        let closedErr: unknown
        await closingHost.clock.sleep(100, { signal: aborter2.signal }).catch((err) => { closedErr = err })
        expect(isClockClosedError(closedErr)).toBe(true)
      }
    })
  })
}

export interface DeadlineVariantClockController extends VariantClockController {
  readonly clock: VariantClockController['clock'] & {
    until(time: number, run: () => void): () => void
  }
}

export const defineDeadlineRegistrationLifecycleTests = (
  name: string,
  createController: (sources?: Partial<ClockSources>) => DeadlineVariantClockController,
): void => {
  describe(`${name} — deadline registration & teardown hardening`, () => {
    it('invalidates cached monotonic and wall snapshots whenever disarm() or a retry runs, without extra reads when no timer was armed', () => {
      // 1. With no prior armed timer, after(), until(), and resume() read each source once (no redundant re-reads).
      {
        let monoReads = 0
        let wallReads = 0
        const host = createController({
          monotonic: () => { monoReads++; return 0 },
          wall: () => { wallReads++; return 1_000 },
          turn: () => {},
          timer: () => () => {},
        })
        host.clock.after(20, () => {})
        expect(monoReads).toBe(1)
        host.close()

        monoReads = 0
        wallReads = 0
        const host2 = createController({
          monotonic: () => { monoReads++; return 0 },
          wall: () => { wallReads++; return 1_000 },
          turn: () => {},
          timer: () => () => {},
        })
        host2.clock.until(1_050, () => {})
        expect(monoReads).toBe(1)
        expect(wallReads).toBe(1)
        // resume() with waiting deadlines reads monotonic once and wall once (no redundant re-read in arm()), even when wall reads NaN.
        host2.suspend()
        monoReads = 0
        wallReads = 0
        host2.resume()
        expect(monoReads).toBe(1)
        expect(wallReads).toBe(1)
        host2.close()

        // resume() with waiting deadlines and a NaN wall reading still performs exactly one wall read (reused in arm()).
        let nanMonoReads = 0
        let nanWallReads = 0
        let nanWall = 1_000
        const host3 = createController({
          monotonic: () => { nanMonoReads++; return 0 },
          wall: () => { nanWallReads++; return nanWall },
          turn: () => {},
          timer: () => () => {},
        })
        host3.clock.until(1_050, () => {})
        host3.suspend()
        nanWall = Number.NaN
        nanMonoReads = 0
        nanWallReads = 0
        host3.resume()
        expect(nanMonoReads).toBe(1)
        expect(nanWallReads).toBe(1)
        host3.close()

        // resume() with NO waiting deadlines reads wall 0 times and does not throw even when wall has never been finite.
        let noDeadlineWallReads = 0
        const host4 = createController({
          monotonic: () => 0,
          wall: () => { noDeadlineWallReads++; return Number.NaN },
          turn: () => {},
          timer: () => () => {},
        })
        host4.clock.after(20, () => {})
        host4.suspend()
        host4.resume()
        expect(noDeadlineWallReads).toBe(0)
        host4.close()
      }

      // 2. External disarm() advancing monotonic or wall WITHOUT calling any controller method (`rearm === false`) still invalidates snapshots.
      {
        let mono = 0
        let wall = 1_000
        let nextId = 0
        let turns = 0
        const delays: number[] = []
        const host = createController({
          monotonic: () => mono,
          wall: () => wall,
          turn: () => { turns++ },
          timer: (ms) => {
            const id = ++nextId
            delays.push(ms)
            return () => {
              if (id === 1) mono = 100
            }
          },
        })
        host.clock.after(20, () => {})
        host.clock.after(10, () => {})
        // Cancellation advanced mono to 100 without touching the controller; due=10 is now due immediately on a turn, not another 10ms timer.
        expect(delays).toEqual([20])
        expect(turns).toBe(1)
        host.close()

        mono = 0
        wall = 1_000
        nextId = 0
        delays.length = 0
        const wallHost = createController({
          monotonic: () => mono,
          wall: () => wall,
          turn: () => {},
          timer: (ms) => {
            const id = ++nextId
            delays.push(ms)
            return () => {
              if (id === 1) wall = 1_007
            }
          },
        })
        wallHost.clock.until(1_020, () => {})
        wallHost.clock.until(1_010, () => {})
        expect(delays).toEqual([20, 3])
        wallHost.close()
      }

      // 3. Retry after from.timer() triggers rearm (where disarm() returns false on the retry) still invalidates snapshots.
      {
        let mono = 0
        let wall = 1_000
        let nextId = 0
        const delays: number[] = []
        let host!: DeadlineVariantClockController
        host = createController({
          monotonic: () => mono,
          wall: () => wall,
          turn: () => {},
          timer: (ms) => {
            const id = ++nextId
            delays.push(ms)
            if (id === 1) {
              mono = 4
              host.clock.after(5, () => {})
            }
            return () => {}
          },
        })
        host.clock.after(20, () => {})
        // First arm saw due=20 (delay 20); inside timer(), mono moved to 4 and after(5) (due=9) set rearm=true.
        // Retry must use fresh mono=4 (delay 5), not stale rawMono=0 (delay 9).
        expect(delays).toEqual([20, 5])
        host.close()

        mono = 0
        wall = 1_000
        nextId = 0
        delays.length = 0
        let wallHost!: DeadlineVariantClockController
        wallHost = createController({
          monotonic: () => mono,
          wall: () => wall,
          turn: () => {},
          timer: (ms) => {
            const id = ++nextId
            delays.push(ms)
            if (id === 1) {
              wall = 1_007
              wallHost.clock.until(1_009, () => {})
            }
            return () => {}
          },
        })
        wallHost.clock.until(1_020, () => {})
        // Retry must use fresh wall=1007 (delay 2), not stale rawWall=1000 (delay 9).
        expect(delays).toEqual([20, 2])
        wallHost.close()
      }
    })

    it('rolls back unadmitted until() entries on timer/turn throw and always disarms timers when suspend() fails in look()', () => {
      // 1. Future until() whose timer() throws rolls back cleanly.
      {
        let failOnce = true
        const host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {},
          timer: () => {
            if (failOnce) { failOnce = false; throw new Error('until-timer-boom') }
            return () => {}
          },
        })
        expect(() => host.clock.until(1_010, () => {})).toThrow('until-timer-boom')
        expect(host.waiting()).toBe(0)
        host.clock.until(1_010, () => {})
        expect(host.waiting()).toBe(1)
        host.close()
      }

      // 2. Already-due until() whose turn() throws rolls back cleanly and resets turning.
      {
        let failOnce = true
        let turns = 0
        const host = createController({
          monotonic: () => 0,
          wall: () => 1_000,
          turn: () => {
            if (failOnce) { failOnce = false; throw new Error('until-turn-boom') }
            turns++
          },
          timer: () => () => {},
        })
        expect(() => host.clock.until(500, () => {})).toThrow('until-turn-boom')
        expect(host.waiting()).toBe(0)
        host.clock.until(500, () => {})
        expect(turns).toBe(1)
        host.close()
      }

      // 3. suspend() still disarms any live timer even if wall() throws during look().
      {
        let failWall = false
        let liveTimers = 0
        const host = createController({
          monotonic: () => 0,
          wall: () => {
            if (failWall) throw new Error('wall-boom')
            return 1_000
          },
          turn: () => {},
          timer: () => {
            liveTimers++
            let cancelled = false
            return () => { if (!cancelled) { cancelled = true; liveTimers-- } }
          },
        })
        host.clock.until(1_050, () => {})
        expect(liveTimers).toBe(1)
        failWall = true
        expect(() => host.suspend()).toThrow('wall-boom')
        expect(liveTimers).toBe(0)
        failWall = false
        host.close()
      }
    })

    it('does not disarm an active timer reentrantly from after() while suspend() is inside look()', () => {
      const events: string[] = []
      let reenter = false
      let host!: DeadlineVariantClockController
      host = createController({
        monotonic: () => 0,
        wall: () => {
          if (reenter) {
            reenter = false
            events.push('wall:before-after')
            host.clock.after(10, () => {})
            events.push('wall:after-done')
          }
          return 1_000
        },
        turn: () => {},
        timer: () => () => { events.push('timer:cancel') },
      })
      host.clock.until(1_100, () => {})
      reenter = true
      host.suspend()
      expect(events).toEqual(['wall:before-after', 'wall:after-done', 'timer:cancel'])
      expect(host.waiting()).toBe(2)
      host.close()

      // Even if suspend()'s finally disarm() throws, the reentrantly admitted after() wait stays registered.
      let reenterThrow = false
      let throwHost!: DeadlineVariantClockController
      throwHost = createController({
        monotonic: () => 0,
        wall: () => {
          if (reenterThrow) {
            reenterThrow = false
            throwHost.clock.after(10, () => {})
          }
          return 1_000
        },
        turn: () => {},
        timer: () => () => { throw new Error('cancel-boom') },
      })
      throwHost.clock.until(1_100, () => {})
      reenterThrow = true
      expect(() => throwHost.suspend()).toThrow('cancel-boom')
      expect(throwHost.waiting()).toBe(2)
      throwHost.close()
    })

    it('observes wall unconditionally on reentrant resume() inside a running callback without inline dispatch', () => {
      let wall = 0
      const turns: Array<() => void> = []
      const seen: string[] = []
      const host = createController({
        monotonic: () => 0,
        wall: () => wall,
        turn: (run) => { turns.push(run) },
        timer: () => () => {},
      })
      host.clock.until(100, () => { seen.push('deadline') })
      host.clock.after(0, () => {
        seen.push('cb-start')
        host.suspend()
        wall = 200
        host.resume()
        wall = 0
        // Deadline is admitted on resume() but never dispatched inline while the callback is running.
        expect(seen).toEqual(['cb-start'])
        seen.push('cb-end')
      })
      expect(turns.length).toBe(1)
      turns.shift()!()
      expect(seen).toEqual(['cb-start', 'cb-end'])
      expect(host.clock.now()).toBe(200)
      // Callback finally block arms a turn for the deadline admitted during reentrant resume().
      expect(turns.length).toBe(1)
      turns.shift()!()
      expect(seen).toEqual(['cb-start', 'cb-end', 'deadline'])
      expect(host.waiting()).toBe(0)
      host.close()
    })

    it('admits reached wall deadlines before resume() returns across all servicing states', () => {
      type ServiceState = 'idle' | 'live-turn' | 'cancelled-turn' | 'running-callback'
      const runServiceCase = (service: ServiceState, wallOnResume: number, wallAfterResume: number) => {
        let wall = 0
        let liveTimers = 0
        let maxLiveTimers = 0
        let maxQueuedTurns = 0
        let recordingResumeReads = false
        const resumeWallReads: number[] = []
        const turns: Array<() => void> = []
        const seen: string[] = []
        const host = createController({
          monotonic: () => 0,
          wall: () => {
            if (recordingResumeReads) resumeWallReads.push(wall)
            return wall
          },
          turn: (run) => {
            turns.push(run)
            maxQueuedTurns = Math.max(maxQueuedTurns, turns.length)
          },
          timer: () => {
            liveTimers++
            maxLiveTimers = Math.max(maxLiveTimers, liveTimers)
            let cancelled = false
            return () => {
              if (cancelled) return
              cancelled = true
              liveTimers--
            }
          },
        })

        const pulse = () => {
          expect(turns.length).toBe(service === 'live-turn' || service === 'cancelled-turn' ? 1 : 0)
          expect(liveTimers).toBe(service === 'idle' ? 1 : 0)
          host.suspend()
          expect(liveTimers).toBe(0)
          wall = wallOnResume
          const seenBeforeResume = seen.length
          recordingResumeReads = true
          try {
            host.resume()
          } finally {
            recordingResumeReads = false
          }
          expect(resumeWallReads).toEqual([wallOnResume])
          expect(seen.length).toBe(seenBeforeResume)
          const expectedTurnsAtReturn = service === 'running-callback' ? 0 : (service === 'idle' ? (wallOnResume >= 100 ? 1 : 0) : 1)
          const expectedTimersAtReturn = service === 'idle' && wallOnResume < 100 ? 1 : 0
          expect(turns.length).toBe(expectedTurnsAtReturn)
          expect(liveTimers).toBe(expectedTimersAtReturn)
          wall = wallAfterResume
          // Register a zero-delay competitor after wall has already transitioned post-resume:
          // in the 200 -> 0 case, after(0) cannot rescue a missed read, so pre-return admission is
          // required for `deadline` to take an earlier FIFO ticket ahead of `post-wait`.
          host.clock.after(0, () => { seen.push('post-wait') })
          expect(seen.length).toBe(seenBeforeResume)
        }

        host.clock.until(100, () => { seen.push('deadline') })
        if (service !== 'idle') {
          const cancel = host.clock.after(0, () => {
            seen.push('wait')
            if (service === 'running-callback') pulse()
          })
          if (service === 'cancelled-turn') cancel()
        }
        if (service === 'running-callback') {
          expect(turns.length).toBe(1)
          turns.shift()!()
        } else {
          pulse()
        }

        for (let step = 0; step < 4 && turns.length > 0; step++) turns.shift()!()
        expect(turns.length).toBe(0)
        const finalNow = host.clock.now()
        const waitingAfterDrain = host.waiting()
        const timersAfterDrain = liveTimers
        host.close()
        return { seen, finalNow, waitingAfterDrain, timersAfterDrain, maxLiveTimers, maxQueuedTurns, liveTimers, turns }
      }

      const states: readonly ServiceState[] = ['idle', 'live-turn', 'cancelled-turn', 'running-callback']
      for (const service of states) {
        const prefix = service === 'live-turn' || service === 'running-callback' ? ['wait'] : []

        // Positive cases: both exact-equality boundary (100 -> 0) and overshoot (200 -> 0) crossings at resume()
        // admit `deadline` before resume() returns, ahead of the immediately registered `post-wait`.
        for (const crossingWall of [100, 200]) {
          const positive = runServiceCase(service, crossingWall, 0)
          expect(positive.seen).toEqual([...prefix, 'deadline', 'post-wait'])
          expect(positive.finalNow).toBe(crossingWall)
          expect(positive.waitingAfterDrain).toBe(0)
          expect(positive.timersAfterDrain).toBe(0)
          expect(positive.maxLiveTimers).toBeLessThanOrEqual(1)
          expect(positive.maxQueuedTurns).toBeLessThanOrEqual(1)
          expect(positive.liveTimers).toBe(0)
          expect(positive.turns).toEqual([])
        }

        // Negative control: below target at resume() (50), then crossing immediately after resume() returns (200)
        // before `post-wait` registration; `post-wait` still takes the earlier ticket ahead of `deadline`.
        const control = runServiceCase(service, 50, 200)
        expect(control.seen).toEqual([...prefix, 'post-wait', 'deadline'])
        expect(control.finalNow).toBe(200)
        expect(control.waitingAfterDrain).toBe(0)
        expect(control.timersAfterDrain).toBe(0)
        expect(control.maxLiveTimers).toBeLessThanOrEqual(1)
        expect(control.maxQueuedTurns).toBeLessThanOrEqual(1)
        expect(control.liveTimers).toBe(0)
        expect(control.turns).toEqual([])
      }
    })

    it('preserves resumption wall observation, deferred reconciliation, ticket ordering, and replacement delivery during suspend() cancel() reentry', () => {
      const runCase = (wallOnResume: number, wallAfterResume: number, registerZeroWait = false) => {
        let wall = 0
        let nextId = 0
        const live = new Set<number>()
        let maxLive = 0
        let armedId: number | undefined
        let armedRun: (() => void) | undefined
        const turns: Array<() => void> = []
        const seen: string[] = []
        const events: string[] = []
        let host!: DeadlineVariantClockController
        host = createController({
          monotonic: () => 0,
          wall: () => {
            events.push(`wall:${wall}`)
            return wall
          },
          turn: (run) => {
            events.push('turn')
            turns.push(run)
          },
          timer: (_ms, run) => {
            const id = ++nextId
            live.add(id)
            maxLive = Math.max(maxLive, live.size)
            armedId = id
            armedRun = run
            events.push(`create:${id}`)
            let cancelled = false
            return () => {
              if (cancelled) return
              cancelled = true
              events.push(`cancel-start:${id}`)
              if (id === 1) {
                wall = wallOnResume
                host.resume()
                if (registerZeroWait) host.clock.after(0, () => { seen.push('wait') })
                wall = wallAfterResume
              }
              live.delete(id)
              if (armedId === id) {
                armedId = undefined
                armedRun = undefined
              }
              events.push(`cancel-end:${id}`)
            }
          },
        })
        host.clock.until(100, () => { seen.push('deadline') })
        events.length = 0
        host.suspend()
        return {
          host,
          live,
          maxLive,
          nextId,
          turns,
          seen,
          events,
          fireTimerAt: (nextWall: number) => {
            wall = nextWall
            const id = armedId!
            const run = armedRun!
            armedId = undefined
            armedRun = undefined
            live.delete(id)
            run()
          },
        }
      }

      // Case A: Option A preserved — wall = 200; resume(); after(0); wall = 0 inside cancel() observes 200 synchronously on resume(),
      // admits until(100) ahead of after(0) before wall resets to 0, and defers turn queuing until after cancel-end:1.
      {
        const r = runCase(200, 0, true)
        expect(r.maxLive).toBe(1)
        expect(r.nextId).toBe(1)
        expect([...r.live]).toEqual([])
        expect(r.seen).toEqual([])
        expect(r.turns.length).toBe(1)
        expect(r.events).toEqual(['wall:0', 'cancel-start:1', 'wall:200', 'cancel-end:1', 'turn'])
        expect(r.host.clock.now()).toBe(200)
        while (r.turns.length > 0) r.turns.shift()!()
        expect(r.seen).toEqual(['deadline', 'wait'])
        expect(r.host.waiting()).toBe(0)
        r.host.close()
      }

      // Case B: Fresh post-cancel reconciliation — wall = 50; resume(); after(0); wall = 200 inside cancel() observes 50 on resume()
      // (leaving until(100) unresolved so after(0) takes the earlier ticket), defers reconciliation until after cancel-end:1,
      // then reads fresh wall = 200 and admits until(100) behind after(0) with maxLive === 1.
      {
        const r = runCase(50, 200, true)
        expect(r.maxLive).toBe(1)
        expect(r.nextId).toBe(1)
        expect([...r.live]).toEqual([])
        expect(r.seen).toEqual([])
        expect(r.turns.length).toBe(1)
        expect(r.events).toEqual(['wall:0', 'cancel-start:1', 'wall:50', 'cancel-end:1', 'wall:200', 'turn'])
        expect(r.host.clock.now()).toBe(200)
        while (r.turns.length > 0) r.turns.shift()!()
        expect(r.seen).toEqual(['wait', 'deadline'])
        expect(r.host.waiting()).toBe(0)
        r.host.close()
      }

      // Case C: Unresolved wall deadline replacement timer — wall = 50; resume(); wall = 50 inside cancel() observes 50 on resume(),
      // completes cancel-end:1 before creating live replacement timer 2, preserves maxLive === 1, and delivers when timer 2 fires.
      {
        const r = runCase(50, 50)
        expect(r.maxLive).toBe(1)
        expect(r.nextId).toBe(2)
        expect([...r.live]).toEqual([2])
        expect(r.seen).toEqual([])
        expect(r.turns.length).toBe(0)
        expect(r.events).toEqual(['wall:0', 'cancel-start:1', 'wall:50', 'cancel-end:1', 'wall:50', 'create:2'])
        expect(r.host.clock.now()).toBe(50)
        expect(r.host.waiting()).toBe(1)
        r.fireTimerAt(100)
        expect(r.seen).toEqual(['deadline'])
        expect([...r.live]).toEqual([])
        expect(r.host.waiting()).toBe(0)
        r.host.close()
      }
    })
  })
}

const isNodeRuntime = typeof process !== 'undefined' && typeof process.versions?.node === 'string'

export const defineMessageChannelSubprocessTests = (name: string, relativeEntry: string): void => {
  describe(`${name} — Node MessageChannel fallback liveness`, () => {
    it.skipIf(!isNodeRuntime)(
      'keeps Node alive for pending after(0) and timer-to-turn handoffs when setImmediate is absent, then exits cleanly when idle',
      async () => {
        const cpSpecifier = ['node', 'child_process'].join(':')
        const { execFileSync } = await import(/* @vite-ignore */ cpSpecifier) as {
          execFileSync: (file: string, args: readonly string[], options: { encoding: 'utf8'; timeout: number }) => string
        }
        const entryUrl = new URL(relativeEntry, import.meta.url).href

        // 1. Immediate after(0) runs on MessageChannel fallback and process exits cleanly without close().
        const immediateOut = execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            [
              'delete globalThis.setImmediate;',
              `const { ClockController } = await import(${JSON.stringify(entryUrl)});`,
              'const host = new ClockController();',
              'let ran = false;',
              'host.clock.after(0, () => { ran = true; });',
              'process.on("beforeExit", () => console.log("IMMEDIATE:" + String(ran)));',
            ].join('\n'),
          ],
          { encoding: 'utf8', timeout: 5_000 },
        )
        expect(immediateOut.trim()).toBe('IMMEDIATE:true')

        // 2. Real setTimeout -> MessageChannel turn handoff for two due waits both run, then process exits cleanly without close().
        const handoffOut = execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            [
              'delete globalThis.setImmediate;',
              `const { ClockController } = await import(${JSON.stringify(entryUrl)});`,
              'const host = new ClockController();',
              'const ran = [];',
              'host.clock.after(5, () => { ran.push("A"); });',
              'host.clock.after(5, () => { ran.push("B"); });',
              'process.on("beforeExit", () => console.log("HANDOFF:" + ran.join(",")));',
            ].join('\n'),
          ],
          { encoding: 'utf8', timeout: 5_000 },
        )
        expect(handoffOut.trim()).toBe('HANDOFF:A,B')
      },
    )
  })
}
