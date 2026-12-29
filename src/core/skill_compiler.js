/**
 * Deterministic UI-Tree Action Trace Compiler & Multi-Strategy Replay Engine.
 * Compiles recorded actions into `.skill.json` workflows with ordered selector chains:
 *   resource-id -> content-desc -> exact-text -> fuzzy-neighbor
 */

import { getNeighborTexts, parseUiTreeXml } from './ui_tree.js';
import { assessActionRisk } from './hitl_gate.js';
import { proposeHeal } from './healer.js';

export const SKILL_SCHEMA = 'droid-body.skill/v1';

function getRelativeRegion(center, screenSize) {
  const h = screenSize?.height || 2400;
  const ratio = (center?.y ?? h / 2) / h;
  if (ratio < 0.33) return 'top';
  if (ratio < 0.67) return 'mid';
  return 'bottom';
}

function classTail(className) {
  return String(className || '').split('.').pop();
}

/**
 * Build resilient multi-strategy selector chain for a target accessibility node.
 * Ordered strictly: resource-id -> content-desc -> exact-text -> fuzzy-neighbor.
 * @param {object} node
 * @param {object | null} tree
 */
export function buildSelectorChain(node, tree = null) {
  const selectors = [];
  if (!node) return selectors;

  if (node.resourceId && String(node.resourceId).trim()) {
    selectors.push({
      strategy: 'resource-id',
      value: node.resourceId.trim(),
    });
  }
  if (node.contentDesc && String(node.contentDesc).trim()) {
    selectors.push({
      strategy: 'content-desc',
      value: node.contentDesc.trim(),
    });
  }
  if (node.text && String(node.text).trim()) {
    selectors.push({
      strategy: 'exact-text',
      value: node.text.trim(),
    });
  }

  const neighborTexts = tree ? getNeighborTexts(tree, node) : node.neighborTexts || [];
  const screenSize = tree?.screenSize || { width: 1080, height: 2400 };
  selectors.push({
    strategy: 'fuzzy-neighbor',
    anchorText: (node.text || node.contentDesc || '').trim(),
    className: node.className || 'android.view.View',
    role: classTail(node.className || 'android.view.View'),
    relativeRegion: getRelativeRegion(node.center, screenSize),
    boundsHint: node.bounds || null,
    centerHint: node.center || null,
    neighborTexts,
    clickable: Boolean(node.clickable),
  });

  return selectors;
}

/**
 * Compile a recorded array of action events into a deterministic `.skill.json` object.
 * @param {{
 *   name: string,
 *   description?: string,
 *   packageName?: string,
 *   screenSize?: { width: number, height: number },
 *   trace: Array<object>
 * }} params
 */
export function compileSkill({ name, description = '', packageName = '', screenSize = { width: 1080, height: 2400 }, trace = [] }) {
  if (!name || typeof name !== 'string') {
    throw new Error('Skill name is required.');
  }
  if (!Array.isArray(trace) || trace.length === 0) {
    throw new Error('Action trace must contain at least one step.');
  }

  const steps = trace.map((entry, idx) => {
    const tree = entry.xmlBefore ? parseUiTreeXml(entry.xmlBefore) : entry.tree || null;
    const node = entry.node || null;
    const action = entry.action || entry.type || 'tap';
    const needsSelector = action === 'tap' || action === 'input' || action === 'scroll';
    const selectors = needsSelector && node ? buildSelectorChain(node, tree) : [];
    const neighborTexts = tree && node ? getNeighborTexts(tree, node) : node?.neighborTexts || [];
    const risk = assessActionRisk({
      action,
      node,
      input: entry.input ?? entry.text ?? null,
      description: entry.description || '',
    });

    return {
      stepId: entry.stepId || `step-${idx + 1}`,
      action,
      description:
        entry.description ||
        (action === 'input'
          ? `Type into "${node?.text || node?.contentDesc || node?.resourceId || 'field'}"`
          : action === 'navigate'
            ? `Open screen "${entry.targetScreen || entry.screen || 'launcher'}"`
            : `${action.toUpperCase()} "${node?.text || node?.contentDesc || node?.resourceId || 'target'}"`),
      expectedScreen: entry.expectedScreen || entry.screen || null,
      targetScreen: entry.targetScreen || null,
      selectors,
      snapshot: node
        ? {
            resourceId: node.resourceId || '',
            contentDesc: node.contentDesc || '',
            text: node.text || '',
            className: node.className || 'android.view.View',
            packageName: node.packageName || packageName,
            clickable: Boolean(node.clickable),
            scrollable: Boolean(node.scrollable),
            password: Boolean(node.password),
            bounds: node.bounds || null,
            center: node.center || null,
            neighborTexts,
          }
        : null,
      input: entry.input ?? entry.text ?? null,
      riskHint: {
        highRisk: risk.highRisk,
        severity: risk.severity,
        categories: risk.categories,
        score: risk.score,
      },
      healingHistory: [],
    };
  });

  const derivedPackage =
    packageName || steps.find((s) => s.snapshot?.packageName)?.snapshot?.packageName || 'com.droidbody.launcher';

  return {
    schema: SKILL_SCHEMA,
    name: name.trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-'),
    title: name.trim(),
    description: description || `Compiled ${steps.length}-step deterministic Android UI-tree skill.`,
    version: '1.0.0',
    createdAt: new Date().toISOString(),
    packageName: derivedPackage,
    screenSize,
    healedCount: 0,
    steps,
  };
}

