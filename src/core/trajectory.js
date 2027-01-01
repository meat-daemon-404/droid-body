/**
 * Deterministic Trajectory Recorder, Integrity Verifier, Replayer, and Diff Utility
 * for droid-body v3.0.
 *
 * Schema: `droid-body.trajectory/v3`
 * Every step carries a SHA-256 hash chain link (`prevStepHash -> stepHash`) and the
 * trajectory carries a canonical root `trajectoryHash` for tamper detection.
 */

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MockAndroidDevice } from './device.js';
import { HitlGate } from './hitl_gate.js';
import { ActionPolicyEngine } from './policy.js';
import { parseUiTreeXml } from './ui_tree.js';
import { proposeHeal } from './healer.js';

export const TRAJECTORY_SCHEMA = 'droid-body.trajectory/v3';
export const TRAJECTORY_GENESIS = '0'.repeat(64);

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

function computeStepHash(prevStepHash, step) {
  const material = {
    index: step.index,
    stepId: step.stepId,
    timestamp: step.timestamp,
    action: step.action,
    screenBefore: step.screenBefore,
    screenAfter: step.screenAfter,
    uiVersionBefore: step.uiVersionBefore,
    uiVersionAfter: step.uiVersionAfter,
    status: step.status,
    strategy: step.strategy ?? null,
    target: step.target ?? null,
    input: step.input ?? null,
    risk: step.risk ?? null,
    policy: step.policy ?? null,
    stateDiff: step.stateDiff ?? [],
  };
  return sha256(`${prevStepHash}|${canonicalJson(material)}`);
}

/**
 * Compute shallow key-level diff between two device state objects.
 * @param {object} before
 * @param {object} after
 */
export function computeStateDiff(before = {}, after = {}) {
  const diffs = [];
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  for (const key of [...keys].sort()) {
    if (key === 'lastAction' || key === 'toast') continue;
    const bVal = before?.[key];
    const aVal = after?.[key];
    if (canonicalJson(bVal) !== canonicalJson(aVal)) {
      if (Array.isArray(bVal) && Array.isArray(aVal)) {
        diffs.push({
          field: key,
          before: `array(${bVal.length})`,
          after: `array(${aVal.length})`,
          kind: aVal.length > bVal.length ? 'grew' : aVal.length < bVal.length ? 'shrank' : 'modified',
        });
      } else {
        diffs.push({
          field: key,
          before: bVal ?? null,
          after: aVal ?? null,
          kind: 'changed',
        });
      }
    }
  }
  return diffs;
}

/**
 * Compact viewport node layout snapshot for offline SVG viewer playback.
 * @param {object} tree
 */
export function compactNodesForSnapshot(tree) {
  return (tree?.nodes || []).map((n) => ({
    id: n.id,
    resourceId: n.resourceId || '',
    text: n.text || '',
    contentDesc: n.contentDesc || '',
    className: n.className || '',
    clickable: Boolean(n.clickable),
    scrollable: Boolean(n.scrollable),
    password: Boolean(n.password),
    depth: n.depth ?? 0,
    bounds: n.bounds,
    center: n.center,
  }));
}

/**
 * Compute summary statistics across recorded trajectory steps.
 * @param {Array<object>} steps
 */
export function summarizeTrajectorySteps(steps = []) {
  const summary = {
    totalSteps: steps.length,
    executedSteps: 0,
    healedSteps: 0,
    driftEvents: 0,
    hitlIntercepts: 0,
    hitlApproved: 0,
    hitlDenied: 0,
    hitlSkippedDrift: 0,
    policyDenials: 0,
    selectorFailures: 0,
    highRiskSteps: 0,
    screensVisited: [],
    packagesVisited: [],
    minHealConfidence: null,
    totalDurationMs: 0,
  };
  const screens = new Set();
  const pkgs = new Set();

  for (const s of steps) {
    if (s.screenBefore) screens.add(s.screenBefore);
    if (s.screenAfter) screens.add(s.screenAfter);
    if (s.packageName) pkgs.add(s.packageName);
    if (typeof s.durationMs === 'number' && Number.isFinite(s.durationMs)) {
      summary.totalDurationMs += s.durationMs;
    }

    if (s.action === 'drift' || s.driftEvent) summary.driftEvents += 1;
    if (s.status === 'executed') summary.executedSteps += 1;
    if (s.status === 'healed_executed' || s.heal?.healed) {
      summary.healedSteps += 1;
      const conf = s.heal?.confidence ?? s.heal?.proposal?.confidence;
      if (typeof conf === 'number') {
        summary.minHealConfidence =
          summary.minHealConfidence === null ? conf : Math.min(summary.minHealConfidence, conf);
      }
    }
    if (s.status === 'paused_hitl' || s.hitl) {
      summary.hitlIntercepts += 1;
      if (s.hitl?.decision === 'approved') summary.hitlApproved += 1;
      if (s.hitl?.decision === 'denied') summary.hitlDenied += 1;
      if (s.hitl?.skippedDrift) summary.hitlSkippedDrift += 1;
    }
    if (s.status === 'denied_policy' || s.policy?.decision === 'deny') summary.policyDenials += 1;
    if (s.status === 'selector_failed') summary.selectorFailures += 1;
    if (s.risk?.highRisk) summary.highRiskSteps += 1;
  }

  summary.screensVisited = [...screens];
  summary.packagesVisited = [...pkgs];
  summary.totalDurationMs = Math.round(summary.totalDurationMs * 100) / 100;
  return summary;
}

