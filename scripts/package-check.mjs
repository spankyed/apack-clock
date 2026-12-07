// Build reproducibility and size/cost guardrails on the compiled package:
//   1. Snapshots `dist/`, rebuilds `dist/` cleanly from scratch, and asserts every emitted file matches byte-for-byte.
//   2. Records and bounds raw and gzipped sizes of `dist/index.js`, `dist/testing.js`, and their `.d.ts` files.
//   3. Verifies steady-state scheduler cost on `dist/index.js`: 1,000 non-head asks and cancels arm exactly 1 timer.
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
const fullIndexJsBytes = fs.readFileSync(path.join(distDir, 'full-clock-index.js'))
const fullClockJsBytes = fs.readFileSync(path.join(distDir, 'full-clock.js'))
const fullJsRaw = fullIndexJsBytes.length + fullClockJsBytes.length
const fullJsGzip = gzipSync(Buffer.concat([fullIndexJsBytes, fullClockJsBytes]), { level: 9 }).length
const fullTestingJsBytes = fs.readFileSync(path.join(distDir, 'full-clock-testing.js'))
const fullTestingJsGzip = gzipSync(fullTestingJsBytes, { level: 9 }).length
const dtsBytes = fs.readFileSync(path.join(distDir, 'index.d.ts'))
const clockDtsBytes = fs.readFileSync(path.join(distDir, 'clock.d.ts'))
const testingDtsBytes = fs.readFileSync(path.join(distDir, 'testing.d.ts'))
const fullIndexDtsBytes = fs.readFileSync(path.join(distDir, 'full-clock-index.d.ts'))
const fullClockDtsBytes = fs.readFileSync(path.join(distDir, 'full-clock.d.ts'))
const fullTestingDtsBytes = fs.readFileSync(path.join(distDir, 'full-clock-testing.d.ts'))

const MAX_JS_RAW = 13_500
const MAX_JS_GZIP = 4_200
const MAX_TESTING_JS_RAW = 14_500
const MAX_TESTING_JS_GZIP = 4_700
const MAX_FULL_JS_RAW = 24_000
const MAX_FULL_JS_GZIP = 7_000
const MAX_FULL_TESTING_JS_RAW = 16_000
const MAX_FULL_TESTING_JS_GZIP = 5_100
if (jsRaw > MAX_JS_RAW) throw new Error(`dist clock JS grew to ${jsRaw} B (limit ${MAX_JS_RAW} B)`)
if (jsGzip > MAX_JS_GZIP) throw new Error(`dist clock JS gzip grew to ${jsGzip} B (limit ${MAX_JS_GZIP} B)`)
if (testingJsBytes.length > MAX_TESTING_JS_RAW) throw new Error(`dist/testing.js grew to ${testingJsBytes.length} B (limit ${MAX_TESTING_JS_RAW} B)`)
if (testingJsGzip > MAX_TESTING_JS_GZIP) throw new Error(`dist/testing.js gzip grew to ${testingJsGzip} B (limit ${MAX_TESTING_JS_GZIP} B)`)
if (fullJsRaw > MAX_FULL_JS_RAW) throw new Error(`dist full-clock JS grew to ${fullJsRaw} B (limit ${MAX_FULL_JS_RAW} B)`)
if (fullJsGzip > MAX_FULL_JS_GZIP) throw new Error(`dist full-clock JS gzip grew to ${fullJsGzip} B (limit ${MAX_FULL_JS_GZIP} B)`)
if (fullTestingJsBytes.length > MAX_FULL_TESTING_JS_RAW) throw new Error(`dist/full-clock-testing.js grew to ${fullTestingJsBytes.length} B (limit ${MAX_FULL_TESTING_JS_RAW} B)`)
if (fullTestingJsGzip > MAX_FULL_TESTING_JS_GZIP) throw new Error(`dist/full-clock-testing.js gzip grew to ${fullTestingJsGzip} B (limit ${MAX_FULL_TESTING_JS_GZIP} B)`)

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
controller.close()
if (armedCount !== 1) throw new Error(`Expected 1 armed timer across 1,000 non-head asks/cancels, saw ${armedCount}`)

// Full-clock steady-state cost: non-head until() + progressing fractional cross-queue deadlines behind a wait.
const { ClockController: FullClockController } = await import(pathToFileURL(path.join(distDir, 'full-clock-index.js')).href)
let fullMono = 0
let fullWall = 0
let fullArmed = 0
const fullController = new FullClockController({
  monotonic: () => fullMono,
  wall: () => fullWall,
  timer: () => { fullArmed++; return () => {} },
  turn: () => {},
})
cancels.length = 0
const fullHeadWait = fullController.clock.after(10_000.1, () => {})
for (let i = 1; i <= 1_000; i++) {
  const t = i + (0.9 - 0.0005 * i)
  fullMono = t
  fullWall = t
  cancels.push(fullController.clock.until(10_000.8 - 0.0005 * i, () => {}))
}
for (let i = cancels.length - 1; i >= 0; i--) cancels[i]()
fullHeadWait()
fullController.close()
if (fullArmed !== 1) throw new Error(`Expected 1 armed timer across 1,000 progressing full-clock deadlines behind a wait, saw ${fullArmed}`)

console.log(
  `reproducible build verified (${first.size} files, sha256=${first.get('clock.js').slice(0, 12)}), ` +
  `clock=${jsRaw} B (${jsGzip} B gzip), dist/testing.js=${testingJsBytes.length} B (${testingJsGzip} B gzip), ` +
  `full-clock=${fullJsRaw} B (${fullJsGzip} B gzip), full-clock-testing=${fullTestingJsBytes.length} B (${fullTestingJsGzip} B gzip), ` +
  `d.ts=${dtsBytes.length + clockDtsBytes.length + testingDtsBytes.length + fullIndexDtsBytes.length + fullClockDtsBytes.length + fullTestingDtsBytes.length} B, ` +
  `1000 non-head asks+cancels=${elapsedMs.toFixed(2)} ms (1 armed timer)`,
)
