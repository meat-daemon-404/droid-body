/**
 * Minimal Model Context Protocol (MCP) JSON-RPC 2.0 tool manifest & dispatcher
 * exposing droid-body capabilities to local coding agents.
 */

import { buildAdbCommand } from './device.js';
import { proposeHeal } from './healer.js';
import { replaySkill } from './skill_compiler.js';
import { parseUiTreeXml, summarizeTree } from './ui_tree.js';
import { AndroidWorldSimulator } from './world_sim.js';
import { verifyTrajectoryWithBudget } from './budget_verifier.js';
import { buildTrajectoryViewerHtml } from './trajectory_viewer.js';
import { runMatrix } from './matrix_runner.js';
import { diffMatrices, formatMatrixDiffMarkdown } from './matrix_diff.js';
import { compileAdbScript } from './adb_compiler.js';

export const MCP_SERVER_INFO = {
  name: 'droid-body',
  version: '3.2.0',
  protocolVersion: '2024-11-05',
  description: 'Local-first decoupled Android / emulator body runtime with UI-tree skill compilation, self-healing selectors, closed-loop world simulation, drift budget verification, 3x3 matrix scorecard & regression diff, dry-run adb script compiler, interactive HTML trajectory viewer, and SHA-256 HITL gating.',
};

export const MCP_TOOLS = [
  {
    name: 'droid_dump_ui_tree',
    description: 'Dump the live Android uiautomator XML hierarchy and normalized node summary.',
    inputSchema: { type: 'object', properties: { includeXml: { type: 'boolean', default: true } } },
  },
  {
    name: 'droid_tap',
    description: 'Tap a UI node by id (intercepted automatically by the HITL approval gate if high-risk).',
    inputSchema: {
      type: 'object',
      required: ['nodeId'],
      properties: { nodeId: { type: 'string' }, actor: { type: 'string', default: 'mcp-agent' } },
    },
  },
  {
    name: 'droid_navigate',
    description: 'Navigate mock Android device between Launcher, Notes, Messages, and AppSettings.',
    inputSchema: {
      type: 'object',
      required: ['screen'],
      properties: { screen: { type: 'string', enum: ['launcher', 'notes', 'messages', 'settings'] } },
    },
  },
  {
    name: 'droid_replay_skill',
    description: 'Replay the loaded deterministic .skill.json workflow with self-healing fallback and HITL gating.',
    inputSchema: {
      type: 'object',
      properties: { autoHeal: { type: 'boolean', default: true } },
    },
  },
  {
    name: 'droid_heal_selector',
    description: 'Run offline heuristic / optional VLM self-healing for a skill step against the live UI tree.',
    inputSchema: {
      type: 'object',
      properties: { stepId: { type: 'string' } },
    },
  },
  {
    name: 'droid_hitl_decide',
    description: 'Approve or deny a pending HITL high-risk action request.',
    inputSchema: {
      type: 'object',
      required: ['approvalId', 'decision'],
      properties: {
        approvalId: { type: 'string' },
        decision: { type: 'string', enum: ['approve', 'deny'] },
        note: { type: 'string' },
      },
    },
  },
  {
    name: 'droid_audit_verify',
    description: 'Verify every SHA-256 hash link in the tamper-evident audit ledger.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'droid_adb_preview',
    description: 'Build a safe read-only (or opt-in write) adb shell command without executing it.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string' },
        params: { type: 'object' },
        allowWrite: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'droid_run_simulation',
    description: 'Run a deterministic closed-loop Android world simulation scenario and verify it against a drift/constraint budget.',
    inputSchema: {
      type: 'object',
      properties: {
        scenario: { type: 'string', enum: ['happy-release', 'ui-drift-resilience', 'policy-stress-test'], default: 'ui-drift-resilience' },
        seed: { type: 'integer', default: 42 },
        budget: { type: 'string', enum: ['strict', 'balanced', 'permissive'], default: 'balanced' },
      },
    },
  },
  {
    name: 'droid_verify_budget',
    description: 'Verify the latest or provided trajectory against constraint, drift, loop-guard, and HITL safety budgets.',
    inputSchema: {
      type: 'object',
      properties: {
        trajectory: { type: 'object' },
        budget: { type: ['string', 'object'], default: 'balanced' },
      },
    },
  },
  {
    name: 'droid_export_trajectory_viewer',
    description: 'Generate a zero-CDN self-contained interactive HTML trajectory viewer with scrubber and risk highlights.',
    inputSchema: {
      type: 'object',
      properties: {
        trajectory: { type: 'object' },
        budget: { type: ['string', 'object'], default: 'balanced' },
        lang: { type: 'string', enum: ['en', 'zh'], default: 'en' },
      },
    },
  },
  {
    name: 'droid_run_matrix',
    description: 'Run the multi-scenario × multi-preset deterministic evaluation matrix (3×3 = 9 runs) with replay parity & budget scores.',
    inputSchema: {
      type: 'object',
      properties: {
        seed: { type: 'integer', default: 42 },
        scenarios: { type: 'array', items: { type: 'string' } },
        presets: { type: 'array', items: { type: 'string' } },
        verifyReplay: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'droid_diff_matrix',
    description: 'Diff a baseline vs candidate matrix scorecard JSON to detect regressions, score deltas, and parity drops.',
    inputSchema: {
      type: 'object',
      required: ['baseline', 'candidate'],
      properties: {
        baseline: { type: 'object' },
        candidate: { type: 'object' },
        maxScoreDrop: { type: 'number', default: 0 },
        format: { type: 'string', enum: ['json', 'markdown'], default: 'json' },
      },
    },
  },
  {
    name: 'droid_compile_adb_script',
    description: 'Compile the active skill or a provided skill/trajectory into a safe shell-quoted dry-run adb shell script with preflight assertions, HITL checkpoints, and rollback notes.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'object' },
        serial: { type: 'string', default: 'emulator-5554' },
        includeRollback: { type: 'boolean', default: true },
      },
    },
  },
];