/**
 * Deterministic Trajectory Recorder building a SHA-256 chained `.trajectory.json` artifact.
 */
export class TrajectoryRecorder {
  /**
   * @param {{
   *   name?: string,
   *   scenario?: string,
   *   seed?: number,
   *   description?: string,
   *   initialScreen?: string,
   *   initialUiVersion?: 'v1' | 'v2',
   *   policyName?: string,
   *   now?: () => string
   * }} [meta]
   */
  constructor(meta = {}) {
    this.meta = {
      name: String(meta.name || 'unnamed-trajectory'),
      scenario: String(meta.scenario || 'custom'),
      seed: Number.isInteger(meta.seed) ? meta.seed : 0,
      description: String(meta.description || ''),
      initialScreen: meta.initialScreen || 'launcher',
      initialUiVersion: meta.initialUiVersion === 'v2' ? 'v2' : 'v1',
      policyName: meta.policyName || 'default-local-policy',
      createdAt: meta.createdAt || (meta.now ? meta.now() : new Date().toISOString()),
    };
    this.now = meta.now || (() => new Date().toISOString());
    this.steps = [];
  }

  /**
   * Append a single closed-loop step with hash-chain link.
   * @param {object} stepInput
   */
  recordStep(stepInput) {
    const index = this.steps.length;
    const prevStepHash = index > 0 ? this.steps[index - 1].stepHash : TRAJECTORY_GENESIS;
    const step = {
      index,
      stepId: stepInput.stepId || `t-${index + 1}`,
      timestamp: stepInput.timestamp || this.now(),
      durationMs: Number.isFinite(stepInput.durationMs) ? Math.round(stepInput.durationMs * 100) / 100 : 1,
      action: stepInput.action || 'tap',
      description: stepInput.description || '',
      actor: stepInput.actor || 'sim-agent',
      packageName: stepInput.packageName || '',
      screenBefore: stepInput.screenBefore || 'launcher',
      screenAfter: stepInput.screenAfter || stepInput.screenBefore || 'launcher',
      uiVersionBefore: stepInput.uiVersionBefore || 'v1',
      uiVersionAfter: stepInput.uiVersionAfter || stepInput.uiVersionBefore || 'v1',
      status: stepInput.status || 'executed',
      strategy: stepInput.strategy ?? null,
      target: stepInput.target ?? null,
      input: stepInput.input ?? null,
      driftEvent: stepInput.driftEvent ?? null,
      heal: stepInput.heal ?? null,
      policy: stepInput.policy ?? null,
      risk: stepInput.risk ?? null,
      hitl: stepInput.hitl ?? null,
      toast: stepInput.toast ?? null,
      stateDiff: Array.isArray(stepInput.stateDiff) ? stepInput.stateDiff : [],
      viewportNodes: Array.isArray(stepInput.viewportNodes) ? stepInput.viewportNodes : [],
      prevStepHash,
    };
    step.stepHash = computeStepHash(prevStepHash, step);
    this.steps.push(step);
    return step;
  }

  /**
   * Finalize and return the complete signed trajectory object.
   * @param {{ auditVerification?: object | null, finalState?: object | null }} [extra]
   */
  finalize(extra = {}) {
    const summary = summarizeTrajectorySteps(this.steps);
    const headHash = this.steps.length > 0 ? this.steps[this.steps.length - 1].stepHash : TRAJECTORY_GENESIS;
    const trajectory = {
      schema: TRAJECTORY_SCHEMA,
      ...this.meta,
      summary,
      auditVerification: extra.auditVerification ?? null,
      finalState: extra.finalState ?? null,
      headHash,
      trajectoryHash: computeTrajectoryDigest(this.meta, this.steps, headHash),
      steps: this.steps.map((s) => structuredClone(s)),
    };
    return trajectory;
  }
}

