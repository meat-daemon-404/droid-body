/**
 * End-to-End Closed-Loop Demo for droid-body v2.0:
 *   1. Multi-step UI action recording & deterministic .skill.json compilation
 *   2. Declarative Policy Engine interception (blocked package + rate limit)
 *   3. High-risk action queued in HITL Gate
 *   4. UI drift (v1 -> v2) occurs BEFORE approval -> execution safely skipped (HITL_SKIPPED_DRIFT)
 *   5. SHA-256 hash-chained audit ledger integrity verification
 *
 * Usage: node scripts/record_replay_demo.mjs
 */

import { createRuntime } from '../src/core/runtime.js';
import { compileSkill } from '../src/core/skill_compiler.js';

let clockMs = Date.parse('2026-12-30T10:00:00.000Z');
const runtime = createRuntime({
  seedDemo: false,
  nowMs: () => clockMs,
  policy: {
    name: 'prod-guardrail-demo',
    blockedPackages: ['com.droidbody.settings'],
    forceHitlPatterns: ['export'],
    maxActionsPerMinute: 3,
    allowedHours: { enabled: true, startHour: 8, endHour: 20, tzOffsetMinutes: 0 },
  },
});

// 1) Record multi-step workflow on Launcher -> Messages (UI v1)
runtime.device.navigate('launcher');
runtime.setRecording(true);
const openMsg = runtime.device.getUiTree().nodes.find((n) => n.resourceId.endsWith('app_messages'));
runtime.executeTap(openMsg.id, 'demo-recorder');

const inputField = runtime.device.getUiTree().nodes.find((n) => n.resourceId.endsWith('input_message'));
runtime.executeInput(inputField.id, 'v2.0 policy + drift demo message', 'demo-recorder');

const sendBtn = runtime.device.getUiTree().nodes.find((n) => n.resourceId.endsWith('btn_send'));
const hitlIntercept = runtime.executeTap(sendBtn.id, 'demo-recorder');

const compiled = compileSkill({
  name: 'demo-recorded-send',
  trace: runtime.getRecordedTrace(),
});
runtime.setRecording(false);

// 2) Trigger policy blacklist on Settings package
runtime.device.navigate('settings');
const wipeBtn = runtime.device.getUiTree().nodes.find((n) => n.resourceId.endsWith('btn_reset_app'));
const blockedRes = runtime.executeTap(wipeBtn.id, 'rogue-agent');

// 3) Trigger sliding-window rate limit (3rd/4th action in same minute)
runtime.device.navigate('notes');
const saveBtn = runtime.device.getUiTree().nodes.find((n) => n.resourceId.endsWith('btn_save_note'));
const thirdAction = runtime.executeTap(saveBtn.id, 'burst-agent');
const rateLimited = runtime.executeTap(saveBtn.id, 'burst-agent');

// 4) Simulate UI drift (v1 -> v2) before human approves the queued Messages send
runtime.device.navigate('messages');
runtime.device.mutateUiVersion('v2');
const approvalId = hitlIntercept.approval.id;
const decideRes = runtime.decideHitl(approvalId, 'approve', {
  reviewer: 'release-lead',
  note: 'Approved late after redesign',
});

// 5) Verify tamper-evident SHA-256 audit chain
const audit = runtime.hitlGate.verifyAuditChain();
const eventTypes = runtime.hitlGate.getAuditLog().map((e) => e.eventType);

const summary = {
  compiledSkill: compiled.name,
  compiledSteps: compiled.steps.length,
  hitlQueuedStatus: hitlIntercept.status,
  blockedPackageStatus: blockedRes.status,
  blockedRule: blockedRes.policy?.rule,
  thirdActionStatus: thirdAction.status,
  rateLimitedStatus: rateLimited.status,
  rateLimitRule: rateLimited.policy?.rule,
  driftApproveExecuted: decideRes.executed,
  driftAuditRecorded: eventTypes.includes('HITL_SKIPPED_DRIFT'),
  auditValid: audit.valid,
  auditTotalEntries: audit.totalEntries,
  headHashPrefix: audit.headHash.slice(0, 16),
};

console.log(JSON.stringify(summary, null, 2));
if (
  !summary.auditValid ||
  summary.blockedPackageStatus !== 'denied_policy' ||
  summary.rateLimitedStatus !== 'denied_policy' ||
  summary.driftApproveExecuted !== false ||
  !summary.driftAuditRecorded
) {
  process.exit(1);
}
