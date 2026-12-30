import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ActionPolicyEngine, parseSimplePolicyYaml, loadPolicyFile } from '../src/core/policy.js';
import { createRuntime } from '../src/core/runtime.js';
import { createDroidServer } from '../src/server.js';

test('parseSimplePolicyYaml and loadPolicyFile parse declarative YAML policies', () => {
  const yaml = `
# Production guardrail policy
version: "2.0"
name: prod-mobile
blockedPackages:
  - com.bank.*
  - com.droidbody.settings
forceHitlPatterns:
  - wire transfer
  - export
maxActionsPerMinute: 4
allowedHours:
  enabled: true
  startHour: 9
  endHour: 18
  tzOffsetMinutes: 480
`;
  const parsed = parseSimplePolicyYaml(yaml);
  assert.equal(parsed.name, 'prod-mobile');
  assert.deepEqual(parsed.blockedPackages, ['com.bank.*', 'com.droidbody.settings']);
  assert.equal(parsed.maxActionsPerMinute, 4);
  assert.equal(parsed.allowedHours.startHour, 9);
  assert.equal(parsed.allowedHours.tzOffsetMinutes, 480);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-pol-'));
  try {
    const file = path.join(tmpDir, 'policy.yaml');
    fs.writeFileSync(file, yaml, 'utf8');
    const loaded = loadPolicyFile(file);
    assert.equal(loaded.maxActionsPerMinute, 4);
    assert.equal(loaded.allowedHours.enabled, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ActionPolicyEngine enforces blockedPackages, allowedHours, rate limit, and forced HITL', () => {
  let now = Date.parse('2026-12-30T10:00:00.000Z'); // 10:00 UTC
  const engine = new ActionPolicyEngine(
    {
      blockedPackages: ['com.bank.*'],
      forceHitlPatterns: ['export'],
      maxActionsPerMinute: 2,
      allowedHours: { enabled: true, startHour: 9, endHour: 17, tzOffsetMinutes: 0 },
    },
    { nowMs: () => now }
  );

  // Blocked package wildcard
  assert.equal(engine.evaluate({ action: 'tap', packageName: 'com.bank.wallet' }).decision, 'deny');

  // Force HITL pattern
  assert.equal(
    engine.evaluate({ action: 'tap', packageName: 'com.app.notes', description: 'Export notes' }).decision,
    'hitl'
  );

  // Rate limiting (2 allowed per minute, 3rd denied)
  assert.equal(engine.evaluate({ action: 'tap', packageName: 'com.app.notes' }).decision, 'allow');
  assert.equal(engine.evaluate({ action: 'input', packageName: 'com.app.notes' }).decision, 'allow');
  const blocked = engine.evaluate({ action: 'tap', packageName: 'com.app.notes' });
  assert.equal(blocked.decision, 'deny');
  assert.equal(blocked.rule, 'rate_limit_exceeded');

  // Advance clock past 60s window -> allowed again
  now += 61_000;
  assert.equal(engine.evaluate({ action: 'tap', packageName: 'com.app.notes' }).decision, 'allow');

  // Outside working hours -> denied
  now = Date.parse('2026-12-30T23:00:00.000Z');
  const afterHours = engine.evaluate({ action: 'tap', packageName: 'com.app.notes' });
  assert.equal(afterHours.decision, 'deny');
  assert.equal(afterHours.rule, 'outside_allowed_hours');
});

test('runtime enforces policy API endpoints and audits denied/rate-limited events', async () => {
  const server = createDroidServer({ seedDemo: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const getRes = await fetch(`${base}/api/policy`).then((r) => r.json());
    assert.equal(getRes.policy.maxActionsPerMinute, 0);

    const setRes = await fetch(`${base}/api/policy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        policy: { name: 'strict', blockedPackages: ['com.droidbody.settings'] },
      }),
    }).then((r) => r.json());
    assert.equal(setRes.policy.name, 'strict');

    await fetch(`${base}/api/device/navigate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ screen: 'settings' }),
    });
    const state = await fetch(`${base}/api/state`).then((r) => r.json());
    const anyBtn = state.device.tree.nodes.find((n) => n.clickable);
    const tapRes = await fetch(`${base}/api/device/tap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nodeId: anyBtn.id }),
    }).then((r) => r.json());
    assert.equal(tapRes.result.status, 'denied_policy');
    assert.equal(tapRes.state.audit.verification.valid, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('record_replay_demo.mjs executes end-to-end closed loop cleanly', () => {
  const out = execFileSync(process.execPath, ['scripts/record_replay_demo.mjs'], { encoding: 'utf8' });
  const parsed = JSON.parse(out);
  assert.equal(parsed.auditValid, true);
  assert.equal(parsed.blockedPackageStatus, 'denied_policy');
  assert.equal(parsed.rateLimitedStatus, 'denied_policy');
  assert.equal(parsed.driftApproveExecuted, false);
  assert.equal(parsed.driftAuditRecorded, true);
});
