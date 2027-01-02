/**
 * Zero-dependency HTTP server (`node:http`) serving the Supabase-styled
 * droid-body control console (`public/`), REST API, and MCP JSON-RPC 2.0 endpoint.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRuntime } from './core/runtime.js';
import { parseUiTreeXml, serializeTreeJson } from './core/ui_tree.js';
import { compileSkill, replaySkill, resolveSelectorChain } from './core/skill_compiler.js';
import { proposeHeal, applyHealPatch } from './core/healer.js';
import { buildAdbCommand } from './core/device.js';
import { getMcpManifest, handleMcpRpc } from './core/mcp.js';
import { AndroidWorldSimulator, listWorldScenarios } from './core/world_sim.js';
import { replayTrajectory, verifyTrajectoryIntegrity } from './core/trajectory.js';
import { verifyTrajectoryWithBudget, BUDGET_PRESETS } from './core/budget_verifier.js';
import { buildTrajectoryViewerHtml } from './core/trajectory_viewer.js';
import { runMatrix } from './core/matrix_runner.js';
import { buildMatrixViewerHtml } from './core/matrix_viewer.js';
import { diffMatrices, formatMatrixDiffMarkdown } from './core/matrix_diff.js';
import { compileAdbScript } from './core/adb_compiler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 2 * 1024 * 1024) {
        const err = new Error('Request body exceeds 2 MB limit.');
        err.statusCode = 413;
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        settled = true;
        return resolve({});
      }
      try {
        settled = true;
        resolve(JSON.parse(raw));
      } catch {
        fail(new Error('Invalid JSON request body.'));
      }
    });
    req.on('error', fail);
  });
}

function serveStatic(res, urlPath, headOnly = false) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
  } catch {
    sendJson(res, 400, { error: 'Malformed URL encoding.' });
    return;
  }
  const relPath = decoded.replace(/^[/\\]+/, '');
  const publicRoot = path.resolve(PUBLIC_DIR);
  const fullPath = path.resolve(publicRoot, relPath);
  if (fullPath !== publicRoot && !fullPath.startsWith(publicRoot + path.sep)) {
    sendJson(res, 403, { error: 'Forbidden path.' });
    return;
  }
  if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    sendJson(res, 404, { error: 'Not found.' });
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'content-type': MIME_TYPES[ext] || 'application/octet-stream',
    'x-content-type-options': 'nosniff',
  });
  if (headOnly) {
    res.end();
    return;
  }
  fs.createReadStream(fullPath).pipe(res);
}

/**
 * Create a Node HTTP server bound to a droid-body runtime instance.
 */
