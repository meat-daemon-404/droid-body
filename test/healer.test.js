import test from 'node:test';
import assert from 'node:assert/strict';
import { MockAndroidDevice } from '../src/core/device.js';
import { buildDefaultDemoSkill } from '../src/core/runtime.js';
import { resolveSelectorChain } from '../src/core/skill_compiler.js';
import { proposeHeal, applyHealPatch } from '../src/core/healer.js';

test('proposeHeal recovers Send Message -> Dispatch Reply after UI v2 drift', async () => {
  const device = new MockAndroidDevice({ screen: 'messages', uiVersion: 'v2' });
  const tree = device.getUiTree();
  const skill = buildDefaultDemoSkill();
  const sendStep = skill.steps.find((s) => s.stepId === 'step-4');

  // Confirm primary deterministic selector chain breaks under UI v2 mutation.
  const broken = resolveSelectorChain(tree, sendStep);
  assert.equal(broken.matched, false);

  const heal = await proposeHeal({ step: sendStep, tree });
  assert.equal(heal.healed, true);
  assert.equal(heal.provider, 'offline-heuristic');
  assert.equal(heal.proposal.targetNode.resourceId, 'com.droidbody.messages:id/composer_send_primary');
  assert.equal(heal.proposal.targetNode.text, 'Dispatch Reply');
  assert.ok(heal.proposal.confidence >= 0.55);
  assert.ok(Array.isArray(heal.proposal.diffProof));
  assert.equal(heal.proposal.diffProof.length, 5);

  // Patching the skill restores exact resource-id resolution on v2!
  const patched = applyHealPatch(skill, 'step-4', heal);
  const patchedStep = patched.steps.find((s) => s.stepId === 'step-4');
  assert.equal(patched.healedCount, 1);
  assert.equal(resolveSelectorChain(tree, patchedStep).matched, true);
  assert.equal(resolveSelectorChain(tree, patchedStep).strategy, 'resource-id');
});

test('proposeHeal supports optional VLM endpoint and falls back cleanly on error', async () => {
  const device = new MockAndroidDevice({ screen: 'messages', uiVersion: 'v2' });
  const tree = device.getUiTree();
  const skill = buildDefaultDemoSkill();
  const sendStep = skill.steps.find((s) => s.stepId === 'step-4');
  const expectedId = tree.nodes.find((n) => n.resourceId === 'com.droidbody.messages:id/composer_send_primary').id;

  const vlmHeal = await proposeHeal({
    step: sendStep,
    tree,
    vlm: {
      endpoint: 'https://mock.local/v1/chat/completions',
      model: 'mock-vlm',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ nodeId: expectedId, confidence: 0.94, reason: 'VLM matched primary send icon' }) } }],
        }),
      }),
    },
  });
  assert.equal(vlmHeal.provider, 'vlm-endpoint');
  assert.equal(vlmHeal.proposal.confidence, 0.94);

  // Network error triggers graceful offline heuristic fallback.
  const fallbackHeal = await proposeHeal({
    step: sendStep,
    tree,
    vlm: {
      endpoint: 'https://mock.local/unreachable',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    },
  });
  assert.equal(fallbackHeal.provider, 'offline-heuristic');
  assert.equal(fallbackHeal.healed, true);
  assert.match(fallbackHeal.vlmNote, /fallback/i);
});
