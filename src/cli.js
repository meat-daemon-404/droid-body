#!/usr/bin/env node
/**
 * droid-body CLI
 * Usage:
 *   node src/cli.js compile [--out skills/send-status-note.skill.json] [--json]
 *   node src/cli.js replay [--skill path] [--mutate] [--json]
 *   node src/cli.js heal [--demo] [--skill path] [--step step-4] [--json]
 *   node src/cli.js audit [--json]
 *   node src/cli.js serve [--port 4173] [--host 127.0.0.1]
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRuntime, buildDefaultDemoSkill } from './core/runtime.js';
import { replaySkill, validateSkill } from './core/skill_compiler.js';
import { proposeHeal } from './core/healer.js';
import { parseUiTreeXml } from './core/ui_tree.js';
import { createDroidServer } from './server.js';

function parseArgs(argv) {
  const cmd = argv[0] || 'help';
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    }
  }
  return { cmd, flags };
}

function loadSkill(skillPath) {
  if (!skillPath) return buildDefaultDemoSkill();
  const abs = path.resolve(skillPath);
  const data = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const check = validateSkill(data);
  if (!check.valid) throw new Error(`Invalid skill at ${abs}: ${check.errors.join(' ')}`);
  return data;
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const asJson = Boolean(flags.json);

  if (cmd === 'compile') {
    const skill = buildDefaultDemoSkill();
    if (flags.out) {
      const outPath = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(skill, null, 2) + '\n', 'utf8');
      if (!asJson) {
        console.log(`Compiled skill "${skill.name}" (${skill.steps.length} steps) -> ${outPath}`);
        return;
      }
    }
    console.log(JSON.stringify(skill, null, 2));
    return;
  }

  if (cmd === 'replay') {
    const runtime = createRuntime({ seedDemo: false });
    const skill = loadSkill(flags.skill);
    if (flags.mutate) runtime.device.mutateUiVersion('v2');
    const result = await replaySkill({
      skill,
      device: runtime.device,
      hitlGate: runtime.hitlGate,
      autoHeal: !flags['no-heal'],
      actor: 'cli-replayer',
    });
    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Replay "${result.skillName}" (UI ${result.uiVersion}): completed=${result.completed}, haltedForHitl=${result.haltedForHitl}`);
      for (const s of result.steps) {
        console.log(`  [${s.status}] ${s.stepId} (${s.strategy || 'none'}) - ${s.description}`);
      }
    }
    return;
  }

  if (cmd === 'heal') {
    const runtime = createRuntime({ seedDemo: false });
    const skill = loadSkill(flags.skill);
    runtime.device.navigate(flags.screen || 'messages');
    runtime.device.mutateUiVersion('v2');
    const tree = parseUiTreeXml(runtime.device.dumpUiXml());
    const step =
      skill.steps.find((s) => s.stepId === flags.step) ||
      skill.steps.find((s) => s.action === 'tap' && s.expectedScreen === (flags.screen || 'messages')) ||
      skill.steps[skill.steps.length - 1];
    const heal = await proposeHeal({ step, tree });
    if (asJson) {
      console.log(JSON.stringify(heal, null, 2));
    } else {
      console.log(`Self-heal [${heal.healed ? 'MATCHED' : 'LOW-CONF'}] step=${heal.stepId} provider=${heal.provider}`);
      console.log(`  Proposed: ${heal.proposal?.targetNode?.resourceId} ("${heal.proposal?.targetNode?.text}")`);
      console.log(`  Confidence: ${(heal.proposal?.confidence * 100).toFixed(1)}% (${heal.proposal?.tier})`);
      console.log(`  Rationale: ${heal.proposal?.rationale}`);
    }
    return;
  }

  if (cmd === 'audit') {
    const runtime = createRuntime({ seedDemo: true });
    const snapshot = runtime.hitlGate.exportSnapshot();
    if (asJson) {
      console.log(JSON.stringify(snapshot, null, 2));
    } else {
      console.log(`Audit chain valid=${snapshot.verification.valid} entries=${snapshot.verification.totalEntries} head=${snapshot.verification.headHash.slice(0, 16)}...`);
      for (const e of snapshot.entries) {
        console.log(`  #${e.seq} ${e.eventType} ${e.entryHash.slice(0, 12)} <- ${e.prevHash.slice(0, 12)}`);
      }
    }
    return;
  }

  if (cmd === 'serve') {
    const port = Number.parseInt(flags.port || process.env.PORT || '4173', 10);
    const host = flags.host || '127.0.0.1';
    const server = createDroidServer({ seedDemo: true });
    server.listen(port, host, () => {
      console.log(`droid-body console listening at http://${host}:${port}`);
    });
    return;
  }

  console.log(`droid-body — Decoupled Android / Emulator Body Runtime

Commands:
  compile [--out path] [--json]               Compile demo trace into .skill.json
  replay  [--skill path] [--mutate] [--json]  Replay skill with self-healing & HITL gate
  heal    [--demo] [--skill path] [--json]    Propose self-healed target after UI v2 drift
  audit   [--json]                            Verify SHA-256 hash-chained audit ledger
  serve   [--port 4173] [--host 127.0.0.1]    Start Supabase-styled control console + MCP API`);
}

main().catch((err) => {
  console.error(`droid-body error: ${err.message}`);
  process.exit(1);
});