function computeTrajectoryDigest(meta, steps, headHash) {
  return sha256(
    canonicalJson({
      schema: TRAJECTORY_SCHEMA,
      name: meta.name,
      scenario: meta.scenario,
      seed: meta.seed,
      initialScreen: meta.initialScreen,
      initialUiVersion: meta.initialUiVersion,
      stepCount: steps.length,
      headHash,
    }),
  );
}

/**
 * Verify schema, step hash-chain links, and root digest of a trajectory object.
 * @param {object} trajectory
 */
export function verifyTrajectoryIntegrity(trajectory) {
  if (!trajectory || typeof trajectory !== 'object') {
    return { valid: false, brokenAtIndex: null, reason: 'Trajectory must be an object.', headHash: null };
  }
  if (trajectory.schema !== TRAJECTORY_SCHEMA) {
    return {
      valid: false,
      brokenAtIndex: null,
      reason: `Unsupported trajectory schema "${trajectory.schema}" (expected "${TRAJECTORY_SCHEMA}").`,
      headHash: null,
    };
  }
  if (!Array.isArray(trajectory.steps)) {
    return { valid: false, brokenAtIndex: null, reason: 'Missing steps array.', headHash: null };
  }

  let expectedPrev = TRAJECTORY_GENESIS;
  for (let i = 0; i < trajectory.steps.length; i += 1) {
    const step = trajectory.steps[i];
    if (!step || typeof step !== 'object') {
      return { valid: false, brokenAtIndex: i, reason: `Step ${i} is not a valid object.`, headHash: expectedPrev };
    }
    if (step.index !== i) {
      return {
        valid: false,
        brokenAtIndex: i,
        reason: `Step index mismatch at position ${i}: found ${step.index}.`,
        headHash: expectedPrev,
      };
    }
    if (step.prevStepHash !== expectedPrev) {
      return {
        valid: false,
        brokenAtIndex: i,
        reason: `prevStepHash mismatch at step ${i}.`,
        headHash: expectedPrev,
      };
    }
    const recomputed = computeStepHash(expectedPrev, step);
    if (recomputed !== step.stepHash) {
      return {
        valid: false,
        brokenAtIndex: i,
        reason: `stepHash tampered at step ${i} (${step.stepId}).`,
        headHash: recomputed,
      };
    }
    expectedPrev = step.stepHash;
  }

  if (trajectory.headHash !== expectedPrev) {
    return {
      valid: false,
      brokenAtIndex: null,
      reason: 'headHash does not match final step hash.',
      headHash: expectedPrev,
    };
  }

  const expectedDigest = computeTrajectoryDigest(
    {
      name: trajectory.name,
      scenario: trajectory.scenario,
      seed: trajectory.seed,
      initialScreen: trajectory.initialScreen,
      initialUiVersion: trajectory.initialUiVersion,
    },
    trajectory.steps,
    expectedPrev,
  );
  if (trajectory.trajectoryHash !== expectedDigest) {
    return {
      valid: false,
      brokenAtIndex: null,
      reason: 'trajectoryHash root digest mismatch.',
      headHash: expectedPrev,
    };
  }

  return {
    valid: true,
    brokenAtIndex: null,
    totalSteps: trajectory.steps.length,
    headHash: expectedPrev,
    trajectoryHash: expectedDigest,
    reason: 'All trajectory step links and root digest verified.',
  };
}

function resolveReplayTarget(tree, target, autoHealEnabled, step) {
  if (!target) return { node: null, strategy: null, heal: null };
  if (target.resourceId) {
    const byRes = tree.nodes.find((n) => n.resourceId === target.resourceId);
    if (byRes) return { node: byRes, strategy: 'resource-id', heal: null };
  }
  if (target.contentDesc) {
    const byDesc = tree.nodes.find((n) => n.contentDesc === target.contentDesc);
    if (byDesc) return { node: byDesc, strategy: 'content-desc', heal: null };
  }
  if (target.text) {
    const byText = tree.nodes.find((n) => n.text === target.text && n.clickable) || tree.nodes.find((n) => n.text === target.text);
    if (byText) return { node: byText, strategy: 'exact-text', heal: null };
  }
  if (autoHealEnabled) {
    return { node: null, strategy: 'needs-heal', heal: { stepId: step.stepId } };
  }
  return { node: null, strategy: null, heal: null };
}

