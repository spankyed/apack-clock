// Every mutant of the clock is run against its specs without blanket `// Stryker disable` suppressions. Raw statuses
// (including equivalent `Survived` mutants and `Timeout` detections) are retained in `reports/mutation/mutation.json`,
// and `scripts/mutation-gate.mjs` enforces the project acceptance gate against `mutation-equivalents.json`: any
// unknown survivor, ignored mutant, missing coverage, error, or source/exclusion drift fails the run.
//
//   npm run mutants
export const VARIANT_MUTATED_FILES = {
  clock: ['src/clock.ts', 'src/testing.ts'],
  'deadline-clock': ['src/deadline-clock/clock.ts', 'src/deadline-clock/testing.ts'],
  'exact-clock': ['src/exact-clock/exact.ts', 'src/exact-clock/clock.ts', 'src/exact-clock/testing.ts'],
}

// Re-export barrels emit zero mutants unless they gain executable statements; scanned for directives and permitted in scope.
export const VARIANT_BARREL_FILES = {
  clock: ['src/index.ts'],
  'deadline-clock': ['src/deadline-clock/index.ts'],
  'exact-clock': ['src/exact-clock/index.ts'],
}

export const mutateForVariant = (variant = process.env.CLOCK_VARIANT ?? 'all') =>
  variant === 'clock'
    ? ['src/clock.ts', 'src/testing.ts', 'src/index.ts']
    : variant === 'deadline-clock'
      ? ['src/deadline-clock/**/*.ts']
      : variant === 'exact-clock'
        ? ['src/exact-clock/**/*.ts']
        : ['src/**/*.ts']

const mutate = mutateForVariant(process.env.CLOCK_VARIANT ?? 'all')

export default {
  testRunner: 'vitest',
  testRunnerNodeArgs: ['--expose-gc'],
  // The specs in Node: a browser is not opened for each mutant.
  vitest: { configFile: 'vitest.mutants.ts' },
  mutate,
  coverageAnalysis: 'perTest',
  ignoreStatic: false,
  reporters: ['progress', 'clear-text', 'json'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  // Preserve raw Stryker scores/statuses without failing before `scripts/mutation-gate.mjs` audits the JSON report.
  // The gate rejects every survivor outside the source-bound equivalence ledger (`mutation-equivalents.json`).
  thresholds: { high: 100, low: 95, break: null },
  timeoutMS: 10_000,
  tempDirName: '.stryker-tmp',
}
