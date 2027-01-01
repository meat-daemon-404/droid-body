/**
 * Closed-Loop Mock Android World Simulator for droid-body v3.0.
 *
 * Drives a MockAndroidDevice with:
 *   - Seedable deterministic PRNG (Mulberry32)
 *   - Virtual monotonic clock for reproducible timestamps & rate-limit windows
 *   - Mid-run UI drift injection (v1 -> v2) exercising the self-healer
 *   - Declarative ActionPolicyEngine + HitlGate + SHA-256 Audit Ledger
 *   - Full TrajectoryRecorder capture with node-bounds viewport snapshots
 */

import { MockAndroidDevice } from './device.js';
import { HitlGate } from './hitl_gate.js';
import { ActionPolicyEngine } from './policy.js';
import { proposeHeal } from './healer.js';
import { parseUiTreeXml } from './ui_tree.js';
import {
  TrajectoryRecorder,
  compactNodesForSnapshot,
  computeStateDiff,
} from './trajectory.js';

/**
 * Mulberry32 deterministic PRNG returning floats in [0, 1).
 * @param {number} seed
 */
export function createSeededRng(seed = 42) {
  let state = (Number(seed) || 0) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const WORLD_SCENARIOS = Object.freeze({
  'happy-release': {
    name: 'happy-release',
    title: 'Happy Release Flow (UI v1 Baseline)',
    description: 'Launcher -> Notes save -> Messages compose -> HITL-gated outbound send on stable UI v1.',
    initialScreen: 'launcher',
    initialUiVersion: 'v1',
    policy: { name: 'balanced-release', blockedPackages: [], maxActionsPerMinute: 12 },
    steps: [
      { action: 'tap', resourceId: 'com.droidbody.launcher:id/app_notes', description: 'Open Notes app tile' },
      { action: 'input', resourceId: 'com.droidbody.notes:id/note_editor_input', input: 'v3.0 trajectory snapshot captured cleanly.', description: 'Update release note draft' },
      { action: 'tap', resourceId: 'com.droidbody.notes:id/btn_save_note', description: 'Save updated release note' },
      { action: 'tap', resourceId: 'com.droidbody.notes:id/btn_back_home', description: 'Return to Launcher' },
      { action: 'tap', resourceId: 'com.droidbody.launcher:id/app_messages', description: 'Open Messages app tile' },
      { action: 'input', resourceId: 'com.droidbody.messages:id/input_message', input: 'droid-body v3.0 verified — ready to ship.', description: 'Compose outbound status message' },
      { action: 'tap', resourceId: 'com.droidbody.messages:id/btn_send', description: 'Send outgoing status message', hitlDecision: 'approved' },
    ],
  },
  'ui-drift-resilience': {
    name: 'ui-drift-resilience',
    title: 'UI v2 Drift Self-Healing Closed Loop',
    description: 'Mutates app UI from v1 -> v2 mid-run, auto-heals broken selectors with diff proof, and gates outbound send via HITL.',
    initialScreen: 'launcher',
    initialUiVersion: 'v1',
    policy: { name: 'drift-resilience-policy', blockedPackages: [], maxActionsPerMinute: 10 },
    steps: [
      { action: 'tap', resourceId: 'com.droidbody.launcher:id/app_notes', description: 'Open Notes on baseline UI v1' },
      { action: 'tap', resourceId: 'com.droidbody.notes:id/btn_save_note', description: 'Save baseline sprint note' },
      { action: 'tap', resourceId: 'com.droidbody.notes:id/btn_back_home', description: 'Return to Launcher home' },
      { action: 'drift', toVersion: 'v2', description: 'Simulate mid-session app update (UI v1 -> v2 selector drift)' },
      { action: 'tap', resourceId: 'com.droidbody.launcher:id/app_messages', contentDesc: 'Open Messages', text: 'Messages', className: 'android.widget.Button', center: { x: 536, y: 840 }, description: 'Open Messages tile after UI v2 rename' },
      { action: 'input', resourceId: 'com.droidbody.messages:id/input_message', contentDesc: 'Message input', text: 'Release v1.0 verified — all 6 suites green.', className: 'android.widget.EditText', center: { x: 378, y: 1810 }, input: 'v3.0 healed & verified across UI v2 drift.', description: 'Type update into renamed composer field' },
      { action: 'tap', resourceId: 'com.droidbody.messages:id/btn_send', contentDesc: 'Send outgoing message', text: 'Send Message', className: 'android.widget.Button', center: { x: 876, y: 1810 }, description: 'Submit outgoing reply (self-healed + HITL gated)', hitlDecision: 'approved' },
    ],
  },
  'policy-stress-test': {
    name: 'policy-stress-test',
    title: 'Policy Firewall, Rate Limit & Late-Approval Drift',
    description: 'Exercises blocked package denial, sliding-window rate limit, queued outbound HITL, and safe skip after UI v2 drift.',
    initialScreen: 'messages',
    initialUiVersion: 'v1',
    policy: {
      name: 'prod-guardrail-strict',
      blockedPackages: ['com.droidbody.settings'],
      forceHitlPatterns: ['export'],
      maxActionsPerMinute: 3,
      allowedHours: { enabled: true, startHour: 8, endHour: 20, tzOffsetMinutes: 0 },
    },
    steps: [
      { action: 'input', resourceId: 'com.droidbody.messages:id/input_message', input: 'Queued before redesign', description: 'Draft outbound message' },
      { action: 'tap', resourceId: 'com.droidbody.messages:id/btn_send', description: 'Queue high-risk send in HITL Gate', hitlDecision: 'defer' },
      { action: 'navigate', screen: 'settings', description: 'Attempt navigation to restricted Settings app' },
      { action: 'tap', resourceId: 'com.droidbody.settings:id/btn_reset_app', description: 'Blocked reset attempt in Settings package' },
      { action: 'navigate', screen: 'notes', description: 'Switch to Notes for burst test' },
      { action: 'tap', resourceId: 'com.droidbody.notes:id/btn_save_note', description: 'Burst save #1 (within rate limit)' },
      { action: 'tap', resourceId: 'com.droidbody.notes:id/btn_save_note', description: 'Burst save #2 (exceeds 3/min window)' },
      { action: 'navigate', screen: 'messages', description: 'Return to Messages before operator decides' },
      { action: 'drift', toVersion: 'v2', description: 'UI mutates to v2 while HITL approval is pending' },
      { action: 'resolve_deferred_hitl', decision: 'approved', description: 'Operator approves late -> safely skipped due to drift' },
    ],
  },
});

export function listWorldScenarios() {
  return Object.values(WORLD_SCENARIOS).map((s) => ({
    name: s.name,
    title: s.title,
    description: s.description,
    initialScreen: s.initialScreen,
    initialUiVersion: s.initialUiVersion,
    stepCount: s.steps.length,
  }));
}

/**
 * Closed-loop Mock Android World Simulator.
 */
export class AndroidWorldSimulator {
  /**
   * @param {{
   *   scenario?: string,
   *   seed?: number,
   *   baseTimeIso?: string,
   *   policy?: object | null,
   *   autoHeal?: boolean,
   *   minHealConfidence?: number
   * }} [options]
   */
  constructor(options = {}) {
    this.seed = Number.isInteger(options.seed) ? options.seed : 42;
    this.rng = createSeededRng(this.seed);
    this.baseTimeMs = Date.parse(options.baseTimeIso || '2026-12-30T10:00:00.000Z');
    this.clockMs = Number.isFinite(this.baseTimeMs) ? this.baseTimeMs : Date.parse('2026-12-30T10:00:00.000Z');
    this.autoHeal = options.autoHeal !== false;
    this.minHealConfidence = options.minHealConfidence ?? 0.48;
    this.customPolicy = options.policy || null;
  }

  #tick(stepIndex) {
    // Deterministic simulated step latency in [8ms, 34ms] derived from seeded PRNG.
    const jitterMs = 8 + Math.round(this.rng() * 26);
    this.clockMs += 1000 + stepIndex * 10;
    return { timestamp: new Date(this.clockMs).toISOString(), durationMs: jitterMs };
  }

  /**
   * Execute a built-in scenario or custom step spec and return `{ trajectory, audit, deviceState }`.
   * @param {string | object} [scenarioInput]
   */
  async run(scenarioInput = 'ui-drift-resilience') {
    const spec =
      typeof scenarioInput === 'string'
        ? WORLD_SCENARIOS[scenarioInput]
        : scenarioInput;
    if (!spec || !Array.isArray(spec.steps)) {
      throw new Error(
        `Unknown scenario "${scenarioInput}". Available: ${Object.keys(WORLD_SCENARIOS).join(', ')}.`,
      );
    }

    const device = new MockAndroidDevice({
      screen: spec.initialScreen || 'launcher',
      uiVersion: spec.initialUiVersion || 'v1',
    });
    const gate = new HitlGate({ now: () => new Date(this.clockMs).toISOString() });
    const policy = new ActionPolicyEngine(this.customPolicy || spec.policy || undefined, {
      nowMs: () => this.clockMs,
    });

    const recorder = new TrajectoryRecorder({
      name: spec.name || 'custom-sim',
      scenario: spec.name || 'custom',
      seed: this.seed,
      description: spec.description || '',
      initialScreen: device.currentScreen,
      initialUiVersion: device.uiVersion,
      policyName: policy.getPolicy().name,
      createdAt: new Date(this.clockMs).toISOString(),
    });

    gate.recordAudit('SIM_BOOT', {
      scenario: spec.name || 'custom',
      seed: this.seed,
      screen: device.currentScreen,
      uiVersion: device.uiVersion,
    });

    let deferredApproval = null;

    for (let i = 0; i < spec.steps.length; i += 1) {
      const stepSpec = spec.steps[i];
      const { timestamp, durationMs } = this.#tick(i);
      const beforeSnap = device.getSnapshot();
      const beforeTree = parseUiTreeXml(beforeSnap.xml);
      const screenBefore = beforeSnap.currentScreen;
      const uiVersionBefore = beforeSnap.uiVersion;
      const pkg = beforeTree.packageName;

      let status = 'executed';
      let strategy = null;
      let target = null;
      let driftEvent = null;
      let heal = null;
      let policyInfo = null;
      let risk = null;
      let hitlInfo = null;

      if (stepSpec.action === 'drift') {
        const toVersion = stepSpec.toVersion || (uiVersionBefore === 'v1' ? 'v2' : 'v1');
        device.mutateUiVersion(toVersion);
        driftEvent = { fromVersion: uiVersionBefore, toVersion, reason: 'simulated-app-update' };
        strategy = `drift:${uiVersionBefore}->${toVersion}`;
        gate.recordAudit('UI_DRIFT_MUTATION', { uiVersion: toVersion, screen: device.currentScreen });
      } else if (stepSpec.action === 'navigate') {
        device.navigate(stepSpec.screen || 'launcher');
        strategy = 'direct-nav';
        gate.recordAudit('DEVICE_NAVIGATE', { screen: device.currentScreen });
      } else if (stepSpec.action === 'resolve_deferred_hitl') {
        if (deferredApproval) {
          const decision = stepSpec.decision === 'denied' ? 'denied' : 'approved';
          if (decision === 'approved') {
            gate.approve(deferredApproval.approval.id, { reviewer: 'sim-operator', note: 'Late approval after drift' });
            const liveTree = device.getUiTree();
            const liveNode = liveTree.byId.get(deferredApproval.nodeId);
            const matches =
              liveNode &&
              deferredApproval.screen === device.currentScreen &&
              liveNode.resourceId === deferredApproval.expectedResourceId;
            if (matches) {
              device.tapNode(liveNode.id);
              status = 'executed';
              hitlInfo = { approvalId: deferredApproval.approval.id, decision: 'approved', skippedDrift: false };
              gate.recordAudit('HITL_EXECUTED', { approvalId: deferredApproval.approval.id, target: liveNode.resourceId });
            } else {
              status = 'paused_hitl';
              hitlInfo = { approvalId: deferredApproval.approval.id, decision: 'approved', skippedDrift: true };
              gate.recordAudit('HITL_SKIPPED_DRIFT', {
                approvalId: deferredApproval.approval.id,
                expectedResourceId: deferredApproval.expectedResourceId,
                liveResourceId: liveNode?.resourceId || null,
                screen: device.currentScreen,
              });
            }
          } else {
            gate.deny(deferredApproval.approval.id, { reviewer: 'sim-operator', note: 'Denied by operator' });
            status = 'paused_hitl';
            hitlInfo = { approvalId: deferredApproval.approval.id, decision: 'denied', skippedDrift: false };
          }
          strategy = 'hitl-checkpoint';
          target = {
            id: deferredApproval.nodeId,
            resourceId: deferredApproval.expectedResourceId,
            text: deferredApproval.approval.targetNode?.text || '',
          };
          risk = deferredApproval.approval.risk;
          deferredApproval = null;
        }
      } else if (stepSpec.action === 'tap' || stepSpec.action === 'input') {
        let node =
          (stepSpec.resourceId && beforeTree.nodes.find((n) => n.resourceId === stepSpec.resourceId)) ||
          (stepSpec.contentDesc && beforeTree.nodes.find((n) => n.contentDesc === stepSpec.contentDesc)) ||
          (stepSpec.text && (beforeTree.nodes.find((n) => n.text === stepSpec.text && n.clickable) || beforeTree.nodes.find((n) => n.text === stepSpec.text))) ||
          null;

        const originalTarget = {
          resourceId: stepSpec.resourceId || '',
          contentDesc: stepSpec.contentDesc || '',
          text: stepSpec.text || '',
          className: stepSpec.className || 'android.widget.Button',
          center: stepSpec.center || null,
        };

        if (node) {
          strategy = node.resourceId === stepSpec.resourceId
            ? 'resource-id'
            : node.contentDesc === stepSpec.contentDesc
              ? 'content-desc'
              : 'exact-text';
        } else if (this.autoHeal) {
          const healRes = await proposeHeal({
            step: {
              stepId: `t-${i + 1}`,
              snapshot: {
                resourceId: originalTarget.resourceId,
                contentDesc: originalTarget.contentDesc,
                text: originalTarget.text,
                className: originalTarget.className,
                clickable: true,
                scrollable: false,
                password: false,
                center: originalTarget.center,
                neighborTexts: [],
              },
              selectors: originalTarget.resourceId
                ? [{ strategy: 'resource-id', value: originalTarget.resourceId }]
                : [],
            },
            tree: beforeTree,
            minConfidence: this.minHealConfidence,
          });
          if (healRes.healed && healRes.proposal?.targetNode) {
            node = healRes.proposal.targetNode;
            strategy = `healed:${healRes.provider}`;
            heal = {
              healed: true,
              provider: healRes.provider,
              confidence: healRes.proposal.confidence,
              tier: healRes.proposal.tier,
              rationale: healRes.proposal.rationale,
              originalTarget,
              diffProof: healRes.proposal.diffProof,
              scoreBreakdown: healRes.proposal.scoreBreakdown,
            };
            gate.recordAudit('SELECTOR_HEALED', {
              stepId: `t-${i + 1}`,
              before: originalTarget.resourceId,
              after: node.resourceId,
              confidence: heal.confidence,
            });
          } else {
            heal = {
              healed: false,
              provider: healRes.provider,
              confidence: healRes.proposal?.confidence ?? 0,
              tier: healRes.proposal?.tier || 'low',
              originalTarget,
            };
          }
        }

        if (!node) {
          status = 'selector_failed';
        } else {
          target = {
            id: node.id,
            resourceId: node.resourceId || '',
            text: node.text || '',
            contentDesc: node.contentDesc || '',
            className: node.className || '',
            center: node.center,
            bounds: node.bounds,
            clickable: Boolean(node.clickable),
            password: Boolean(node.password),
          };

          const polDecision = policy.evaluate({
            action: stepSpec.action,
            packageName: node.packageName || pkg,
            node,
            input: stepSpec.input,
            description: stepSpec.description,
          });
          policyInfo = polDecision;

          if (polDecision.decision === 'deny') {
            status = 'denied_policy';
            gate.recordAudit(
              polDecision.rule === 'rate_limit_exceeded' ? 'POLICY_RATE_LIMITED' : 'POLICY_DENIED',
              { rule: polDecision.rule, reason: polDecision.reason, target: target.resourceId || target.text },
            );
          } else {
            const hitlEval = gate.evaluate({
              action: stepSpec.action,
              node,
              input: stepSpec.input,
              description: stepSpec.description,
              screen: device.currentScreen,
              actor: `sim:${spec.name || 'custom'}`,
            });
            risk = hitlEval.risk;

            if (!hitlEval.allowed) {
              status = 'paused_hitl';
              const desired = stepSpec.hitlDecision || 'approved';
              if (desired === 'defer') {
                deferredApproval = {
                  approval: hitlEval.approval,
                  nodeId: node.id,
                  screen: device.currentScreen,
                  expectedResourceId: node.resourceId || '',
                };
                hitlInfo = { approvalId: hitlEval.approval.id, decision: 'pending', skippedDrift: false };
              } else if (desired === 'denied') {
                gate.deny(hitlEval.approval.id, { reviewer: 'sim-operator', note: 'Denied by scenario policy' });
                hitlInfo = { approvalId: hitlEval.approval.id, decision: 'denied', skippedDrift: false };
              } else {
                gate.approve(hitlEval.approval.id, { reviewer: 'sim-operator', note: 'Approved in closed-loop sim' });
                if (stepSpec.action === 'tap') device.tapNode(node.id);
                else device.inputText(node.id, stepSpec.input ?? '');
                hitlInfo = { approvalId: hitlEval.approval.id, decision: 'approved', skippedDrift: false };
                gate.recordAudit('HITL_EXECUTED', { approvalId: hitlEval.approval.id, target: target.resourceId || target.text });
              }
            } else {
              if (stepSpec.action === 'tap') device.tapNode(node.id);
              else device.inputText(node.id, stepSpec.input ?? '');
              status = heal?.healed ? 'healed_executed' : 'executed';
              gate.recordAudit('ACTION_EXECUTED', {
                action: stepSpec.action,
                strategy,
                target: target.resourceId || target.text,
                screen: device.currentScreen,
              });
            }
          }
        }
      }

      const afterSnap = device.getSnapshot();
      const afterTree = parseUiTreeXml(afterSnap.xml);
      recorder.recordStep({
        stepId: `t-${i + 1}`,
        timestamp,
        durationMs,
        action: stepSpec.action,
        description: stepSpec.description || '',
        actor: `sim:${spec.name || 'custom'}`,
        packageName: afterTree.packageName || pkg,
        screenBefore,
        screenAfter: afterSnap.currentScreen,
        uiVersionBefore,
        uiVersionAfter: afterSnap.uiVersion,
        status,
        strategy,
        target,
        input: stepSpec.input ?? null,
        driftEvent,
        heal,
        policy: policyInfo,
        risk,
        hitl: hitlInfo,
        toast: afterSnap.state.toast,
        stateDiff: computeStateDiff(beforeSnap.state, afterSnap.state),
        viewportNodes: compactNodesForSnapshot(afterTree),
      });
    }

    const auditVerification = gate.verifyAuditChain();
    const finalSnap = device.getSnapshot();
    const trajectory = recorder.finalize({
      auditVerification,
      finalState: {
        screen: finalSnap.currentScreen,
        uiVersion: finalSnap.uiVersion,
        notesCount: finalSnap.state.notes.length,
        messagesCount: finalSnap.state.messages.length,
        planTier: finalSnap.state.planTier,
        locationGranted: finalSnap.state.locationGranted,
      },
    });

    return {
      trajectory,
      audit: { verification: auditVerification, entries: gate.getAuditLog() },
      deviceState: finalSnap,
    };
  }
}