/**
 * Deterministically replay a recorded trajectory in a fresh MockAndroidDevice
 * and return a step-by-step parity report.
 */
export async function replayTrajectory({
  trajectory,
  device = null,
  hitlGate = null,
  policy = null,
  autoHeal = true,
  minHealConfidence = 0.48,
}) {
  const integrity = verifyTrajectoryIntegrity(trajectory);
  if (!integrity.valid) {
    throw new Error(`Cannot replay invalid trajectory: ${integrity.reason}`);
  }

  const simDevice =
    device ||
    new MockAndroidDevice({
      screen: trajectory.initialScreen || 'launcher',
      uiVersion: trajectory.initialUiVersion || 'v1',
    });
  let clockMs = Date.parse(trajectory.createdAt || '2026-12-30T10:00:00.000Z');
  if (!Number.isFinite(clockMs)) clockMs = Date.parse('2026-12-30T10:00:00.000Z');

  const gate = hitlGate || new HitlGate({ now: () => new Date(clockMs).toISOString() });
  const policyEngine = new ActionPolicyEngine(policy || undefined, { nowMs: () => clockMs });

  const stepResults = [];
  const diffs = [];
  let matchedSteps = 0;

  for (const step of trajectory.steps) {
    clockMs += 1000;
    const screenBefore = simDevice.currentScreen;
    const uiBefore = simDevice.uiVersion;
    let status = 'executed';
    let strategy = null;
    let healConfidence = null;

    if (step.action === 'drift') {
      const targetVer = step.driftEvent?.toVersion || step.uiVersionAfter || 'v2';
      simDevice.mutateUiVersion(targetVer);
      status = 'executed';
      strategy = `drift:${uiBefore}->${targetVer}`;
    } else if (step.action === 'navigate') {
      simDevice.navigate(step.screenAfter || 'launcher');
      status = 'executed';
      strategy = 'direct-nav';
    } else if (step.action === 'tap' || step.action === 'input') {
      const tree = parseUiTreeXml(simDevice.dumpUiXml());
      // Use the original (pre-heal) selector when available so UI drift exercises healing again.
      const lookupTarget = step.heal?.originalTarget || step.target;
      let resolved = resolveReplayTarget(tree, lookupTarget, autoHeal, step);
      let node = resolved.node;
      strategy = resolved.strategy;

      if (!node && autoHeal && lookupTarget) {
        const healRes = await proposeHeal({
          step: {
            stepId: step.stepId,
            snapshot: {
              resourceId: lookupTarget.resourceId || '',
              contentDesc: lookupTarget.contentDesc || '',
              text: lookupTarget.text || '',
              className: lookupTarget.className || 'android.widget.Button',
              clickable: lookupTarget.clickable ?? true,
              scrollable: false,
              password: Boolean(lookupTarget.password),
              center: lookupTarget.center || null,
              neighborTexts: lookupTarget.neighborTexts || [],
            },
            selectors: lookupTarget.resourceId ? [{ strategy: 'resource-id', value: lookupTarget.resourceId }] : [],
          },
          tree,
          minConfidence: minHealConfidence,
        });
        if (healRes.healed && healRes.proposal?.targetNode) {
          node = healRes.proposal.targetNode;
          strategy = `healed:${healRes.provider}`;
          healConfidence = healRes.proposal.confidence;
        }
      }

      if (!node) {
        status = 'selector_failed';
      } else {
        const pol = policyEngine.evaluate({
          action: step.action,
          packageName: node.packageName || tree.packageName,
          node,
          input: step.input,
          description: step.description,
        });
        if (pol.decision === 'deny') {
          status = 'denied_policy';
        } else {
          const hitlCheck = gate.evaluate({
            action: step.action,
            node,
            input: step.input,
            description: step.description,
            screen: simDevice.currentScreen,
            actor: step.actor || 'trajectory-replayer',
          });
          if (!hitlCheck.allowed) {
            status = 'paused_hitl';
            if (step.hitl?.decision === 'approved' && !step.hitl?.skippedDrift) {
              gate.approve(hitlCheck.approval.id, { reviewer: 'replay-mirror', note: 'Mirror original approval' });
              if (step.action === 'tap') simDevice.tapNode(node.id);
              else simDevice.inputText(node.id, step.input ?? '');
            } else if (step.hitl?.decision === 'denied') {
              gate.deny(hitlCheck.approval.id, { reviewer: 'replay-mirror', note: 'Mirror original denial' });
            }
          } else {
            if (step.action === 'tap') simDevice.tapNode(node.id);
            else simDevice.inputText(node.id, step.input ?? '');
            status = strategy?.startsWith('healed:') ? 'healed_executed' : 'executed';
          }
        }
      }
    } else if (step.action === 'hitl_decide' || step.action === 'resolve_deferred_hitl') {
      // Mirrors late approval/denial checkpoint; drift safety is evaluated directly against live screen/uiVersion.
      status = step.status;
      strategy = 'hitl-checkpoint';
    } else {
      status = 'executed';
      strategy = 'noop';
    }

    const screenAfter = simDevice.currentScreen;
    const uiAfter = simDevice.uiVersion;
    const isMatch =
      screenAfter === step.screenAfter &&
      uiAfter === step.uiVersionAfter &&
      status === step.status;

    if (isMatch) {
      matchedSteps += 1;
    } else {
      diffs.push({
        index: step.index,
        stepId: step.stepId,
        expected: { screenAfter: step.screenAfter, uiVersionAfter: step.uiVersionAfter, status: step.status },
        actual: { screenAfter, uiVersionAfter: uiAfter, status },
      });
    }

    stepResults.push({
      index: step.index,
      stepId: step.stepId,
      action: step.action,
      expectedStatus: step.status,
      actualStatus: status,
      strategy,
      healConfidence,
      screenBefore,
      screenAfter,
      uiVersionAfter: uiAfter,
      matched: isMatch,
    });
  }

  const total = trajectory.steps.length || 1;
  const parityScore = Math.round((matchedSteps / total) * 1000) / 10;

  return {
    trajectoryName: trajectory.name,
    trajectoryHash: trajectory.trajectoryHash,
    integrityValid: integrity.valid,
    totalSteps: trajectory.steps.length,
    matchedSteps,
    divergedSteps: diffs.length,
    parityScore,
    deterministic: diffs.length === 0,
    diffs,
    steps: stepResults,
    auditValid: gate.verifyAuditChain().valid,
    finalScreen: simDevice.currentScreen,
    finalUiVersion: simDevice.uiVersion,
  };
}

