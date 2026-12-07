// Every mutant of the clock is run against its specs, and one that survives fails the run: a line no spec would
// notice changing is a line nothing holds. A mutant that changes nothing anyone could see is switched off where it
// is, with why.
//
//   npm run mutants
const variant = process.env.CLOCK_VARIANT ?? 'all'
const mutate =
  variant === 'clock'
    ? ['src/clock.ts', 'src/testing.ts', 'src/index.ts']
    : variant === 'deadline-clock'
      ? ['src/deadline-clock.ts', 'src/deadline-clock-index.ts', 'src/deadline-clock-testing.ts']
      : variant === 'exact-clock'
        ? ['src/exact.ts', 'src/exact-clock.ts', 'src/exact-clock-index.ts', 'src/exact-clock-testing.ts']
        : ['src/**/*.ts']

export default {
  testRunner: 'vitest',
  testRunnerNodeArgs: ['--expose-gc'],
  // The specs in Node: a browser is not opened for each mutant.
  vitest: { configFile: 'vitest.mutants.ts' },
  mutate,
  coverageAnalysis: 'perTest',
  ignoreStatic: false,
  reporters: ['progress', 'clear-text'],
  thresholds: { high: 100, low: 100, break: 100 },
  timeoutMS: 10_000,
  tempDirName: '.stryker-tmp',
}