/**
 * Validate a `.skill.json` object.
 * @param {object} skill
 */
export function validateSkill(skill) {
  const errors = [];
  if (!skill || typeof skill !== 'object') {
    return { valid: false, errors: ['Skill must be an object.'] };
  }
  if (skill.schema !== SKILL_SCHEMA) {
    errors.push(`Unsupported schema "${skill.schema}" (expected "${SKILL_SCHEMA}").`);
  }
  if (!skill.name || typeof skill.name !== 'string') {
    errors.push('Missing string "name".');
  }
  if (!Array.isArray(skill.steps) || skill.steps.length === 0) {
    errors.push('Skill must include a non-empty "steps" array.');
  } else {
    skill.steps.forEach((step, idx) => {
      if (!step.stepId) errors.push(`Step ${idx + 1} missing stepId.`);
      if (!step.action) errors.push(`Step ${idx + 1} missing action.`);
      if ((step.action === 'tap' || step.action === 'input') && !Array.isArray(step.selectors)) {
        errors.push(`Step ${step.stepId || idx + 1} must define selectors array.`);
      }
    });
  }
  return { valid: errors.length === 0, errors };
}

function matchFuzzyNeighbor(tree, selector) {
  const screenSize = tree.screenSize || { width: 1080, height: 2400 };
  const expectedNeighbors = (selector.neighborTexts || []).map((t) => t.toLowerCase());
  const expectedAnchor = String(selector.anchorText || '').toLowerCase();

  let bestNode = null;
  let bestScore = 0;

  for (const node of tree.nodes) {
    if (node.bounds.width === 0 || node.bounds.height === 0) continue;
    let score = 0;

    if (selector.className && node.className === selector.className) score += 0.25;
    if (Boolean(selector.clickable) === Boolean(node.clickable) && node.clickable) score += 0.15;

    const region = getRelativeRegion(node.center, screenSize);
    if (selector.relativeRegion && region === selector.relativeRegion) score += 0.15;

    const label = (node.text || node.contentDesc || '').toLowerCase();
    if (expectedAnchor && label) {
      if (label === expectedAnchor) {
        score += 0.45;
      } else if (label.includes(expectedAnchor) || expectedAnchor.includes(label)) {
        score += 0.30;
      }
    }

    if (expectedNeighbors.length > 0) {
      const liveNeighbors = getNeighborTexts(tree, node).map((t) => t.toLowerCase());
      const hits = expectedNeighbors.filter((n) => liveNeighbors.some((ln) => ln.includes(n) || n.includes(ln))).length;
      if (hits > 0) {
        score += 0.28 * (hits / expectedNeighbors.length);
      }
    }

    // Strict guard: fuzzy-neighbor only matches when label or neighbor context aligns strongly.
    if (score >= 0.72 && score > bestScore) {
      bestScore = score;
      bestNode = node;
    }
  }

  return bestNode ? { node: bestNode, score: Number(bestScore.toFixed(3)) } : null;
}

/**
 * Resolve a step's selector chain deterministically against a parsed UI tree.
 * Order: resource-id -> content-desc -> exact-text -> fuzzy-neighbor.
 * @param {object} tree
 * @param {object} step
 */
export function resolveSelectorChain(tree, step) {
  const attempts = [];
  const selectors = step?.selectors || [];

  for (const selector of selectors) {
    let matchedNode = null;
    let fuzzyScore = null;

    if (selector.strategy === 'resource-id') {
      matchedNode = tree.nodes.find((n) => n.resourceId === selector.value) || null;
    } else if (selector.strategy === 'content-desc') {
      matchedNode = tree.nodes.find((n) => n.contentDesc === selector.value) || null;
    } else if (selector.strategy === 'exact-text') {
      const matches = tree.nodes.filter((n) => n.text === selector.value);
      matchedNode =
        matches.find((n) => n.clickable) ||
        matches.find((n) => !step.snapshot?.className || n.className === step.snapshot.className) ||
        matches[0] ||
        null;
    } else if (selector.strategy === 'fuzzy-neighbor') {
      const fuzzy = matchFuzzyNeighbor(tree, selector);
      if (fuzzy) {
        matchedNode = fuzzy.node;
        fuzzyScore = fuzzy.score;
      }
    }

    attempts.push({
      strategy: selector.strategy,
      value: selector.value ?? selector.anchorText ?? '',
      hit: Boolean(matchedNode),
      fuzzyScore,
      matchedNodeId: matchedNode?.id || null,
    });

    if (matchedNode) {
      return {
        matched: true,
        strategy: selector.strategy,
        selector,
        node: matchedNode,
        attempts,
      };
    }
  }

  return {
    matched: false,
    strategy: null,
    selector: null,
    node: null,
    attempts,
  };
}

