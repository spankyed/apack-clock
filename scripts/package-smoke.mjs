// The package as a consumer gets it: packed, installed into a project of its own, imported by its name, typechecked
// against TS 5.7 under both browser ES2023+DOM (`types: []`) and Node ES2023 (`apack-link`/`apack-state` shape) with
// `skipLibCheck: false`, and the README's example run there. Removes what it made either way.
//
//   node scripts/package-smoke.mjs [tarball]   (without one, packs this checkout: `prepack` builds dist/ first)
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const run = (args, cwd) => execFileSync(npm, args.map((arg) => (process.platform === 'win32' && /\s/.test(arg) ? `"${arg}"` : arg)), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], shell: process.platform === 'win32' })
const consumer = fs.mkdtempSync(path.join(os.tmpdir(), 'apack-clock-consumer-'))
try {
  let tarball = process.argv[2] && path.resolve(process.argv[2])
  if (!tarball) {
    const [packed] = JSON.parse(run(['pack', '--json', '--pack-destination', consumer], root))
    tarball = path.join(consumer, packed.filename)
  }
  if (!fs.existsSync(tarball)) throw new Error(`No tarball at ${tarball}`)
  fs.writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }))
  run(['install', '--no-audit', '--no-fund', '--no-package-lock', tarball], consumer)
  const contractDoc = path.join(consumer, 'node_modules', '@apackdev', 'clock', 'docs', 'temporal-contract.md')
  if (!fs.existsSync(contractDoc)) throw new Error('Packed tarball is missing docs/temporal-contract.md linked from README.md')
  fs.writeFileSync(path.join(consumer, 'entries.mjs'), `
import * as clock from '@apackdev/clock'
import * as testing from '@apackdev/clock/testing'
import * as deadlineClock from '@apackdev/clock/deadline-clock'
import * as deadlineTesting from '@apackdev/clock/deadline-clock/testing'
import * as exactClock from '@apackdev/clock/exact-clock'
import * as exactTesting from '@apackdev/clock/exact-clock/testing'
const expectedPublic = JSON.stringify(['ClockClosedError', 'ClockController', 'MAX_TIMER_MS'])
if (JSON.stringify(Object.keys(clock).sort()) !== expectedPublic) {
  throw new Error('@apackdev/clock leaked unexpected exports: ' + Object.keys(clock).sort().join(', '))
}
for (const name of ['ClockClosedError', 'ClockController']) if (typeof clock[name] !== 'function') throw new Error('@apackdev/clock has no ' + name)
if (clock.MAX_TIMER_MS !== 0x7fffffff) throw new Error('@apackdev/clock has no MAX_TIMER_MS')
if (typeof testing.TestClock !== 'function') throw new Error('@apackdev/clock/testing has no TestClock')
const tc = new testing.TestClock()
let woke = false
const done = tc.clock.sleep(10).then(() => { woke = true })
await tc.advance(10)
await done
tc.close()
if (!woke) throw new Error('@apackdev/clock/testing TestClock failed to wake sleep')
if (JSON.stringify(Object.keys(deadlineClock).sort()) !== expectedPublic) {
  throw new Error('@apackdev/clock/deadline-clock leaked unexpected exports: ' + Object.keys(deadlineClock).sort().join(', '))
}
for (const name of ['ClockClosedError', 'ClockController']) if (typeof deadlineClock[name] !== 'function') throw new Error('@apackdev/clock/deadline-clock has no ' + name)
if (deadlineClock.MAX_TIMER_MS !== 0x7fffffff) throw new Error('@apackdev/clock/deadline-clock has no MAX_TIMER_MS')
if (typeof deadlineTesting.TestClock !== 'function') throw new Error('@apackdev/clock/deadline-clock/testing has no TestClock')
const dtc = new deadlineTesting.TestClock({ wall: 1_000 })
let reached
dtc.clock.until(1_025, () => { reached = dtc.clock.now() })
await dtc.advance(25)
dtc.close()
if (reached !== 1_025) throw new Error('@apackdev/clock/deadline-clock/testing TestClock ran until() at ' + reached)
if (JSON.stringify(Object.keys(exactClock).sort()) !== expectedPublic) {
  throw new Error('@apackdev/clock/exact-clock leaked unexpected exports: ' + Object.keys(exactClock).sort().join(', '))
}
for (const name of ['ClockClosedError', 'ClockController']) if (typeof exactClock[name] !== 'function') throw new Error('@apackdev/clock/exact-clock has no ' + name)
if (exactClock.MAX_TIMER_MS !== 0x7fffffff) throw new Error('@apackdev/clock/exact-clock has no MAX_TIMER_MS')
if (typeof exactTesting.TestClock !== 'function') throw new Error('@apackdev/clock/exact-clock/testing has no TestClock')
const etc = new exactTesting.TestClock({ wall: 1_000 })
let exactWoke = false
etc.clock.after(0.1, () => { exactWoke = true })
await etc.advance(0.1)
etc.close()
if (!exactWoke) throw new Error('@apackdev/clock/exact-clock/testing TestClock failed exact after(0.1) + advance(0.1)')
`)
  execFileSync(process.execPath, ['entries.mjs'], { cwd: consumer, stdio: 'inherit' })
  fs.writeFileSync(path.join(consumer, 'consumer.ts'), `
import {
  ClockController,
  ClockClosedError,
  MAX_TIMER_MS,
  type Clock,
  type ClockSleepOptions,
  type ClockSources,
} from '@apackdev/clock'
import { TestClock, type TestClockOptions } from '@apackdev/clock/testing'
import {
  ClockController as DeadlineClockController,
  ClockClosedError as DeadlineClockClosedError,
  MAX_TIMER_MS as DEADLINE_MAX_TIMER_MS,
  type Clock as DeadlineClock,
  type ClockSleepOptions as DeadlineClockSleepOptions,
  type ClockSources as DeadlineClockSources,
} from '@apackdev/clock/deadline-clock'
import { TestClock as DeadlineTestClock, type TestClockOptions as DeadlineTestClockOptions } from '@apackdev/clock/deadline-clock/testing'
import {
  ClockController as ExactClockController,
  ClockClosedError as ExactClockClosedError,
  MAX_TIMER_MS as EXACT_MAX_TIMER_MS,
  type Clock as ExactClock,
  type ClockSleepOptions as ExactClockSleepOptions,
  type ClockSources as ExactClockSources,
} from '@apackdev/clock/exact-clock'
import { TestClock as ExactTestClock, type TestClockOptions as ExactTestClockOptions } from '@apackdev/clock/exact-clock/testing'

const minimal: Clock = { now: () => 0, monotonic: () => 0, after: () => () => {}, sleep: async () => {} }
const controller = new ClockController()
const handoff: Clock = controller.clock
const monoMs: number = handoff.monotonic()
// @ts-expect-error ClockController must not be assignable to Clock.
const leaked: Clock = controller
// @ts-expect-error Consumer Clock must not expose host close().
void handoff.close
// @ts-expect-error Consumer Clock must not expose host suspend().
void handoff.suspend
const opts: ClockSleepOptions = {}
const partial: Partial<ClockSources> = {}
const tcOpts: TestClockOptions = { wall: new Date('2026-01-01T00:00:00.000Z'), maxSteps: 100 }
const tc = new TestClock(tcOpts)
tc.setWall(new Date('2026-01-02T00:00:00.000Z'))
tc.setWall(1000)
const testHandoff: Clock = tc.clock
const testMonoMs: number = testHandoff.monotonic()
const elapsedMs: number = tc.elapsed()
// @ts-expect-error TestClock must not be assignable to Clock.
const leakedTest: Clock = tc
const deadlineMinimal: DeadlineClock = { now: () => 0, monotonic: () => 0, after: () => () => {}, until: () => () => {}, sleep: async () => {} }
const deadlineController = new DeadlineClockController()
const deadlineHandoff: DeadlineClock = deadlineController.clock
// @ts-expect-error DeadlineClockController must not be assignable to DeadlineClock.
const leakedDeadline: DeadlineClock = deadlineController
// @ts-expect-error Consumer DeadlineClock must not expose host close().
void deadlineHandoff.close
// @ts-expect-error Consumer DeadlineClock must not expose host suspend().
void deadlineHandoff.suspend
const deadlineCancel: () => void = deadlineHandoff.until(Date.now() + 1_000, () => {})
deadlineCancel()
const deadlineOpts: DeadlineClockSleepOptions = {}
const deadlinePartial: Partial<DeadlineClockSources> = {}
const deadlineTcOpts: DeadlineTestClockOptions = { wall: 1_000, maxSteps: 100 }
const deadlineTc = new DeadlineTestClock(deadlineTcOpts)
const deadlineTestHandoff: DeadlineClock = deadlineTc.clock
// @ts-expect-error DeadlineTestClock must not be assignable to DeadlineClock.
const leakedDeadlineTest: DeadlineClock = deadlineTc
const exactMinimal: ExactClock = { now: () => 0, monotonic: () => 0, after: () => () => {}, until: () => () => {}, sleep: async () => {} }
const exactController = new ExactClockController()
const exactHandoff: ExactClock = exactController.clock
// @ts-expect-error ExactClockController must not be assignable to ExactClock.
const leakedExact: ExactClock = exactController
// @ts-expect-error Consumer ExactClock must not expose host close().
void exactHandoff.close
// @ts-expect-error Consumer ExactClock must not expose host suspend().
void exactHandoff.suspend
const exactCancel: () => void = exactHandoff.until(Date.now() + 1_000, () => {})
exactCancel()
const exactOpts: ExactClockSleepOptions = {}
const exactPartial: Partial<ExactClockSources> = {}
const exactTcOpts: ExactTestClockOptions = { wall: 1_000, maxSteps: 100 }
const exactTc = new ExactTestClock(exactTcOpts)
const exactTestHandoff: ExactClock = exactTc.clock
// @ts-expect-error ExactTestClock must not be assignable to ExactClock.
const leakedExactTest: ExactClock = exactTc
void minimal
void monoMs
void leaked
void opts
void partial
void testHandoff
void testMonoMs
void elapsedMs
void leakedTest
void ClockClosedError
void MAX_TIMER_MS
void deadlineMinimal
void leakedDeadline
void deadlineOpts
void deadlinePartial
void deadlineTestHandoff
void leakedDeadlineTest
void DeadlineClockClosedError
void DEADLINE_MAX_TIMER_MS
void exactMinimal
void leakedExact
void exactOpts
void exactPartial
void exactTestHandoff
void leakedExactTest
void ExactClockClosedError
void EXACT_MAX_TIMER_MS
`)
  const tsc57 = path.join(root, 'node_modules', 'typescript-5.7', 'bin', 'tsc')
  // 1. Browser ES2023+DOM consumer (`types: []`, no `ESNext.Disposable`, `skipLibCheck: false`): proves dist/index.d.ts
  //    leaks neither Node-only types nor `ESNext.Disposable`.
  fs.writeFileSync(path.join(consumer, 'tsconfig.browser.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2023',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      lib: ['ES2023', 'DOM'],
      types: [],
      noEmit: true,
      strict: true,
      skipLibCheck: false,
    },
    include: ['consumer.ts'],
  }))
  execFileSync(process.execPath, [tsc57, '--noEmit', '-p', 'tsconfig.browser.json'], { cwd: consumer, stdio: 'inherit' })
  // 2. Node ES2023 consumer (matches `apack-link` and `apack-state`: `lib: ["ES2023"]`, `types: ["node"]`, no `ESNext.Disposable`).
  fs.writeFileSync(path.join(consumer, 'tsconfig.node.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2023',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      lib: ['ES2023'],
      types: ['node'],
      typeRoots: [path.join(root, 'node_modules', '@types')],
      noEmit: true,
      strict: true,
      skipLibCheck: false,
    },
    include: ['consumer.ts'],
  }))
  execFileSync(process.execPath, [tsc57, '--noEmit', '-p', 'tsconfig.node.json'], { cwd: consumer, stdio: 'inherit' })
  // The README's first example, as it is written there, run with its types stripped: it logs what ran, in order.
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8').replace(/\r\n/g, '\n')
  const example = /```ts\n([\s\S]*?)```/.exec(readme)?.[1]
  if (!example) throw new Error('The README has no ts example')
  fs.writeFileSync(path.join(consumer, 'example.mts'), example)
  const logged = execFileSync(process.execPath, ['example.mts'], { cwd: consumer, encoding: 'utf8' })
  const said = /```text\n([\s\S]*?)```/.exec(readme)?.[1]
  if (!said || logged.trim() !== said.trim()) throw new Error(`The README example logged ${logged}, and the README says ${said}`)
  console.log('the entry loaded, TS 5.7 ES2023 browser and Node consumers typechecked, and the README example logged what the README says it does')
} finally {
  fs.rmSync(consumer, { recursive: true, force: true })
}
