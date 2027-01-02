import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { AndroidWorldSimulator } from '../src/core/world_sim.js';
import { TrajectoryRecorder } from '../src/core/trajectory.js';
import { verifyTrajectoryWithBudget } from '../src/core/budget_verifier.js';
import { buildTrajectoryViewerHtml, writeTrajectoryViewerHtml } from '../src/core/trajectory_viewer.js';
import { createDroidServer } from '../src/server.js';

function extractExecutableScript(html) {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  const jsonTag = scripts.find((m) => /type="application\/json"/i.test(m[0]));
  const jsTag = scripts.find((m) => !/type="application\/json"/i.test(m[0]));
  return { jsonText: jsonTag?.[1] || '', jsText: jsTag?.[1] || '' };
}

test('buildTrajectoryViewerHtml emits zero external URLs, strict CSP, valid JSON and valid JS', async () => {
  const sim = await new AndroidWorldSimulator({ seed: 42 }).run('ui-drift-resilience');
  const report = verifyTrajectoryWithBudget(sim.trajectory, 'balanced');
  const html = buildTrajectoryViewerHtml(sim.trajectory, report, { lang: 'en' });

  assert.ok(html.includes('Content-Security-Policy'));
  assert.ok(html.includes("default-src 'none'"));
  assert.equal(/https?:\/\//i.test(html), false, 'Viewer HTML must contain zero external HTTP/HTTPS URLs');
  assert.ok(html.includes('droid-body'));
  assert.ok(html.includes('scrubber-range'));

  const { jsonText, jsText } = extractExecutableScript(html);
  const parsed = JSON.parse(jsonText);
  assert.equal(parsed.trajectory.name, 'ui-drift-resilience');
  assert.equal(parsed.integrity.valid, true);
  assert.doesNotThrow(() => new vm.Script(jsText));
});

test('buildTrajectoryViewerHtml neutralizes XSS payloads and </script> breakouts inside trajectory data', () => {
  const rec = new TrajectoryRecorder({ name: '</script><script>alert(1)</script>', seed: 7 });
  rec.recordStep({
    stepId: 'xss-1',
    action: 'input',
    description: '<img src=x onerror=alert(1)>',
    input: '</script><svg onload=alert(2)>',
    status: 'executed',
  });
  const traj = rec.finalize();
  const html = buildTrajectoryViewerHtml(traj, verifyTrajectoryWithBudget(traj, 'balanced'), { lang: 'zh' });

  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.ok(html.includes('lang="zh"'));
  const { jsonText, jsText } = extractExecutableScript(html);
  const parsed = JSON.parse(jsonText);
  assert.equal(parsed.trajectory.name, '</script><script>alert(1)</script>');
  assert.doesNotThrow(() => new vm.Script(jsText));
});

test('writeTrajectoryViewerHtml persists viewer atomically', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-view-'));
  try {
    const sim = await new AndroidWorldSimulator({ seed: 5 }).run('happy-release');
    const outPath = path.join(tmpDir, 'viewer.html');
    writeTrajectoryViewerHtml(outPath, sim.trajectory);
    const contents = fs.readFileSync(outPath, 'utf8');
    assert.ok(contents.startsWith('<!doctype html>'));
    assert.ok(contents.includes('happy-release'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP v3 API exposes simulation, trajectory replay, budget verifier, viewer HTML, and MCP v3 tools', async () => {
  const server = createDroidServer({ seedDemo: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.version, '3.2.0');

    const scenarios = await fetch(`${base}/api/sim/scenarios`).then((r) => r.json());
    assert.equal(scenarios.scenarios.length, 3);
    assert.deepEqual(scenarios.budgetPresets, ['strict', 'balanced', 'permissive']);

    const simRun = await fetch(`${base}/api/sim/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenario: 'ui-drift-resilience', seed: 42, budget: 'balanced' }),
    }).then((r) => r.json());
    assert.equal(simRun.budgetReport.passed, true);
    assert.ok(simRun.trajectory.summary.healedSteps >= 2);

    const replay = await fetch(`${base}/api/trajectory/replay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ autoHeal: true }),
    }).then((r) => r.json());
    assert.equal(replay.parity.deterministic, true);
    assert.equal(replay.parity.parityScore, 100);

    const verify = await fetch(`${base}/api/trajectory/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ budget: 'balanced' }),
    }).then((r) => r.json());
    assert.equal(verify.integrity.valid, true);
    assert.equal(verify.budgetReport.passed, true);

    const viewerRes = await fetch(`${base}/api/trajectory/viewer?lang=zh`);
    assert.equal(viewerRes.status, 200);
    assert.equal(viewerRes.headers.get('x-content-type-options'), 'nosniff');
    const viewerHtml = await viewerRes.text();
    assert.ok(viewerHtml.includes('lang="zh"'));
    assert.equal(/https?:\/\//i.test(viewerHtml), false);

    // MCP v3.2 tools
    const manifest = await fetch(`${base}/api/mcp/manifest`).then((r) => r.json());
    assert.equal(manifest.serverInfo.version, '3.2.0');
    assert.equal(manifest.tools.length, 14);

    const mcpSim = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'droid_run_simulation', arguments: { scenario: 'happy-release', seed: 12, budget: 'strict' } },
      }),
    }).then((r) => r.json());
    assert.equal(mcpSim.result.structuredContent.budgetReport.passed, true);

    const mcpViewer = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'droid_export_trajectory_viewer', arguments: { lang: 'en' } },
      }),
    }).then((r) => r.json());
    assert.ok(mcpViewer.result.structuredContent.bytes > 8000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('CLI v3 commands simulate, trajectory-replay, verify-budget, and viewer work end-to-end', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-cli3-'));
  try {
    const trajPath = path.join(tmpDir, 'run.trajectory.json');
    const htmlPath = path.join(tmpDir, 'viewer.html');

    const simOut = execFileSync(
      process.execPath,
      ['src/cli.js', 'simulate', '--scenario', 'ui-drift-resilience', '--seed', '42', '--out', trajPath, '--html', htmlPath, '--json'],
      { encoding: 'utf8' },
    );
    const simParsed = JSON.parse(simOut);
    assert.equal(simParsed.budgetReport.passed, true);
    assert.ok(fs.existsSync(trajPath));
    assert.ok(fs.existsSync(htmlPath));

    const repOut = execFileSync(
      process.execPath,
      ['src/cli.js', 'trajectory-replay', '--in', trajPath, '--strict', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(JSON.parse(repOut).deterministic, true);

    const bdgOut = execFileSync(
      process.execPath,
      ['src/cli.js', 'verify-budget', '--in', trajPath, '--budget', 'balanced', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(JSON.parse(bdgOut).passed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
