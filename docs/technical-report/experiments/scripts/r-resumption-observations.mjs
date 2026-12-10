/**
 * Paired observation-policy study for the apack-clock technical report.
 *
 * Usage (Node with native TypeScript stripping):
 *   node experiments/scripts/r-resumption-observations.mjs BEFORE_CHECKOUT AFTER_CHECKOUT OUTPUT_DIRECTORY
 *
 * Uses only public ClockController operations and injected ClockSources.
 * No private scheduler hooks, production arithmetic helpers, TestClock, or
 * pre-dispatch clock.now() probe are used. All input times are small integers.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import os from 'node:os';

const [beforeArg, afterArg, outputArg] = process.argv.slice(2);
assert(beforeArg && afterArg && outputArg,
  'Usage: node experiments/scripts/r-resumption-observations.mjs BEFORE_CHECKOUT AFTER_CHECKOUT OUTPUT_DIRECTORY');
const roots = { before: resolve(beforeArg), after: resolve(afterArg) };
const out = resolve(outputArg);
const revisions = {
  before: '22c5e832e5eaf78f6ec083b1281fee13254db662',
  after: '82bd825ee63f9f72c7a0f692b3aab0563c77f481',
};
const services = ['idle', 'live-turn', 'cancelled-turn', 'running-callback'];
const histories = ['below-target', 'persistent-crossing', 'transient-crossing'];
const admissionHistories = ['below-target', 'persistent-crossing', 'transient-crossing', 'post-return-crossing'];
const profiles = ['deadline-clock', 'exact-clock'];
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function checkedGitIdentity(root, expected) {
  try {
    const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    assert.equal(head, expected, `Source checkout does not match expected revision at ${root}`);
    const dirty = execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    assert.equal(dirty, '', `Tracked source modifications at ${root}`);
    return { gitHeadVerified: true, head, trackedWorkingTreeClean: true };
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    // An exact commit archive is also acceptable. Its retrieval provenance and
    // the independently recorded source hashes remain the evidence in that case.
    return { gitHeadVerified: false, expectedRevision: expected, reason: 'Checkout has no usable Git metadata; verify archive provenance and recorded source hashes.' };
  }
}

function executeCase(ClockController, policy, profile, service, history, { withPostWait = false } = {}) {
  const id = `${profile}/${service}/${history}/${policy}${withPostWait ? '/post-wait' : ''}`;
  const trace = [];
  const callbacks = [];
  const actions = [];
  const turns = [];
  const timers = new Map();
  const apiStack = [];
  let phase = 'construct';
  let wall = 0;
  const rawMono = 0;
  let sequence = 0;
  let timerSequence = 0;
  let turnSequence = 0;
  let callbackDepth = 0;
  let peakLiveTimers = 0;
  let peakQueuedTurns = 0;
  let retainedFromReads;
  let checkpoint;
  let host;

  const emit = (kind, extra = {}) => {
    const item = { sequence: sequence++, kind, phase, apiStack: [...apiStack], ...extra };
    trace.push(item);
    return item;
  };
  const withPhase = (label, fn) => {
    const old = phase;
    phase = label;
    try { return fn(); } finally { phase = old; }
  };
  const api = (name, fn) => withPhase(name, () => {
    actions.push({ kind: 'api', name });
    apiStack.push(name);
    emit('api-begin', { name });
    try { return fn(); } finally {
      emit('api-end', { name });
      apiStack.pop();
    }
  });
  const setWall = (value, label) => withPhase(label, () => {
    wall = value;
    actions.push({ kind: 'set-wall', value, label });
    emit('set-wall', { value });
  });
  const callback = (name, body = () => {}) => () => {
    assert.equal(apiStack.length, 0, `${id}: scheduled callback executed inside a public operation`);
    assert.equal(callbackDepth, 0, `${id}: scheduled callbacks were nested`);
    if (name === 'deadline') {
      assert(retainedFromReads >= 100, `${id}: deadline dispatched before a reaching observation`);
      assert(!callbacks.includes('deadline'), `${id}: deadline dispatched twice`);
    }
    callbacks.push(name);
    callbackDepth++;
    emit('callback-begin', { name });
    try { body(); } finally {
      emit('callback-end', { name });
      callbackDepth--;
    }
  };

  const pulse = () => {
    assert.equal(checkpoint, undefined, `${id}: lifecycle pulse repeated`);
    assert.equal(wall, 0, `${id}: suspension did not start at the prescribed wall value`);
    assert(!callbacks.includes('deadline'), `${id}: deadline was already dispatched before the pulse`);
    const expectedWaiting = service === 'live-turn' ? 2 : 1;
    assert.equal(host.waiting(), expectedWaiting, `${id}: wrong pending-entry precondition`);
    if (service === 'live-turn' || service === 'cancelled-turn') assert.equal(turns.length, 1);
    else assert.equal(turns.length, 0);
    assert.equal(callbackDepth, service === 'running-callback' ? 1 : 0);

    api('suspend', () => host.suspend());
    assert.equal(timers.size, 0, `${id}: suspension retained a live timer`);
    const peakWall = history === 'below-target' || history === 'post-return-crossing' ? 50 : 200;
    const afterWall = history === 'transient-crossing' ? 0 : history === 'post-return-crossing' ? 200 : peakWall;
    setWall(peakWall, 'wall-before-resume');
    const start = trace.length;
    const callbackCountBefore = callbacks.length;
    api('resume', () => host.resume());
    const resumeEvents = trace.slice(start);
    const wallReads = resumeEvents.filter((e) => e.kind === 'wall-read');
    const expectedReads = policy === 'after' || service === 'idle' ? 1 : 0;
    // This exact count is a property of these pure-reader, non-reentrant source
    // fixtures. It is not asserted as a global API guarantee.
    assert.equal(wallReads.length, expectedReads, `${id}: observation protocol mismatch`);
    for (const e of wallReads) assert.equal(e.value, peakWall);
    assert.equal(callbacks.length, callbackCountBefore, `${id}: callback ran during resume`);
    assert.equal(host.waiting(), expectedWaiting, `${id}: resumption changed entry count before dispatch`);
    const expectedTurnsAtReturn = service === 'running-callback' ? 0 : (service === 'idle' ? (peakWall >= 100 ? 1 : 0) : 1);
    const expectedTimersAtReturn = service === 'idle' && peakWall < 100 ? 1 : 0;
    assert.equal(turns.length, expectedTurnsAtReturn, `${id}: unexpected queued turn count at resume return`);
    assert.equal(timers.size, expectedTimersAtReturn, `${id}: unexpected live timer count at resume return`);
    checkpoint = {
      resumeWallReads: wallReads.map(({ sequence, value, phase }) => ({ sequence, value, phase })),
      callbackIdsBeforeReturn: [...callbacks],
      retainedWallFromPassiveReads: retainedFromReads,
      waitingAtReturn: host.waiting(),
      liveTimersAtReturn: timers.size,
      queuedTurnsAtReturn: turns.length,
      insideRunningCallback: callbackDepth === 1,
    };
    setWall(afterWall, 'wall-after-resume');
    if (withPostWait) {
      api('register-post-wait', () => host.clock.after(0, callback('post-wait')));
      assert.equal(callbacks.length, callbackCountBefore, `${id}: callback ran during post-resume registration`);
      assert.equal(host.waiting(), expectedWaiting + 1, `${id}: post-resume registration did not add one waiting entry`);
    }
  };

  const deliverOpportunity = (ordinal) => withPhase(`delivery-${ordinal}`, () => {
    actions.push({ kind: 'turn-opportunity', ordinal });
    emit('turn-opportunity', { ordinal, available: turns.length > 0 });
    const task = turns.shift();
    if (!task) return;
    emit('turn-delivery-begin', { turnId: task.id });
    task.run();
    emit('turn-delivery-end', { turnId: task.id });
  });

  host = new ClockController({
    monotonic: () => {
      emit('monotonic-read', { value: rawMono });
      return rawMono;
    },
    wall: () => {
      emit('wall-read', { value: wall });
      retainedFromReads = retainedFromReads === undefined ? wall : Math.max(retainedFromReads, wall);
      return wall;
    },
    timer: (ms, run) => {
      assert(Number.isFinite(ms) && ms > 0 && ms <= 0x7fffffff, `${id}: invalid host delay`);
      const timerId = ++timerSequence;
      timers.set(timerId, { ms, run });
      peakLiveTimers = Math.max(peakLiveTimers, timers.size);
      assert(timers.size <= 1, `${id}: more than one live timer`);
      emit('timer-register', { timerId, ms });
      return () => {
        emit('timer-cancel', { timerId, wasLive: timers.has(timerId) });
        timers.delete(timerId);
      };
    },
    turn: (run) => {
      const turnId = ++turnSequence;
      turns.push({ id: turnId, run });
      peakQueuedTurns = Math.max(peakQueuedTurns, turns.length);
      assert(turns.length <= 1, `${id}: more than one queued turn`);
      emit('turn-register', { turnId });
    },
  });

  try {
    api('register-deadline', () => host.clock.until(100, callback('deadline')));
    assert.equal(retainedFromReads, 0);
    assert.equal(host.waiting(), 1);
    assert.equal(turns.length, 0);
    if (service !== 'idle') {
      const cancel = api('register-wait', () => host.clock.after(0,
        callback('wait', service === 'running-callback' ? pulse : undefined)));
      if (service === 'cancelled-turn') api('cancel-wait', cancel);
    }
    if (service === 'running-callback') deliverOpportunity(0);
    else pulse();
    assert(checkpoint, `${id}: no resumption checkpoint recorded`);
    // Four fixed opportunities are offered in each paired execution. Sources do
    // not advance, and no host timer is delivered. Empty opportunities do nothing.
    for (let ordinal = 1; ordinal <= 4; ordinal++) deliverOpportunity(ordinal);
    assert.equal(turns.length, 0, `${id}: fixed delivery horizon was insufficient`);

    const expectsPreReturnAdmission = (history === 'persistent-crossing' || history === 'transient-crossing')
      && (policy === 'after' || service === 'idle');
    const expectsDeferredAdmission = history === 'post-return-crossing'
      || (history === 'persistent-crossing' && !expectsPreReturnAdmission);
    const expectsDeadline = expectsPreReturnAdmission || expectsDeferredAdmission;
    const expectedCallbacks = service === 'live-turn' || service === 'running-callback' ? ['wait'] : [];
    if (withPostWait) {
      if (expectsPreReturnAdmission) expectedCallbacks.push('deadline', 'post-wait');
      else {
        expectedCallbacks.push('post-wait');
        if (expectsDeferredAdmission) expectedCallbacks.push('deadline');
      }
    } else if (expectsDeadline) {
      expectedCallbacks.push('deadline');
    }
    assert.deepEqual(callbacks, expectedCallbacks, `${id}: callback outcome mismatch`);
    assert.equal(host.waiting(), expectsDeadline ? 0 : 1);
    assert.equal(timers.size, expectsDeadline ? 0 : 1);

    const beforeProbe = {
      callbackIds: [...callbacks],
      waiting: host.waiting(),
      liveTimers: timers.size,
      queuedTurns: turns.length,
      retainedWallFromPassiveReads: retainedFromReads,
    };
    const sourceTraceAtDiscrimination = trace
      .filter((e) => e.kind === 'wall-read' || e.kind === 'monotonic-read')
      .map(({ kind, phase, value }) => ({ kind, phase, value }));
    // Only now is a public wall reading requested. An unresolved target is 100,
    // and every remaining unresolved case currently offers 0 or 50, so this
    // probe cannot supply a missing reaching observation. Check that premise.
    if (beforeProbe.waiting > 0) assert(wall < 100);
    const expectedRetained = retainedFromReads;
    const finalNow = api('post-outcome-observation', () => host.clock.now());
    assert.equal(finalNow, expectedRetained);
    assert.deepEqual(callbacks, beforeProbe.callbackIds);
    assert.equal(host.waiting(), beforeProbe.waiting);
    assert.equal(turns.length, beforeProbe.queuedTurns);
    assert.equal(timers.size, beforeProbe.liveTimers);
    const sourceActions = [...actions];
    api('close', () => host.close());
    assert.equal(host.waiting(), 0);
    assert.equal(timers.size, 0);
    assert.equal(turns.length, 0);

    return {
      id, policy, profile, service, history,
      target: 100, rawMonotonic: rawMono,
      checkpoint,
      outcome: { ...beforeProbe, publicWallAfterOutcome: finalNow },
      resources: { peakLiveTimers, peakQueuedTurns, finalWaiting: host.waiting(), finalLiveTimers: timers.size, finalQueuedTurns: turns.length },
      sourceActions,
      sourceTraceAtDiscrimination,
      trace,
      checksPassed: true,
    };
  } finally {
    // Failure cleanup does not alter the recorded successful result.
    host.close();
  }
}

await mkdir(out, { recursive: true });
const sources = {};
const controllers = {};
for (const policy of ['before', 'after']) {
  const root = roots[policy];
  const identity = checkedGitIdentity(root, revisions[policy]);
  sources[policy] = { expectedRevision: revisions[policy], identity, files: {} };
  controllers[policy] = {};
  for (const path of ['src/deadline-clock/clock.ts', 'src/exact-clock/clock.ts', 'src/exact-clock/exact.ts']) {
    const bytes = await readFile(join(root, path));
    sources[policy].files[path] = { sha256: hash(bytes), bytes: bytes.length };
  }
  for (const profile of profiles) {
    controllers[policy][profile] = (await import(pathToFileURL(join(root, 'src', profile, 'clock.ts')).href)).ClockController;
  }
}

const executions = [];
const pairs = [];
for (const profile of profiles) {
  for (const service of services) {
    for (const history of histories) {
      const before = executeCase(controllers.before[profile], 'before', profile, service, history);
      const after = executeCase(controllers.after[profile], 'after', profile, service, history);
      assert.deepEqual(before.sourceActions, after.sourceActions,
        `${profile}/${service}/${history}: externally prescribed calls or source changes differ`);
      executions.push(before, after);
      const outcomeEqual = JSON.stringify(before.outcome) === JSON.stringify(after.outcome);
      const sourceReadTraceEqual = JSON.stringify(before.sourceTraceAtDiscrimination) === JSON.stringify(after.sourceTraceAtDiscrimination);
      const expectedDifference = history === 'transient-crossing' && service !== 'idle';
      assert.equal(!outcomeEqual, expectedDifference);
      pairs.push({
        id: `${profile}/${service}/${history}`, profile, service, history,
        before: before.id, after: after.id,
        samePrescribedActionsAndSourceChanges: true,
        sourceReadTraceEqual,
        outcomeEqual,
        beforeCallbacks: before.outcome.callbackIds,
        afterCallbacks: after.outcome.callbackIds,
        beforeWaiting: before.outcome.waiting,
        afterWaiting: after.outcome.waiting,
        beforeWall: before.outcome.publicWallAfterOutcome,
        afterWall: after.outcome.publicWallAfterOutcome,
      });
    }
  }
}
assert.equal(executions.length, 48);
assert.equal(pairs.length, 24);
assert.equal(pairs.filter((p) => !p.outcomeEqual).length, 6);
assert.equal(pairs.filter((p) => !p.sourceReadTraceEqual).length, 18);
// The same trace can be checked against a stronger checkpoint obligation. This
// deliberate negative control is a monitor calibration, not another execution
// or a claim that the former implementation violated its own contract.
const checkpointCalibration = {
  beforeTracesSatisfyingNewCheckpoint: executions.filter((e) => e.policy === 'before' && e.checkpoint.resumeWallReads.length > 0).length,
  beforeTracesRejectedByNewCheckpoint: executions.filter((e) => e.policy === 'before' && e.checkpoint.resumeWallReads.length === 0).length,
  afterTracesSatisfyingNewCheckpoint: executions.filter((e) => e.policy === 'after' && e.checkpoint.resumeWallReads.length > 0).length,
};
assert.deepEqual(checkpointCalibration, {
  beforeTracesSatisfyingNewCheckpoint: 6,
  beforeTracesRejectedByNewCheckpoint: 18,
  afterTracesSatisfyingNewCheckpoint: 24,
});
const summary = {
  executions: executions.length,
  pairedCases: pairs.length,
  profiles,
  serviceStates: services,
  wallHistories: histories,
  allExecutionAssertionsPassed: true,
  pairsWithDifferentSourceReadTraces: pairs.filter((p) => !p.sourceReadTraceEqual).length,
  pairsWithDifferentOutcomes: pairs.filter((p) => !p.outcomeEqual).length,
  differingPairs: pairs.filter((p) => !p.outcomeEqual).map((p) => p.id),
  deadlineCallbacks: executions.reduce((n, e) => n + Number(e.outcome.callbackIds.includes('deadline')), 0),
  durationCallbacks: executions.reduce((n, e) => n + Number(e.outcome.callbackIds.includes('wait')), 0),
  pendingDeadlinesAtFixedHorizon: executions.reduce((n, e) => n + e.outcome.waiting, 0),
  maximumLiveTimers: Math.max(...executions.map((e) => e.resources.peakLiveTimers)),
  maximumQueuedTurns: Math.max(...executions.map((e) => e.resources.peakQueuedTurns)),
  allResourcesRetiredAfterClose: executions.every((e) => e.resources.finalWaiting === 0 && e.resources.finalLiveTimers === 0 && e.resources.finalQueuedTurns === 0),
  checkpointCalibration,
};
const results = { schemaVersion: 1, study: 'resumption-observation-policy', summary, pairs, executions };
const resultsText = `${JSON.stringify(results, null, 2)}\n`;
const summaryText = `${JSON.stringify(summary, null, 2)}\n`;
await writeFile(join(out, 'results.json'), resultsText);
await writeFile(join(out, 'summary.json'), summaryText);

// Companion post-v3.5 admission-order supplement: keeps the 48-execution primary
// matrix and its results.json / summary.json outputs intact, while adding an
// immediate post-resume() after(0, 'post-wait') competitor across four wall
// histories (including a post-return-crossing negative control) so checkpoint
// calibration tests both reading wall time AND admitting reached deadlines
// before resume() returns.
const admissionExecutions = [];
const admissionPairs = [];
for (const profile of profiles) {
  for (const service of services) {
    for (const history of admissionHistories) {
      const before = executeCase(controllers.before[profile], 'before', profile, service, history, { withPostWait: true });
      const after = executeCase(controllers.after[profile], 'after', profile, service, history, { withPostWait: true });
      assert.deepEqual(before.sourceActions, after.sourceActions,
        `${profile}/${service}/${history}/post-wait: externally prescribed calls or source changes differ`);
      admissionExecutions.push(before, after);
      const outcomeEqual = JSON.stringify(before.outcome) === JSON.stringify(after.outcome);
      const sourceReadTraceEqual = JSON.stringify(before.sourceTraceAtDiscrimination) === JSON.stringify(after.sourceTraceAtDiscrimination);
      const expectedDifference = (history === 'transient-crossing' || history === 'persistent-crossing') && service !== 'idle';
      assert.equal(!outcomeEqual, expectedDifference);
      admissionPairs.push({
        id: `${profile}/${service}/${history}`, profile, service, history,
        before: before.id, after: after.id,
        samePrescribedActionsAndSourceChanges: true,
        sourceReadTraceEqual,
        outcomeEqual,
        beforeCallbacks: before.outcome.callbackIds,
        afterCallbacks: after.outcome.callbackIds,
        beforeWaiting: before.outcome.waiting,
        afterWaiting: after.outcome.waiting,
        beforeWall: before.outcome.publicWallAfterOutcome,
        afterWall: after.outcome.publicWallAfterOutcome,
      });
    }
  }
}
assert.equal(admissionExecutions.length, 64);
assert.equal(admissionPairs.length, 32);
assert.equal(admissionPairs.filter((p) => !p.outcomeEqual).length, 12);
assert.equal(admissionPairs.filter((p) => !p.sourceReadTraceEqual).length, 24);

const isCrossingHistory = (h) => h === 'persistent-crossing' || h === 'transient-crossing';
const hasCrossingPreReturnAdmission = (e) => {
  const deadlineIdx = e.outcome.callbackIds.indexOf('deadline');
  const postWaitIdx = e.outcome.callbackIds.indexOf('post-wait');
  return deadlineIdx !== -1 && postWaitIdx !== -1 && deadlineIdx < postWaitIdx;
};
const satisfiesReadAndAdmitCheckpoint = (e) => {
  const reads = e.checkpoint.resumeWallReads;
  if (reads.length === 0) return false;
  if (e.checkpoint.callbackIdsBeforeReturn.length !== (e.service === 'running-callback' ? 1 : 0)) return false;
  const deadlineIdx = e.outcome.callbackIds.indexOf('deadline');
  const postWaitIdx = e.outcome.callbackIds.indexOf('post-wait');
  if (isCrossingHistory(e.history)) {
    return reads.some((r) => r.value >= e.target) && deadlineIdx !== -1 && postWaitIdx !== -1 && deadlineIdx < postWaitIdx && e.outcome.waiting === 0;
  }
  if (e.history === 'post-return-crossing') {
    return reads.every((r) => r.value < e.target) && postWaitIdx !== -1 && deadlineIdx !== -1 && postWaitIdx < deadlineIdx && e.outcome.waiting === 0;
  }
  if (e.history === 'below-target') {
    return reads.every((r) => r.value < e.target) && deadlineIdx === -1 && postWaitIdx !== -1 && e.outcome.waiting === 1;
  }
  return false;
};

const admissionCheckpointCalibration = {
  beforeTracesSatisfyingReadAndAdmitCheckpoint: admissionExecutions.filter((e) => e.policy === 'before' && satisfiesReadAndAdmitCheckpoint(e)).length,
  beforeTracesRejectedByReadAndAdmitCheckpoint: admissionExecutions.filter((e) => e.policy === 'before' && !satisfiesReadAndAdmitCheckpoint(e)).length,
  afterTracesSatisfyingReadAndAdmitCheckpoint: admissionExecutions.filter((e) => e.policy === 'after' && satisfiesReadAndAdmitCheckpoint(e)).length,
  afterTracesRejectedByReadAndAdmitCheckpoint: admissionExecutions.filter((e) => e.policy === 'after' && !satisfiesReadAndAdmitCheckpoint(e)).length,
  beforeCrossingTracesWithPreReturnAdmissionOrder: admissionExecutions.filter((e) => e.policy === 'before' && isCrossingHistory(e.history) && hasCrossingPreReturnAdmission(e)).length,
  beforeCrossingTracesMissingOrDelayedAdmission: admissionExecutions.filter((e) => e.policy === 'before' && isCrossingHistory(e.history) && !hasCrossingPreReturnAdmission(e)).length,
  afterCrossingTracesWithPreReturnAdmissionOrder: admissionExecutions.filter((e) => e.policy === 'after' && isCrossingHistory(e.history) && hasCrossingPreReturnAdmission(e)).length,
  afterCrossingTracesMissingOrDelayedAdmission: admissionExecutions.filter((e) => e.policy === 'after' && isCrossingHistory(e.history) && !hasCrossingPreReturnAdmission(e)).length,
  postReturnCrossingControlsWithPostWaitFirst: admissionExecutions.filter((e) => {
    if (e.history !== 'post-return-crossing') return false;
    const deadlineIdx = e.outcome.callbackIds.indexOf('deadline');
    const postWaitIdx = e.outcome.callbackIds.indexOf('post-wait');
    return postWaitIdx !== -1 && deadlineIdx !== -1 && postWaitIdx < deadlineIdx;
  }).length,
};
assert.deepEqual(admissionCheckpointCalibration, {
  beforeTracesSatisfyingReadAndAdmitCheckpoint: 8,
  beforeTracesRejectedByReadAndAdmitCheckpoint: 24,
  afterTracesSatisfyingReadAndAdmitCheckpoint: 32,
  afterTracesRejectedByReadAndAdmitCheckpoint: 0,
  beforeCrossingTracesWithPreReturnAdmissionOrder: 4,
  beforeCrossingTracesMissingOrDelayedAdmission: 12,
  afterCrossingTracesWithPreReturnAdmissionOrder: 16,
  afterCrossingTracesMissingOrDelayedAdmission: 0,
  postReturnCrossingControlsWithPostWaitFirst: 16,
});

const admissionOrderSummary = {
  executions: admissionExecutions.length,
  pairedCases: admissionPairs.length,
  profiles,
  serviceStates: services,
  wallHistories: admissionHistories,
  allExecutionAssertionsPassed: true,
  pairsWithDifferentSourceReadTraces: admissionPairs.filter((p) => !p.sourceReadTraceEqual).length,
  pairsWithDifferentOutcomes: admissionPairs.filter((p) => !p.outcomeEqual).length,
  differingPairs: admissionPairs.filter((p) => !p.outcomeEqual).map((p) => p.id),
  deadlineCallbacks: admissionExecutions.reduce((n, e) => n + Number(e.outcome.callbackIds.includes('deadline')), 0),
  postWaitCallbacks: admissionExecutions.reduce((n, e) => n + Number(e.outcome.callbackIds.includes('post-wait')), 0),
  durationCallbacks: admissionExecutions.reduce((n, e) => n + Number(e.outcome.callbackIds.includes('wait')), 0),
  pendingDeadlinesAtFixedHorizon: admissionExecutions.reduce((n, e) => n + e.outcome.waiting, 0),
  maximumLiveTimers: Math.max(...admissionExecutions.map((e) => e.resources.peakLiveTimers)),
  maximumQueuedTurns: Math.max(...admissionExecutions.map((e) => e.resources.peakQueuedTurns)),
  allResourcesRetiredAfterClose: admissionExecutions.every((e) => e.resources.finalWaiting === 0 && e.resources.finalLiveTimers === 0 && e.resources.finalQueuedTurns === 0),
  checkpointCalibration: admissionCheckpointCalibration,
};
const admissionOrderResults = {
  schemaVersion: 1,
  study: 'resumption-admission-order-supplement',
  summary: admissionOrderSummary,
  pairs: admissionPairs,
  executions: admissionExecutions,
};
const admissionResultsText = `${JSON.stringify(admissionOrderResults, null, 2)}\n`;
const admissionSummaryText = `${JSON.stringify(admissionOrderSummary, null, 2)}\n`;
await writeFile(join(out, 'admission-order-results.json'), admissionResultsText);
await writeFile(join(out, 'admission-order-summary.json'), admissionSummaryText);

const scriptPath = new URL(import.meta.url);
const scriptBytes = await readFile(scriptPath);
const manifest = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  study: 'resumption-observation-policy',
  sources,
  environment: { node: process.version, v8: process.versions.v8, platform: process.platform, arch: process.arch, kernel: os.release() },
  commandTemplate: 'node experiments/scripts/r-resumption-observations.mjs BEFORE_CHECKOUT AFTER_CHECKOUT OUTPUT_DIRECTORY',
  invocation: { cwd: process.cwd(), argv: process.argv },
  script: { path: 'experiments/scripts/r-resumption-observations.mjs', sha256: hash(scriptBytes) },
  outputs: {
    'results.json': { sha256: hash(resultsText) },
    'summary.json': { sha256: hash(summaryText) },
    'admission-order-results.json': { sha256: hash(admissionResultsText) },
    'admission-order-summary.json': { sha256: hash(admissionSummaryText) },
  },
  design: {
    profileCount: 2, serviceStateCount: 4, wallHistoryCount: 3, policyCount: 2,
    uniquePairedCases: 24, primaryExecutions: 48,
    sourceInterface: 'ordinary Number ClockSources only; raw monotonic remains zero',
    lifecycle: 'one actual zero-span suspend/resume pulse per execution',
    delivery: 'fixed deferred turn opportunities; no source advancement and no timer delivery',
    observer: 'passive source-reader event recording; one public now() probe only after outcome discrimination',
    calibration: 'stronger checkpoint monitor applied to recorded traces; no added execution count',
    admissionOrderSupplement: {
      profileCount: 2, serviceStateCount: 4, wallHistoryCount: 4, policyCount: 2,
      uniquePairedCases: 32, companionExecutions: 64,
      probe: 'immediate post-resume() after(0, "post-wait") competitor after wall-after-resume transition',
      calibration: 'requires both resume() wall observation and pre-return FIFO deadline admission ahead of post-wait on crossing histories, with post-return-crossing as a negative control',
    },
  },
  limitations: [
    'Finite deterministic cases; not exhaustive over source histories, callbacks, or controller states.',
    'Both revisions are the same library lineage; this is an isolated policy comparison, not independent-implementation replication.',
    'No promises, native host jitter, browser runtime, non-finite source samples, source-hook reentry, or positive suspended duration are exercised by this study.',
    'At-most-one resource observations concern injected live timer handles and queued turn wrappers within these fixtures.',
    'Primary 48-execution traces establish reaching observations and subsequent dispatch without adding a post-resume registration (matching the frozen v3.5 archive); the companion 64-execution admission-order supplement establishes pre-return admission via black-box FIFO ordering against an immediate post-resume after(0) competitor. Private heap membership is not inspected directly.',
    'The exact resume read count is asserted only for these side-effect-free source fixtures, not as a global production guarantee.',
    'Neither observation policy reconstructs unobserved wall history or guarantees physical accuracy.',
  ],
};
await writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify({ ...summary, admissionOrderSupplement: admissionOrderSummary }, null, 2));
