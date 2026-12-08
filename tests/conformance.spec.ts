import { ClockController } from '../src/index.ts'
import { TestClock } from '../src/testing.ts'
import { defineSharedClockConformance, type ClockVariantHarness } from './support/conformance.ts'
import { defineNumericalCorpus, numberCorpusHarness } from './support/numerical-corpus.ts'
import { defineNumericalBoundaryOracle } from './support/numerical-oracle.ts'
import { defineOrderingsProfileFixture } from './support/orderings-compat.ts'
import { defineMessageChannelSubprocessTests, defineRegistrationLifecycleTests } from './support/registration-lifecycle.ts'

const defaultHarness: ClockVariantHarness = {
  name: '@apackdev/clock',
  createController: (sources) => new ClockController(sources),
  createTestClock: (options) => new TestClock(options),
}

defineSharedClockConformance(defaultHarness)
defineNumericalBoundaryOracle(defaultHarness)
defineNumericalCorpus(numberCorpusHarness(defaultHarness, false))
defineOrderingsProfileFixture(defaultHarness)
defineRegistrationLifecycleTests('@apackdev/clock', defaultHarness.createController)
defineMessageChannelSubprocessTests('@apackdev/clock', '../../src/index.ts')
