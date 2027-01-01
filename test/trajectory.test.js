import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TRAJECTORY_SCHEMA,
  TrajectoryRecorder,
  computeStateDiff,
  diffTrajectories,
  loadTrajectoryFile,
  replayTrajectory,
  saveTrajectoryFile,
  verifyTrajectoryIntegrity,
} from '../src/core/trajectory.js';
import { AndroidWorldSimulator } from '../src/core/world_sim.js';

test('TrajectoryRecorder seals steps with SHA-256 hash chain and root digest', () => {
  let t = 0;
  const rec = new TrajectoryRecorder({
    name: 'unit-chain',
    scenario: 'custom',
    seed: 12,
    now: () => `2026-12-30T10:00:0${t++}Z`,
  });
  rec.recordStep({
    stepId: 's1',
    action: 'tap',
    screenBefore: 'launcher',
    screenAfter: 'notes',
    status: 'executed',
    stateDiff: [{ field: 'notes', before: 'array(2)', after: 'array(3)', kind: 'grew' }],
  });
  rec.recordStep({
    stepId: 's2',
    action: 'drift',
    screenBefore: 'notes',
    screenAfter: 'notes',
    uiVersionBefore: 'v1',
    uiVersionAfter: 'v2',
    driftEvent: { fromVersion: 'v1', toVersion: 'v2' },
    status: 'executed',
  });
  const traj = rec.finalize({ auditVerification: { valid: true, totalEntries: 2 } });
  assert.equal(traj.schema, TRAJECTORY_SCHEMA);
  assert.equal(traj.steps.length, 2);
  assert.equal(traj.steps[1].prevStepHash, traj.steps[0].stepHash);
  assert.equal(verifyTrajectoryIntegrity(traj).valid, true);
});

test('verifyTrajectoryIntegrity catches tampered step, broken headHash, and bad root digest', () => {
  const rec = new TrajectoryRecorder({ name: 'tamper-test', seed: 1 });
  rec.recordStep({ stepId: 's1', action: 'tap', status: 'executed' });
  rec.recordStep({ stepId: 's2', action: 'tap', status: 'executed' });
  const base = rec.finalize();

  const tamperedStep = structuredClone(base);
  tamperedStep.steps[0].status = 'denied_policy';
  const r1 = verifyTrajectoryIntegrity(tamperedStep);
  assert.equal(r1.valid, false);
  assert.equal(r1.brokenAtIndex, 0);

  const badHead = structuredClone(base);
  badHead.headHash = 'f'.repeat(64);
  assert.equal(verifyTrajectoryIntegrity(badHead).valid, false);

  const badDigest = structuredClone(base);
  badDigest.trajectoryHash = 'a'.repeat(64);
  assert.equal(verifyTrajectoryIntegrity(badDigest).valid, false);
});

test('computeStateDiff ignores volatile toast/lastAction and summarizes array changes', () => {
  const diff = computeStateDiff(
    { toast: 'old', lastAction: 'a', notes: [1, 2], planTier: 'Free' },
    { toast: 'new', lastAction: 'b', notes: [1, 2, 3], planTier: 'Pro' },
  );
  assert.deepEqual(diff, [
    { field: 'notes', before: 'array(2)', after: 'array(3)', kind: 'grew' },
    { field: 'planTier', before: 'Free', after: 'Pro', kind: 'changed' },
  ]);
});

test('saveTrajectoryFile and loadTrajectoryFile round-trip atomically', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-traj-'));
  try {
    const file = path.join(tmpDir, 'nested', 'run.trajectory.json');
    const rec = new TrajectoryRecorder({ name: 'disk-test', seed: 9 });
    rec.recordStep({ stepId: 's1', action: 'navigate', screenAfter: 'notes' });
    const traj = rec.finalize();
    saveTrajectoryFile(file, traj);
    const loaded = loadTrajectoryFile(file);
    assert.equal(loaded.trajectoryHash, traj.trajectoryHash);
    assert.equal(verifyTrajectoryIntegrity(loaded).valid, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('replayTrajectory achieves 100% deterministic parity on happy-release and ui-drift-resilience', async () => {
  const happy = await new AndroidWorldSimulator({ seed: 11 }).run('happy-release');
  const happyParity = await replayTrajectory({ trajectory: happy.trajectory });
  assert.equal(happyParity.deterministic, true);
  assert.equal(happyParity.parityScore, 100);
  assert.equal(happyParity.auditValid, true);

  const drift = await new AndroidWorldSimulator({ seed: 42 }).run('ui-drift-resilience');
  const driftParity = await replayTrajectory({ trajectory: drift.trajectory, autoHeal: true });
  assert.equal(driftParity.deterministic, true);
  assert.equal(driftParity.parityScore, 100);
  assert.equal(driftParity.divergedSteps, 0);
  assert.equal(driftParity.finalUiVersion, 'v2');
});

test('replayTrajectory refuses tampered trajectories', async () => {
  const sim = await new AndroidWorldSimulator({ seed: 3 }).run('happy-release');
  const bad = structuredClone(sim.trajectory);
  bad.steps[0].screenAfter = 'settings';
  await assert.rejects(() => replayTrajectory({ trajectory: bad }), /invalid trajectory/i);
});

test('diffTrajectories accurately compares baseline vs drift trajectories', async () => {
  const happy = await new AndroidWorldSimulator({ seed: 1 }).run('happy-release');
  const drift = await new AndroidWorldSimulator({ seed: 1 }).run('ui-drift-resilience');
  const diff = diffTrajectories(happy.trajectory, drift.trajectory);
  assert.equal(diff.identicalHashes, false);
  assert.equal(diff.driftDelta, 1);
  assert.ok(diff.healedDelta >= 2);
  assert.ok(diff.stepDiffCount >= 1);
});
