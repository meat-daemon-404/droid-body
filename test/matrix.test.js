import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  DEFAULT_MATRIX_PRESETS,
  DEFAULT_MATRIX_SCENARIOS,
  MATRIX_POLICY_PRESETS,
  MATRIX_SCHEMA,
  loadMatrixFile,
  runMatrix,
  saveMatrixFile,
} from '../src/core/matrix_runner.js';
import { buildMatrixViewerHtml, writeMatrixViewerHtml } from '../src/core/matrix_viewer.js';
import { createDroidServer } from '../src/server.js';

function extractScripts(html) {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  const jsonTag = scripts.find((m) => /type="application\/json"/i.test(m[0]));
  const jsTag = scripts.find((m) => !/type="application\/json"/i.test(m[0]));
  return { jsonText: jsonTag?.[1] || '', jsText: jsTag?.[1] || '' };
}

test('MATRIX_POLICY_PRESETS exposes strict, balanced, and permissive defaults', () => {
  assert.deepEqual(DEFAULT_MATRIX_SCENARIOS, ['happy-release', 'ui-drift-resilience', 'policy-stress-test']);
  assert.deepEqual(DEFAULT_MATRIX_PRESETS, ['strict', 'balanced', 'permissive']);
  assert.deepEqual(Object.keys(MATRIX_POLICY_PRESETS), ['strict', 'balanced', 'permissive']);
  assert.ok(MATRIX_POLICY_PRESETS.strict.policy.blockedPackages.includes('com.droidbody.settings'));
  assert.equal(MATRIX_POLICY_PRESETS.strict.policy.maxActionsPerMinute, 7);
  assert.equal(MATRIX_POLICY_PRESETS.permissive.policy.maxActionsPerMinute, 60);
});

test('runMatrix executes full 3x3 deterministic evaluation grid with integrity & audit checks', async () => {
  const matrix = await runMatrix({ seed: 42, verifyReplay: true });
  assert.equal(matrix.schema, MATRIX_SCHEMA);
  assert.equal(matrix.version, '3.1.0');
  assert.equal(matrix.cells.length, 9);
  assert.equal(matrix.summary.totalCells, 9);
  assert.equal(matrix.summary.passedCells + matrix.summary.failedCells, 9);
  assert.equal(matrix.summary.allIntegrityValid, true);
  assert.equal(matrix.summary.allAuditValid, true);
  assert.equal(matrix.summary.allDeterministic, true);
  assert.equal(matrix.summary.avgReplayParity, 100);
  assert.equal(matrix.byScenario.length, 3);
  assert.equal(matrix.byPreset.length, 3);
  assert.match(matrix.matrixHash, /^[0-9a-f]{64}$/);
});

test('runMatrix enforces expected scenario × preset pass/fail semantics', async () => {
  const matrix = await runMatrix({ seed: 42, verifyReplay: false });
  const cell = (sc, pr) => matrix.cells.find((c) => c.scenario === sc && c.preset === pr);

  // happy-release should pass all 3 presets cleanly
  assert.equal(cell('happy-release', 'strict').passed, true);
  assert.equal(cell('happy-release', 'balanced').passed, true);
  assert.equal(cell('happy-release', 'permissive').passed, true);

  // ui-drift-resilience heals broken selectors on UI v2 across all presets
  for (const preset of DEFAULT_MATRIX_PRESETS) {
    const c = cell('ui-drift-resilience', preset);
    assert.ok(c.healedSteps >= 2, `Expected >=2 healed steps for ${preset}`);
    assert.equal(c.driftEvents, 1);
    assert.equal(c.selectorFailures, 0);
  }
  assert.equal(cell('ui-drift-resilience', 'balanced').passed, true);
  assert.equal(cell('ui-drift-resilience', 'permissive').passed, true);

  // policy-stress-test triggers blocked package denial in strict, fails strict budget, passes permissive
  const stressStrict = cell('policy-stress-test', 'strict');
  assert.equal(stressStrict.passed, false);
  assert.ok(stressStrict.policyDenials >= 1);
  assert.ok(stressStrict.violations.some((v) => v.rule === 'max_policy_denials'));
  assert.equal(cell('policy-stress-test', 'permissive').passed, true);
});

test('runMatrix produces identical matrixHash for identical seeds and varies for different seeds', async () => {
  const a = await runMatrix({ seed: 100, scenarios: ['happy-release'], presets: ['balanced'] });
  const b = await runMatrix({ seed: 100, scenarios: ['happy-release'], presets: ['balanced'] });
  const c = await runMatrix({ seed: 101, scenarios: ['happy-release'], presets: ['balanced'] });
  assert.equal(a.matrixHash, b.matrixHash);
  assert.notEqual(a.matrixHash, c.matrixHash);
});

test('runMatrix supports custom subsets and verifyReplay=false', async () => {
  const matrix = await runMatrix({
    seed: 7,
    scenarios: ['happy-release', 'ui-drift-resilience'],
    presets: ['balanced'],
    verifyReplay: false,
  });
  assert.equal(matrix.cells.length, 2);
  assert.equal(matrix.summary.allDeterministic, null);
  assert.equal(matrix.summary.avgReplayParity, null);
  assert.equal(matrix.cells[0].replayParity, null);
});

test('runMatrix rejects unknown scenario or preset names', async () => {
  await assert.rejects(() => runMatrix({ scenarios: ['nope'] }), /Unknown scenario/);
  await assert.rejects(() => runMatrix({ presets: ['ultra'] }), /Unknown preset/);
});

