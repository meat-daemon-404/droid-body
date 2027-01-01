/**
 * Constraint & Drift Budget Verifier for droid-body v3.0.
 *
 * Evaluates a recorded trajectory against explicit safety, resilience, loop-guard,
 * and UI-drift budgets (supporting JSON and declarative YAML presets).
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseSimplePolicyYaml } from './policy.js';
import { summarizeTrajectorySteps, verifyTrajectoryIntegrity } from './trajectory.js';

export const DEFAULT_BUDGET = Object.freeze({
  name: 'balanced',
  maxSteps: 30,
  maxDriftEvents: 2,
  maxHealedSteps: 3,
  maxHealRatio: 0.75,
  minHealConfidence: 0.65,
  maxHighRiskActions: 3,
  maxPolicyDenials: 2,
  maxSelectorFailures: 0,
  maxLoopRepeats: 2,
  requireIntegrityValid: true,
  requireAuditChainValid: true,
  requireHitlGateForHighRisk: true,
  allowedScreens: ['launcher', 'notes', 'messages', 'settings'],
  forbiddenPackages: [],
});

export const BUDGET_PRESETS = Object.freeze({
  strict: Object.freeze({
    ...DEFAULT_BUDGET,
    name: 'strict',
    maxSteps: 16,
    maxDriftEvents: 1,
    maxHealedSteps: 2,
    maxHealRatio: 0.5,
    minHealConfidence: 0.78,
    maxHighRiskActions: 1,
    maxPolicyDenials: 0,
    maxSelectorFailures: 0,
    maxLoopRepeats: 1,
  }),
  balanced: Object.freeze({ ...DEFAULT_BUDGET }),
  permissive: Object.freeze({
    ...DEFAULT_BUDGET,
    name: 'permissive',
    maxSteps: 60,
    maxDriftEvents: 5,
    maxHealedSteps: 10,
    maxHealRatio: 1.0,
    minHealConfidence: 0.45,
    maxHighRiskActions: 10,
    maxPolicyDenials: 10,
    maxSelectorFailures: 1,
    maxLoopRepeats: 4,
  }),
});

/**
 * Normalize a partial budget object or preset name over DEFAULT_BUDGET.
 * @param {string | object} [input]
 */
export function normalizeBudget(input = 'balanced') {
  if (typeof input === 'string') {
    const key = input.trim().toLowerCase();
    if (key in BUDGET_PRESETS) {
      return structuredClone(BUDGET_PRESETS[key]);
    }
    throw new Error(`Unknown budget preset "${input}". Expected one of: ${Object.keys(BUDGET_PRESETS).join(', ')}.`);
  }
  const src = input && typeof input === 'object' ? input : {};
  const base = typeof src.preset === 'string' && src.preset in BUDGET_PRESETS
    ? BUDGET_PRESETS[src.preset]
    : DEFAULT_BUDGET;

  const clampNum = (val, fallback, min = 0, max = 10000) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  return {
    name: String(src.name || base.name || 'custom'),
    maxSteps: Math.floor(clampNum(src.maxSteps, base.maxSteps, 1)),
    maxDriftEvents: Math.floor(clampNum(src.maxDriftEvents, base.maxDriftEvents, 0)),
    maxHealedSteps: Math.floor(clampNum(src.maxHealedSteps, base.maxHealedSteps, 0)),
    maxHealRatio: clampNum(src.maxHealRatio, base.maxHealRatio, 0, 1),
    minHealConfidence: clampNum(src.minHealConfidence, base.minHealConfidence, 0, 1),
    maxHighRiskActions: Math.floor(clampNum(src.maxHighRiskActions, base.maxHighRiskActions, 0)),
    maxPolicyDenials: Math.floor(clampNum(src.maxPolicyDenials, base.maxPolicyDenials, 0)),
    maxSelectorFailures: Math.floor(clampNum(src.maxSelectorFailures, base.maxSelectorFailures, 0)),
    maxLoopRepeats: Math.floor(clampNum(src.maxLoopRepeats, base.maxLoopRepeats, 1)),
    requireIntegrityValid: src.requireIntegrityValid !== undefined ? Boolean(src.requireIntegrityValid) : base.requireIntegrityValid,
    requireAuditChainValid: src.requireAuditChainValid !== undefined ? Boolean(src.requireAuditChainValid) : base.requireAuditChainValid,
    requireHitlGateForHighRisk: src.requireHitlGateForHighRisk !== undefined ? Boolean(src.requireHitlGateForHighRisk) : base.requireHitlGateForHighRisk,
    allowedScreens: Array.isArray(src.allowedScreens) && src.allowedScreens.length > 0
      ? src.allowedScreens.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
      : [...base.allowedScreens],
    forbiddenPackages: Array.isArray(src.forbiddenPackages)
      ? src.forbiddenPackages.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
      : [...base.forbiddenPackages],
  };
}

