import test from 'node:test';
import assert from 'node:assert/strict';
import { MockAndroidDevice } from '../src/core/device.js';
import { buildDefaultDemoSkill } from '../src/core/runtime.js';
import {
  buildSelectorChain,
  compileSkill,
  resolveSelectorChain,
  validateSkill,
  replaySkill,
} from '../src/core/skill_compiler.js';
import { HitlGate } from '../src/core/hitl_gate.js';

test('buildSelectorChain emits ordered strategies resource-id -> content-desc -> exact-text -> fuzzy-neighbor', () => {
  const device = new MockAndroidDevice({ screen: 'messages', uiVersion: 'v1' });
  const tree = device.getUiTree();
  const sendBtn = tree.nodes.find((n) => n.resourceId === 'com.droidbody.messages:id/btn_send');
  const chain = buildSelectorChain(sendBtn, tree);

  assert.deepEqual(
    chain.map((s) => s.strategy),
    ['resource-id', 'content-desc', 'exact-text', 'fuzzy-neighbor'],
  );
  assert.equal(chain[0].value, 'com.droidbody.messages:id/btn_send');
  assert.equal(chain[2].value, 'Send Message');
});

test('compileSkill validates schema and resolves fallback selectors deterministically', () => {
  const device = new MockAndroidDevice({ screen: 'notes', uiVersion: 'v1' });
  const xml = device.dumpUiXml();
  const tree = device.getUiTree();
  const saveBtn = tree.nodes.find((n) => n.resourceId === 'com.droidbody.notes:id/btn_save_note');

  const skill = compileSkill({
    name: 'Save Draft Note',
    trace: [{ action: 'tap', node: saveBtn, xmlBefore: xml, expectedScreen: 'notes' }],
  });

  assert.equal(validateSkill(skill).valid, true);
  assert.equal(skill.name, 'save-draft-note');

  // Primary match succeeds on v1.
  const hitV1 = resolveSelectorChain(tree, skill.steps[0]);
  assert.equal(hitV1.matched, true);
  assert.equal(hitV1.strategy, 'resource-id');

  // Drop resource-id selector to verify content-desc fallback.
  const stripped = {
    ...skill.steps[0],
    selectors: skill.steps[0].selectors.slice(1),
  };
  const hitFallback = resolveSelectorChain(tree, stripped);
  assert.equal(hitFallback.matched, true);
  assert.equal(hitFallback.strategy, 'content-desc');
});

test('replaySkill runs deterministically on v1 and pauses at HITL gate on outbound send', async () => {
  const device = new MockAndroidDevice({ screen: 'launcher', uiVersion: 'v1' });
  const gate = new HitlGate();
  const skill = buildDefaultDemoSkill();

  const replay = await replaySkill({ skill, device, hitlGate: gate });
  assert.equal(replay.haltedForHitl, true);
  assert.equal(replay.completed, false);
  assert.equal(replay.steps[0].status, 'executed');
  assert.equal(replay.steps[1].strategy, 'resource-id');
  assert.equal(replay.steps[3].status, 'paused_hitl');
  assert.equal(gate.listApprovals('pending').length, 1);
  assert.equal(gate.verifyAuditChain().valid, true);
});

test('replaySkill auto-heals broken selectors on mutated UI v2', async () => {
  const device = new MockAndroidDevice({ screen: 'launcher', uiVersion: 'v2' });
  const gate = new HitlGate();
  const skill = buildDefaultDemoSkill();

  const replay = await replaySkill({ skill, device, hitlGate: gate, autoHeal: true });
  assert.equal(replay.steps[1].status, 'healed_executed');
  assert.equal(replay.steps[1].heal.healed, true);
  assert.equal(replay.steps[1].heal.proposal.targetNode.resourceId, 'com.droidbody.launcher:id/tile_inbox_chat');
  assert.equal(replay.haltedForHitl, true);
  assert.equal(replay.steps[3].status, 'paused_hitl');
  assert.ok(replay.steps[3].heal.healed);
  assert.equal(replay.steps[3].targetNode.resourceId, 'com.droidbody.messages:id/composer_send_primary');
});
