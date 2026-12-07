import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

const variant = process.env.CLOCK_VARIANT ?? 'all'
const specs =
  variant === 'clock'
    ? ['tests/*.spec.ts']
    : variant === 'deadline-clock'
      ? ['tests/deadline-clock/**/*.spec.ts']
      : variant === 'exact-clock'
        ? ['tests/exact-clock/**/*.spec.ts']
        : ['tests/**/*.spec.ts']

export const shared = {
  // The runs drawn from a seed take a moment, and longer on a slow machine: a minute is for one that never comes to
  // rest, not for one that is slow.
  testTimeout: 60_000,
} as const

/**
 * The specs in Node: what runs on three systems, and all a mutant is run against (`vitest.mutants.ts`).
 * `--expose-gc` stays in `package.json` (`--pool threads`) and `stryker.config.mjs` (`testRunnerNodeArgs`) rather than
 * `execArgv` here because `execArgv` fails under Stryker's forced `threads` pool.
 */
export const node = { extends: true as const, test: { name: 'node', include: specs } }

export default defineConfig({
  test: {
    ...shared,
    projects: [
      node,
      {
        extends: true,
        test: {
          name: 'browser',
          include: specs,
          fileParallelism: false,
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            screenshotFailures: false,
            instances: [
              { browser: 'chromium' },
              { browser: 'firefox' },
              { browser: 'webkit' },
            ],
          },
        },
      },
    ],
  },
})