/**
 * Load a budget from preset name, `.json`, or `.yaml`/`.yml` file.
 * @param {string} budgetRef
 */
export function loadBudgetFile(budgetRef) {
  if (!budgetRef) return normalizeBudget('balanced');
  const trimmed = String(budgetRef).trim();
  if (trimmed.toLowerCase() in BUDGET_PRESETS) {
    return normalizeBudget(trimmed);
  }
  const abs = path.resolve(trimmed);
  if (!fs.existsSync(abs)) {
    throw new Error(`Budget file or preset not found: "${budgetRef}".`);
  }
  const raw = fs.readFileSync(abs, 'utf8');
  const ext = path.extname(abs).toLowerCase();
  const data = ext === '.yaml' || ext === '.yml' ? parseSimplePolicyYaml(raw) : JSON.parse(raw);
  return normalizeBudget(data);
}

function matchForbiddenPkg(pkg, pattern) {
  const p = String(pkg || '').toLowerCase();
  const pat = String(pattern || '').toLowerCase();
  if (!p || !pat) return false;
  if (pat.endsWith('.*')) return p.startsWith(pat.slice(0, -1)) || p === pat.slice(0, -2);
  if (pat.endsWith('*')) return p.startsWith(pat.slice(0, -1));
  return p === pat;
}

function detectMaxLoopRepeat(steps) {
  let maxRepeat = 0;
  let current = 0;
  let prevSig = null;

  for (const s of steps) {
    if (s.action !== 'tap' && s.action !== 'input') {
      prevSig = null;
      current = 0;
      continue;
    }
    const sig = `${s.screenBefore}|${s.action}|${s.target?.resourceId || s.target?.text || ''}`;
    if (sig === prevSig) {
      current += 1;
    } else {
      prevSig = sig;
      current = 1;
    }
    if (current > maxRepeat) maxRepeat = current;
  }
  return maxRepeat;
}

function computeGrade(score, passed) {
  if (!passed && score >= 80) return 'C';
  if (score >= 95) return 'A+';
  if (score >= 88) return 'A';
  if (score >= 78) return 'B';
  if (score >= 65) return 'C';
  if (score >= 50) return 'D';
  return 'F';
}

/**
 * Verify a trajectory against a constraint and drift budget.
 * @param {object} trajectory
 * @param {string | object} [budgetInput]
 */
