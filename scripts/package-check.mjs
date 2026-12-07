// Build reproducibility and size/cost guardrails on the compiled package:
//   1. Snapshots `dist/`, rebuilds `dist/` cleanly from scratch, and asserts every emitted file matches byte-for-byte.
//   2. Records and bounds raw and gzipped sizes of `dist/index.js`, `dist/testing.js`, and their `.d.ts` files.
//   3. Verifies steady-state scheduler cost on `dist/index.js`: 1,000 non-head asks and cancels arm exactly 1 timer,
//      for waits (`after`) and for deadlines (`until`) alike, and so do 1,000 asks and cancels that are each the
//      first of their own kind while one of the other kind is due before them all.
//
//   npm run package:check
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = path.resolve(import.meta.dirname, '..')
const distDir = path.join(root, 'dist')
const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const snapshot = () => new Map(
  fs.readdirSync(distDir).sort().map((name) => [name, sha256(fs.readFileSync(path.join(distDir, name)))]),
)

const first = snapshot()
fs.rmSync(distDir, { recursive: true, force: true })
execFileSync(process.execPath, [tsc, '-p', 'tsconfig.build.json'], { cwd: root, stdio: 'inherit' })
const second = snapshot()

if (JSON.stringify([...first.keys()]) !== JSON.stringify([...second.keys()])) {
  throw new Error(`Non-deterministic build file list: ${[...first.keys()].join(',')} vs ${[...second.keys()].join(',')}`)
}
for (const [name, hash] of first) {
  if (second.get(name) !== hash) {
    throw new Error(`Non-deterministic build output for ${name}: ${hash} !== ${second.get(name)}`)
  }
}

const indexJsBytes = fs.readFileSync(path.join(distDir, 'index.js'))
const clockJsBytes = fs.readFileSync(path.join(distDir, 'clock.js'))
const jsRaw = indexJsBytes.length + clockJsBytes.length
const jsGzip = gzipSync(Buffer.concat([indexJsBytes, clockJsBytes]), { level: 9 }).length
const testingJsBytes = fs.readFileSync(path.join(distDir, 'testing.js'))
const testingJsGzip = gzipSync(testingJsBytes, { level: 9 }).length
const dtsBytes = fs.readFileSync(path.join(distDir, 'index.d.ts'))
const clockDtsBytes = fs.readFileSync(path.join(distDir, 'clock.d.ts'))
const testingDtsBytes = fs.readFileSync(path.join(distDir, 'testing.d.ts'))

const MAX_JS_RAW = 23_500
const MAX_JS_GZIP = 6_850
const MAX_TESTING_JS_RAW = 15_500
const MAX_TESTING_JS_GZIP = 4_950
if (jsRaw > MAX_JS_RAW) throw new Error(`dist clock JS grew to ${jsRaw} B (limit ${MAX_JS_RAW} B)`)
if (jsGzip > MAX_JS_GZIP) throw new Error(`dist clock JS gzip grew to ${jsGzip} B (limit ${MAX_JS_GZIP} B)`)
if (testingJsBytes.length > MAX_TESTING_JS_RAW) throw new Error(`dist/testing.js grew to ${testingJsBytes.length} B (limit ${MAX_TESTING_JS_RAW} B)`)
if (testingJsGzip > MAX_TESTING_JS_GZIP) throw new Error(`dist/testing.js gzip grew to ${testingJsGzip} B (limit ${MAX_TESTING_JS_GZIP} B)`)

const { ClockController } = await import(pathToFileURL(path.join(distDir, 'index.js')).href)
let mono = 0
let armedCount = 0
const controller = new ClockController({
  monotonic: () => mono,
  wall: () => 0,
  timer: () => { armedCount++; return () => {} },
  turn: () => {},
})
const head = controller.clock.after(10, () => {})
const cancels = []
const started = performance.now()
for (let i = 1; i <= 1_000; i++) cancels.push(controller.clock.after(10 + i, () => {}))
for (let i = cancels.length - 1; i >= 0; i--) cancels[i]()
const elapsedMs = performance.now() - started
head()
if (armedCount !== 1) throw new Error(`Expected 1 armed timer across 1,000 non-head asks/cancels, saw ${armedCount}`)

