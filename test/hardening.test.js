import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { decodeXmlEntities, parseUiTreeXml } from '../src/core/ui_tree.js';
import { buildAdbCommand } from '../src/core/device.js';
import { proposeHeal } from '../src/core/healer.js';
import { HitlGate } from '../src/core/hitl_gate.js';
import { createRuntime, buildDefaultDemoSkill } from '../src/core/runtime.js';
import { createDroidServer } from '../src/server.js';

test('decodeXmlEntities guards against out-of-range numeric code points', () => {
  assert.equal(decodeXmlEntities('ok &#x110000; &#99999999; &#x41;'), 'ok &#x110000; &#99999999; A');
  const tree = parseUiTreeXml(
    '<hierarchy><node text="Hi &#x110000;" bounds="[0,0][100,100]" /></hierarchy>',
  );
  assert.equal(tree.nodes[0].text, 'Hi &#x110000;');
});

test('buildAdbCommand blocks flag-like serials, empty/newline inputText, and malformed component', () => {
  assert.throws(() => buildAdbCommand('devices', { serial: '-e' }), /Invalid adb serial/);
  assert.throws(() => buildAdbCommand('inputText', { text: '' }, { allowWrite: true }), /non-empty/);
  assert.throws(() => buildAdbCommand('inputText', { text: 'hi\nrm' }, { allowWrite: true }), /newline/);
  assert.throws(() => buildAdbCommand('launch', { component: 'bad//comp' }, { allowWrite: true }), /Invalid Android component/);

  const okLaunch = buildAdbCommand(
    'launch',
    { component: 'com.droidbody.messages/.MainActivity' },
    { allowWrite: true },
  );
  assert.equal(okLaunch.command, 'adb shell am start -n com.droidbody.messages/.MainActivity');

  const okText = buildAdbCommand('inputText', { text: 'a*b?[c]' }, { allowWrite: true });
  assert.ok(okText.command.includes('\\*'));
  assert.ok(okText.command.includes('\\?'));
});

test('proposeHeal times out slow VLM endpoints and falls back cleanly', async () => {
  const runtime = createRuntime({ seedDemo: false });
  runtime.device.mutateUiVersion('v2');
  const tree = runtime.device.getUiTree();
  const step = buildDefaultDemoSkill().steps.find((s) => s.stepId === 'step-4');

  const heal = await proposeHeal({
    step,
    tree,
    vlm: {
      endpoint: 'https://slow.local/v1/chat/completions',
      timeoutMs: 100,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')));
        }),
    },
  });
  assert.equal(heal.provider, 'offline-heuristic');
  assert.equal(heal.healed, true);
  assert.match(heal.vlmNote, /timed out|fallback/i);
});

test('HitlGate skips execution if UI drifts after approval request was queued', () => {
  const runtime = createRuntime({ seedDemo: true });
  const pending = runtime.hitlGate.listApprovals('pending')[0];
  assert.ok(pending);

  // Simulate UI drift from v1 -> v2 before operator clicks Approve
  runtime.device.mutateUiVersion('v2');
  const beforeCount = runtime.device.state.messages.length;
  const res = runtime.decideHitl(pending.id, 'approve');
  assert.equal(res.approval.status, 'approved');
  assert.equal(res.executed, false);
  assert.equal(runtime.device.state.messages.length, beforeCount);
  assert.ok(runtime.hitlGate.getAuditLog().some((e) => e.eventType === 'HITL_SKIPPED_DRIFT'));
  assert.equal(runtime.hitlGate.verifyAuditChain().valid, true);
});

test('HitlGate verifyAuditChain catches corrupt null entries without throwing', () => {
  const gate = new HitlGate();
  gate.recordAudit('BOOT', { ok: true });
  gate.auditLog.push(null);
  const res = gate.verifyAuditChain();
  assert.equal(res.valid, false);
  assert.match(res.reason, /Corrupt audit entry/);
});

test('HTTP server handles malformed URLs, HEAD requests, and nosniff header', async () => {
  const server = createDroidServer({ seedDemo: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const bad = await fetch(`${base}/%E0%A4%A`);
    assert.equal(bad.status, 400);

    const head = await fetch(`${base}/`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('CLI supports --flag=value syntax and rejects invalid port', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-cli-'));
  try {
    const outFile = path.join(dir, 'demo.skill.json');
    execFileSync(process.execPath, ['src/cli.js', 'compile', `--out=${outFile}`], { stdio: 'pipe' });
    assert.ok(fs.existsSync(outFile));

    const badSkill = path.join(dir, 'broken.json');
    fs.writeFileSync(badSkill, '{not-json', 'utf8');
    assert.throws(
      () => execFileSync(process.execPath, ['src/cli.js', 'replay', `--skill=${badSkill}`], { stdio: 'pipe' }),
      /Command failed/,
    );
    assert.throws(
      () => execFileSync(process.execPath, ['src/cli.js', 'serve', '--port=99999'], { stdio: 'pipe' }),
      /Command failed/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
