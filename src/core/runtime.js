/**
 * Shared runtime factory wiring MockAndroidDevice, HitlGate, default compiled skill,
 * action recording buffer, and audit log initialization.
 */

import { MockAndroidDevice } from './device.js';
import { HitlGate } from './hitl_gate.js';
import { ActionPolicyEngine } from './policy.js';
import { compileSkill } from './skill_compiler.js';
import { parseUiTreeXml } from './ui_tree.js';

export function buildDefaultDemoSkill() {
  const probe = new MockAndroidDevice({ screen: 'launcher', uiVersion: 'v1' });

  const launcherXml = probe.dumpUiXml();
  const launcherTree = parseUiTreeXml(launcherXml);
  const openMessagesNode = launcherTree.nodes.find((n) => n.resourceId === 'com.droidbody.launcher:id/app_messages');

  probe.navigate('messages');
  const msgXml = probe.dumpUiXml();
  const msgTree = parseUiTreeXml(msgXml);
  const inputNode = msgTree.nodes.find((n) => n.resourceId === 'com.droidbody.messages:id/input_message');
  const sendNode = msgTree.nodes.find((n) => n.resourceId === 'com.droidbody.messages:id/btn_send');

  return compileSkill({
    name: 'send-status-note',
    description: 'Open Messages from Launcher, compose a release status update, and submit through the HITL outbound gate.',
    packageName: 'com.droidbody.launcher',
    screenSize: probe.screenSize,
    trace: [
      {
        stepId: 'step-1',
        action: 'navigate',
        targetScreen: 'launcher',
        description: 'Ensure device is on Launcher home screen',
        expectedScreen: 'launcher',
      },
      {
        stepId: 'step-2',
        action: 'tap',
        node: openMessagesNode,
        xmlBefore: launcherXml,
        expectedScreen: 'launcher',
        description: 'Open Messages app tile',
      },
      {
        stepId: 'step-3',
        action: 'input',
        node: inputNode,
        xmlBefore: msgXml,
        expectedScreen: 'messages',
        input: 'Build v1.0 green on Node 20/24 — ready for approval.',
        description: 'Enter status update into composer field',
      },
      {
        stepId: 'step-4',
        action: 'tap',
        node: sendNode,
        xmlBefore: msgXml,
        expectedScreen: 'messages',
        description: 'Send outgoing status message',
      },
    ],
  });
}

/**
 * Create a live droid-body runtime instance.
 * @param {{ seedDemo?: boolean }} [options]
 */
