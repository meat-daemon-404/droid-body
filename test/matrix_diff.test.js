import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { MATRIX_DIFF_SCHEMA, diffMatrices, formatMatrixDiffMarkdown } from '../src/core/matrix_diff.js';
import { runMatrix, saveMatrixFile } from '../src/core/matrix_runner.js';
import { createDroidServer } from '../src/server.js';

test('diffMatrices reports identical PASS with zero regressions for identical matrices', async () => {
  const m = await runMatrix({ seed: 42, scenarios: ['happy-release', 'ui-drift-resilience'], presets: ['balanced'], verifyReplay: true });
  const diff = diffMatrices(m, m);
  assert.equal(diff.schema, MATRIX_DIFF_SCHEMA);
  assert.equal(diff.identicalHashes, true);
  assert.equal(diff.hasRegressions, false);
  assert.equal(diff.gatePassed, true);
  assert.equal(diff.counts.regressions, 0);
  assert.equal(diff.counts.improvements, 0);
  assert.equal(diff.counts.unchanged, 2);
  assert.equal(diff.summaryDeltas.avgScoreDelta, 0);
});

test('diffMatrices detects PASS->FAIL, score drop, integrity loss, parity drop, and improvements', async () => {
  const base = await runMatrix({ seed: 42, verifyReplay: true });
  const cand = structuredClone(base);

  // Regress cell 0: PASS -> FAIL and score drop 100 -> 60
  const c0 = cand.cells.find((c) => c.cellId === 'happy-release__strict');
  c0.passed = false;
  c0.score = 60;
  c0.grade = 'D';
  c0.integrityValid = false;
  c0.replayParity = 85.7;
  c0.deterministic = false;

  // Improve policy-stress-test__strict: FAIL 49 -> PASS 100
  const cImp = cand.cells.find((c) => c.cellId === 'policy-stress-test__strict');
  cImp.passed = true;
  cImp.score = 100;
  cImp.grade = 'A+';

  // Add a new passing cell and remove an unchanged cell
  cand.cells = cand.cells.filter((c) => c.cellId !== 'happy-release__permissive');
  cand.cells.push({
    cellId: 'new-scenario__balanced',
    scenario: 'new-scenario',
    preset: 'balanced',
    passed: true,
    score: 95,
    grade: 'A+',
    healedSteps: 1,
    policyDenials: 0,
    replayParity: 100,
  });

  const diff = diffMatrices(base, cand);
  assert.equal(diff.hasRegressions, true);
  assert.equal(diff.gatePassed, false);
  assert.equal(diff.counts.regressions, 1);
  assert.equal(diff.counts.improvements, 1);
  assert.equal(diff.counts.added, 1);
  assert.equal(diff.counts.removed, 1);
  assert.ok(diff.regressions[0].reasons.some((r) => r.includes('PASS -> FAIL')));
  assert.ok(diff.regressions[0].reasons.some((r) => r.includes('SHA-256 integrity')));
  assert.ok(diff.regressions[0].reasons.some((r) => r.includes('replay parity')));
  assert.ok(diff.improvements[0].reasons.some((r) => r.includes('FAIL -> PASS')));
});

test('diffMatrices respects maxScoreDrop tolerance for minor non-failing score variance', async () => {
  const base = await runMatrix({ seed: 1, scenarios: ['happy-release'], presets: ['balanced'], verifyReplay: false });
  const cand = structuredClone(base);
  cand.cells[0].score = 96; // drop of -4 while still passing
  assert.equal(diffMatrices(base, cand, { maxScoreDrop: 0 }).hasRegressions, true);
  assert.equal(diffMatrices(base, cand, { maxScoreDrop: 5 }).hasRegressions, false);
});

test('formatMatrixDiffMarkdown escapes pipe characters and includes summary/regression/cell tables', async () => {
  const base = await runMatrix({ seed: 42, scenarios: ['happy-release'], presets: ['strict'], verifyReplay: true });
  const cand = structuredClone(base);
  cand.cells[0].cellId = 'evil|cell';
  cand.cells[0].passed = false;
  cand.cells[0].score = 40;

  const diff = diffMatrices(base, cand);
  const md = formatMatrixDiffMarkdown(diff);
  assert.ok(md.includes('# droid-body Matrix Regression Diff'));
  assert.ok(md.includes('FAIL (1 regression(s))'));
  assert.ok(md.includes('## Summary Deltas'));
  assert.ok(md.includes('## Regressions'));
  assert.ok(md.includes('## Cell-by-Cell Comparison'));
  assert.ok(md.includes('evil\\|cell'));
});

test('diffMatrices rejects malformed inputs cleanly', () => {
  assert.throws(() => diffMatrices(null, { cells: [] }), /Invalid baseline/);
  assert.throws(() => diffMatrices({ cells: [] }, {}), /Invalid candidate/);
});

test('CLI matrix-diff, HTTP /api/matrix/diff, and MCP droid_diff_matrix work end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-mdiff-'));
  const server = createDroidServer({ seedDemo: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const mBase = await runMatrix({ seed: 42, scenarios: ['happy-release'], presets: ['balanced'], verifyReplay: true });
    const mReg = structuredClone(mBase);
    mReg.matrixHash = 'b'.repeat(64);
    mReg.cells[0].passed = false;
    mReg.cells[0].score = 55;

    const pBase = path.join(tmpDir, 'base.json');
    const pReg = path.join(tmpDir, 'reg.json');
    const pMd = path.join(tmpDir, 'diff.md');
    saveMatrixFile(pBase, mBase);
    saveMatrixFile(pReg, mReg);

    // Self-diff passes with exit 0
    const okRes = spawnSync(
      process.execPath,
      ['src/cli.js', 'matrix-diff', pBase, pBase, '--format', 'markdown', '--fail-on-regression'],
      { encoding: 'utf8' },
    );
    assert.equal(okRes.status, 0);
    assert.ok(okRes.stdout.includes('PASS (no regressions)'));

    // Regressed diff exits 1 under --fail-on-regression and writes Markdown report
    const failRes = spawnSync(
      process.execPath,
      ['src/cli.js', 'matrix-diff', pBase, pReg, '--format', 'markdown', '--out', pMd, '--fail-on-regression'],
      { encoding: 'utf8' },
    );
    assert.equal(failRes.status, 1);
    assert.ok(fs.existsSync(pMd));
    assert.ok(fs.readFileSync(pMd, 'utf8').includes('FAIL (1 regression(s))'));

    // HTTP endpoint (JSON + Markdown)
    const httpJson = await fetch(`${base}/api/matrix/diff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseline: mBase, candidate: mReg }),
    }).then((r) => r.json());
    assert.equal(httpJson.hasRegressions, true);

    const httpMd = await fetch(`${base}/api/matrix/diff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseline: mBase, candidate: mReg, format: 'markdown' }),
    });
    assert.equal(httpMd.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((await httpMd.text()).includes('## Regressions'));

    // MCP tool
    const rpc = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 52,
        method: 'tools/call',
        params: { name: 'droid_diff_matrix', arguments: { baseline: mBase, candidate: mReg, format: 'markdown' } },
      }),
    }).then((r) => r.json());
    assert.equal(rpc.result.structuredContent.gatePassed, false);
    assert.ok(rpc.result.structuredContent.markdown.includes('PASS -> FAIL'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
