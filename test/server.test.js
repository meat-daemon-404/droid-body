import test from 'node:test';
import assert from 'node:assert/strict';
import { createDroidServer } from '../src/server.js';

async function startServer() {
  const server = createDroidServer({ seedDemo: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

test('HTTP API serves console, device controls, UI v2 self-heal, HITL gate, audit chain, and MCP RPC', async () => {
  const { server, base } = await startServer();
  try {
    // Health & static index
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    const html = await fetch(`${base}/`).then((r) => r.text());
    assert.ok(html.includes('droid-body'));

    // Initial state has 1 pending demo HITL request and valid audit chain
    const initial = await fetch(`${base}/api/state`).then((r) => r.json());
    assert.equal(initial.audit.verification.valid, true);
    assert.equal(initial.approvals.filter((a) => a.status === 'pending').length, 1);

    // Approve pending demo request
    const demoId = initial.approvals[0].id;
    const approveRes = await fetch(`${base}/api/hitl/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approvalId: demoId, decision: 'approve' }),
    }).then((r) => r.json());
    assert.equal(approveRes.decision.approval.status, 'approved');
    assert.equal(approveRes.decision.executed, true);

    // Mutate UI to v2 -> auto-generates heal proposal
    const mutated = await fetch(`${base}/api/device/mutate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version: 'v2' }),
    }).then((r) => r.json());
    assert.equal(mutated.device.uiVersion, 'v2');
    assert.ok(mutated.lastHeal?.healed);

    // Apply heal patch
    const applyRes = await fetch(`${base}/api/heal/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    assert.equal(applyRes.skill.healedCount, 1);

    // Replay skill on v2 -> intercepts high-risk send in HITL gate
    const replayRes = await fetch(`${base}/api/skill/replay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ autoHeal: true, stopOnHitl: true }),
    }).then((r) => r.json());
    assert.equal(replayRes.replay.haltedForHitl, true);

    // Deny the new pending approval
    const newPending = replayRes.state.approvals.find((a) => a.status === 'pending');
    assert.ok(newPending);
    const denyRes = await fetch(`${base}/api/hitl/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approvalId: newPending.id, decision: 'deny' }),
    }).then((r) => r.json());
    assert.equal(denyRes.decision.approval.status, 'denied');

    // Verify audit chain integrity
    const audit = await fetch(`${base}/api/audit/verify`).then((r) => r.json());
    assert.equal(audit.verification.valid, true);
    assert.ok(audit.entries.length >= 6);

    // ADB preview blocks mutating command by default
    const adbBlocked = await fetch(`${base}/api/adb/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'tap', params: { x: 10, y: 20 }, allowWrite: false }),
    });
    assert.equal(adbBlocked.status, 400);

    // MCP manifest + JSON-RPC 2.0 calls
    const manifest = await fetch(`${base}/api/mcp/manifest`).then((r) => r.json());
    assert.ok(manifest.tools.length >= 8);

    const rpc = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'droid_audit_verify', arguments: {} } }),
    }).then((r) => r.json());
    assert.equal(rpc.id, 42);
    assert.equal(rpc.result.structuredContent.valid, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