/**
 * Replay a compiled skill against a device runtime, invoking the self-healer on selector
 * drift and pausing cleanly at the HITL gate on high-risk steps.
 */
export async function replaySkill({
  skill,
  device,
  hitlGate = null,
  actor = 'local-agent',
  vlm = null,
  autoHeal = true,
  stopOnHitl = true,
  minHealConfidence = 0.48,
}) {
  const validation = validateSkill(skill);
  if (!validation.valid) {
    throw new Error(`Invalid skill: ${validation.errors.join(' ')}`);
  }

  const results = [];
  let haltedForHitl = false;
  let failedStep = null;

  for (const step of skill.steps) {
    if (step.action === 'navigate') {
      const screen = step.targetScreen || step.expectedScreen || 'launcher';
      device.navigate(screen);
      results.push({
        stepId: step.stepId,
        action: step.action,
        description: step.description,
        status: 'executed',
        strategy: 'direct-nav',
        screen: device.currentScreen,
        attempts: [],
        heal: null,
        approval: null,
      });
      continue;
    }

    if (step.action === 'wait') {
      results.push({
        stepId: step.stepId,
        action: step.action,
        description: step.description,
        status: 'executed',
        strategy: 'noop',
        screen: device.currentScreen,
        attempts: [],
        heal: null,
        approval: null,
      });
      continue;
    }

    const xml = device.dumpUiXml();
    const tree = parseUiTreeXml(xml);
    const resolution = resolveSelectorChain(tree, step);
    let targetNode = resolution.node;
    let strategy = resolution.strategy;
    let healResult = null;

    if (!resolution.matched && autoHeal) {
      healResult = await proposeHeal({ step, tree, minConfidence: minHealConfidence, vlm });
      if (healResult.healed && healResult.proposal?.targetNode) {
        targetNode = healResult.proposal.targetNode;
        strategy = `healed:${healResult.provider}`;
        if (hitlGate) {
          hitlGate.recordAudit('SELECTOR_HEALED', {
            skill: skill.name,
            stepId: step.stepId,
            provider: healResult.provider,
            confidence: healResult.proposal.confidence,
            before: step.snapshot?.resourceId || step.snapshot?.text,
            after: targetNode.resourceId || targetNode.text,
          });
        }
      }
    }

    if (!targetNode) {
      failedStep = step.stepId;
      results.push({
        stepId: step.stepId,
        action: step.action,
        description: step.description,
        status: 'selector_failed',
        strategy: null,
        screen: device.currentScreen,
        attempts: resolution.attempts,
        heal: healResult,
        approval: null,
      });
      break;
    }

    if (hitlGate) {
      const gateDecision = hitlGate.evaluate({
        action: step.action,
        node: targetNode,
        input: step.input,
        description: step.description,
        screen: device.currentScreen,
        actor,
      });
      if (!gateDecision.allowed) {
        results.push({
          stepId: step.stepId,
          action: step.action,
          description: step.description,
          status: 'paused_hitl',
          strategy,
          screen: device.currentScreen,
          targetNode,
          attempts: resolution.attempts,
          heal: healResult,
          approval: gateDecision.approval,
        });
        if (stopOnHitl) {
          haltedForHitl = true;
          break;
        }
        continue;
      }
    }

    if (step.action === 'input') {
      device.inputText(targetNode.id, step.input ?? '');
    } else if (step.action === 'tap') {
      device.tapNode(targetNode.id);
    }

    if (hitlGate) {
      hitlGate.recordAudit('ACTION_EXECUTED', {
        skill: skill.name,
        stepId: step.stepId,
        action: step.action,
        strategy,
        target: targetNode.resourceId || targetNode.text || targetNode.id,
        screen: device.currentScreen,
      });
    }

    results.push({
      stepId: step.stepId,
      action: step.action,
      description: step.description,
      status: healResult?.healed ? 'healed_executed' : 'executed',
      strategy,
      screen: device.currentScreen,
      targetNode,
      attempts: resolution.attempts,
      heal: healResult,
      approval: null,
    });
  }

  return {
    skillName: skill.name,
    uiVersion: device.uiVersion,
    haltedForHitl,
    failedStep,
    completed: !haltedForHitl && !failedStep,
    finalScreen: device.currentScreen,
    steps: results,
  };
}
