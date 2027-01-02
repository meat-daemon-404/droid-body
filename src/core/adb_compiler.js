/**
 * Safe Dry-Run ADB Shell Script Compiler for droid-body v3.2.0.
 *
 * Compiles a `.skill.json` workflow or `.trajectory.json` recording into a POSIX
 * shell-quoted dry-run `adb` script containing:
 *   - Explicit `DRY_RUN=1` safety default (prints commands without executing)
 *   - Preflight assertions (`adb` binary, device online, serial match, optional wm size & uiautomator probe)
 *   - Interactive HITL approval checkpoints for high-risk actions (fails closed when non-interactive)
 *   - Concrete per-risk-category rollback / recovery notes
 *
 * IMPORTANT: This module NEVER executes `adb` or spawns any subprocess.
 */

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildAdbCommand } from './device.js';
import { assessActionRisk } from './hitl_gate.js';

export const ADB_SCRIPT_SCHEMA = 'droid-body.adb-script/v3.2';

const SCREEN_COMPONENTS = Object.freeze({
  launcher: 'com.droidbody.launcher/.MainActivity',
  notes: 'com.droidbody.notes/.MainActivity',
  messages: 'com.droidbody.messages/.MainActivity',
  settings: 'com.droidbody.settings/.MainActivity',
});

const ROLLBACK_NOTES_BY_CATEGORY = Object.freeze({
  payment: 'Verify billing/order ledger before retrying any payment or checkout action; issue refund/cancel order if executed unintentionally.',
  destructive: 'Avoid automated `pm clear` or `pm uninstall`; restore app state from local backup if any data was deleted or reset.',
  outbound: 'Review sent messages/posts immediately after approval; use in-app unsend/delete if incorrect content was dispatched.',
  permission: 'Revoke unintended runtime permissions via `adb shell pm revoke <package> <permission>`.',
  credential: 'Rotate exposed tokens/passcodes immediately; never store plaintext OTP/passwords in skill JSON or shell scripts.',
});

const SERIAL_RE = /^[a-zA-Z0-9._:-]+$/;

/**
 * Safely POSIX single-quote any shell argument.
 * Rejects NUL bytes to prevent C-string truncation.
 * @param {unknown} value
 * @returns {string}
 */