armedCount = 0
cancels.length = 0
const headDeadline = controller.clock.until(10, () => {})
const startedDeadlines = performance.now()
for (let i = 1; i <= 1_000; i++) cancels.push(controller.clock.until(10 + i, () => {}))
for (let i = cancels.length - 1; i >= 0; i--) cancels[i]()
const elapsedDeadlinesMs = performance.now() - startedDeadlines
if (armedCount !== 1) throw new Error(`Expected 1 armed timer across 1,000 non-head until asks/cancels, saw ${armedCount}`)

// The deadline for 10 is still first of everything. Each wait asked now is the first of the waits, and called off
// as the first of them, and none is due before the deadline: the timer set for the deadline stays as it is.
cancels.length = 0
const startedMixed = performance.now()
for (let i = 0; i < 1_000; i++) cancels.push(controller.clock.after(2_000 - i, () => {}))
for (let i = cancels.length - 1; i >= 0; i--) cancels[i]()
headDeadline()
if (armedCount !== 1) throw new Error(`Expected 1 armed timer across 1,000 first waits behind a deadline, saw ${armedCount}`)

// The same the other way about: a wait first of everything, and each deadline the first of the deadlines, including
// after monotonic time has moved part way through the wait (only 1 ms left, deadlines 2..1001 ms off).
armedCount = 0
cancels.length = 0
const headWait = controller.clock.after(100, () => {})
mono = 99
for (let i = 0; i < 1_000; i++) cancels.push(controller.clock.until(1_001 - i, () => {}))
for (let i = cancels.length - 1; i >= 0; i--) cancels[i]()
const elapsedMixedMs = performance.now() - startedMixed
headWait()
if (armedCount !== 1) throw new Error(`Expected 1 armed timer across 1,000 first deadlines behind a wait, saw ${armedCount}`)

// Fractional cross-queue stability: 1,000 progressing fractional deadlines behind an unchanged fractional wait (both
// monotonic and wall advancing together), plus the symmetric direction.
let wallNow = 0
let progArmed = 0
const progController = new ClockController({
  monotonic: () => mono,
  wall: () => wallNow,
  timer: () => { progArmed++; return () => {} },
  turn: () => {},
})
mono = 0
wallNow = 0
cancels.length = 0
const fracWait = progController.clock.after(10_000.1, () => {})
for (let i = 1; i <= 1_000; i++) {
  const t = i + (0.9 - 0.0005 * i)
  mono = t
  wallNow = t
  cancels.push(progController.clock.until(10_000.8 - 0.0005 * i, () => {}))
}
for (let i = cancels.length - 1; i >= 0; i--) cancels[i]()
fracWait()
progController.close()
if (progArmed !== 1) throw new Error(`Expected 1 armed timer across 1,000 progressing fractional deadlines behind a wait, saw ${progArmed}`)
controller.close()

console.log(
  `reproducible build verified (${first.size} files, sha256=${first.get('clock.js').slice(0, 12)}), ` +
  `clock=${jsRaw} B (${jsGzip} B gzip), dist/testing.js=${testingJsBytes.length} B (${testingJsGzip} B gzip), ` +
  `d.ts=${dtsBytes.length + clockDtsBytes.length + testingDtsBytes.length} B, ` +
  `1000 non-head asks+cancels=${elapsedMs.toFixed(2)} ms (1 armed timer), ` +
  `1000 non-head until asks+cancels=${elapsedDeadlinesMs.toFixed(2)} ms (1 armed timer), ` +
  `2x1000 first-of-kind asks+cancels behind the other kind=${elapsedMixedMs.toFixed(2)} ms (1 armed timer each)`,
)