export function createRuntime(options = {}) {
  const seedDemo = options.seedDemo !== false;
  const device = new MockAndroidDevice({ screen: 'messages', uiVersion: 'v1' });
  const hitlGate = new HitlGate();
  const policyEngine = new ActionPolicyEngine(options.policy, { nowMs: options.nowMs });
  let activeSkill = buildDefaultDemoSkill();
  const savedSkills = [activeSkill];
  let recording = false;
  let recordedTrace = [];
  let lastReplay = null;
  let lastHeal = null;
  let lastTrajectory = null;
  let lastBudgetReport = null;
  let lastMatrix = null;
  const pendingNodeByApproval = new Map();

  hitlGate.recordAudit('DEVICE_BOOT', {
    serial: device.serial,
    model: device.model,
    androidVersion: device.androidVersion,
    uiVersion: device.uiVersion,
  });

  hitlGate.recordAudit('SKILL_COMPILED', {
    skill: activeSkill.name,
    steps: activeSkill.steps.length,
    selectors: 'resource-id -> content-desc -> exact-text -> fuzzy-neighbor',
  });

  if (seedDemo) {
    const tree = device.getUiTree();
    const sendNode = tree.nodes.find((n) => n.resourceId === 'com.droidbody.messages:id/btn_send');
    if (sendNode) {
      const gate = hitlGate.evaluate({
        action: 'tap',
        node: sendNode,
        input: device.state.composerText,
        description: 'Send Message to Maya: "Release v1.0 verified — all 6 suites green."',
        screen: 'messages',
        actor: 'local-coding-agent',
      });
      if (gate.approval) {
        pendingNodeByApproval.set(gate.approval.id, {
          action: 'tap',
          nodeId: sendNode.id,
          screen: 'messages',
          expectedResourceId: sendNode.resourceId || '',
        });
      }
    }
  }

  function recordAction(entry) {
    if (!recording) return;
    recordedTrace.push(entry);
  }

  function executeTap(nodeId, actor = 'console-operator') {
    const xmlBefore = device.dumpUiXml();
    const tree = parseUiTreeXml(xmlBefore);
    const node = tree.byId.get(nodeId);
    if (!node) {
      throw new Error(`Node "${nodeId}" not found on screen "${device.currentScreen}".`);
    }

    recordAction({
      action: 'tap',
      node,
      xmlBefore,
      expectedScreen: device.currentScreen,
      description: `Tap "${node.text || node.contentDesc || node.resourceId}"`,
    });

    const policyDecision = policyEngine.evaluate({
      action: 'tap',
      packageName: node.packageName || tree.packageName,
      node,
      description: `Tap "${node.text || node.contentDesc || node.resourceId}" on ${device.currentScreen}`,
    });
    if (policyDecision.decision === 'deny') {
      const eventType = policyDecision.rule === 'rate_limit_exceeded' ? 'POLICY_RATE_LIMITED' : 'POLICY_DENIED';
      hitlGate.recordAudit(eventType, {
        actor,
        rule: policyDecision.rule,
        reason: policyDecision.reason,
        packageName: node.packageName || tree.packageName,
        target: node.resourceId || node.text || node.id,
        screen: device.currentScreen,
      });
      return {
        status: 'denied_policy',
        tappedNode: node,
        approval: null,
        policy: policyDecision,
        snapshot: device.getSnapshot(),
      };
    }

    const gate = hitlGate.evaluate({
      action: 'tap',
      node,
      description: `Tap "${node.text || node.contentDesc || node.resourceId}" on ${device.currentScreen}`,
      screen: device.currentScreen,
      actor,
    });

    if (!gate.allowed || policyDecision.decision === 'hitl') {
      if (gate.allowed && policyDecision.decision === 'hitl') {
        hitlGate.recordAudit('POLICY_HITL_FORCED', {
          actor,
          rule: policyDecision.rule,
          reason: policyDecision.reason,
          target: node.resourceId || node.text || node.id,
          screen: device.currentScreen,
        });
        const forced = hitlGate.evaluate({
          action: 'tap',
          node: { ...node, text: `${node.text} [policy: ${policyDecision.rule}]` },
          description: policyDecision.reason,
          screen: device.currentScreen,
          actor,
        });
        const approval = forced.approval || {
          id: `hitl-policy-${Date.now()}`,
          status: 'pending',
          action: 'tap',
          actionSummary: policyDecision.reason,
          screen: device.currentScreen,
          actor,
          targetNode: {
            id: node.id,
            text: node.text || '',
            contentDesc: node.contentDesc || '',
            resourceId: node.resourceId || '',
            className: node.className || '',
            center: node.center || { x: 0, y: 0 },
          },
          risk: { highRisk: true, severity: 'high', score: 75, categories: ['policy'], matchedTerms: [policyDecision.rule], reasons: [policyDecision.reason] },
          createdAt: new Date().toISOString(),
          decidedAt: null,
          decidedBy: null,
          decisionNote: null,
        };
        if (!forced.approval) hitlGate.approvals.set(approval.id, approval);
        pendingNodeByApproval.set(approval.id, {
          action: 'tap',
          nodeId: node.id,
          screen: device.currentScreen,
          expectedResourceId: node.resourceId || '',
        });
        return {
          status: 'paused_hitl',
          tappedNode: node,
          approval,
          policy: policyDecision,
          risk: approval.risk,
          snapshot: device.getSnapshot(),
        };
      }
      pendingNodeByApproval.set(gate.approval.id, {
        action: 'tap',
        nodeId: node.id,
        screen: device.currentScreen,
        expectedResourceId: node.resourceId || '',
      });
      return {
        status: 'paused_hitl',
        tappedNode: node,
        approval: gate.approval,
        risk: gate.risk,
        snapshot: device.getSnapshot(),
      };
    }

    const res = device.tapNode(nodeId);
    hitlGate.recordAudit('ACTION_EXECUTED', {
      action: 'tap',
      actor,
      screen: device.currentScreen,
      target: node.resourceId || node.text || node.id,
    });
    return {
      status: 'executed',
      tappedNode: node,
      approval: null,
      risk: gate.risk,
      snapshot: res.snapshot,
    };
  }

  function executeInput(nodeId, text, actor = 'console-operator') {
    const xmlBefore = device.dumpUiXml();
    const tree = parseUiTreeXml(xmlBefore);
    const node = tree.byId.get(nodeId);
    if (!node) {
      throw new Error(`Node "${nodeId}" not found on screen "${device.currentScreen}".`);
    }

    recordAction({
      action: 'input',
      node,
      xmlBefore,
      input: text,
      expectedScreen: device.currentScreen,
      description: `Input text into "${node.text || node.contentDesc || node.resourceId}"`,
    });

    const policyDecision = policyEngine.evaluate({
      action: 'input',
      packageName: node.packageName || tree.packageName,
      node,
      input: text,
      description: `Input text into "${node.text || node.contentDesc || node.resourceId}"`,
    });
    if (policyDecision.decision === 'deny') {
      const eventType = policyDecision.rule === 'rate_limit_exceeded' ? 'POLICY_RATE_LIMITED' : 'POLICY_DENIED';
      hitlGate.recordAudit(eventType, {
        actor,
        rule: policyDecision.rule,
        reason: policyDecision.reason,
        packageName: node.packageName || tree.packageName,
        target: node.resourceId || node.id,
        screen: device.currentScreen,
      });
      return { status: 'denied_policy', inputNode: node, policy: policyDecision, snapshot: device.getSnapshot() };
    }

    const res = device.inputText(nodeId, text);
    hitlGate.recordAudit('ACTION_INPUT', {
      actor,
      screen: device.currentScreen,
      target: node.resourceId || node.id,
      length: String(text ?? '').length,
    });
    return { status: 'executed', inputNode: node, snapshot: res.snapshot };
  }

  function decideHitl(approvalId, decision, options = {}) {
    const isApprove = decision === 'approve' || decision === 'approved';
    const req = isApprove ? hitlGate.approve(approvalId, options) : hitlGate.deny(approvalId, options);
    let executed = false;
    if (isApprove) {
      const pending = pendingNodeByApproval.get(approvalId);
      if (pending && (!pending.screen || pending.screen === device.currentScreen)) {
        try {
          const liveTree = device.getUiTree();
          const liveNode = liveTree.byId.get(pending.nodeId);
          const resourceMatches =
            !pending.expectedResourceId || !liveNode || liveNode.resourceId === pending.expectedResourceId;
          if (pending.action === 'tap' && liveNode && resourceMatches) {
            device.tapNode(pending.nodeId);
            executed = true;
            hitlGate.recordAudit('HITL_EXECUTED', {
              approvalId,
              target: req.targetNode?.resourceId || req.targetNode?.text,
              screen: device.currentScreen,
            });
          } else {
            hitlGate.recordAudit('HITL_SKIPPED_DRIFT', {
              approvalId,
              reason: 'Target node changed or drifted before human approval.',
              expectedResourceId: pending.expectedResourceId || null,
              liveResourceId: liveNode?.resourceId || null,
              screen: device.currentScreen,
            });
          }
        } catch {
          // If the UI mutated before approval, keep decision logged cleanly without crashing.
          executed = false;
        }
      }
      pendingNodeByApproval.delete(approvalId);
    } else {
      pendingNodeByApproval.delete(approvalId);
    }
    return { approval: req, executed, snapshot: device.getSnapshot() };
  }

  function getStatePayload() {
    return {
      device: device.getSnapshot(),
      activeSkill,
      skills: savedSkills.map((s) => ({ name: s.name, title: s.title, stepCount: s.steps.length, healedCount: s.healedCount || 0 })),
      recording,
      recordedSteps: recordedTrace.length,
      recordedPreview: recordedTrace.map((t, i) => ({
        index: i + 1,
        action: t.action,
        description: t.description,
        screen: t.expectedScreen,
      })),
      approvals: hitlGate.listApprovals(),
      audit: {
        verification: hitlGate.verifyAuditChain(),
        entries: hitlGate.getAuditLog(),
      },
      policy: policyEngine.getPolicy(),
      lastReplay,
      lastHeal,
      lastTrajectory,
      lastBudgetReport,
      lastMatrix,
    };
  }

  return {
    device,
    hitlGate,
    policyEngine,
    getActiveSkill: () => activeSkill,
    setActiveSkill: (skill) => {
      activeSkill = skill;
      const existing = savedSkills.findIndex((s) => s.name === skill.name);
      if (existing >= 0) savedSkills[existing] = skill;
      else savedSkills.push(skill);
    },
    getRecording: () => recording,
    setRecording: (flag) => {
      recording = Boolean(flag);
      if (recording) recordedTrace = [];
      return recording;
    },
    getRecordedTrace: () => recordedTrace,
    clearRecordedTrace: () => {
      recordedTrace = [];
    },
    recordAction,
    executeTap,
    executeInput,
    decideHitl,
    setLastReplay: (val) => {
      lastReplay = val;
    },
    setLastHeal: (val) => {
      lastHeal = val;
    },
    getLastTrajectory: () => lastTrajectory,
    setLastTrajectory: (val) => {
      lastTrajectory = val;
    },
    getLastBudgetReport: () => lastBudgetReport,
    setLastBudgetReport: (val) => {
      lastBudgetReport = val;
    },
    getLastMatrix: () => lastMatrix,
    setLastMatrix: (val) => {
      lastMatrix = val;
    },
    registerPendingApproval: (approvalId, meta) => {
      pendingNodeByApproval.set(approvalId, meta);
    },
    getStatePayload,
  };
}
