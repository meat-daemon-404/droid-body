import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BUDGET_PRESETS,
  loadBudgetFile,
  normalizeBudget,
  verifyTrajectoryWithBudget,
} from '../src/core/budget_verifier.js';
import { TrajectoryRecorder } from '../src/core/trajectory.js';
import { AndroidWorldSimulator } from '../src/core/world_sim.js';

test('normalizeBudget resolves presets and rejects unknown preset names', () => {
  assert.equal(normalizeBudget('strict').maxPolicyDenials, 0);
  assert.equal(normalizeBudget('balanced').maxDriftEvents, 2);
  assert.equal(normalizeBudget('permissive').maxSteps, 60);
  assert.deepEqual(Object.keys(BUDGET_PRESETS), ['strict', 'balanced', 'permissive']);
  assert.throws(() => normalizeBudget('nonexistent'), /Unknown budget preset/);
});

test('loadBudgetFile parses declarative YAML and JSON budget files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-bdg-'));
  try {
    const yamlPath = path.join(tmpDir, 'budget.yaml');
    fs.writeFileSync(
      yamlPath,
      `
name: ci-gate
maxSteps: 12
maxDriftEvents: 1
minHealConfidence: 0.72
allowedScreens:
  - launcher
  - notes
  - messages
forbiddenPackages:
  - com.bank.*
`,
      'utf8',
    );
    const loaded = loadBudgetFile(yamlPath);
    assert.equal(loaded.name, 'ci-gate');
    assert.equal(loaded.maxSteps, 12);
    assert.equal(loaded.minHealConfidence, 0.72);
    assert.deepEqual(loaded.allowedScreens, ['launcher', 'notes', 'messages']);
    assert.deepEqual(loaded.forbiddenPackages, ['com.bank.*']);

    const jsonPath = path.join(tmpDir, 'budget.json');
    fs.writeFileSync(jsonPath, JSON.stringify({ name: 'json-gate', maxHealedSteps: 1 }), 'utf8');
    assert.equal(loadBudgetFile(jsonPath).maxHealedSteps, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('verifyTrajectoryWithBudget passes happy-release on strict and ui-drift-resilience on balanced', async () => {
  const happy = await new AndroidWorldSimulator({ seed: 10 }).run('happy-release');
  const strictReport = verifyTrajectoryWithBudget(happy.trajectory, 'strict');
  assert.equal(strictReport.passed, true);
  assert.equal(strictReport.violations.length, 0);
  assert.ok(strictReport.score >= 95);

  const drift = await new AndroidWorldSimulator({ seed: 42 }).run('ui-drift-resilience');
  const balReport = verifyTrajectoryWithBudget(drift.trajectory, 'balanced');
  assert.equal(balReport.passed, true);
  assert.equal(balReport.violations.length, 0);
});

test('verifyTrajectoryWithBudget fails policy-stress-test under strict policy-denial budget', async () => {
  const stress = await new AndroidWorldSimulator({ seed: 99 }).run('policy-stress-test');
  const report = verifyTrajectoryWithBudget(stress.trajectory, 'strict');
  assert.equal(report.passed, false);
  const rules = report.violations.map((v) => v.rule);
  assert.ok(rules.includes('max_policy_denials'));
});

test('verifyTrajectoryWithBudget detects low heal confidence, selector failures, and loop repeats', () => {
  const rec = new TrajectoryRecorder({ name: 'drift-overrun', seed: 5 });
  for (let i = 0; i < 3; i += 1) {
    rec.recordStep({
      stepId: `loop-${i}`,
      action: 'tap',
      screenBefore: 'notes',
      screenAfter: 'notes',
      target: { resourceId: 'com.droidbody.notes:id/btn_save_note' },
      status: i === 0 ? 'healed_executed' : 'executed',
      heal: i === 0 ? { healed: true, confidence: 0.42, tier: 'low' } : null,
    });
  }
  rec.recordStep({
    stepId: 'fail-step',
    action: 'tap',
    screenBefore: 'notes',
    screenAfter: 'notes',
    status: 'selector_failed',
  });
  const traj = rec.finalize({ auditVerification: { valid: true } });
  const report = verifyTrajectoryWithBudget(traj, { name: 'tight', minHealConfidence: 0.75, maxLoopRepeats: 2, maxSelectorFailures: 0 });
  assert.equal(report.passed, false);
  const violationRules = report.violations.map((v) => v.rule);
  const warningRules = report.warnings.map((w) => w.rule);
  assert.ok(violationRules.includes('min_heal_confidence'));
  assert.ok(violationRules.includes('max_selector_failures'));
  assert.ok(warningRules.includes('max_loop_repeats'));
});

test('verifyTrajectoryWithBudget detects bypassed HITL high-risk actions and forbidden packages', () => {
  const rec = new TrajectoryRecorder({ name: 'unsafe-run', seed: 2 });
  rec.recordStep({
    stepId: 'bypass-1',
    action: 'tap',
    packageName: 'com.bank.wallet',
    screenBefore: 'settings',
    screenAfter: 'admin_panel',
    status: 'executed',
    risk: { highRisk: true, severity: 'critical', categories: ['payment'] },
  });
  const traj = rec.finalize({ auditVerification: { valid: false } });
  const report = verifyTrajectoryWithBudget(traj, {
    allowedScreens: ['launcher', 'messages'],
    forbiddenPackages: ['com.bank.*'],
  });
  assert.equal(report.passed, false);
  const rules = report.violations.map((v) => v.rule);
  assert.ok(rules.includes('audit_chain_valid'));
  assert.ok(rules.includes('hitl_gate_enforced'));
  assert.ok(rules.includes('allowed_screens'));
  assert.ok(rules.includes('forbidden_packages'));
  assert.equal(report.grade, 'F');
});

test('verifyTrajectoryWithBudget flags tampered trajectories immediately', async () => {
  const sim = await new AndroidWorldSimulator({ seed: 42 }).run('happy-release');
  const tampered = structuredClone(sim.trajectory);
  tampered.steps[1].input = 'injected';
  const report = verifyTrajectoryWithBudget(tampered, 'balanced');
  assert.equal(report.passed, false);
  assert.ok(report.violations.some((v) => v.rule === 'trajectory_integrity'));
});