export function createDroidServer(options = {}) {
  const runtime = options.runtime || createRuntime({ seedDemo: options.seedDemo !== false });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = req.method || 'GET';

    try {
      // --- Health & State ---
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, service: 'droid-body', version: '3.2.0' });
      }
      if (method === 'GET' && pathname === '/api/state') {
        return sendJson(res, 200, runtime.getStatePayload());
      }

      // --- Device Controls ---
      if (method === 'POST' && pathname === '/api/device/navigate') {
        const body = await readJsonBody(req);
        const snap = runtime.device.navigate(body.screen);
        runtime.recordAction({
          action: 'navigate',
          targetScreen: snap.currentScreen,
          expectedScreen: snap.currentScreen,
          description: `Navigate to ${snap.currentScreen}`,
        });
        runtime.hitlGate.recordAudit('DEVICE_NAVIGATE', { screen: snap.currentScreen });
        return sendJson(res, 200, runtime.getStatePayload());
      }

      if (method === 'POST' && pathname === '/api/device/mutate') {
        const body = await readJsonBody(req);
        const nextVersion = body.version || (runtime.device.uiVersion === 'v1' ? 'v2' : 'v1');
        runtime.device.mutateUiVersion(nextVersion);
        runtime.hitlGate.recordAudit('UI_DRIFT_MUTATION', {
          uiVersion: nextVersion,
          screen: runtime.device.currentScreen,
        });
        // Automatically preview healing on the active skill's first broken selector when mutated to v2.
        if (nextVersion === 'v2') {
          const tree = parseUiTreeXml(runtime.device.dumpUiXml());
          const skill = runtime.getActiveSkill();
          const screenSteps = skill.steps.filter((s) => s.expectedScreen === runtime.device.currentScreen && s.selectors?.length);
          const pool = screenSteps.length > 0 ? screenSteps : skill.steps.filter((s) => s.selectors?.length);
          const candidateStep =
            pool.find((s) => s.action === 'tap' && !resolveSelectorChain(tree, s).matched) ||
            pool.find((s) => !resolveSelectorChain(tree, s).matched) ||
            null;
          if (candidateStep) {
            const heal = await proposeHeal({ step: candidateStep, tree });
            runtime.setLastHeal(heal);
          }
        } else {
          runtime.setLastHeal(null);
        }
        return sendJson(res, 200, runtime.getStatePayload());
      }

      if (method === 'POST' && pathname === '/api/device/tap') {
        const body = await readJsonBody(req);
        const result = runtime.executeTap(body.nodeId, body.actor || 'console-operator');
        return sendJson(res, 200, { result, state: runtime.getStatePayload() });
      }

      if (method === 'POST' && pathname === '/api/device/input') {
        const body = await readJsonBody(req);
        const result = runtime.executeInput(body.nodeId, body.text ?? '', body.actor || 'console-operator');
        return sendJson(res, 200, { result, state: runtime.getStatePayload() });
      }

      if (method === 'POST' && pathname === '/api/ui-tree/parse') {
        const body = await readJsonBody(req);
        const tree = parseUiTreeXml(body.xml || '');
        return sendJson(res, 200, serializeTreeJson(tree));
      }

      // --- Recorder & Skill Compiler ---
      if (method === 'POST' && pathname === '/api/record/toggle') {
        const body = await readJsonBody(req);
        const next = body.recording !== undefined ? Boolean(body.recording) : !runtime.getRecording();
        runtime.setRecording(next);
        runtime.hitlGate.recordAudit(next ? 'RECORDING_STARTED' : 'RECORDING_STOPPED', {
          screen: runtime.device.currentScreen,
        });
        return sendJson(res, 200, runtime.getStatePayload());
      }

      if (method === 'POST' && pathname === '/api/skill/compile') {
        const body = await readJsonBody(req);
        const trace = Array.isArray(body.trace) && body.trace.length > 0 ? body.trace : runtime.getRecordedTrace();
        if (!trace.length) {
          return sendJson(res, 400, { error: 'No recorded actions to compile. Start recording and tap UI elements first.' });
        }
        const skill = compileSkill({
          name: body.name || `recorded-skill-${Date.now().toString().slice(-4)}`,
          description: body.description || '',
          packageName: runtime.device.getUiTree().packageName,
          screenSize: runtime.device.screenSize,
          trace,
        });
        runtime.setActiveSkill(skill);
        runtime.setRecording(false);
        runtime.clearRecordedTrace();
        runtime.hitlGate.recordAudit('SKILL_COMPILED', {
          skill: skill.name,
          steps: skill.steps.length,
        });
        return sendJson(res, 200, { skill, state: runtime.getStatePayload() });
      }

      if (method === 'POST' && pathname === '/api/skill/replay') {
        const body = await readJsonBody(req);
        const skill = body.skill || runtime.getActiveSkill();
        const replay = await replaySkill({
          skill,
          device: runtime.device,
          hitlGate: runtime.hitlGate,
          autoHeal: body.autoHeal !== false,
          stopOnHitl: body.stopOnHitl !== false,
          actor: body.actor || 'skill-replayer',
        });
        runtime.setLastReplay(replay);
        const healedStep = replay.steps.find((s) => s.heal);
        if (healedStep) runtime.setLastHeal(healedStep.heal);
        const hitlStep = replay.steps.find((s) => s.approval && s.targetNode);
        if (hitlStep) {
          runtime.registerPendingApproval(hitlStep.approval.id, {
            action: hitlStep.action,
            nodeId: hitlStep.targetNode.id,
            screen: hitlStep.screen,
            expectedResourceId: hitlStep.targetNode.resourceId || '',
          });
        }
        return sendJson(res, 200, { replay, state: runtime.getStatePayload() });
      }

      // --- Self-Healer ---
      if (method === 'POST' && pathname === '/api/heal/propose') {
        const body = await readJsonBody(req);
        const skill = body.skill || runtime.getActiveSkill();
        const step =
          skill.steps.find((s) => s.stepId === body.stepId) ||
          skill.steps.find((s) => s.expectedScreen === runtime.device.currentScreen && s.action === 'tap') ||
          skill.steps.find((s) => s.selectors?.length) ||
          skill.steps[skill.steps.length - 1];
        const tree = body.xml ? parseUiTreeXml(body.xml) : runtime.device.getUiTree();
        const heal = await proposeHeal({
          step,
          tree,
          minConfidence: body.minConfidence ?? 0.48,
          vlm: body.vlm || null,
        });
        runtime.setLastHeal(heal);
        return sendJson(res, 200, { heal, state: runtime.getStatePayload() });
      }

      if (method === 'POST' && pathname === '/api/heal/apply') {
        const body = await readJsonBody(req);
        const skill = runtime.getActiveSkill();
        const heal = body.heal || runtime.getStatePayload().lastHeal;
        if (!heal || !heal.stepId) {
          return sendJson(res, 400, { error: 'No active heal proposal available to apply.' });
        }
        const patched = applyHealPatch(skill, heal.stepId, heal);
        runtime.setActiveSkill(patched);
        runtime.hitlGate.recordAudit('HEAL_PATCH_APPLIED', {
          skill: patched.name,
          stepId: heal.stepId,
          confidence: heal.proposal?.confidence,
          newResourceId: heal.proposal?.targetNode?.resourceId,
        });
        return sendJson(res, 200, { skill: patched, state: runtime.getStatePayload() });
      }

      // --- HITL Gate & Audit ---
      if (method === 'POST' && pathname === '/api/hitl/decide') {
        const body = await readJsonBody(req);
        if (!body.approvalId || !['approve', 'deny'].includes(body.decision)) {
          return sendJson(res, 400, { error: 'approvalId and decision ("approve" | "deny") are required.' });
        }
        const decision = runtime.decideHitl(body.approvalId, body.decision, {
          reviewer: body.reviewer || 'human-operator',
          note: body.note,
        });
        return sendJson(res, 200, { decision, state: runtime.getStatePayload() });
      }

      if (method === 'GET' && pathname === '/api/audit/verify') {
        return sendJson(res, 200, {
          verification: runtime.hitlGate.verifyAuditChain(),
          entries: runtime.hitlGate.getAuditLog(),
        });
      }

      // --- Declarative Policy Engine (v2.0) ---
      if (method === 'GET' && pathname === '/api/policy') {
        return sendJson(res, 200, { policy: runtime.policyEngine.getPolicy() });
      }
      if (method === 'POST' && pathname === '/api/policy') {
        const body = await readJsonBody(req);
        const policy = runtime.policyEngine.setPolicy(body.policy || body);
        runtime.hitlGate.recordAudit('POLICY_UPDATED', {
          name: policy.name,
          blockedPackages: policy.blockedPackages.length,
          maxActionsPerMinute: policy.maxActionsPerMinute,
          allowedHoursEnabled: policy.allowedHours.enabled,
        });
        return sendJson(res, 200, { policy, state: runtime.getStatePayload() });
      }

      // --- World Simulator, Trajectory Replay, Budget Verifier & Viewer (v3.0) ---
      if (method === 'GET' && pathname === '/api/sim/scenarios') {
        return sendJson(res, 200, {
          scenarios: listWorldScenarios(),
          budgetPresets: Object.keys(BUDGET_PRESETS),
        });
      }

      if (method === 'POST' && pathname === '/api/sim/run') {
        const body = await readJsonBody(req);
        const scenario = body.scenario || 'ui-drift-resilience';
        const seed = Number.isInteger(body.seed) ? body.seed : 42;
        const sim = new AndroidWorldSimulator({
          seed,
          autoHeal: body.autoHeal !== false,
          policy: body.policy || null,
        });
        const simRes = await sim.run(scenario);
        const budgetReport = verifyTrajectoryWithBudget(simRes.trajectory, body.budget || 'balanced');
        runtime.setLastTrajectory(simRes.trajectory);
        runtime.setLastBudgetReport(budgetReport);
        runtime.hitlGate.recordAudit('WORLD_SIM_RUN', {
          scenario: simRes.trajectory.name,
          seed,
          steps: simRes.trajectory.summary.totalSteps,
          healed: simRes.trajectory.summary.healedSteps,
          budgetPassed: budgetReport.passed,
          budgetScore: budgetReport.score,
        });
        return sendJson(res, 200, {
          trajectory: simRes.trajectory,
          budgetReport,
          audit: simRes.audit.verification,
        });
      }

      if (method === 'GET' && pathname === '/api/trajectory') {
        let trajectory = runtime.getLastTrajectory();
        let budgetReport = runtime.getLastBudgetReport();
        if (!trajectory) {
          const sim = new AndroidWorldSimulator({ seed: 42 });
          const simRes = await sim.run('ui-drift-resilience');
          trajectory = simRes.trajectory;
          budgetReport = verifyTrajectoryWithBudget(trajectory, 'balanced');
          runtime.setLastTrajectory(trajectory);
          runtime.setLastBudgetReport(budgetReport);
        }
        return sendJson(res, 200, { trajectory, budgetReport });
      }

      if (method === 'POST' && pathname === '/api/trajectory/replay') {
        const body = await readJsonBody(req);
        const trajectory = body.trajectory || runtime.getLastTrajectory();
        if (!trajectory) {
          return sendJson(res, 400, { error: 'No trajectory provided or recorded yet.' });
        }
        const parity = await replayTrajectory({
          trajectory,
          autoHeal: body.autoHeal !== false,
          policy: body.policy || null,
        });
        return sendJson(res, 200, { parity });
      }

      if (method === 'POST' && pathname === '/api/trajectory/verify') {
        const body = await readJsonBody(req);
        const trajectory = body.trajectory || runtime.getLastTrajectory();
        if (!trajectory) {
          return sendJson(res, 400, { error: 'No trajectory provided or recorded yet.' });
        }
        const integrity = verifyTrajectoryIntegrity(trajectory);
        const budgetReport = verifyTrajectoryWithBudget(trajectory, body.budget || 'balanced');
        return sendJson(res, 200, { integrity, budgetReport });
      }

      if (method === 'GET' && pathname === '/api/trajectory/viewer') {
        let trajectory = runtime.getLastTrajectory();
        if (!trajectory) {
          const sim = new AndroidWorldSimulator({ seed: 42 });
          const simRes = await sim.run('ui-drift-resilience');
          trajectory = simRes.trajectory;
          runtime.setLastTrajectory(trajectory);
        }
        const budgetParam = url.searchParams.get('budget') || 'balanced';
        const langParam = url.searchParams.get('lang') === 'zh' ? 'zh' : 'en';
        const report = verifyTrajectoryWithBudget(trajectory, budgetParam);
        const html = buildTrajectoryViewerHtml(trajectory, report, { lang: langParam, matrixHref: '/api/matrix/viewer' });
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        });
        return res.end(html);
      }

      // --- Multi-Scenario × Multi-Preset Matrix Runner (v3.1) ---
      if (method === 'GET' && pathname === '/api/matrix') {
        let matrix = runtime.getLastMatrix();
        if (!matrix) {
          matrix = await runMatrix({ seed: 42, verifyReplay: true });
          runtime.setLastMatrix(matrix);
        }
        return sendJson(res, 200, matrix);
      }

      if (method === 'POST' && pathname === '/api/matrix/run') {
        const body = await readJsonBody(req);
        const seed = Number.isInteger(body.seed) ? body.seed : 42;
        const matrix = await runMatrix({
          seed,
          scenarios: body.scenarios,
          presets: body.presets,
          autoHeal: body.autoHeal !== false,
          verifyReplay: body.verifyReplay !== false,
        });
        runtime.setLastMatrix(matrix);
        runtime.hitlGate.recordAudit('MATRIX_RUN', {
          seed,
          totalCells: matrix.summary.totalCells,
          passedCells: matrix.summary.passedCells,
          avgScore: matrix.summary.avgScore,
          matrixHash: matrix.matrixHash.slice(0, 16),
        });
        return sendJson(res, 200, matrix);
      }

      if (method === 'GET' && pathname === '/api/matrix/viewer') {
        let matrix = runtime.getLastMatrix();
        if (!matrix) {
          matrix = await runMatrix({ seed: 42, verifyReplay: true });
          runtime.setLastMatrix(matrix);
        }
        const langParam = url.searchParams.get('lang') === 'zh' ? 'zh' : 'en';
        const html = buildMatrixViewerHtml(matrix, {
          lang: langParam,
          viewerHref: '/api/trajectory/viewer',
        });
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        });
        return res.end(html);
      }

      if (method === 'POST' && pathname === '/api/matrix/diff') {
        const body = await readJsonBody(req);
        if (!body.baseline || !body.candidate) {
          return sendJson(res, 400, { error: 'Both baseline and candidate matrix objects are required.' });
        }
        const diff = diffMatrices(body.baseline, body.candidate, { maxScoreDrop: body.maxScoreDrop ?? 0 });
        if (body.format === 'markdown') {
          const md = formatMatrixDiffMarkdown(diff);
          res.writeHead(200, {
            'content-type': 'text/markdown; charset=utf-8',
            'x-content-type-options': 'nosniff',
            'cache-control': 'no-store',
          });
          return res.end(md);
        }
        return sendJson(res, 200, diff);
      }

      if (method === 'POST' && pathname === '/api/adb/compile') {
        const body = await readJsonBody(req);
        const source = body.source || body.skill || body.trajectory || runtime.getActiveSkill();
        const compiled = compileAdbScript(source, {
          serial: body.serial ?? runtime.device.serial,
          includeRollback: body.includeRollback !== false,
          checkScreenSize: body.checkScreenSize !== false,
          dumpPreflightUi: body.dumpPreflightUi !== false,
        });
        return sendJson(res, 200, compiled);
      }

      // --- ADB Preview & MCP ---
      if (method === 'POST' && pathname === '/api/adb/preview') {
        const body = await readJsonBody(req);
        const cmd = buildAdbCommand(body.action || 'dumpUiXml', body.params || {}, {
          allowWrite: Boolean(body.allowWrite),
          serial: body.serial || runtime.device.serial,
        });
        return sendJson(res, 200, cmd);
      }

      if (method === 'GET' && pathname === '/api/mcp/manifest') {
        return sendJson(res, 200, getMcpManifest());
      }

      if (method === 'POST' && pathname === '/api/mcp') {
        const rpcReq = await readJsonBody(req);
        const rpcRes = await handleMcpRpc(rpcReq, runtime);
        return sendJson(res, 200, rpcRes);
      }

      if (method === 'GET' || method === 'HEAD') {
        return serveStatic(res, pathname, method === 'HEAD');
      }

      return sendJson(res, 404, { error: `Route ${method} ${pathname} not found.` });
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
      return sendJson(res, status, { error: err.message });
    }
  });

  server.droidRuntime = runtime;
  return server;
}
