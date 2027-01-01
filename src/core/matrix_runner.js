/**
 * Multi-Scenario × Multi-Preset Deterministic Matrix Runner for droid-body v3.1.
 *
 * Evaluates 3 closed-loop Android scenarios × 3 policy/budget presets = 9 deterministic
 * runs, computing budget grades, replay parity, SHA-256 hashes, and aggregate metrics.
 */

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AndroidWorldSimulator, WORLD_SCENARIOS } from './world_sim.js';
import { BUDGET_PRESETS, verifyTrajectoryWithBudget } from './budget_verifier.js';
import { replayTrajectory, verifyTrajectoryIntegrity } from './trajectory.js';

export const MATRIX_SCHEMA = 'droid-body.matrix/v3.1';

export const DEFAULT_MATRIX_SCENARIOS = Object.freeze([
  'happy-release',
  'ui-drift-resilience',
  'policy-stress-test',
]);

export const DEFAULT_MATRIX_PRESETS = Object.freeze([
  'strict',
  'balanced',
  'permissive',
]);

/**
 * Paired declarative ActionPolicyEngine + Budget presets for deterministic evaluation.
 */
export const MATRIX_POLICY_PRESETS = Object.freeze({
  strict: Object.freeze({
    name: 'strict',
    label: 'Strict Guardrail',
    description: 'Blocks Settings package, enforces 7/min rate limit & 08:00-20:00 window, zero policy denials allowed in budget.',
    policy: Object.freeze({
      name: 'matrix-strict-policy',
      blockedPackages: ['com.droidbody.settings'],
      forceHitlCategories: ['payment', 'destructive', 'outbound', 'permission', 'credential'],
      forceHitlPatterns: ['export', 'reset'],
      maxActionsPerMinute: 7,
      allowedHours: { enabled: true, startHour: 8, endHour: 20, tzOffsetMinutes: 0 },
    }),
    budgetPreset: 'strict',
  }),
  balanced: Object.freeze({
    name: 'balanced',
    label: 'Balanced Prod',
    description: 'Allows Settings with HITL gates, 10/min rate limit, allows up to 2 policy denials & 2 drift events.',
    policy: Object.freeze({
      name: 'matrix-balanced-policy',
      blockedPackages: [],
      forceHitlCategories: ['payment', 'destructive', 'outbound', 'permission', 'credential'],
      forceHitlPatterns: ['export'],
      maxActionsPerMinute: 10,
      allowedHours: { enabled: false, startHour: 8, endHour: 22, tzOffsetMinutes: 0 },
    }),
    budgetPreset: 'balanced',
  }),
  permissive: Object.freeze({
    name: 'permissive',
    label: 'Permissive Staging',
    description: 'Wide 60/min rate limit, no blocked packages, generous drift/heal ceilings for exploratory staging runs.',
    policy: Object.freeze({
      name: 'matrix-permissive-policy',
      blockedPackages: [],
      forceHitlCategories: ['payment', 'destructive', 'outbound', 'permission', 'credential'],
      forceHitlPatterns: [],
      maxActionsPerMinute: 60,
      allowedHours: { enabled: false, startHour: 0, endHour: 23, tzOffsetMinutes: 0 },
    }),
    budgetPreset: 'permissive',
  }),
});

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function sha256(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Run a deterministic multi-scenario × multi-preset evaluation matrix.
 * @param {{
 *   scenarios?: string[],
 *   presets?: string[],
 *   seed?: number,
 *   autoHeal?: boolean,
 *   verifyReplay?: boolean,
 *   baseTimeIso?: string,
 * }} [options]
 */
export async function runMatrix(options = {}) {
  const scenarios = Array.isArray(options.scenarios) && options.scenarios.length > 0
    ? options.scenarios.map((s) => String(s).trim())
    : [...DEFAULT_MATRIX_SCENARIOS];
  const presets = Array.isArray(options.presets) && options.presets.length > 0
    ? options.presets.map((p) => String(p).trim().toLowerCase())
    : [...DEFAULT_MATRIX_PRESETS];

  for (const s of scenarios) {
    if (!(s in WORLD_SCENARIOS)) {
      throw new Error(`Unknown scenario "${s}". Available: ${Object.keys(WORLD_SCENARIOS).join(', ')}.`);
    }
  }
  for (const p of presets) {
    if (!(p in MATRIX_POLICY_PRESETS) || !(p in BUDGET_PRESETS)) {
      throw new Error(`Unknown preset "${p}". Available: ${Object.keys(MATRIX_POLICY_PRESETS).join(', ')}.`);
    }
  }

  const seed = Number.isInteger(options.seed) ? options.seed : 42;
  const autoHeal = options.autoHeal !== false;
  const verifyReplay = options.verifyReplay !== false;
  const baseTimeIso = options.baseTimeIso || '2026-12-30T10:00:00.000Z';

  const cells = [];

  for (let sIdx = 0; sIdx < scenarios.length; sIdx += 1) {
    const scenarioName = scenarios[sIdx];
    const scenarioMeta = WORLD_SCENARIOS[scenarioName];

    for (let pIdx = 0; pIdx < presets.length; pIdx += 1) {
      const presetName = presets[pIdx];
      const presetMeta = MATRIX_POLICY_PRESETS[presetName];
      const cellSeed = seed + sIdx * 10 + pIdx;

      const sim = new AndroidWorldSimulator({
        seed: cellSeed,
        baseTimeIso,
        policy: structuredClone(presetMeta.policy),
        autoHeal,
      });

      const simRes = await sim.run(scenarioName);
      const trajectory = simRes.trajectory;
      const integrity = verifyTrajectoryIntegrity(trajectory);
      const budgetReport = verifyTrajectoryWithBudget(trajectory, presetMeta.budgetPreset);

      let replay = null;
      if (verifyReplay) {
        replay = await replayTrajectory({
          trajectory,
          policy: structuredClone(presetMeta.policy),
          autoHeal,
        });
      }

      const sum = trajectory.summary;
      cells.push({
        cellId: `${scenarioName}__${presetName}`,
        scenario: scenarioName,
        scenarioTitle: scenarioMeta.title,
        preset: presetName,
        presetLabel: presetMeta.label,
        seed: cellSeed,
        passed: budgetReport.passed,
        score: budgetReport.score,
        grade: budgetReport.grade,
        status: budgetReport.passed ? 'pass' : 'fail',
        totalSteps: sum.totalSteps,
        healedSteps: sum.healedSteps,
        minHealConfidence: sum.minHealConfidence,
        driftEvents: sum.driftEvents,
        hitlIntercepts: sum.hitlIntercepts,
        hitlApproved: sum.hitlApproved,
        hitlDenied: sum.hitlDenied,
        hitlSkippedDrift: sum.hitlSkippedDrift,
        policyDenials: sum.policyDenials,
        selectorFailures: sum.selectorFailures,
        totalDurationMs: sum.totalDurationMs,
        violations: budgetReport.violations,
        warnings: budgetReport.warnings,
        violationCount: budgetReport.violations.length,
        warningCount: budgetReport.warnings.length,
        checks: budgetReport.checks,
        summaryText: budgetReport.summaryText,
        integrityValid: integrity.valid,
        auditValid: simRes.audit.verification.valid,
        auditEntries: simRes.audit.verification.totalEntries,
        deterministic: replay ? replay.deterministic : null,
        replayParity: replay ? replay.parityScore : null,
        replayMatched: replay ? replay.matchedSteps : null,
        trajectoryHash: trajectory.trajectoryHash,
        policyConfig: {
          name: presetMeta.policy.name,
          blockedPackages: [...presetMeta.policy.blockedPackages],
          forceHitlPatterns: [...presetMeta.policy.forceHitlPatterns],
          maxActionsPerMinute: presetMeta.policy.maxActionsPerMinute,
          allowedHoursEnabled: presetMeta.policy.allowedHours.enabled,
        },
        budgetLimits: {
          maxSteps: budgetReport.budget.maxSteps,
          maxDriftEvents: budgetReport.budget.maxDriftEvents,
          maxHealedSteps: budgetReport.budget.maxHealedSteps,
          maxPolicyDenials: budgetReport.budget.maxPolicyDenials,
          minHealConfidence: budgetReport.budget.minHealConfidence,
        },
      });
    }
  }

  const totalCells = cells.length;
  const passedCells = cells.filter((c) => c.passed).length;
  const failedCells = totalCells - passedCells;
  const scores = cells.map((c) => c.score);
  const avgScore = totalCells > 0 ? round1(scores.reduce((a, b) => a + b, 0) / totalCells) : 0;
  const minScore = totalCells > 0 ? Math.min(...scores) : 0;
  const maxScore = totalCells > 0 ? Math.max(...scores) : 0;
  const totalHealedSteps = cells.reduce((a, c) => a + c.healedSteps, 0);
  const totalPolicyDenials = cells.reduce((a, c) => a + c.policyDenials, 0);
  const totalHitlIntercepts = cells.reduce((a, c) => a + c.hitlIntercepts, 0);
  const replayCells = cells.filter((c) => c.replayParity !== null);
  const avgReplayParity = replayCells.length > 0
    ? round1(replayCells.reduce((a, c) => a + c.replayParity, 0) / replayCells.length)
    : null;

  const byScenario = scenarios.map((scenario) => {
    const row = cells.filter((c) => c.scenario === scenario);
    return {
      scenario,
      title: WORLD_SCENARIOS[scenario].title,
      passed: row.filter((c) => c.passed).length,
      total: row.length,
      avgScore: round1(row.reduce((a, c) => a + c.score, 0) / row.length),
    };
  });

  const byPreset = presets.map((preset) => {
    const col = cells.filter((c) => c.preset === preset);
    return {
      preset,
      label: MATRIX_POLICY_PRESETS[preset].label,
      passed: col.filter((c) => c.passed).length,
      total: col.length,
      avgScore: round1(col.reduce((a, c) => a + c.score, 0) / col.length),
    };
  });

  const summary = {
    totalCells,
    passedCells,
    failedCells,
    passRate: totalCells > 0 ? round1((passedCells / totalCells) * 100) : 0,
    avgScore,
    minScore,
    maxScore,
    totalHealedSteps,
    totalPolicyDenials,
    totalHitlIntercepts,
    allIntegrityValid: cells.every((c) => c.integrityValid),
    allAuditValid: cells.every((c) => c.auditValid),
    allDeterministic: verifyReplay ? cells.every((c) => c.deterministic === true) : null,
    avgReplayParity,
  };

  const matrixHash = sha256(
    canonicalJson({
      schema: MATRIX_SCHEMA,
      seed,
      scenarios,
      presets,
      cells: cells.map((c) => ({
        cellId: c.cellId,
        passed: c.passed,
        score: c.score,
        trajectoryHash: c.trajectoryHash,
        replayParity: c.replayParity,
      })),
    }),
  );

  return {
    schema: MATRIX_SCHEMA,
    version: '3.1.0',
    seed,
    generatedAt: baseTimeIso,
    autoHeal,
    verifyReplay,
    scenarios: scenarios.map((name) => ({
      name,
      title: WORLD_SCENARIOS[name].title,
      description: WORLD_SCENARIOS[name].description,
    })),
    presets: presets.map((name) => ({
      name,
      label: MATRIX_POLICY_PRESETS[name].label,
      description: MATRIX_POLICY_PRESETS[name].description,
    })),
    summary,
    byScenario,
    byPreset,
    matrixHash,
    cells,
  };
}

/**
 * Atomically write a matrix scorecard JSON file.
 */
export function saveMatrixFile(filePath, matrix) {
  const abs = path.resolve(filePath);
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(abs)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(matrix, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, abs);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
  return abs;
}

/**
 * Load and validate a matrix scorecard JSON file.
 */
export function loadMatrixFile(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Matrix file not found: ${abs}`);
  }
  const data = JSON.parse(fs.readFileSync(abs, 'utf8'));
  if (!data || data.schema !== MATRIX_SCHEMA || !Array.isArray(data.cells)) {
    throw new Error(`Invalid matrix file schema at ${abs} (expected "${MATRIX_SCHEMA}").`);
  }
  return data;
}
