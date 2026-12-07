import { ClockController } from '../../src/deadline-clock/index.ts'
import { TestClock } from '../../src/deadline-clock/testing.ts'
import { defineSharedClockConformance, type ClockVariantHarness } from '../support/conformance.ts'
import { defineNumericalBoundaryOracle } from '../support/numerical-oracle.ts'
import { defineOrderingsProfileFixture } from '../support/orderings-compat.ts'

const fullClockHarness: ClockVariantHarness = {
  name: '@apackdev/clock/deadline-clock',
  createController: (sources) => new ClockController(sources),
  createTestClock: (options) => new TestClock(options),
}

defineSharedClockConformance(fullClockHarness)
defineNumericalBoundaryOracle(fullClockHarness)
defineOrderingsProfileFixture(fullClockHarness)
