/**
 * Lightweight performance benchmark for droid-body core modules.
 * Usage: node scripts/bench.mjs
 */

import { performance } from 'node:perf_hooks';
import { MockAndroidDevice } from '../src/core/device.js';
import { parseUiTreeXml } from '../src/core/ui_tree.js';
import { buildDefaultDemoSkill } from '../src/core/runtime.js';
import { resolveSelectorChain } from '../src/core/skill_compiler.js';
import { proposeHeal } from '../src/core/healer.js';
import { HitlGate } from '../src/core/hitl_gate.js';

const deviceV1 = new MockAndroidDevice({ screen: 'messages', uiVersion: 'v1' });
const xmlV1 = deviceV1.dumpUiXml();
const deviceV2 = new MockAndroidDevice({ screen: 'messages', uiVersion: 'v2' });
const treeV2 = deviceV2.getUiTree();
const skill = buildDefaultDemoSkill();
const sendStep = skill.steps.find((s) => s.stepId === 'step-4');

const ITERS = 500;
const t0 = performance.now();
let lastTree = null;
for (let i = 0; i < ITERS; i += 1) {
  lastTree = parseUiTreeXml(xmlV1);
}
const parseMs = performance.now() - t0;

const t1 = performance.now();
for (let i = 0; i < ITERS; i += 1) {
  resolveSelectorChain(lastTree, sendStep);
}
const resolveMs = performance.now() - t1;

const HEAL_ITERS = 100;
const t2 = performance.now();
for (let i = 0; i < HEAL_ITERS; i += 1) {
  await proposeHeal({ step: sendStep, tree: treeV2 });
}
const healMs = performance.now() - t2;

const gate = new HitlGate();
const t3 = performance.now();
for (let i = 0; i < 300; i += 1) {
  gate.recordAudit('BENCH_EVENT', { i, screen: 'messages' });
}
const verify = gate.verifyAuditChain();
const auditMs = performance.now() - t3;

console.log(JSON.stringify({
  xmlParseOpsPerSec: Math.round((ITERS / parseMs) * 1000),
  selectorResolveOpsPerSec: Math.round((ITERS / resolveMs) * 1000),
  selfHealAvgMs: Number((healMs / HEAL_ITERS).toFixed(3)),
  auditChainEntries: verify.totalEntries,
  auditChainValid: verify.valid,
  auditRecordAndVerifyMs: Number(auditMs.toFixed(2)),
}, null, 2));
