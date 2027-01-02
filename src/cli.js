#!/usr/bin/env node
/**
 * droid-body CLI
 * Usage:
 *   node src/cli.js compile [--out skills/send-status-note.skill.json] [--json]
 *   node src/cli.js replay [--skill path] [--mutate] [--json]
 *   node src/cli.js heal [--demo] [--skill path] [--step step-4] [--json]
 *   node src/cli.js audit [--json]
 *   node src/cli.js simulate [--scenario ui-drift-resilience] [--seed 42] [--budget balanced] [--out path] [--html path] [--json]
 *   node src/cli.js trajectory-replay --in path [--json]
 *   node src/cli.js verify-budget --in path [--budget strict|balanced|permissive|path] [--json]
 *   node src/cli.js viewer --in path [--budget preset|path] [--out path] [--lang en|zh]
 *   node src/cli.js matrix [--seed 42] [--scenarios a,b] [--presets x,y] [--no-replay] [--out path] [--html path] [--lang en|zh] [--strict] [--json]
 *   node src/cli.js matrix-diff <base.json> <cand.json> [--format text|json|markdown] [--max-score-drop N] [--out path] [--fail-on-regression]
 *   node src/cli.js compile-adb [--skill path | --trajectory path] [--serial id] [--out path] [--no-rollback] [--json]
 *   node src/cli.js serve [--port 4173] [--host 127.0.0.1]
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRuntime, buildDefaultDemoSkill } from './core/runtime.js';
import { replaySkill, validateSkill } from './core/skill_compiler.js';
import { proposeHeal } from './core/healer.js';
import { parseUiTreeXml } from './core/ui_tree.js';
import { AndroidWorldSimulator, listWorldScenarios } from './core/world_sim.js';
import { loadTrajectoryFile, replayTrajectory, saveTrajectoryFile, verifyTrajectoryIntegrity } from './core/trajectory.js';
import { loadBudgetFile, verifyTrajectoryWithBudget } from './core/budget_verifier.js';
import { writeTrajectoryViewerHtml } from './core/trajectory_viewer.js';
import { loadMatrixFile, runMatrix, saveMatrixFile } from './core/matrix_runner.js';
import { writeMatrixViewerHtml } from './core/matrix_viewer.js';
import { diffMatrices, formatMatrixDiffMarkdown } from './core/matrix_diff.js';
import { compileAdbScript, writeAdbScriptFile } from './core/adb_compiler.js';
import { createDroidServer } from './server.js';

function atomicWrite(outPath, content) {
  const abs = path.resolve(outPath);
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(abs)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, abs);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
  return abs;
}

function parseArgs(argv) {
  const cmd = argv[0] || 'help';
  const flags = {};
  const positionals = [];
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (!next || next.startsWith('--')) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i += 1;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { cmd, flags, positionals };
}

function loadSkill(skillPath) {
  if (!skillPath) return buildDefaultDemoSkill();
  const abs = path.resolve(skillPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Skill file not found: ${abs}`);
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse skill JSON at ${abs}: ${err.message}`);
  }
  const check = validateSkill(data);
  if (!check.valid) throw new Error(`Invalid skill at ${abs}: ${check.errors.join(' ')}`);
  return data;
}

async function main() {
  const { cmd, flags, positionals } = parseArgs(process.argv.slice(2));
  const asJson = Boolean(flags.json);

  if (cmd === 'compile') {
    const skill = buildDefaultDemoSkill();
    if (typeof flags.out === 'string') {
      const outPath = atomicWrite(flags.out, JSON.stringify(skill, null, 2) + '\n');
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

  if (cmd === 'simulate') {
    if (flags['list-scenarios']) {
      console.log(JSON.stringify(listWorldScenarios(), null, 2));
      return;
    }
    const scenario = typeof flags.scenario === 'string' ? flags.scenario : 'ui-drift-resilience';
    const seed = flags.seed !== undefined ? Number.parseInt(String(flags.seed), 10) : 42;
    const budget = typeof flags.budget === 'string' ? loadBudgetFile(flags.budget) : loadBudgetFile('balanced');
    const sim = new AndroidWorldSimulator({ seed: Number.isFinite(seed) ? seed : 42 });
    const res = await sim.run(scenario);
    const budgetReport = verifyTrajectoryWithBudget(res.trajectory, budget);

    let outFile = null;
    let htmlFile = null;
    if (typeof flags.out === 'string') {
      outFile = saveTrajectoryFile(flags.out, res.trajectory);
    }
    if (typeof flags.html === 'string') {
      const lang = flags.lang === 'zh' ? 'zh' : 'en';
      htmlFile = writeTrajectoryViewerHtml(flags.html, res.trajectory, budgetReport, { lang });
    }

    if (asJson) {
      console.log(JSON.stringify({ trajectory: res.trajectory, budgetReport, outFile, htmlFile }, null, 2));
    } else {
      console.log(`Simulated "${res.trajectory.name}" (seed=${res.trajectory.seed}, steps=${res.trajectory.summary.totalSteps}, healed=${res.trajectory.summary.healedSteps}, drift=${res.trajectory.summary.driftEvents})`);
      console.log(`  Integrity: valid=${verifyTrajectoryIntegrity(res.trajectory).valid} hash=${res.trajectory.trajectoryHash.slice(0, 16)}...`);
      console.log(`  Budget:    ${budgetReport.summaryText}`);
      if (outFile) console.log(`  Trajectory JSON -> ${outFile}`);
      if (htmlFile) console.log(`  Viewer HTML     -> ${htmlFile}`);
    }
    if (flags.strict && !budgetReport.passed) process.exit(1);
    return;
  }

  if (cmd === 'trajectory-replay') {
    if (typeof flags.in !== 'string') throw new Error('--in <trajectory.json> is required.');
    const trajectory = loadTrajectoryFile(flags.in);
    const parity = await replayTrajectory({ trajectory, autoHeal: !flags['no-heal'] });
    if (asJson) {
      console.log(JSON.stringify(parity, null, 2));
    } else {
      console.log(`Trajectory replay "${parity.trajectoryName}": deterministic=${parity.deterministic} parity=${parity.parityScore}% (${parity.matchedSteps}/${parity.totalSteps} matched)`);
      if (parity.diffs.length) {
        for (const d of parity.diffs) {
          console.log(`  DIVERGED @ step ${d.index} (${d.stepId}): expected=${JSON.stringify(d.expected)} actual=${JSON.stringify(d.actual)}`);
        }
      }
    }
    if (flags.strict && !parity.deterministic) process.exit(1);
    return;
  }

  if (cmd === 'verify-budget') {
    if (typeof flags.in !== 'string') throw new Error('--in <trajectory.json> is required.');
    const trajectory = loadTrajectoryFile(flags.in);
    const budget = typeof flags.budget === 'string' ? loadBudgetFile(flags.budget) : loadBudgetFile('balanced');
    const report = verifyTrajectoryWithBudget(trajectory, budget);
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Budget [${budget.name}] ${report.summaryText}`);
      for (const v of report.violations) {
        console.log(`  [FAIL] ${v.rule}: actual=${v.actual} limit=${v.limit} (${v.remediation})`);
      }
      for (const w of report.warnings) {
        console.log(`  [WARN] ${w.rule}: actual=${w.actual} limit=${w.limit}`);
      }
    }
    if (!report.passed) process.exit(1);
    return;
  }

  if (cmd === 'viewer') {
    const trajectory = typeof flags.in === 'string'
      ? loadTrajectoryFile(flags.in)
      : (await new AndroidWorldSimulator({ seed: 42 }).run('ui-drift-resilience')).trajectory;
    const budget = typeof flags.budget === 'string' ? loadBudgetFile(flags.budget) : loadBudgetFile('balanced');
    const report = verifyTrajectoryWithBudget(trajectory, budget);
    const outPath = typeof flags.out === 'string' ? flags.out : 'artifacts/trajectory-viewer.html';
    const lang = flags.lang === 'zh' ? 'zh' : 'en';
    const abs = writeTrajectoryViewerHtml(outPath, trajectory, report, { lang });
    console.log(`Generated zero-CDN trajectory viewer (${report.summaryText}) -> ${abs}`);
    return;
  }

  if (cmd === 'matrix') {
    const seed = flags.seed !== undefined ? Number.parseInt(String(flags.seed), 10) : 42;
    const scenarios = typeof flags.scenarios === 'string'
      ? flags.scenarios.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    const presets = typeof flags.presets === 'string'
      ? flags.presets.split(',').map((p) => p.trim()).filter(Boolean)
      : undefined;
    const matrix = await runMatrix({
      seed: Number.isFinite(seed) ? seed : 42,
      scenarios,
      presets,
      verifyReplay: !flags['no-replay'],
    });

    let outFile = null;
    let htmlFile = null;
    if (typeof flags.out === 'string') {
      outFile = saveMatrixFile(flags.out, matrix);
    }
    if (typeof flags.html === 'string') {
      const lang = flags.lang === 'zh' ? 'zh' : 'en';
      htmlFile = writeMatrixViewerHtml(flags.html, matrix, {
        lang,
        viewerHref: typeof flags['viewer-href'] === 'string' ? flags['viewer-href'] : './trajectory-viewer.html',
        jsonDownloadHref: outFile ? `./${path.basename(outFile)}` : undefined,
      });
    }

    if (asJson) {
      console.log(JSON.stringify({ matrix, outFile, htmlFile }, null, 2));
    } else {
      console.log(`Matrix (${matrix.summary.totalCells} cells, seed=${matrix.seed}): ${matrix.summary.passedCells}/${matrix.summary.totalCells} PASS (${matrix.summary.passRate}%), avg=${matrix.summary.avgScore}/100, hash=${matrix.matrixHash.slice(0, 16)}...`);
      for (const c of matrix.cells) {
        const tag = c.passed ? 'PASS' : 'FAIL';
        const parity = c.replayParity !== null ? ` parity=${c.replayParity}%` : '';
        console.log(`  [${tag} ${c.grade}] ${c.scenario.padEnd(20)} × ${c.preset.padEnd(10)} score=${String(c.score).padStart(3)} heal=${c.healedSteps} deny=${c.policyDenials}${parity}`);
      }
      if (outFile) console.log(`  Matrix JSON -> ${outFile}`);
      if (htmlFile) console.log(`  Matrix HTML -> ${htmlFile}`);
    }
    if (flags.strict && matrix.summary.failedCells > 0) process.exit(1);
    return;
  }

  if (cmd === 'matrix-diff') {
    const baseArg = positionals[0] || (typeof flags.base === 'string' ? flags.base : null);
    const candArg = positionals[1] || (typeof flags.cand === 'string' ? flags.cand : null);
    if (!baseArg || !candArg) {
      throw new Error('Usage: node src/cli.js matrix-diff <base.json> <cand.json> [--format text|json|markdown] [--max-score-drop N] [--out path] [--fail-on-regression]');
    }
    const baseMatrix = loadMatrixFile(baseArg);
    const candMatrix = loadMatrixFile(candArg);
    const maxScoreDrop = flags['max-score-drop'] !== undefined ? Number(flags['max-score-drop']) : 0;
    const diff = diffMatrices(baseMatrix, candMatrix, { maxScoreDrop });
    const format = asJson ? 'json' : String(flags.format || 'text').toLowerCase();

    let rendered;
    if (format === 'json') {
      rendered = JSON.stringify(diff, null, 2);
    } else if (format === 'markdown' || format === 'md') {
      rendered = formatMatrixDiffMarkdown(diff);
    } else {
      const verdict = diff.gatePassed ? 'PASS (no regressions)' : `FAIL (${diff.counts.regressions} regression(s))`;
      const outLines = [
        `Matrix diff: ${verdict} | identical=${diff.identicalHashes} | improved=${diff.counts.improvements} unchanged=${diff.counts.unchanged} added=${diff.counts.added} removed=${diff.counts.removed}`,
        `  passRate delta: ${diff.summaryDeltas.passRateDelta >= 0 ? '+' : ''}${diff.summaryDeltas.passRateDelta}% | avgScore delta: ${diff.summaryDeltas.avgScoreDelta >= 0 ? '+' : ''}${diff.summaryDeltas.avgScoreDelta}`,
      ];
      for (const r of diff.regressions) {
        outLines.push(`  [REGRESSION] ${r.cellId}: ${r.reasons.join('; ')}`);
      }
      for (const imp of diff.improvements) {
        outLines.push(`  [IMPROVED]   ${imp.cellId}: ${imp.reasons.join('; ')}`);
      }
      rendered = outLines.join('\n');
    }

    if (typeof flags.out === 'string') {
      const outPath = atomicWrite(flags.out, rendered + '\n');
      if (!asJson && format !== 'markdown' && format !== 'md') {
        console.log(rendered);
        console.log(`  Diff report -> ${outPath}`);
      } else {
        console.log(rendered);
      }
    } else {
      console.log(rendered);
    }

    if (flags['fail-on-regression'] && diff.hasRegressions) {
      process.exit(1);
    }
    return;
  }

  if (cmd === 'compile-adb') {
    const source = typeof flags.trajectory === 'string'
      ? loadTrajectoryFile(flags.trajectory)
      : loadSkill(flags.skill);
    const serial = typeof flags.serial === 'string' ? flags.serial : 'emulator-5554';
    const compiled = compileAdbScript(source, {
      serial,
      includeRollback: !flags['no-rollback'],
      generatedAt: typeof flags['generated-at'] === 'string' ? flags['generated-at'] : undefined,
    });
    let outFile = null;
    if (typeof flags.out === 'string') {
      outFile = writeAdbScriptFile(flags.out, compiled.script);
    }
    if (asJson) {
      console.log(JSON.stringify({ ...compiled, outFile }, null, 2));
    } else if (outFile) {
      console.log(`Compiled dry-run ADB script (${compiled.commandCount} cmds, ${compiled.hitlCheckpointCount} HITL checkpoints, ${compiled.skippedCount} skipped) -> ${outFile}`);
      console.log(`  SHA-256: ${compiled.scriptSha256.slice(0, 16)}... (DRY_RUN=1 default, never auto-executes adb)`);
    } else {
      process.stdout.write(compiled.script);
    }
    return;
  }

  if (cmd === 'serve') {
    const rawPort = typeof flags.port === 'string' ? flags.port : (process.env.PORT || '4173');
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid port "${rawPort}". Expected integer in 1..65535.`);
    }
    const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
    const server = createDroidServer({ seedDemo: true });
    server.listen(port, host, () => {
      console.log(`droid-body console listening at http://${host}:${port}`);
    });
    return;
  }

  console.log(`droid-body v3.2 — Decoupled Android / Emulator Body Runtime

Commands:
  compile           [--out path] [--json]               Compile demo trace into .skill.json
  replay            [--skill path] [--mutate] [--json]  Replay skill with self-healing & HITL gate
  heal              [--demo] [--skill path] [--json]    Propose self-healed target after UI v2 drift
  audit             [--json]                            Verify SHA-256 hash-chained audit ledger
  simulate          [--scenario name] [--seed N]        Run closed-loop world simulator + export JSON/HTML
                    [--budget preset|path] [--out p] [--html p] [--json]
  trajectory-replay --in path [--strict] [--json]       Deterministically replay & verify parity
  verify-budget     --in path [--budget preset|path]    Verify constraint & drift budget scorecard
  viewer            [--in path] [--out path] [--lang]   Export zero-CDN interactive HTML trajectory viewer
  matrix            [--seed N] [--out p] [--html p]     Run 3×3 scenario × preset evaluation matrix
                    [--scenarios a,b] [--presets x,y] [--no-replay] [--strict] [--json]
  matrix-diff       <base.json> <cand.json>             Diff two matrix scorecards for regressions
                    [--format text|json|markdown] [--max-score-drop N] [--out p] [--fail-on-regression]
  compile-adb       [--skill p | --trajectory p]        Compile safe dry-run POSIX adb shell script
                    [--serial id] [--out p] [--no-rollback] [--json]
  serve             [--port 4173] [--host 127.0.0.1]    Start Supabase-styled control console + MCP API`);
}

main().catch((err) => {
  console.error(`droid-body error: ${err.message}`);
  process.exit(1);
});
