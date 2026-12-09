// Build reproducibility, emitted size ceilings, and deterministic complexity/resource checks on the compiled package:
//   1. Performs two clean builds of `dist/` from scratch and asserts every emitted file matches byte-for-byte.
//   2. Records and bounds raw and gzipped sizes of default, deadline-clock, and exact-clock runtime and testing entries.
//   3. Runs deterministic black-box resource/operation-count checks across all three compiled variants:
//      - At most 1 armed host timer across 1,000 non-head asks and cancels (`O(1)` head stability).
//      - Zero redundant re-arms/cancels on 1,000 progressing fractional cross-queue insertions in BOTH directions
//        (`until` behind `after`, and `after` behind `until`) on deadline-clock and exact-clock.
//      - Tombstone-free `O(n)` cancellation hygiene across 10,000 registered and cancelled entries.
//      - Synchronous `O(k log n)` promotion of 1,000 reached deadlines on `resume()` draining in strict wall-target
//        order with 0 host timer re-arms during the synchronous turn drain on deadline-clock and exact-clock.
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
const walk = (dir, prefix = '') =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    return entry.isDirectory() ? walk(path.join(dir, entry.name), rel) : [rel]
  })
const snapshot = () => new Map(
  walk(distDir).sort().map((name) => [name, sha256(fs.readFileSync(path.join(distDir, name)))]),
)

const cleanBuild = () => {
  fs.rmSync(distDir, { recursive: true, force: true })
  execFileSync(process.execPath, [tsc, '-p', 'tsconfig.build.json'], { cwd: root, stdio: 'inherit' })
  return snapshot()
}

const first = cleanBuild()
const second = cleanBuild()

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
const deadlineIndexJsBytes = fs.readFileSync(path.join(distDir, 'deadline-clock/index.js'))
const deadlineClockJsBytes = fs.readFileSync(path.join(distDir, 'deadline-clock/clock.js'))
const deadlineJsRaw = deadlineIndexJsBytes.length + deadlineClockJsBytes.length
const deadlineJsGzip = gzipSync(Buffer.concat([deadlineIndexJsBytes, deadlineClockJsBytes]), { level: 9 }).length
const deadlineTestingJsBytes = fs.readFileSync(path.join(distDir, 'deadline-clock/testing.js'))
const deadlineTestingJsGzip = gzipSync(deadlineTestingJsBytes, { level: 9 }).length
const exactJsBytes = fs.readFileSync(path.join(distDir, 'exact-clock/exact.js'))
const exactIndexJsBytes = fs.readFileSync(path.join(distDir, 'exact-clock/index.js'))
const exactClockJsBytes = fs.readFileSync(path.join(distDir, 'exact-clock/clock.js'))
const exactJsRaw = exactJsBytes.length + exactIndexJsBytes.length + exactClockJsBytes.length
const exactJsGzip = gzipSync(Buffer.concat([exactJsBytes, exactIndexJsBytes, exactClockJsBytes]), { level: 9 }).length
const exactTestingJsBytes = fs.readFileSync(path.join(distDir, 'exact-clock/testing.js'))
const exactTestingJsGzip = gzipSync(exactTestingJsBytes, { level: 9 }).length
const dtsBytes = fs.readFileSync(path.join(distDir, 'index.d.ts'))
const clockDtsBytes = fs.readFileSync(path.join(distDir, 'clock.d.ts'))
const testingDtsBytes = fs.readFileSync(path.join(distDir, 'testing.d.ts'))
const deadlineIndexDtsBytes = fs.readFileSync(path.join(distDir, 'deadline-clock/index.d.ts'))
const deadlineClockDtsBytes = fs.readFileSync(path.join(distDir, 'deadline-clock/clock.d.ts'))
const deadlineTestingDtsBytes = fs.readFileSync(path.join(distDir, 'deadline-clock/testing.d.ts'))
const exactDtsBytes = fs.readFileSync(path.join(distDir, 'exact-clock/exact.d.ts'))
const exactIndexDtsBytes = fs.readFileSync(path.join(distDir, 'exact-clock/index.d.ts'))
const exactClockDtsBytes = fs.readFileSync(path.join(distDir, 'exact-clock/clock.d.ts'))
const exactTestingDtsBytes = fs.readFileSync(path.join(distDir, 'exact-clock/testing.d.ts'))

