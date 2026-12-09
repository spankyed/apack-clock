import { describe, expect, it } from 'vitest'
import { ClockController } from '../../src/deadline-clock/index.ts'
import { TestClock } from '../../src/deadline-clock/testing.ts'
import { defineSharedClockConformance, type ClockVariantHarness } from '../support/conformance.ts'
import { defineCoupledObservationTests, defineNumericalCorpus, numberCorpusHarness } from '../support/numerical-corpus.ts'
import { defineNumericalBoundaryOracle } from '../support/numerical-oracle.ts'
import { defineOrderingsProfileFixture } from '../support/orderings-compat.ts'
import { defineDeadlineRegistrationLifecycleTests, defineMessageChannelSubprocessTests, defineRegistrationLifecycleTests } from '../support/registration-lifecycle.ts'

const deadlineClockHarness: ClockVariantHarness = {
  name: '@apackdev/clock/deadline-clock',
  createController: (sources) => new ClockController(sources),
  createTestClock: (options) => new TestClock(options),
}

defineSharedClockConformance(deadlineClockHarness)
defineNumericalBoundaryOracle(deadlineClockHarness)
defineNumericalCorpus(numberCorpusHarness(deadlineClockHarness, true))
defineCoupledObservationTests('@apackdev/clock/deadline-clock', 'number', (sources) => new ClockController(sources))
defineOrderingsProfileFixture(deadlineClockHarness)
defineRegistrationLifecycleTests('@apackdev/clock/deadline-clock', deadlineClockHarness.createController)
defineDeadlineRegistrationLifecycleTests('@apackdev/clock/deadline-clock', (sources) => new ClockController(sources))
defineMessageChannelSubprocessTests('@apackdev/clock/deadline-clock', '../../src/deadline-clock/index.ts')

describe('@apackdev/clock/deadline-clock — zero-span suspension wall promotion', () => {
  it('promotes and dispatches a wall deadline on same-raw resume() after a forward wall jump', () => {
    const mono = 0
    let wall = 1_000
    const turns: Array<() => void> = []
    const host = new ClockController({
      monotonic: () => mono,
      wall: () => wall,
      timer: () => () => {},
      turn: (run) => { turns.push(run) },
    })

    let firedAt = -1
    host.clock.until(1_050, () => { firedAt = host.clock.now() })
    host.suspend()
    // Wall jumps forward while raw monotonic stays identical (`at === since`).
    wall = 1_100
    host.resume()
    while (turns.length > 0) turns.shift()!()
    expect(firedAt).toBe(1_100)
    expect(host.waiting()).toBe(0)
    host.close()
  })
})