test('saveMatrixFile and loadMatrixFile round-trip atomically and reject invalid schemas', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-mat-'));
  try {
    const file = path.join(tmpDir, 'nested', 'matrix.json');
    const matrix = await runMatrix({ seed: 9, scenarios: ['happy-release'], presets: ['balanced'], verifyReplay: false });
    saveMatrixFile(file, matrix);
    const loaded = loadMatrixFile(file);
    assert.equal(loaded.matrixHash, matrix.matrixHash);
    assert.equal(loaded.cells.length, 1);

    const bad = path.join(tmpDir, 'bad.json');
    fs.writeFileSync(bad, JSON.stringify({ schema: 'wrong', cells: [] }), 'utf8');
    assert.throws(() => loadMatrixFile(bad), /Invalid matrix file schema/);
    assert.throws(() => loadMatrixFile(path.join(tmpDir, 'missing.json')), /not found/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildMatrixViewerHtml emits zero external URLs, strict CSP, valid JSON/JS, SVG chart, and safe links', async () => {
  const matrix = await runMatrix({ seed: 42, verifyReplay: true });
  const html = buildMatrixViewerHtml(matrix, {
    lang: 'en',
    viewerHref: './',
    jsonDownloadHref: './matrix-scorecard.json',
  });
  assert.ok(html.includes('Content-Security-Policy'));
  assert.ok(html.includes("default-src 'none'"));
  assert.equal(/https?:\/\//i.test(html), false, 'Matrix HTML must contain zero external URLs');
  assert.ok(html.includes('href="./"'));
  assert.ok(html.includes('href="./matrix-scorecard.json"'));
  assert.ok(html.includes('id="score-chart"'));

  const { jsonText, jsText } = extractScripts(html);
  const parsed = JSON.parse(jsonText);
  assert.equal(parsed.matrix.cells.length, 9);
  assert.doesNotThrow(() => new vm.Script(jsText));
});

test('buildMatrixViewerHtml neutralizes XSS, </script> breakouts, and unsafe href schemes', async () => {
  const base = await runMatrix({ seed: 3, scenarios: ['happy-release'], presets: ['balanced'], verifyReplay: false });
  const evil = structuredClone(base);
  evil.scenarios[0].title = '</script><script>alert(1)</script><img src=x onerror=alert(2)>';
  evil.cells[0].summaryText = '</script><svg onload=alert(3)>';

  const html = buildMatrixViewerHtml(evil, {
    lang: 'zh',
    viewerHref: 'javascript:alert(9)',
    jsonDownloadHref: 'data:text/html,<script>alert(8)</script>',
  });
  assert.ok(html.includes('lang="zh"'));
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('javascript:alert'), false);
  assert.equal(html.includes('data:text/html'), false);

  const { jsText } = extractScripts(html);
  assert.doesNotThrow(() => new vm.Script(jsText));
});

test('writeMatrixViewerHtml persists scorecard HTML atomically', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-mview-'));
  try {
    const out = path.join(tmpDir, 'matrix.html');
    const matrix = await runMatrix({ seed: 1, scenarios: ['happy-release'], presets: ['balanced'], verifyReplay: false });
    writeMatrixViewerHtml(out, matrix);
    const content = fs.readFileSync(out, 'utf8');
    assert.ok(content.startsWith('<!doctype html>'));
    assert.ok(content.includes('droid-body v3.1'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP v3.1 matrix endpoints and MCP droid_run_matrix work end-to-end', async () => {
  const server = createDroidServer({ seedDemo: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const auto = await fetch(`${base}/api/matrix`).then((r) => r.json());
    assert.equal(auto.schema, MATRIX_SCHEMA);
    assert.equal(auto.cells.length, 9);

    const runRes = await fetch(`${base}/api/matrix/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seed: 77, scenarios: ['happy-release'], presets: ['strict', 'balanced'], verifyReplay: true }),
    }).then((r) => r.json());
    assert.equal(runRes.seed, 77);
    assert.equal(runRes.cells.length, 2);
    assert.equal(runRes.summary.passedCells, 2);

    const viewer = await fetch(`${base}/api/matrix/viewer?lang=zh`);
    assert.equal(viewer.status, 200);
    assert.equal(viewer.headers.get('x-content-type-options'), 'nosniff');
    const html = await viewer.text();
    assert.ok(html.includes('lang="zh"'));
    assert.equal(/https?:\/\//i.test(html), false);

    const rpc = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 31,
        method: 'tools/call',
        params: { name: 'droid_run_matrix', arguments: { seed: 42, verifyReplay: false } },
      }),
    }).then((r) => r.json());
    assert.equal(rpc.result.structuredContent.summary.totalCells, 9);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('CLI matrix exports JSON/HTML and exits non-zero under --strict when a cell fails', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-mcli-'));
  try {
    const outJson = path.join(tmpDir, 'matrix.json');
    const outHtml = path.join(tmpDir, 'matrix.html');
    const stdout = execFileSync(
      process.execPath,
      ['src/cli.js', 'matrix', '--seed', '42', '--out', outJson, '--html', outHtml, '--json'],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.matrix.cells.length, 9);
    assert.ok(fs.existsSync(outJson));
    assert.ok(fs.existsSync(outHtml));

    // --strict returns exit 1 on full 3x3 because policy-stress-test fails strict budget
    const strictRes = spawnSync(
      process.execPath,
      ['src/cli.js', 'matrix', '--seed', '42', '--scenarios', 'policy-stress-test', '--presets', 'strict', '--strict'],
      { encoding: 'utf8' },
    );
    assert.equal(strictRes.status, 1);

    // --strict returns exit 0 on happy-release × strict
    const strictOk = spawnSync(
      process.execPath,
      ['src/cli.js', 'matrix', '--seed', '42', '--scenarios', 'happy-release', '--presets', 'strict', '--strict'],
      { encoding: 'utf8' },
    );
    assert.equal(strictOk.status, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
