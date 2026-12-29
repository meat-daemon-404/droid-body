/**
 * Minimal Model Context Protocol (MCP) JSON-RPC 2.0 tool manifest & dispatcher
 * exposing droid-body capabilities to local coding agents.
 */

import { buildAdbCommand } from './device.js';
import { proposeHeal } from './healer.js';
import { replaySkill } from './skill_compiler.js';
import { parseUiTreeXml, summarizeTree } from './ui_tree.js';

export const MCP_SERVER_INFO = {
  name: 'droid-body',
  version: '1.0.0',
  protocolVersion: '2024-11-05',
  description: 'Local-first decoupled Android / emulator body runtime with UI-tree skill compilation, self-healing selectors, and SHA-256 HITL gating.',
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
