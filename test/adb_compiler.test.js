import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ADB_SCRIPT_SCHEMA, compileAdbScript, shQuote, writeAdbScriptFile } from '../src/core/adb_compiler.js';
import { buildDefaultDemoSkill } from '../src/core/runtime.js';
import { AndroidWorldSimulator } from '../src/core/world_sim.js';
import { createDroidServer } from '../src/server.js';

test('shQuote safely POSIX single-quotes metacharacters and rejects NUL bytes', () => {
  assert.equal(shQuote('hello world'), "'hello world'");
  assert.equal(shQuote("it's $(whoami); rm -rf /"), "'it'\\''s $(whoami); rm -rf /'");
  assert.throws(() => shQuote('bad\0arg'), /NUL/);
});

test('compileAdbScript compiles a skill into a DRY_RUN=1 script with preflight, HITL checkpoint, and rollback notes', () => {
  const skill = buildDefaultDemoSkill();
  const out = compileAdbScript(skill, { serial: 'emulator-5554', generatedAt: '2026-12-30T10:00:00.000Z' });

  assert.equal(out.schema, ADB_SCRIPT_SCHEMA);
  assert.equal(out.dryRunOnly, true);
  assert.equal(out.sourceType, 'skill');
  assert.equal(out.sourceName, 'send-status-note');
  assert.equal(out.serial, 'emulator-5554');
  assert.equal(out.hitlCheckpointCount, 1);
  assert.deepEqual(out.riskCategories, ['outbound']);
  assert.ok(out.commandCount >= 4);
  assert.match(out.scriptSha256, /^[0-9a-f]{64}$/);

  assert.ok(out.script.startsWith('#!/usr/bin/env sh\n'));
  assert.ok(out.script.includes('DRY_RUN="${DRY_RUN:-1}"'));
  assert.ok(out.script.includes('ALLOW_WRITE="${ALLOW_WRITE:-0}"'));
  assert.ok(out.script.includes('command -v adb >/dev/null 2>&1'));
  assert.ok(out.script.includes("run_ro 'adb' 'devices' '-l'"));
  assert.ok(out.script.includes("confirm_hitl 'step-4' 'outbound'"));
  assert.ok(out.script.includes('# --- Rollback & Recovery Notes ---'));
  assert.ok(out.script.includes('# [outbound]'));
});

test('compileAdbScript handles trajectories with drift, denied policy, and deferred HITL markers', async () => {
  const sim = await new AndroidWorldSimulator({ seed: 99 }).run('policy-stress-test');
  const out = compileAdbScript(sim.trajectory, { serial: 'emulator-5554' });

  assert.equal(out.sourceType, 'trajectory');
  assert.ok(out.skippedCount >= 3);
  assert.ok(out.script.includes('[SIMULATION-DRIFT]'));
  assert.ok(out.script.includes('[SKIPPED-POLICY-DENIED]'));
  assert.ok(out.script.includes('[HITL-CHECKPOINT-MARKER]'));
  assert.ok(out.hitlCheckpointCount >= 1);
});

test('compileAdbScript neutralizes shell injection attempts in descriptions, inputs, and serials', () => {
  assert.throws(
    () => compileAdbScript(buildDefaultDemoSkill(), { serial: 'emu;id' }),
    /Invalid adb serial/,
  );
  assert.throws(
    () => compileAdbScript(buildDefaultDemoSkill(), { serial: '-e' }),
    /Invalid adb serial/,
  );

  const evilSkill = {
    schema: 'droid-body.skill/v1',
    name: 'evil\n$(id)',
    steps: [
      {
        stepId: "s1'$(uname)",
        action: 'input',
        description: 'Inject `id`\n#FAKE_CMD',
        input: "hello'$(rm -rf /); echo pwned",
        snapshot: { text: 'Message', resourceId: 'com.droidbody.messages:id/input_message' },
      },
    ],
  };
  const out = compileAdbScript(evilSkill, { serial: 'emulator-5554' });
  assert.equal(out.script.includes('\n#FAKE_CMD'), false);
  assert.ok(out.script.includes("\\'"));
});

test('writeAdbScriptFile writes atomically and HTTP / MCP / CLI compile-adb work end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-adb-'));
  const server = createDroidServer({ seedDemo: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const outPath = path.join(tmpDir, 'nested', 'demo.sh');
    const skill = buildDefaultDemoSkill();
    const compiled = compileAdbScript(skill);
    writeAdbScriptFile(outPath, compiled.script);
    assert.equal(fs.readFileSync(outPath, 'utf8'), compiled.script);

    const apiRes = await fetch(`${base}/api/adb/compile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ serial: 'emulator-5556' }),
    }).then((r) => r.json());
    assert.equal(apiRes.dryRunOnly, true);
    assert.equal(apiRes.serial, 'emulator-5556');

    const rpc = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 41,
        method: 'tools/call',
        params: { name: 'droid_compile_adb_script', arguments: { serial: 'emulator-5558' } },
      }),
    }).then((r) => r.json());
    assert.equal(rpc.result.structuredContent.dryRunOnly, true);
    assert.equal(rpc.result.structuredContent.serial, 'emulator-5558');

    const cliOut = execFileSync(
      process.execPath,
      ['src/cli.js', 'compile-adb', '--skill', 'skills/send-status-note.skill.json', '--serial', 'emulator-5554', '--json'],
      { encoding: 'utf8' },
    );
    const cliParsed = JSON.parse(cliOut);
    assert.equal(cliParsed.commandCount, 4);
    assert.equal(cliParsed.hitlCheckpointCount, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('compileAdbScript emits valid rollback notes when no high-risk actions exist and handles invalid sources', () => {
  const safeSkill = {
    schema: 'droid-body.skill/v1',
    name: 'safe-nav',
    steps: [
      { stepId: 'n1', action: 'navigate', targetScreen: 'notes', description: 'Open Notes' },
      { stepId: 'n2', action: 'wait', description: 'Wait briefly' },
      { stepId: 'n3', action: 'scroll', description: 'Scroll feed' },
    ],
  };
  const out = compileAdbScript(safeSkill, { serial: null });
  assert.equal(out.hitlCheckpointCount, 0);
  assert.deepEqual(out.rollbackNotes.map((r) => r.category), ['general']);
  assert.ok(out.script.includes('sleep 1'));
  assert.ok(out.script.includes("'swipe'"));
  assert.throws(() => compileAdbScript(null), /Source must be/);
  assert.throws(() => compileAdbScript({}), /steps/);
});