export function getMcpManifest() {
  return {
    serverInfo: MCP_SERVER_INFO,
    capabilities: { tools: { listChanged: false } },
    tools: MCP_TOOLS,
  };
}

/**
 * Dispatch a JSON-RPC 2.0 MCP request against a live droid-body runtime context.
 */
export async function handleMcpRpc(rpcRequest, runtime) {
  const id = rpcRequest?.id ?? null;
  const method = rpcRequest?.method;
  const params = rpcRequest?.params || {};

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_SERVER_INFO.protocolVersion,
          serverInfo: MCP_SERVER_INFO,
          capabilities: { tools: {} },
        },
      };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: MCP_TOOLS },
      };
    }

    if (method === 'tools/call') {
      const toolName = params.name;
      const args = params.arguments || {};
      let payload;

      switch (toolName) {
        case 'droid_dump_ui_tree': {
          const snap = runtime.device.getSnapshot();
          const tree = parseUiTreeXml(snap.xml);
          payload = {
            screen: snap.currentScreen,
            uiVersion: snap.uiVersion,
            summary: summarizeTree(tree),
            ...(args.includeXml === false ? {} : { xml: snap.xml }),
          };
          break;
        }
        case 'droid_navigate':
          payload = { screen: runtime.device.navigate(args.screen).currentScreen };
          break;
        case 'droid_tap': {
          payload = runtime.executeTap(args.nodeId, args.actor || 'mcp-agent');
          break;
        }
        case 'droid_replay_skill':
          payload = await replaySkill({
            skill: runtime.getActiveSkill(),
            device: runtime.device,
            hitlGate: runtime.hitlGate,
            autoHeal: args.autoHeal !== false,
            actor: 'mcp-agent',
          });
          break;
        case 'droid_heal_selector': {
          const skill = runtime.getActiveSkill();
          const step = skill.steps.find((s) => s.stepId === args.stepId) || skill.steps[skill.steps.length - 1];
          const tree = parseUiTreeXml(runtime.device.dumpUiXml());
          payload = await proposeHeal({ step, tree });
          break;
        }
        case 'droid_hitl_decide': {
          payload = runtime.decideHitl(args.approvalId, args.decision, {
            reviewer: args.reviewer || 'mcp-operator',
            note: args.note,
          });
          break;
        }
        case 'droid_audit_verify':
          payload = runtime.hitlGate.verifyAuditChain();
          break;
        case 'droid_adb_preview':
          payload = buildAdbCommand(args.action, args.params || {}, { allowWrite: Boolean(args.allowWrite) });
          break;
        case 'droid_run_simulation': {
          const sim = new AndroidWorldSimulator({ seed: Number.isInteger(args.seed) ? args.seed : 42 });
          const simRes = await sim.run(args.scenario || 'ui-drift-resilience');
          const budgetReport = verifyTrajectoryWithBudget(simRes.trajectory, args.budget || 'balanced');
          runtime.setLastTrajectory?.(simRes.trajectory);
          runtime.setLastBudgetReport?.(budgetReport);
          payload = {
            trajectoryHash: simRes.trajectory.trajectoryHash,
            summary: simRes.trajectory.summary,
            budgetReport,
          };
          break;
        }
        case 'droid_verify_budget': {
          const traj = args.trajectory || runtime.getLastTrajectory?.();
          if (!traj) throw new Error('No trajectory provided or recorded yet.');
          payload = verifyTrajectoryWithBudget(traj, args.budget || 'balanced');
          break;
        }
        case 'droid_export_trajectory_viewer': {
          const traj = args.trajectory || runtime.getLastTrajectory?.();
          if (!traj) throw new Error('No trajectory provided or recorded yet.');
          const report = verifyTrajectoryWithBudget(traj, args.budget || 'balanced');
          const html = buildTrajectoryViewerHtml(traj, report, { lang: args.lang || 'en' });
          payload = { bytes: Buffer.byteLength(html, 'utf8'), passed: report.passed, grade: report.grade, html };
          break;
        }
        case 'droid_run_matrix': {
          const matrix = await runMatrix({
            seed: Number.isInteger(args.seed) ? args.seed : 42,
            scenarios: args.scenarios,
            presets: args.presets,
            verifyReplay: args.verifyReplay !== false,
          });
          runtime.setLastMatrix?.(matrix);
          payload = {
            schema: matrix.schema,
            matrixHash: matrix.matrixHash,
            summary: matrix.summary,
            byScenario: matrix.byScenario,
            byPreset: matrix.byPreset,
          };
          break;
        }
        case 'droid_diff_matrix': {
          const diff = diffMatrices(args.baseline, args.candidate, { maxScoreDrop: args.maxScoreDrop ?? 0 });
          payload = args.format === 'markdown'
            ? { ...diff, markdown: formatMatrixDiffMarkdown(diff) }
            : diff;
          break;
        }
        case 'droid_compile_adb_script': {
          const src = args.source || runtime.getActiveSkill();
          payload = compileAdbScript(src, {
            serial: args.serial ?? 'emulator-5554',
            includeRollback: args.includeRollback !== false,
          });
          break;
        }
        default:
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown MCP tool "${toolName}".` },
          };
      }

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method "${method}" not found.` },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: err.message },
    };
  }
}
