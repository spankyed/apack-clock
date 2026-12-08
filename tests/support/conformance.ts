// Shared conformance suite parameterized over any `@apackdev/clock` variant (`@apackdev/clock` or `@apackdev/clock/deadline-clock`).
import { describe, expect, it } from 'vitest'
import type { Clock, ClockSources } from '../../src/index.ts'
import type { TestClockOptions } from '../../src/testing.ts'

export interface VariantClockController {
  readonly clock: Clock
  readonly waiting: () => number
  readonly suspend: () => void
  readonly resume: () => void
  readonly close: () => void
}

export interface VariantTestClock {
  readonly clock: Clock
  readonly elapsed: () => number
  readonly waiting: () => number
  readonly suspend: () => void
  readonly resume: () => void
  readonly close: () => void
  readonly advance: (ms: number) => Promise<void>
  readonly next: () => Promise<boolean>
  readonly drain: () => Promise<void>
  readonly setWall: (wall: number | Date) => void
}

export interface ClockVariantHarness {
  readonly name: string
  readonly createController: (sources?: Partial<ClockSources>) => VariantClockController
  readonly createTestClock: (options?: TestClockOptions) => VariantTestClock
}

const isClockClosedError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'name' in error && error.name === 'ClockClosedError'

export const defineSharedClockConformance = (harness: ClockVariantHarness): void => {
  describe(`${harness.name} — shared conformance`, () => {
    it('exhausts eligible duration work on completed advance() including post-suspension fractional deadlines', async () => {
      // Exact regression witness: suspend(0.3), resume, advance(0.2), after(0.4), advance(0.4).
      const t = harness.createTestClock()
      t.suspend()
      await t.advance(0.3)
      t.resume()
      await t.advance(0.2)
      const due = t.clock.monotonic() + 0.4
      let fired = false
      let observedActive = -1
      let observedElapsed = -1
      t.clock.after(0.4, () => {
        fired = true
        observedActive = t.clock.monotonic()
        observedElapsed = t.elapsed()
      })
      await t.advance(0.4)
      expect(fired).toBe(true)
      expect(observedActive).toBeGreaterThanOrEqual(due)
      expect(observedElapsed).toBe(0.9)
      expect(t.clock.monotonic()).toBeGreaterThanOrEqual(due)
      expect(t.waiting()).toBe(0)
      t.close()

      // Ordinary fractional duration-testing guarantee: after(d); advance(d) and sleep(d); advance(d).
      const frac = harness.createTestClock()
      await frac.advance(1)
      let ranAfter = false
      frac.clock.after(0.1, () => { ranAfter = true })
      const slept = frac.clock.sleep(0.1)
      await frac.advance(0.1)
      await slept
      expect(ranAfter).toBe(true)
      expect(frac.waiting()).toBe(0)
      frac.close()
    })

    it('never dispatches a duration wait before its declared eligibility predicate holds', async () => {
      const t = harness.createTestClock({ wall: 1_000 })
      const deltas = [0.1, 0.2, 0.3, 0.4, 0.7, 1.5, 10.25]
      const checks: Array<{ readonly due: number; readonly observed: number }> = []

      t.suspend()
      await t.advance(0.3)
      t.resume()
      await t.advance(0.2)

      for (const d of deltas) {
        const due = t.clock.monotonic() + d
        t.clock.after(d, () => {
          checks.push({ due, observed: t.clock.monotonic() })
        })
      }

      await t.drain()
      expect(checks).toHaveLength(deltas.length)
      for (const check of checks) {
        expect(check.observed).toBeGreaterThanOrEqual(check.due)
      }
      expect(t.waiting()).toBe(0)
      t.close()
    })

    it('keeps virtual monotonic and wall trajectories independent of side-effect-free callbacks', async () => {
      const observe = async (extraWork: boolean) => {
        const t = harness.createTestClock({ wall: 1_700_000_000_000 })
        if (extraWork) t.clock.after(0.1, () => {})
        await t.advance(0.2)
        const result = { elapsed: t.elapsed(), now: t.clock.now(), active: t.clock.monotonic() }
        t.close()
        return result
      }

      const withoutExtra = await observe(false)
      const withExtra = await observe(true)
      expect(withExtra).toEqual(withoutExtra)
      expect(withoutExtra.elapsed).toBe(0.2)
      expect(withoutExtra.now).toBe(1_700_000_000_000.2)

      // No-op callbacks also do not perturb drain() or repeated next() timestamps.
      const runMode = async (mode: 'advance' | 'drain' | 'next', extraWork: boolean) => {
        const t = harness.createTestClock({ wall: 1_700_000_000_000 })
        const events: Array<{ readonly tag: string; readonly elapsed: number; readonly wall: number }> = []
        if (extraWork) {
          t.clock.after(0.05, () => {})
          t.clock.after(0.15, () => {})
        }
        t.clock.after(0.1, () => { events.push({ tag: 'a', elapsed: t.elapsed(), wall: t.clock.now() }) })
        t.clock.after(0.3, () => { events.push({ tag: 'b', elapsed: t.elapsed(), wall: t.clock.now() }) })
        if (mode === 'advance') await t.advance(0.3)
        else if (mode === 'drain') await t.drain()
        else while (await t.next()) { /* step to idle */ }
        t.close()
        return events
      }

      const baseline = await runMode('advance', false)
      expect(await runMode('advance', true)).toEqual(baseline)
      expect(await runMode('drain', false)).toEqual(baseline)
      expect(await runMode('drain', true)).toEqual(baseline)
      expect(await runMode('next', false)).toEqual(baseline)
      expect(await runMode('next', true)).toEqual(baseline)
    })

    it('prevents dispatch on cancellation and releases callbacks from retained cancel handles', async () => {
      const t = harness.createTestClock()
      let fired = false
      const cancel = t.clock.after(10, () => { fired = true })
      expect(t.waiting()).toBe(1)
      cancel()
      cancel()
      expect(t.waiting()).toBe(0)
      await t.advance(20)
      expect(fired).toBe(false)

      // Retained cancel handle must not pin the user callback closure after cancellation (checked when --expose-gc is enabled).
      const gc = (globalThis as { gc?: () => void }).gc
      if (typeof gc === 'function') {
        const make = () => {
          const held = { payload: new Uint8Array(1024) }
          const ref = new WeakRef(held)
          const handle = t.clock.after(100, () => { void held.payload.byteLength })
          return { ref, handle }
        }
        const { ref, handle } = make()
        handle()
        for (let i = 0; i < 20 && ref.deref() !== undefined; i++) {
          await new Promise((resolve) => setTimeout(resolve, 0))
          gc()
        }
        expect(ref.deref()).toBeUndefined()
        void handle
      }
      t.close()
    })

    it('excludes suspended spans cleanly from active monotonic time and waiting entries', async () => {
      const t = harness.createTestClock({ wall: 5_000 })
      const log: string[] = []
      t.clock.after(10, () => { log.push(`ten@${t.clock.monotonic()}/${t.elapsed()}`) })
      await t.advance(4)
      t.suspend()
      // Stepping `next()` while suspended must neither run work nor move `elapsed()`.
      expect(await t.next()).toBe(false)
      expect(t.elapsed()).toBe(4)
      await t.advance(100)
      expect(t.clock.monotonic()).toBe(4)
      expect(t.elapsed()).toBe(104)
      expect(log).toEqual([])
      t.resume()
      await t.advance(6)
      expect(log).toEqual(['ten@10/110'])
      expect(t.clock.monotonic()).toBe(10)
      expect(t.elapsed()).toBe(110)
      t.close()
    })

    it('preserves finite active monotonic time <= raw across supported finite source histories', async () => {
      // 1. Reviewer witness: zero-length suspend at r = 3 * 2^970 followed by Number.MAX_VALUE must stay finite (not Infinity).
      const r = 3 * 2 ** 970
      let raw = r
      const queuedTurns: Array<() => void> = []
      const c1 = harness.createController({
        monotonic: () => raw,
        wall: () => 0,
        timer: () => () => {},
        turn: (run) => { queuedTurns.push(run) },
      })
      c1.suspend()
      c1.resume()
      raw = Number.MAX_VALUE
      expect(c1.clock.monotonic()).toBe(Number.MAX_VALUE)
      let ranImmediate = false
      c1.clock.after(0, () => { ranImmediate = true })
      while (queuedTurns.length > 0) queuedTurns.shift()!()
      expect(ranImmediate).toBe(true)
      c1.close()

      // 2. Real non-zero suspend (0 -> 1) followed by precision-absorbed suspend at 3 * 2^970 -> Number.MAX_VALUE.
      let raw2 = 0
      const c2 = harness.createController({ monotonic: () => raw2, wall: () => 0, timer: () => () => {}, turn: () => {} })
      c2.suspend()
      raw2 = 1
      c2.resume()
      raw2 = r
      c2.suspend()
      c2.resume()
      raw2 = Number.MAX_VALUE
      expect(Number.isFinite(c2.clock.monotonic())).toBe(true)
      expect(c2.clock.monotonic()).toBe(Number.MAX_VALUE)
      c2.close()

      // 3. Positive-suspend finite rounding overshoot below MAX_VALUE: suspend at `-2 - 2^-50`, resume at `-2 - 2^-51`,
      // then raw = 2^53 - 1 would evaluate `activeBase + (raw - resumeAnchor)` to `2^53 > raw` without clamping.
      let raw3 = -2 - 2 ** -50
      const c3 = harness.createController({ monotonic: () => raw3, wall: () => 0, timer: () => () => {}, turn: () => {} })
      c3.suspend()
      raw3 = -2 - 2 ** -51
      c3.resume()
      raw3 = 2 ** 53 - 1
      expect(c3.clock.monotonic()).toBe(2 ** 53 - 1)
      // Re-suspending at 2^53 - 1 and resuming at 2^53 must carry the clamped activeBase cleanly.
      c3.suspend()
      raw3 = 2 ** 53
      c3.resume()
      expect(c3.clock.monotonic()).toBe(2 ** 53 - 1)
      c3.close()

      // 3b. Zero-length suspension preserves the exact future active-time mapping (identity law).
      {
        const runZeroSpan = (withPause: boolean): { active: number; fired: boolean } => {
          let rawZ = 0
          let wake: (() => void) | undefined
          const c = harness.createController({
            monotonic: () => rawZ,
            wall: () => 0,
            timer: (_ms, run) => { wake = run; return () => {} },
            turn: () => {},
          })
          let fired = false
          c.clock.after(0.21, () => { fired = true })
          if (withPause) {
            rawZ = 0.05
            c.suspend()
            c.resume()
          }
          rawZ = 0.21
          const active = c.clock.monotonic()
          wake?.()
          c.close()
          return { active, fired }
        }
        const baseline = runZeroSpan(false)
        const paused = runZeroSpan(true)
        expect(paused).toEqual(baseline)
        expect(paused).toEqual({ active: 0.21, fired: true })

        // Zero-length pause after a prior positive suspension, at negative/large origins, subnormals, and signed zero.
        for (const [start, suspEnd, pauseAt, probe] of [
          [0, 0.3, 0.35, 0.51],
          [-1_000, -999.7, -999.65, -999.49],
          [2 ** 53, 2 ** 53 + 2, 2 ** 53 + 4, 2 ** 53 + 6],
          [0, Number.MIN_VALUE, Number.MIN_VALUE * 2, Number.MIN_VALUE * 4],
          [-0, -0, 0, 0.21],
        ] as const) {
          const evalHistory = (zeroPause: boolean): number => {
            let m: number = start
            const c = harness.createController({ monotonic: () => m, wall: () => 0, timer: () => () => {}, turn: () => {} })
            c.suspend()
            m = suspEnd
            c.resume()
            if (zeroPause) {
              m = pauseAt
              c.suspend()
              c.resume()
            }
            m = probe
            const out = c.clock.monotonic()
            c.close()
            return out
          }
          expect(evalHistory(true)).toBe(evalHistory(false))
        }
      }

      // 4. Negative monotonic origin with and without suspend remains finite, non-decreasing, and <= raw.
      let rawNeg = -Number.MAX_VALUE
      const cNeg = harness.createController({ monotonic: () => rawNeg, wall: () => 0, timer: () => () => {}, turn: () => {} })
      expect(cNeg.clock.monotonic()).toBe(-Number.MAX_VALUE)
      cNeg.suspend()
      rawNeg = -Number.MAX_VALUE + 1e300
      cNeg.resume()
      expect(cNeg.clock.monotonic()).toBe(-Number.MAX_VALUE)
      rawNeg = -Number.MAX_VALUE + 6e300
      expect(cNeg.clock.monotonic()).toBeLessThanOrEqual(rawNeg)
      expect(Number.isFinite(cNeg.clock.monotonic())).toBe(true)
      cNeg.close()

      // 5. Same r = 3 * 2^970 -> Number.MAX_VALUE boundary through TestClock (step via finite increments to MAX_VALUE).
      const tc = harness.createTestClock()
      await tc.advance(r)
      tc.suspend()
      tc.resume()
      await tc.advance(Number.MAX_VALUE - 2 ** 972)
      await tc.advance(2 ** 971)
      expect(tc.elapsed()).toBe(Number.MAX_VALUE)
      expect(tc.clock.monotonic()).toBe(Number.MAX_VALUE)
      let tcImmediate = false
      tc.clock.after(0, () => { tcImmediate = true })
      await tc.advance(0)
      expect(tcImmediate).toBe(true)
      tc.close()
    })

    it('releases resources on close() and settles pending sleeps with structurally matchable ClockClosedError', async () => {
      const t = harness.createTestClock()
      let sleepError: unknown
      const pending = t.clock.sleep(100).catch((error) => { sleepError = error })
      let afterRan = false
      t.clock.after(50, () => { afterRan = true })
      expect(t.waiting()).toBe(2)

      t.close()
      await pending
      expect(t.waiting()).toBe(0)
      expect(afterRan).toBe(false)
      expect(isClockClosedError(sleepError)).toBe(true)

      let syncError: unknown
      try {
        t.clock.after(1, () => {})
      } catch (error) {
        syncError = error
      }
      expect(isClockClosedError(syncError)).toBe(true)
    })

    it('preserves well-defined stopping states across failures, maxSteps, re-entrancy, mid-callback suspend, and mid-dispatch close', async () => {
      // 1. Invalid / overflowing duration preserves all prior observable state.
      const invalid = harness.createTestClock({ wall: 250 })
      await invalid.advance(12)
      invalid.clock.after(20, () => {})
      const snap = { elapsed: invalid.elapsed(), active: invalid.clock.monotonic(), now: invalid.clock.now(), waiting: invalid.waiting() }
      expect(() => invalid.clock.after(Number.NaN, () => {})).toThrow(RangeError)
      await expect(invalid.clock.sleep(Number.POSITIVE_INFINITY)).rejects.toThrow(RangeError)
      await expect(invalid.advance(-1)).rejects.toThrow(RangeError)
      await expect(invalid.advance(Number.POSITIVE_INFINITY)).rejects.toThrow(RangeError)
      expect({ elapsed: invalid.elapsed(), active: invalid.clock.monotonic(), now: invalid.clock.now(), waiting: invalid.waiting() }).toEqual(snap)
      invalid.close()

      // 2. Callback throws during advance(): earlier callbacks ran, virtual time stops at the throwing callback, later work stays runnable.
      const throwing = harness.createTestClock({ wall: 100 })
      const throwLog: string[] = []
      throwing.clock.after(5, () => { throwLog.push(`before@${throwing.elapsed()}`) })
      throwing.clock.after(10, () => { throwLog.push(`throw@${throwing.elapsed()}`); throw new Error('stop-here') })
      throwing.clock.after(15, () => { throwLog.push(`after@${throwing.elapsed()}`) })
      await expect(throwing.advance(20)).rejects.toThrow('stop-here')
      expect(throwLog).toEqual(['before@5', 'throw@10'])
      expect(throwing.elapsed()).toBe(10)
      expect(throwing.clock.now()).toBe(110)
      expect(throwing.waiting()).toBe(1)
      await throwing.advance(10)
      expect(throwLog).toEqual(['before@5', 'throw@10', 'after@15'])
      expect(throwing.elapsed()).toBe(20)
      expect(throwing.waiting()).toBe(0)
      throwing.close()

      // 3. maxSteps exceeded: rejects without wedging; remaining work can be processed afterward.
      const capped = harness.createTestClock({ maxSteps: 2 })
      const capRan: number[] = []
      let stopLoop = false
      const repeat = (): void => {
        capRan.push(capped.elapsed())
        if (!stopLoop) capped.clock.after(1, repeat)
      }
      capped.clock.after(1, repeat)
      await expect(capped.advance(10)).rejects.toThrow(/maxSteps \(2\)/)
      expect(capRan).toEqual([1, 2])
      expect(capped.waiting()).toBe(1)
      stopLoop = true
      await capped.drain()
      expect(capRan).toEqual([1, 2, 3])
      expect(capped.waiting()).toBe(0)
      capped.close()

      // 4. Re-entrant driver operation is rejected while the enclosing advance() completes validly.
      const reentrant = harness.createTestClock()
      const reentrantErrors: unknown[] = []
      let completedAfter = false
      reentrant.clock.after(5, () => {
        void reentrant.advance(1).catch((err) => { reentrantErrors.push(err) })
        void reentrant.next().catch((err) => { reentrantErrors.push(err) })
        void reentrant.drain().catch((err) => { reentrantErrors.push(err) })
      })
      reentrant.clock.after(10, () => { completedAfter = true })
      await reentrant.advance(10)
      expect(reentrantErrors).toHaveLength(3)
      for (const err of reentrantErrors) {
        expect(err).toBeInstanceOf(Error)
        expect((err as Error).message).toMatch(/already stepping/)
      }
      expect(completedAfter).toBe(true)
      expect(reentrant.elapsed()).toBe(10)
      reentrant.close()

      // 5. Suspension inside a callback during advance(): remaining advance span passes as suspended time, later wait stays pending until resumed.
      const midSuspend = harness.createTestClock()
      const suspendLog: string[] = []
      midSuspend.clock.after(5, () => {
        suspendLog.push(`susp@${midSuspend.clock.monotonic()}/${midSuspend.elapsed()}`)
        midSuspend.suspend()
      })
      midSuspend.clock.after(10, () => {
        suspendLog.push(`resumed@${midSuspend.clock.monotonic()}/${midSuspend.elapsed()}`)
      })
      await midSuspend.advance(20)
      expect(suspendLog).toEqual(['susp@5/5'])
      expect(midSuspend.elapsed()).toBe(20)
      expect(midSuspend.clock.monotonic()).toBe(5)
      expect(midSuspend.waiting()).toBe(1)
      midSuspend.resume()
      await midSuspend.advance(5)
      expect(suspendLog).toEqual(['susp@5/5', 'resumed@10/25'])
      expect(midSuspend.waiting()).toBe(0)
      midSuspend.close()

      // 6. Closure inside a callback during dispatch: no later wait runs and pending sleeps reject with ClockClosedError.
      const midClose = harness.createTestClock()
      let laterRan = false
      let sleepErr: unknown
      const pendingSleep = midClose.clock.sleep(15).catch((err) => { sleepErr = err })
      midClose.clock.after(5, () => { midClose.close() })
      midClose.clock.after(10, () => { laterRan = true })
      await midClose.advance(20)
      await pendingSleep
      expect(laterRan).toBe(false)
      expect(midClose.waiting()).toBe(0)
      expect(isClockClosedError(sleepErr)).toBe(true)
    })
  })
}