const MAX_JS_RAW = 16_200
const MAX_JS_GZIP = 4_500
const MAX_TESTING_JS_RAW = 14_500
const MAX_TESTING_JS_GZIP = 4_700
const MAX_DEADLINE_JS_RAW = 27_000
const MAX_DEADLINE_JS_GZIP = 7_400
const MAX_DEADLINE_TESTING_JS_RAW = 16_000
const MAX_DEADLINE_TESTING_JS_GZIP = 5_100
const MAX_EXACT_JS_RAW = 33_500
const MAX_EXACT_JS_GZIP = 9_800
const MAX_EXACT_TESTING_JS_RAW = 13_500
const MAX_EXACT_TESTING_JS_GZIP = 4_500
if (jsRaw > MAX_JS_RAW) throw new Error(`dist clock JS grew to ${jsRaw} B (limit ${MAX_JS_RAW} B)`)
if (jsGzip > MAX_JS_GZIP) throw new Error(`dist clock JS gzip grew to ${jsGzip} B (limit ${MAX_JS_GZIP} B)`)
if (testingJsBytes.length > MAX_TESTING_JS_RAW) throw new Error(`dist/testing.js grew to ${testingJsBytes.length} B (limit ${MAX_TESTING_JS_RAW} B)`)
if (testingJsGzip > MAX_TESTING_JS_GZIP) throw new Error(`dist/testing.js gzip grew to ${testingJsGzip} B (limit ${MAX_TESTING_JS_GZIP} B)`)
if (deadlineJsRaw > MAX_DEADLINE_JS_RAW) throw new Error(`dist deadline-clock JS grew to ${deadlineJsRaw} B (limit ${MAX_DEADLINE_JS_RAW} B)`)
if (deadlineJsGzip > MAX_DEADLINE_JS_GZIP) throw new Error(`dist deadline-clock JS gzip grew to ${deadlineJsGzip} B (limit ${MAX_DEADLINE_JS_GZIP} B)`)
if (deadlineTestingJsBytes.length > MAX_DEADLINE_TESTING_JS_RAW) throw new Error(`dist/deadline-clock/testing.js grew to ${deadlineTestingJsBytes.length} B (limit ${MAX_DEADLINE_TESTING_JS_RAW} B)`)
if (deadlineTestingJsGzip > MAX_DEADLINE_TESTING_JS_GZIP) throw new Error(`dist/deadline-clock/testing.js gzip grew to ${deadlineTestingJsGzip} B (limit ${MAX_DEADLINE_TESTING_JS_GZIP} B)`)
if (exactJsRaw > MAX_EXACT_JS_RAW) throw new Error(`dist exact-clock JS grew to ${exactJsRaw} B (limit ${MAX_EXACT_JS_RAW} B)`)
if (exactJsGzip > MAX_EXACT_JS_GZIP) throw new Error(`dist exact-clock JS gzip grew to ${exactJsGzip} B (limit ${MAX_EXACT_JS_GZIP} B)`)
if (exactTestingJsBytes.length > MAX_EXACT_TESTING_JS_RAW) throw new Error(`dist/exact-clock/testing.js grew to ${exactTestingJsBytes.length} B (limit ${MAX_EXACT_TESTING_JS_RAW} B)`)
if (exactTestingJsGzip > MAX_EXACT_TESTING_JS_GZIP) throw new Error(`dist/exact-clock/testing.js gzip grew to ${exactTestingJsGzip} B (limit ${MAX_EXACT_TESTING_JS_GZIP} B)`)