/**
 * Compare two recorded trajectories and summarize structural/behavioral deltas.
 */
export function diffTrajectories(baseline, candidate) {
  const bSum = baseline?.summary || summarizeTrajectorySteps(baseline?.steps || []);
  const cSum = candidate?.summary || summarizeTrajectorySteps(candidate?.steps || []);
  const maxLen = Math.max(baseline?.steps?.length || 0, candidate?.steps?.length || 0);
  const stepDiffs = [];

  for (let i = 0; i < maxLen; i += 1) {
    const b = baseline?.steps?.[i] || null;
    const c = candidate?.steps?.[i] || null;
    if (!b || !c || b.action !== c.action || b.status !== c.status || b.screenAfter !== c.screenAfter || b.uiVersionAfter !== c.uiVersionAfter) {
      stepDiffs.push({
        index: i,
        baseline: b ? { stepId: b.stepId, action: b.action, status: b.status, screenAfter: b.screenAfter, uiVersionAfter: b.uiVersionAfter } : null,
        candidate: c ? { stepId: c.stepId, action: c.action, status: c.status, screenAfter: c.screenAfter, uiVersionAfter: c.uiVersionAfter } : null,
      });
    }
  }

  return {
    baselineName: baseline?.name || 'baseline',
    candidateName: candidate?.name || 'candidate',
    identicalHashes: Boolean(baseline?.trajectoryHash && baseline.trajectoryHash === candidate?.trajectoryHash),
    stepCountDelta: (candidate?.steps?.length || 0) - (baseline?.steps?.length || 0),
    healedDelta: cSum.healedSteps - bSum.healedSteps,
    driftDelta: cSum.driftEvents - bSum.driftEvents,
    hitlDelta: cSum.hitlIntercepts - bSum.hitlIntercepts,
    policyDenialDelta: cSum.policyDenials - bSum.policyDenials,
    stepDiffCount: stepDiffs.length,
    stepDiffs,
  };
}

/**
 * Atomically write a trajectory JSON file.
 */
export function saveTrajectoryFile(filePath, trajectory) {
  const abs = path.resolve(filePath);
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(abs)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(trajectory, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, abs);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
  return abs;
}

/**
 * Read and parse a trajectory JSON file.
 */
export function loadTrajectoryFile(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Trajectory file not found: ${abs}`);
  }
  const data = JSON.parse(fs.readFileSync(abs, 'utf8'));
  return data;
}