export function shQuote(value) {
  const s = String(value ?? '');
  if (s.includes('\0')) {
    throw new Error('Shell argument must not contain NUL bytes.');
  }
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function sanitizeComment(value) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function validateSerial(serial) {
  if (!serial) return null;
  const s = String(serial).trim();
  if (!s) return null;
  if (s.startsWith('-') || !SERIAL_RE.test(s)) {
    throw new Error(`Invalid adb serial "${serial}".`);
  }
  return s;
}

function formatArgvQuoted(argv) {
  return argv.map((arg) => shQuote(arg)).join(' ');
}

function resolveScreenComponent(screenName, packageName) {
  const key = String(screenName || '').trim().toLowerCase();
  if (key in SCREEN_COMPONENTS) return SCREEN_COMPONENTS[key];
  if (packageName && /^[a-zA-Z][a-zA-Z0-9_.]*$/.test(packageName)) {
    return `${packageName}/.MainActivity`;
  }
  return SCREEN_COMPONENTS.launcher;
}

function normalizeSourceSteps(source) {
  if (!source || typeof source !== 'object') {
    throw new Error('Source must be a compiled skill or recorded trajectory object.');
  }
  if (Array.isArray(source.steps) && String(source.schema || '').startsWith('droid-body.trajectory/')) {
    return {
      sourceType: 'trajectory',
      sourceName: String(source.name || 'unnamed-trajectory'),
      sourceHash: source.trajectoryHash || null,
      screenSize: { width: 1080, height: 2400 },
      steps: source.steps.map((s) => ({
        stepId: s.stepId || `t-${(s.index ?? 0) + 1}`,
        action: s.action || 'tap',
        description: s.description || '',
        screen: s.screenAfter || s.screenBefore || 'launcher',
        packageName: s.packageName || '',
        center: s.target?.center || null,
        node: s.target || null,
        input: s.input ?? null,
        status: s.status || 'executed',
        strategy: s.strategy || null,
        selectors: [],
        risk: s.risk || assessActionRisk({ action: s.action, node: s.target, input: s.input, description: s.description }),
        healConfidence: s.heal?.confidence ?? null,
        driftEvent: s.driftEvent || null,
      })),
    };
  }

  if (Array.isArray(source.steps)) {
    return {
      sourceType: 'skill',
      sourceName: String(source.name || 'unnamed-skill'),
      sourceHash: createHash('sha256').update(JSON.stringify(source), 'utf8').digest('hex'),
      screenSize: source.screenSize || { width: 1080, height: 2400 },
      steps: source.steps.map((s, idx) => ({
        stepId: s.stepId || `step-${idx + 1}`,
        action: s.action || 'tap',
        description: s.description || '',
        screen: s.targetScreen || s.expectedScreen || 'launcher',
        packageName: s.snapshot?.packageName || source.packageName || '',
        center: s.snapshot?.center || null,
        node: s.snapshot || null,
        input: s.input ?? null,
        status: 'planned',
        strategy: s.selectors?.[0]?.strategy || null,
        selectors: Array.isArray(s.selectors) ? s.selectors : [],
        risk: s.riskHint?.highRisk
          ? {
              highRisk: true,
              severity: s.riskHint.severity || 'high',
              categories: Array.isArray(s.riskHint.categories) ? s.riskHint.categories : [],
              matchedTerms: [],
            }
          : assessActionRisk({ action: s.action, node: s.snapshot, input: s.input, description: s.description }),
        healConfidence: null,
        driftEvent: null,
      })),
    };
  }

  throw new Error('Source object must contain a "steps" array (skill or trajectory JSON).');
}

/**
 * Compile a skill or trajectory object into a safe dry-run POSIX shell script.
 * Never executes `adb`.
 * @param {object} source
 * @param {{
 *   serial?: string | null,
 *   checkScreenSize?: boolean,
 *   dumpPreflightUi?: boolean,
 *   includeRollback?: boolean,
 *   generatedAt?: string,
 * }} [options]
 */
export function compileAdbScript(source, options = {}) {
  const normalized = normalizeSourceSteps(source);
  const serial = validateSerial(options.serial ?? 'emulator-5554');
  const checkScreenSize = options.checkScreenSize !== false;
  const dumpPreflightUi = options.dumpPreflightUi !== false;
  const includeRollback = options.includeRollback !== false;
  const generatedAt = options.generatedAt || '2026-12-30T10:00:00.000Z';

  const lines = [];
  const emittedCommands = [];
  const riskCategoriesSeen = new Set();
  let hitlCheckpointCount = 0;
  let skippedCount = 0;

  lines.push('#!/usr/bin/env sh');
  lines.push('# =============================================================================');
  lines.push(`# droid-body v3.2.0 — Safe Dry-Run ADB Script (${ADB_SCRIPT_SCHEMA})`);
  lines.push(`# Source:      ${sanitizeComment(normalized.sourceName)} (${normalized.sourceType})`);
  if (normalized.sourceHash) {
    lines.push(`# Source SHA:  ${sanitizeComment(normalized.sourceHash.slice(0, 32))}`);
  }
  lines.push(`# Serial:      ${sanitizeComment(serial || 'any-connected-device')}`);
  lines.push(`# Generated:   ${sanitizeComment(generatedAt)}`);
  lines.push('#');
  lines.push('# SAFETY DEFAULT: DRY_RUN=1 (prints commands without executing).');
  lines.push('# To actually execute mutating steps on an attached device you MUST pass:');
  lines.push('#   DRY_RUN=0 ALLOW_WRITE=1 sh <this-script.sh>');
  lines.push('# High-risk steps additionally pause for explicit HITL confirmation.');
  lines.push('# =============================================================================');
  lines.push('set -eu');
  lines.push('');
  lines.push('DRY_RUN="${DRY_RUN:-1}"');
  lines.push('ALLOW_WRITE="${ALLOW_WRITE:-0}"');
  lines.push('HITL_APPROVED="${HITL_APPROVED:-0}"');
  lines.push(`ADB_SERIAL=${shQuote(serial || '')}`);
  lines.push('');
  lines.push('run_ro() {');
  lines.push('  printf \'%s\\n\' "[PREFLIGHT] $*"');
  lines.push('  if [ "$DRY_RUN" != "0" ]; then');
  lines.push('    return 0');
  lines.push('  fi');
  lines.push('  "$@"');
  lines.push('}');
  lines.push('');
  lines.push('run_write() {');
  lines.push('  if [ "$DRY_RUN" != "0" ]; then');
  lines.push('    printf \'%s\\n\' "[DRY-RUN] $*"');
  lines.push('    return 0');
  lines.push('  fi');
  lines.push('  if [ "$ALLOW_WRITE" != "1" ]; then');
  lines.push('    printf \'%s\\n\' "[BLOCKED] Set ALLOW_WRITE=1 to execute mutating adb command: $*" >&2');
  lines.push('    exit 2');
  lines.push('  fi');
  lines.push('  "$@"');
  lines.push('}');
  lines.push('');
  lines.push('confirm_hitl() {');
  lines.push('  _step_id="$1"');
  lines.push('  _cats="$2"');
  lines.push('  _summary="$3"');
  lines.push('  printf \'%s\\n\' "[HITL-CHECKPOINT] step=${_step_id} risk=[${_cats}] ${_summary}"');
  lines.push('  if [ "$DRY_RUN" != "0" ]; then');
  lines.push('    return 0');
  lines.push('  fi');
  lines.push('  if [ "$HITL_APPROVED" = "1" ]; then');
  lines.push('    printf \'%s\\n\' "[HITL-APPROVED-ENV] step=${_step_id}"');
  lines.push('    return 0');
  lines.push('  fi');
  lines.push('  printf \'%s\' "Approve step ${_step_id}? [y/N]: "');
  lines.push('  read -r _ans || _ans="n"');
  lines.push('  case "$_ans" in');
  lines.push('    y|Y|yes|YES) printf \'%s\\n\' "[HITL-APPROVED] step=${_step_id}" ;;');
  lines.push('    *) printf \'%s\\n\' "[HITL-DENIED] Aborting before step=${_step_id}" >&2; exit 3 ;;');
  lines.push('  esac');
  lines.push('}');
  lines.push('');
  lines.push('# --- Preflight Assertions ---');
  lines.push('command -v adb >/dev/null 2>&1 || { printf \'%s\\n\' "[PREFLIGHT-FAIL] adb not found in PATH" >&2; exit 1; }');
  const devicesCmd = buildAdbCommand('devices', {}, { allowWrite: false });
  lines.push(`run_ro ${formatArgvQuoted(devicesCmd.argv)}`);
  if (serial) {
    lines.push('if [ "$DRY_RUN" = "0" ]; then');
    lines.push('  adb devices | awk \'NR>1 && $2=="device" {print $1}\' | grep -Fxq -- "$ADB_SERIAL" || {');
    lines.push('    printf \'%s\\n\' "[PREFLIGHT-FAIL] Device $ADB_SERIAL is not online" >&2');
    lines.push('    exit 1');
    lines.push('  }');
    lines.push('fi');
  }
  if (checkScreenSize) {
    const w = Math.max(1, Math.round(Number(normalized.screenSize?.width) || 1080));
    const h = Math.max(1, Math.round(Number(normalized.screenSize?.height) || 2400));
    const wmArgv = serial ? ['adb', '-s', serial, 'shell', 'wm', 'size'] : ['adb', 'shell', 'wm', 'size'];
    lines.push(`# Expected logical resolution: ${w}x${h}`);
    lines.push(`run_ro ${formatArgvQuoted(wmArgv)}`);
  }
  if (dumpPreflightUi) {
    const dumpCmd = buildAdbCommand('dumpUiXml', { serial }, { allowWrite: false });
    lines.push(`run_ro ${formatArgvQuoted(dumpCmd.argv)}`);
  }
  lines.push('');
  lines.push('# --- Compiled Action Steps ---');

  for (const step of normalized.steps) {
    const sid = sanitizeComment(step.stepId);
    const desc = sanitizeComment(step.description || step.action);
    const strategyTag = step.strategy ? ` strategy=${sanitizeComment(step.strategy)}` : '';
    const healTag = step.healConfidence !== null ? ` healConf=${Math.round(step.healConfidence * 100)}%` : '';
    lines.push(`# [${sid}] ${step.action}${strategyTag}${healTag}: ${desc}`);

    if (step.selectors?.length) {
      const selSummary = step.selectors
        .slice(0, 3)
        .map((sel) => `${sel.strategy}=${sanitizeComment(sel.value || sel.anchorText || '')}`)
        .join(' -> ');
      lines.push(`#   selectors: ${selSummary}`);
    }

    if (step.action === 'drift') {
      lines.push(`#   [SIMULATION-DRIFT] ${sanitizeComment(step.driftEvent?.fromVersion || 'v1')} -> ${sanitizeComment(step.driftEvent?.toVersion || 'v2')} (no-op on physical device)`);
      skippedCount += 1;
      lines.push('');
      continue;
    }

    if (step.action === 'resolve_deferred_hitl' || step.action === 'hitl_decide') {
      lines.push('#   [HITL-CHECKPOINT-MARKER] Deferred operator decision point (handled inline before mutating step).');
      skippedCount += 1;
      lines.push('');
      continue;
    }

    if (step.status === 'denied_policy') {
      lines.push(`#   [SKIPPED-POLICY-DENIED] Blocked by declarative policy in source run.`);
      skippedCount += 1;
      lines.push('');
      continue;
    }

    if (step.status === 'selector_failed') {
      lines.push('#   [SKIPPED-SELECTOR-FAILED] Unresolved selector in source run.');
      skippedCount += 1;
      lines.push('');
      continue;
    }

    const cats = Array.isArray(step.risk?.categories) ? step.risk.categories : [];
    const isHighRisk = Boolean(step.risk?.highRisk || cats.length > 0 || step.status === 'paused_hitl');
    if (isHighRisk) {
      hitlCheckpointCount += 1;
      for (const c of cats) riskCategoriesSeen.add(c);
      lines.push(
        `confirm_hitl ${shQuote(sid)} ${shQuote(cats.join(',') || 'high-risk')} ${shQuote(desc)}`,
      );
    }

    let cmd = null;
    if (step.action === 'navigate') {
      const component = resolveScreenComponent(step.screen, step.packageName);
      cmd = buildAdbCommand('launch', { serial, component }, { allowWrite: true });
    } else if (step.action === 'tap') {
      const x = Math.max(0, Math.round(Number(step.center?.x ?? 0)));
      const y = Math.max(0, Math.round(Number(step.center?.y ?? 0)));
      cmd = buildAdbCommand('tap', { serial, x, y }, { allowWrite: true });
    } else if (step.action === 'input') {
      const text = step.input !== null && step.input !== undefined && String(step.input).length > 0
        ? String(step.input).replace(/[\r\n\0]+/g, ' ')
        : null;
      if (text) {
        cmd = buildAdbCommand('inputText', { serial, text }, { allowWrite: true });
      } else {
        lines.push('#   [SKIPPED-EMPTY-INPUT] No text payload recorded.');
        skippedCount += 1;
      }
    } else if (step.action === 'scroll') {
      cmd = buildAdbCommand(
        'swipe',
        { serial, x1: 540, y1: 1800, x2: 540, y2: 600, durationMs: 300 },
        { allowWrite: true },
      );
    } else if (step.action === 'wait') {
      lines.push('sleep 1');
      emittedCommands.push({ stepId: sid, action: 'wait', command: 'sleep 1' });
    } else {
      lines.push(`#   [SKIPPED-UNSUPPORTED] action=${sanitizeComment(step.action)}`);
      skippedCount += 1;
    }

    if (cmd) {
      lines.push(`run_write ${formatArgvQuoted(cmd.argv)}`);
      emittedCommands.push({ stepId: sid, action: step.action, command: cmd.command });
    }
    lines.push('');
  }

  const rollbackNotes = [];
  if (includeRollback) {
    lines.push('# --- Rollback & Recovery Notes ---');
    lines.push('# Post-flight read-only check (manual):');
    const postDump = buildAdbCommand('dumpUiXml', { serial }, { allowWrite: false });
    lines.push(`#   ${postDump.command}`);
    const homeCmd = buildAdbCommand('keyevent', { serial, keyCode: 3 }, { allowWrite: true });
    lines.push(`# Return to Home screen (manual):`);
    lines.push(`#   ${homeCmd.command}`);
    if (riskCategoriesSeen.size === 0) {
      const note = 'No high-risk actions detected; if UI state diverges, navigate HOME and re-dump uiautomator XML before re-running.';
      rollbackNotes.push({ category: 'general', note });
      lines.push(`# [general] ${note}`);
    } else {
      for (const cat of [...riskCategoriesSeen].sort()) {
        const note = ROLLBACK_NOTES_BY_CATEGORY[cat] || 'Verify app state manually before retrying this step.';
        rollbackNotes.push({ category: cat, note });
        lines.push(`# [${cat}] ${note}`);
      }
    }
    lines.push('');
  }

  lines.push('printf \'%s\\n\' "[DONE] droid-body script finished (DRY_RUN=${DRY_RUN})"');
  lines.push('');

  const script = lines.join('\n');
  const scriptSha256 = createHash('sha256').update(script, 'utf8').digest('hex');

  return {
    schema: ADB_SCRIPT_SCHEMA,
    dryRunOnly: true,
    sourceType: normalized.sourceType,
    sourceName: normalized.sourceName,
    sourceHash: normalized.sourceHash,
    serial,
    stepCount: normalized.steps.length,
    commandCount: emittedCommands.length,
    hitlCheckpointCount,
    skippedCount,
    riskCategories: [...riskCategoriesSeen].sort(),
    rollbackNotes,
    commands: emittedCommands,
    scriptSha256,
    script,
  };
}

/**
 * Atomically write a compiled shell script with LF line endings and executable bit (0o755 on POSIX).
 * @param {string} outPath
 * @param {string} scriptText
 */
export function writeAdbScriptFile(outPath, scriptText) {
  const abs = path.resolve(outPath);
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(abs)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, scriptText, { encoding: 'utf8', mode: 0o755 });
    fs.renameSync(tmp, abs);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
  return abs;
}