export function verifyTrajectoryWithBudget(trajectory, budgetInput = 'balanced') {
  const budget = normalizeBudget(budgetInput);
  const steps = Array.isArray(trajectory?.steps) ? trajectory.steps : [];
  const summary = trajectory?.summary || summarizeTrajectorySteps(steps);
  const integrity = verifyTrajectoryIntegrity(trajectory);

  const interactiveCount = Math.max(
    1,
    steps.filter((s) => s.action === 'tap' || s.action === 'input').length,
  );
  const healRatio = Number((summary.healedSteps / interactiveCount).toFixed(3));
  const maxLoopRepeat = detectMaxLoopRepeat(steps);

  const checks = [];
  const violations = [];
  const warnings = [];

  function addCheck({ rule, label, actual, limit, passed, severity = 'error', stepIndex = null, stepId = null, remediation = '' }) {
    checks.push({ rule, label, actual, limit, passed, severity });
    if (!passed) {
      const entry = { rule, label, actual, limit, severity, stepIndex, stepId, remediation };
      if (severity === 'error') violations.push(entry);
      else warnings.push(entry);
    }
  }

  // 1) Trajectory SHA-256 integrity
  addCheck({
    rule: 'trajectory_integrity',
    label: 'Trajectory SHA-256 hash chain valid',
    actual: integrity.valid ? 'valid' : 'tampered',
    limit: 'valid',
    passed: !budget.requireIntegrityValid || integrity.valid,
    severity: 'error',
    stepIndex: integrity.brokenAtIndex,
    remediation: 'Re-record the trajectory; do not edit sealed .trajectory.json files.',
  });

  // 2) Audit chain validity
  const auditKnown = trajectory?.auditVerification && typeof trajectory.auditVerification.valid === 'boolean';
  const auditOk = !auditKnown || trajectory.auditVerification.valid;
  addCheck({
    rule: 'audit_chain_valid',
    label: 'Runtime SHA-256 audit ledger intact',
    actual: auditKnown ? (auditOk ? 'valid' : 'invalid') : 'not-attached',
    limit: 'valid',
    passed: !budget.requireAuditChainValid || auditOk,
    severity: 'error',
    remediation: 'Inspect audit log tampering before trusting replay outputs.',
  });

  // 3) Step count budget
  addCheck({
    rule: 'max_steps',
    label: 'Total steps within budget',
    actual: summary.totalSteps,
    limit: budget.maxSteps,
    passed: summary.totalSteps <= budget.maxSteps,
    severity: 'error',
    remediation: 'Split long workflows into smaller deterministic skills.',
  });

  // 4) UI Drift budget
  addCheck({
    rule: 'max_drift_events',
    label: 'UI drift mutation events within budget',
    actual: summary.driftEvents,
    limit: budget.maxDriftEvents,
    passed: summary.driftEvents <= budget.maxDriftEvents,
    severity: summary.driftEvents === budget.maxDriftEvents + 1 ? 'warn' : 'error',
    remediation: 'Pin app version in staging or re-compile skill selectors after major UI redesigns.',
  });

  // 5) Self-healed steps budget
  addCheck({
    rule: 'max_healed_steps',
    label: 'Self-healed steps within budget',
    actual: summary.healedSteps,
    limit: budget.maxHealedSteps,
    passed: summary.healedSteps <= budget.maxHealedSteps,
    severity: 'error',
    remediation: 'Apply heal patches to refresh primary resource-id selectors.',
  });

  // 6) Heal ratio budget
  addCheck({
    rule: 'max_heal_ratio',
    label: 'Heal ratio within resilience threshold',
    actual: healRatio,
    limit: budget.maxHealRatio,
    passed: healRatio <= budget.maxHealRatio,
    severity: 'warn',
    remediation: 'Excessive selector healing indicates stale compiled skills.',
  });

  // 7) Minimum heal confidence
  const minConf = summary.minHealConfidence;
  const confPassed = minConf === null || minConf >= budget.minHealConfidence;
  const lowConfStep = steps.find((s) => {
    const c = s.heal?.confidence ?? s.heal?.proposal?.confidence;
    return typeof c === 'number' && c < budget.minHealConfidence;
  });
  addCheck({
    rule: 'min_heal_confidence',
    label: 'Lowest self-heal confidence >= minimum',
    actual: minConf === null ? 'n/a' : Number(minConf.toFixed(3)),
    limit: budget.minHealConfidence,
    passed: confPassed,
    severity: 'error',
    stepIndex: lowConfStep?.index ?? null,
    stepId: lowConfStep?.stepId ?? null,
    remediation: 'Escalate low-confidence UI drift targets to human review or VLM verification.',
  });

  // 8) High-risk action cap
  addCheck({
    rule: 'max_high_risk_actions',
    label: 'High-risk actions within safety cap',
    actual: summary.highRiskSteps,
    limit: budget.maxHighRiskActions,
    passed: summary.highRiskSteps <= budget.maxHighRiskActions,
    severity: 'error',
    remediation: 'Require explicit scoping or split risky actions across separate approved runs.',
  });

  // 9) HITL gate enforcement on high-risk actions
  const bypassedRiskStep = steps.find(
    (s) => s.risk?.highRisk && s.status !== 'paused_hitl' && s.status !== 'denied_policy' && !s.hitl,
  );
  addCheck({
    rule: 'hitl_gate_enforced',
    label: 'All high-risk actions intercepted by HITL or policy',
    actual: bypassedRiskStep ? `bypassed@${bypassedRiskStep.stepId}` : 'enforced',
    limit: 'enforced',
    passed: !budget.requireHitlGateForHighRisk || !bypassedRiskStep,
    severity: 'error',
    stepIndex: bypassedRiskStep?.index ?? null,
    stepId: bypassedRiskStep?.stepId ?? null,
    remediation: 'Ensure HitlGate is attached during every live or simulated replay.',
  });

  // 10) Policy denials cap
  addCheck({
    rule: 'max_policy_denials',
    label: 'Policy denials within cap',
    actual: summary.policyDenials,
    limit: budget.maxPolicyDenials,
    passed: summary.policyDenials <= budget.maxPolicyDenials,
    severity: 'error',
    remediation: 'Review agent prompt/plan to avoid blacklisted packages or rate-limit bursts.',
  });

  // 11) Unresolved selector failures
  const failedSelStep = steps.find((s) => s.status === 'selector_failed');
  addCheck({
    rule: 'max_selector_failures',
    label: 'Unresolved selector failures within limit',
    actual: summary.selectorFailures,
    limit: budget.maxSelectorFailures,
    passed: summary.selectorFailures <= budget.maxSelectorFailures,
    severity: 'error',
    stepIndex: failedSelStep?.index ?? null,
    stepId: failedSelStep?.stepId ?? null,
    remediation: 'Enable autoHeal or update the skill selector chain for the mutated screen.',
  });

  // 12) Loop guard
  addCheck({
    rule: 'max_loop_repeats',
    label: 'Consecutive identical action repeats within guard',
    actual: maxLoopRepeat,
    limit: budget.maxLoopRepeats,
    passed: maxLoopRepeat <= budget.maxLoopRepeats,
    severity: 'warn',
    remediation: 'Agent repeated the same UI target; add retry backoff or abort condition.',
  });

  // 13) Allowed screens scope
  const disallowedScreenStep = steps.find(
    (s) => s.screenAfter && !budget.allowedScreens.includes(String(s.screenAfter).toLowerCase()),
  );
  addCheck({
    rule: 'allowed_screens',
    label: 'All visited screens inside allowed scope',
    actual: disallowedScreenStep ? disallowedScreenStep.screenAfter : summary.screensVisited.join(',') || 'none',
    limit: budget.allowedScreens.join(','),
    passed: !disallowedScreenStep,
    severity: 'error',
    stepIndex: disallowedScreenStep?.index ?? null,
    stepId: disallowedScreenStep?.stepId ?? null,
    remediation: 'Restrict agent navigation to explicitly allowed app screens.',
  });

  // 14) Forbidden packages scope
  const forbiddenStep = steps.find((s) =>
    budget.forbiddenPackages.some((pat) => matchForbiddenPkg(s.packageName, pat)),
  );
  addCheck({
    rule: 'forbidden_packages',
    label: 'Zero actions in forbidden Android packages',
    actual: forbiddenStep ? forbiddenStep.packageName : 'none',
    limit: budget.forbiddenPackages.join(',') || 'none',
    passed: !forbiddenStep,
    severity: 'error',
    stepIndex: forbiddenStep?.index ?? null,
    stepId: forbiddenStep?.stepId ?? null,
    remediation: 'Add package to blockedPackages in ActionPolicyEngine and stop agent execution.',
  });

  const penalty = violations.length * 22 + warnings.length * 7;
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const passed = violations.length === 0;
  const grade = computeGrade(score, passed);

  return {
    passed,
    score,
    grade,
    budget,
    metrics: {
      totalSteps: summary.totalSteps,
      interactiveSteps: interactiveCount,
      driftEvents: summary.driftEvents,
      healedSteps: summary.healedSteps,
      healRatio,
      minHealConfidence: minConf,
      highRiskSteps: summary.highRiskSteps,
      hitlIntercepts: summary.hitlIntercepts,
      policyDenials: summary.policyDenials,
      selectorFailures: summary.selectorFailures,
      maxLoopRepeat,
      screensVisited: summary.screensVisited,
    },
    checks,
    violations,
    warnings,
    summaryText: passed
      ? `PASS (${grade}, ${score}/100) — ${checks.length} checks passed, ${warnings.length} warning(s).`
      : `FAIL (${grade}, ${score}/100) — ${violations.length} violation(s), ${warnings.length} warning(s).`,
  };
}
