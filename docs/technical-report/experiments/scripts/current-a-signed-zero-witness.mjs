// v3.5 functional refresh. Method unchanged; target revision explicitly updated.
// Bounded proof-domain witness: three ordinary Number-source controllers.
// node experiments/scripts/current-a-signed-zero-witness.mjs CHECKOUT OUTPUT_JSON
// No timers are dispatched, globals patched, or source files modified.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const repo = path.resolve(process.argv[2]);
const output = path.resolve(process.argv[3]);
const revision = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
assert.equal(revision, '82bd825ee63f9f72c7a0f692b3aab0563c77f481');
assert.equal(execFileSync('git', ['-C', repo, 'diff', 'HEAD', '--', 'src'], {encoding: 'utf8'}).trim(), '');

const profiles = [
  ['default', 'src/clock.ts'],
  ['deadline', 'src/deadline-clock/clock.ts'],
  ['exact', 'src/exact-clock/clock.ts'],
];
const sign = x => Object.is(x, -0) ? '-0' : Object.is(x, 0) ? '+0' : String(x);
const describe = x => ({
  signedValue: sign(x),
  isFinite: Number.isFinite(x),
  isInteger: Number.isInteger(x),
  negativeZero: Object.is(x, -0),
  positiveZero: Object.is(x, 0),
  reciprocal: String(1 / x),
});
const runs = [];

for (const [profile, sourceFile] of profiles) {
  const {ClockController} = await import(pathToFileURL(path.join(repo, sourceFile)).href);
  let raw = -0;
  const sourceSamples = [];
  let timerRegistrations = 0;
  let turnRegistrations = 0;
  const controller = new ClockController({
    monotonic: () => { sourceSamples.push(sign(raw)); return raw; },
    wall: () => +0,
    timer: () => { timerRegistrations++; return () => {}; },
    turn: () => { turnRegistrations++; },
  });
  try {
    const initial = controller.clock.monotonic();
    assert.ok(initial === 0);
    assert.equal(Object.is(initial, -0), profile !== 'exact');
    raw = +0;
    const canonicalControl = controller.clock.monotonic();
    assert.ok(Object.is(canonicalControl, +0));
    assert.deepEqual(sourceSamples, ['-0', '+0']);
    assert.equal(controller.waiting(), 0);
    assert.equal(timerRegistrations, 0);
    assert.equal(turnRegistrations, 0);
    runs.push({
      profile,
      sourceFile,
      sourceSamples,
      initialRaw: describe(-0),
      initialObservation: describe(initial),
      consumerDecision: Object.is(initial, -0) ? 'negative-zero' : 'nonnegative-zero',
      canonicalRaw: describe(+0),
      canonicalObservation: describe(canonicalControl),
      waiting: controller.waiting(),
      timerRegistrations,
      turnRegistrations,
    });
  } finally {
    controller.close();
  }
}

const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const sourceSha256 = Object.fromEntries(await Promise.all(
  [...profiles.map(([, file]) => file), 'src/exact-clock/exact.ts']
    .map(async file => [file, await hash(path.join(repo, file))]),
));
const result = {
  experiment: 'A2 signed-zero proof-domain witness',
  revision,
  environment: {
    node: process.version,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    utc: new Date().toISOString(),
  },
  scriptSha256: await hash(fileURLToPath(import.meta.url)),
  sourceSha256,
  runs,
  conclusion: 'Ordinary Number source -0 produces -0 in both Number profiles and +0 in exact. Canonical +0 produces +0 in all three. Signed-zero-sensitive observation equality therefore needs a canonical-zero domain or an explicitly weaker observation relation.',
  classification: 'Intentional profile divergence and proof-scope refinement; no runtime defect claimed. The generated A2 corpus starts at +0 and is unchanged.',
  scope: 'Three controllers, two monotonic observations each, identical ordinary Number sources, no scheduled work, no exact source adapter, no broad test or performance run.',
};
await fs.mkdir(path.dirname(output), {recursive: true});
await fs.writeFile(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
