import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AndroidWorldSimulator,
  createSeededRng,
  listWorldScenarios,
} from '../src/core/world_sim.js';
import { verifyTrajectoryIntegrity } from '../src/core/trajectory.js';

test('createSeededRng produces identical deterministic sequences per seed', () => {
  const a = createSeededRng(1337);
  const b = createSeededRng(1337);
  const c = createSeededRng(1338);
  const seqA = [a(), a(), a(), a()];
  const seqB = [b(), b(), b(), b()];
  const seqC = [c(), c(), c(), c()];
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  assert.ok(seqA.every((n) => n >= 0 && n < 1));
});

test('listWorldScenarios exposes all 3 built-in closed-loop scenarios', () => {
  const names = listWorldScenarios().map((s) => s.name);
  assert.deepEqual(names, ['happy-release', 'ui-drift-resilience', 'policy-stress-test']);
});

test('AndroidWorldSimulator happy-release runs cleanly with valid integrity and audit chain', async () => {
  const sim = new AndroidWorldSimulator({ seed: 7 });
  const res = await sim.run('happy-release');
  assert.equal(verifyTrajectoryIntegrity(res.trajectory).valid, true);
  assert.equal(res.audit.verification.valid, true);
  assert.equal(res.trajectory.summary.driftEvents, 0);
  assert.equal(res.trajectory.summary.healedSteps, 0);
  assert.equal(res.trajectory.summary.hitlIntercepts, 1);
  assert.equal(res.trajectory.summary.hitlApproved, 1);
  assert.equal(res.trajectory.summary.selectorFailures, 0);
  assert.equal(res.trajectory.finalState.messagesCount, 3);
});

test('AndroidWorldSimulator ui-drift-resilience mutates v1->v2 and self-heals broken selectors', async () => {
  const sim = new AndroidWorldSimulator({ seed: 42 });
  const res = await sim.run('ui-drift-resilience');
  assert.equal(verifyTrajectoryIntegrity(res.trajectory).valid, true);
  assert.equal(res.audit.verification.valid, true);
  assert.equal(res.trajectory.summary.driftEvents, 1);
  assert.ok(res.trajectory.summary.healedSteps >= 2, `Expected >=2 healed steps, got ${res.trajectory.summary.healedSteps}`);
  assert.ok(res.trajectory.summary.minHealConfidence >= 0.65);
  assert.equal(res.trajectory.summary.selectorFailures, 0);
  assert.equal(res.trajectory.finalState.uiVersion, 'v2');
  const healedStep = res.trajectory.steps.find((s) => s.heal?.healed);
  assert.ok(healedStep.heal.diffProof.length === 5);
  assert.ok(healedStep.viewportNodes.length >= 5);
});

test('AndroidWorldSimulator policy-stress-test covers blacklist denial, rate limit, and late-approval drift skip', async () => {
  const sim = new AndroidWorldSimulator({ seed: 99 });
  const res = await sim.run('policy-stress-test');
  assert.equal(verifyTrajectoryIntegrity(res.trajectory).valid, true);
  assert.equal(res.audit.verification.valid, true);
  assert.ok(res.trajectory.summary.policyDenials >= 2);
  assert.equal(res.trajectory.summary.hitlSkippedDrift, 1);
  const eventTypes = res.audit.entries.map((e) => e.eventType);
  assert.ok(eventTypes.includes('POLICY_DENIED'));
  assert.ok(eventTypes.includes('POLICY_RATE_LIMITED'));
  assert.ok(eventTypes.includes('HITL_SKIPPED_DRIFT'));
});

test('AndroidWorldSimulator produces bit-identical trajectory hashes for identical seed and scenario', async () => {
  const run1 = await new AndroidWorldSimulator({ seed: 2027 }).run('ui-drift-resilience');
  const run2 = await new AndroidWorldSimulator({ seed: 2027 }).run('ui-drift-resilience');
  assert.equal(run1.trajectory.trajectoryHash, run2.trajectory.trajectoryHash);
  assert.equal(run1.trajectory.headHash, run2.trajectory.headHash);
  assert.deepEqual(run1.trajectory.summary, run2.trajectory.summary);

  const runDiffSeed = await new AndroidWorldSimulator({ seed: 2028 }).run('ui-drift-resilience');
  assert.equal(runDiffSeed.trajectory.summary.totalSteps, run1.trajectory.summary.totalSteps);
  assert.notEqual(runDiffSeed.trajectory.trajectoryHash, run1.trajectory.trajectoryHash);
});

test('AndroidWorldSimulator rejects unknown scenario names', async () => {
  const sim = new AndroidWorldSimulator({ seed: 1 });
  await assert.rejects(() => sim.run('does-not-exist'), /Unknown scenario/);
});