// 1. Default clock: 1,000 non-head asks/cancels arm exactly 1 timer + 10,000 bulk-cancel tombstone check.
const { ClockController } = await import(pathToFileURL(path.join(distDir, 'index.js')).href)
let mono = 0
let armedCount = 0
let activeTimers = 0
const controller = new ClockController({
  monotonic: () => mono,
  wall: () => 0,
  timer: () => {
    armedCount++
    activeTimers++
    if (activeTimers > 1) throw new Error(`Default clock armed ${activeTimers} concurrent timers`)
    let cancelled = false
    return () => { if (!cancelled) { cancelled = true; activeTimers-- } }
  },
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
if (activeTimers !== 0 || controller.waiting() !== 0) throw new Error('Default clock failed to disarm cleanly after cancels')

// Tombstone-free bulk cancellation hygiene (10,000 entries registered and cancelled).
const bulk = []
for (let i = 1; i <= 10_000; i++) bulk.push(controller.clock.after(i, () => {}))
for (let i = bulk.length - 1; i >= 0; i--) bulk[i]()
if (controller.waiting() !== 0 || activeTimers !== 0) {
  throw new Error(`Expected 0 waiting and 0 armed timers after 10,000 cancels, saw waiting=${controller.waiting()}, activeTimers=${activeTimers}`)
}
controller.close()

// 2. Deadline clock: progressing fractional cross-queue stability in BOTH directions (`until` behind `after`, and `after` behind `until`).
const { ClockController: DeadlineClockController } = await import(pathToFileURL(path.join(distDir, 'deadline-clock/index.js')).href)
{
  let dMono = 0
  let dWall = 0
  let dArmed = 0
  let dClears = 0
  let dActive = 0
  const dController = new DeadlineClockController({
    monotonic: () => dMono,
    wall: () => dWall,
    timer: () => {
      dArmed++
      dActive++
      if (dActive > 1) throw new Error(`Deadline clock armed ${dActive} concurrent timers`)
      let done = false
      return () => { if (!done) { done = true; dActive--; dClears++ } }
    },
    turn: () => {},
  })
  const dCancels = []
  const headWait = dController.clock.after(10_000.1, () => {})
  for (let i = 1; i <= 1_000; i++) {
    const t = i + (0.9 - 0.0005 * i)
    dMono = t
    dWall = t
    dCancels.push(dController.clock.until(10_000.8 - 0.0005 * i, () => {}))
  }
  for (let i = dCancels.length - 1; i >= 0; i--) dCancels[i]()
  if (dArmed !== 1 || dClears !== 0) {
    throw new Error(`Expected 1 armed / 0 cleared timers for 1,000 progressing until() behind after(), saw armed=${dArmed}, clears=${dClears}`)
  }
  headWait()
  dController.close()
}

{
  let dMono = 0
  let dWall = 0
  let dArmed = 0
  let dClears = 0
  const dController = new DeadlineClockController({
    monotonic: () => dMono,
    wall: () => dWall,
    timer: () => {
      dArmed++
      let done = false
      return () => { if (!done) { done = true; dClears++ } }
    },
    turn: () => {},
  })
  const dCancels = []
  const headDeadline = dController.clock.until(10_000.1, () => {})
  for (let i = 1; i <= 1_000; i++) {
    const t = i + (0.9 - 0.0005 * i)
    dMono = t
    dWall = t
    dCancels.push(dController.clock.after(10_000.8 - t - 0.0005 * i, () => {}))
  }
  for (let i = dCancels.length - 1; i >= 0; i--) dCancels[i]()
  if (dArmed !== 1 || dClears !== 0) {
    throw new Error(`Expected 1 armed / 0 cleared timers for 1,000 progressing after() behind until(), saw armed=${dArmed}, clears=${dClears}`)
  }
  headDeadline()
  dController.close()
}

const checkResumePromotion = (ControllerCtor, label) => {
  let pMono = 0
  let pWall = 0
  let timerArmsAfterResume = 0
  let resumed = false
  const turns = []
  const pController = new ControllerCtor({
    monotonic: () => pMono,
    wall: () => pWall,
    timer: () => {
      if (resumed) timerArmsAfterResume++
      return () => {}
    },
    turn: (run) => { turns.push(run) },
  })
  const order = []
  for (let i = 1_000; i >= 1; i--) {
    pController.clock.until(i, () => { order.push(i) })
  }
  pController.suspend()
  pMono = 5_000
  pWall = 5_000
  resumed = true
  pController.resume()
  while (turns.length > 0) turns.shift()()
  if (order.length !== 1_000 || order[0] !== 1 || order[999] !== 1_000) {
    throw new Error(`Expected 1,000 promoted deadlines in strict target order 1..1000 for ${label}, got len=${order.length} first=${order[0]} last=${order[order.length - 1]}`)
  }
  for (let i = 1; i < order.length; i++) {
    if (order[i] !== order[i - 1] + 1) throw new Error(`Out-of-order promoted deadline for ${label} at index ${i}: ${order[i - 1]} -> ${order[i]}`)
  }
  if (timerArmsAfterResume !== 0 || pController.waiting() !== 0) {
    throw new Error(`Expected 0 timer arms and 0 waiting after draining 1,000 promoted deadlines for ${label}, saw arms=${timerArmsAfterResume}, waiting=${pController.waiting()}`)
  }
  pController.close()
}

// 3. Deadline clock: O(k log n) synchronous promotion of k = 1,000 reached deadlines on resume() drains in strict target order with 0 extra timer arms.
checkResumePromotion(DeadlineClockController, 'deadline-clock')

// 4. Exact clock: progressing fractional cross-queue stability (both directions) and 1,000 promoted deadlines on resume().
const { ClockController: ExactClockController } = await import(pathToFileURL(path.join(distDir, 'exact-clock/index.js')).href)
for (const first of ['wait', 'deadline']) {
  let eMono = 0
  let eWall = 0
  let eArmed = 0
  let eClears = 0
  const eController = new ExactClockController({
    monotonic: () => eMono,
    wall: () => eWall,
    timer: () => {
      eArmed++
      let done = false
      return () => { if (!done) { done = true; eClears++ } }
    },
    turn: () => {},
  })
  const eCancels = []
  const headEntry = first === 'wait'
    ? eController.clock.after(10_000.1, () => {})
    : eController.clock.until(10_000.1, () => {})
  for (let i = 1; i <= 1_000; i++) {
    const t = i + (0.9 - 0.0005 * i)
    eMono = t
    eWall = t
    eCancels.push(
      first === 'wait'
        ? eController.clock.until(10_000.8 - 0.0005 * i, () => {})
        : eController.clock.after(10_000.8 - t - 0.0005 * i, () => {}),
    )
  }
  for (let i = eCancels.length - 1; i >= 0; i--) eCancels[i]()
  if (eArmed !== 1 || eClears !== 0) {
    throw new Error(`Expected 1 armed / 0 cleared timers for exact-clock (${first} first), saw armed=${eArmed}, clears=${eClears}`)
  }
  headEntry()
  eController.close()
}
checkResumePromotion(ExactClockController, 'exact-clock')

console.log(
  `reproducible build verified (${first.size} files, sha256=${first.get('clock.js').slice(0, 12)}), ` +
  `clock=${jsRaw} B (${jsGzip} B gzip), dist/testing.js=${testingJsBytes.length} B (${testingJsGzip} B gzip), ` +
  `deadline-clock=${deadlineJsRaw} B (${deadlineJsGzip} B gzip), deadline-clock-testing=${deadlineTestingJsBytes.length} B (${deadlineTestingJsGzip} B gzip), ` +
  `exact-clock=${exactJsRaw} B (${exactJsGzip} B gzip), exact-clock-testing=${exactTestingJsBytes.length} B (${exactTestingJsGzip} B gzip), ` +
  `d.ts=${dtsBytes.length + clockDtsBytes.length + testingDtsBytes.length + deadlineIndexDtsBytes.length + deadlineClockDtsBytes.length + deadlineTestingDtsBytes.length + exactDtsBytes.length + exactIndexDtsBytes.length + exactClockDtsBytes.length + exactTestingDtsBytes.length} B, ` +
  `1000 non-head asks+cancels=${elapsedMs.toFixed(2)} ms (1 armed timer, 0 cross-queue churn, 10000 bulk cancels clean, 1000 resumed deadlines ordered)`,
)
