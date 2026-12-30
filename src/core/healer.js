/**
 * Self-Healing Selector Fallback Engine.
 * Uses weighted structural + semantic similarity across live UI-tree candidates
 * to propose a healed target with confidence score & diff proof.
 * Optionally delegates ranking/verification to any OpenAI-compatible VLM/LLM endpoint,
 * always falling back cleanly to the offline deterministic heuristic.
 */

import { getNeighborTexts } from './ui_tree.js';

const SYNONYM_GROUPS = [
  ['send', 'dispatch', 'submit', 'reply', 'transmit', 'post', 'deliver', 'outgoing'],
  ['message', 'msg', 'chat', 'inbox', 'sms', 'reply', 'text', 'conversation'],
  ['save', 'store', 'keep', 'done', 'persist', 'record', 'commit'],
  ['note', 'memo', 'entry', 'journal', 'draft', 'pad', 'document'],
  ['delete', 'remove', 'trash', 'discard', 'erase', 'purge', 'clear', 'wipe'],
  ['setting', 'preference', 'option', 'config', 'configuration', 'pref', 'control'],
  ['pay', 'payment', 'checkout', 'purchase', 'buy', 'confirm', 'charge', 'upgrade', 'billing'],
  ['permission', 'grant', 'allow', 'access', 'authorize', 'consent'],
  ['location', 'gps', 'geo', 'position', 'place'],
  ['password', 'passcode', 'otp', 'vault', 'credential', 'secret', 'pin', 'auth', 'security'],
  ['new', 'create', 'add', 'compose', 'plus', 'draft'],
  ['share', 'export', 'forward', 'copy'],
  ['search', 'find', 'filter', 'lookup', 'query'],
  ['reset', 'restore', 'factory', 'default', 'reinitialize'],
  ['button', 'btn', 'action', 'cta', 'control', 'primary'],
  ['input', 'composer', 'field', 'box', 'editor', 'entry'],
];

const TOKEN_TO_GROUP = new Map();
SYNONYM_GROUPS.forEach((group, idx) => {
  for (const word of group) {
    if (!TOKEN_TO_GROUP.has(word)) TOKEN_TO_GROUP.set(word, []);
    TOKEN_TO_GROUP.get(word).push(idx);
  }
});

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'com', 'app', 'id',
  'droidbody', 'v1', 'v2', 'view', 'widget', 'android', 'open', 'tap', 'tile',
]);

function stemToken(tok) {
  if (tok.length <= 3) return tok;
  if (tok.endsWith('ies') && tok.length > 4) return `${tok.slice(0, -3)}y`;
  if (tok.endsWith('es') && /(ches|shes|sses|xes|zes)$/.test(tok)) return tok.slice(0, -2);
  if (tok.endsWith('s') && !tok.endsWith('ss')) return tok.slice(0, -1);
  return tok;
}

function tokenize(input) {
  return String(input || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map(stemToken)
    .filter((tok) => tok.length > 0 && !STOP_WORDS.has(tok));
}

function areSynonyms(a, b) {
  if (a === b) return true;
  const gA = TOKEN_TO_GROUP.get(a);
  const gB = TOKEN_TO_GROUP.get(b);
  if (!gA || !gB) return false;
  return gA.some((id) => gB.includes(id));
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[b.length];
}

function stringSim(a, b) {
  const s1 = String(a || '').trim().toLowerCase();
  const s2 = String(b || '').trim().toLowerCase();
  if (!s1 && !s2) return 0.5;
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  const maxLen = Math.max(s1.length, s2.length);
  return Math.max(0, 1 - levenshtein(s1, s2) / maxLen);
}

function semanticTokenSim(tokensA, tokensB) {
  if (tokensA.length === 0 && tokensB.length === 0) return 0;
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  let matchedA = 0;
  for (const a of tokensA) {
    if (tokensB.some((b) => areSynonyms(a, b) || (a.length >= 4 && b.length >= 4 && stringSim(a, b) >= 0.72))) {
      matchedA += 1;
    }
  }
  let matchedB = 0;
  for (const b of tokensB) {
    if (tokensA.some((a) => areSynonyms(a, b) || (a.length >= 4 && b.length >= 4 && stringSim(a, b) >= 0.72))) {
      matchedB += 1;
    }
  }
  return (matchedA / tokensA.length + matchedB / tokensB.length) / 2;
}

function classTail(className) {
  return String(className || '').split('.').pop().toLowerCase();
}

function resourceTail(resourceId) {
  const parts = String(resourceId || '').split(':id/');
  return parts.length > 1 ? parts[1] : parts[0];
}

function classCompatibility(expectedClass, candidateClass) {
  const e = classTail(expectedClass);
  const c = classTail(candidateClass);
  if (!e || !c) return 0.5;
  if (e === c) return 1.0;
  const buttonGroup = new Set(['button', 'imagebutton', 'materialbutton', 'floatingactionbutton']);
  const textGroup = new Set(['textview', 'edittext', 'autocompletetextview']);
  const containerGroup = new Set(['linearlayout', 'framelayout', 'relativelayout', 'constraintlayout', 'viewgroup']);
  if (buttonGroup.has(e) && buttonGroup.has(c)) return 0.85;
  if (textGroup.has(e) && textGroup.has(c)) return 0.75;
  if (buttonGroup.has(e) && c === 'textview') return 0.55;
  if (containerGroup.has(e) && containerGroup.has(c)) return 0.7;
  return 0.2;
}

function spatialSimilarity(expectedCenter, candidateCenter, screenSize) {
  if (!expectedCenter || !candidateCenter) return 0.4;
  const width = screenSize?.width || 1080;
  const height = screenSize?.height || 2400;
  const diag = Math.hypot(width, height) || 1;
  const dist = Math.hypot(candidateCenter.x - expectedCenter.x, candidateCenter.y - expectedCenter.y);
  return Math.max(0, 1 - dist / (diag * 0.55));
}

function neighborSimilarity(expectedNeighbors, candidateNeighbors) {
  const eTokens = tokenize((expectedNeighbors || []).join(' '));
  const cTokens = tokenize((candidateNeighbors || []).join(' '));
  if (eTokens.length === 0 || cTokens.length === 0) return 0.25;
  return semanticTokenSim(eTokens, cTokens);
}

/**
 * Score a single candidate node against a broken step snapshot.
 * @param {object} snapshot
 * @param {object} candidate
 * @param {object} tree
 */
function scoreCandidate(snapshot, candidate, tree) {
  const expectedText = snapshot.text || '';
  const expectedDesc = snapshot.contentDesc || '';
  const expectedRes = resourceTail(snapshot.resourceId || '');
  const candRes = resourceTail(candidate.resourceId || '');

  const expectedSemTokens = tokenize(`${expectedText} ${expectedDesc}`);
  const candSemTokens = tokenize(`${candidate.text} ${candidate.contentDesc}`);
  const labelLex = Math.max(
    stringSim(expectedText, candidate.text),
    stringSim(expectedDesc, candidate.contentDesc),
    stringSim(expectedText, candidate.contentDesc),
  );
  const labelSem = semanticTokenSim(expectedSemTokens, candSemTokens);
  const semanticScore = Math.max(labelLex, labelSem * 0.96 + labelLex * 0.04);

  const resSem = semanticTokenSim(tokenize(expectedRes), tokenize(candRes));
  const resLex = stringSim(expectedRes, candRes);
  const resourceScore = expectedRes && candRes ? Math.max(resLex, resSem * 0.95) : 0.1;

  const classScore = classCompatibility(snapshot.className, candidate.className);
  const interactionMatch =
    (Boolean(snapshot.clickable) === Boolean(candidate.clickable) ? 0.6 : 0) +
    (Boolean(snapshot.scrollable) === Boolean(candidate.scrollable) ? 0.2 : 0) +
    (Boolean(snapshot.password) === Boolean(candidate.password) ? 0.2 : 0);

  const spatialScore = spatialSimilarity(snapshot.center, candidate.center, tree.screenSize);
  const candNeighbors = getNeighborTexts(tree, candidate);
  const neighborScore = neighborSimilarity(snapshot.neighborTexts || [], candNeighbors);

  const weights = {
    semantic: 0.36,
    resourceId: 0.22,
    classRole: 0.14,
    interaction: 0.10,
    spatial: 0.10,
    neighbors: 0.08,
  };

  let total =
    semanticScore * weights.semantic +
    resourceScore * weights.resourceId +
    classScore * weights.classRole +
    interactionMatch * weights.interaction +
    spatialScore * weights.spatial +
    neighborScore * weights.neighbors;

  // Penalize non-interactive root containers when the broken selector was interactive.
  if (snapshot.clickable && !candidate.clickable) {
    total *= 0.62;
  }
  // Slightly penalize zero-sized or empty structural views.
  const cw = candidate?.bounds?.width || 0;
  const ch = candidate?.bounds?.height || 0;
  if (cw === 0 || ch === 0) {
    total *= 0.3;
  }
  if (!candidate.text && !candidate.contentDesc && !candidate.resourceId) {
    total *= 0.45;
  }

  const confidence = Number(Math.min(0.99, Math.max(0.01, total)).toFixed(3));
  const tier = confidence >= 0.72 ? 'high' : confidence >= 0.48 ? 'medium' : 'low';

  const diffProof = [
    {
      field: 'resource-id',
      before: snapshot.resourceId || '(none)',
      after: candidate.resourceId || '(none)',
      status: snapshot.resourceId === candidate.resourceId ? 'unchanged' : resSem >= 0.4 ? 'renamed-similar' : 'changed',
    },
    {
      field: 'text',
      before: snapshot.text || '(none)',
      after: candidate.text || '(none)',
      status: snapshot.text === candidate.text ? 'unchanged' : semanticScore >= 0.55 ? 'synonym-shift' : 'changed',
    },
    {
      field: 'content-desc',
      before: snapshot.contentDesc || '(none)',
      after: candidate.contentDesc || '(none)',
      status: snapshot.contentDesc === candidate.contentDesc ? 'unchanged' : 'updated',
    },
    {
      field: 'class',
      before: classTail(snapshot.className) || '(none)',
      after: classTail(candidate.className) || '(none)',
      status: classScore >= 0.85 ? 'compatible' : 'shifted',
    },
    {
      field: 'center',
      before: snapshot.center ? `(${snapshot.center.x}, ${snapshot.center.y})` : '(none)',
      after: `(${candidate.center.x}, ${candidate.center.y})`,
      status: spatialScore >= 0.8 ? 'nearby' : 'moved',
    },
  ];

  const reasons = [];
  if (semanticScore >= 0.55) reasons.push(`semantic match (${Math.round(semanticScore * 100)}%)`);
  if (resourceScore >= 0.45) reasons.push(`resource-id token overlap (${Math.round(resourceScore * 100)}%)`);
  if (classScore >= 0.85) reasons.push(`same role (${classTail(candidate.className)})`);
  if (spatialScore >= 0.78) reasons.push(`nearby coordinates`);
  if (neighborScore >= 0.5) reasons.push(`matching sibling context`);

  return {
    nodeId: candidate.id,
    targetNode: candidate,
    confidence,
    tier,
    scoreBreakdown: {
      semantic: Number(semanticScore.toFixed(3)),
      resourceId: Number(resourceScore.toFixed(3)),
      classRole: Number(classScore.toFixed(3)),
      interaction: Number(interactionMatch.toFixed(3)),
      spatial: Number(spatialScore.toFixed(3)),
      neighbors: Number(neighborScore.toFixed(3)),
    },
    diffProof,
    rationale: reasons.length > 0 ? reasons.join(', ') : 'best remaining structural candidate',
    neighborTexts: candNeighbors,
  };
}

/**
 * Extract a comparable snapshot from a step (works with compiled skill steps or raw snapshots).
 */
function normalizeSnapshot(stepOrSnapshot) {
  if (stepOrSnapshot?.snapshot) {
    return stepOrSnapshot.snapshot;
  }
  return {
    text: stepOrSnapshot?.text || '',
    contentDesc: stepOrSnapshot?.contentDesc || '',
    resourceId: stepOrSnapshot?.resourceId || '',
    className: stepOrSnapshot?.className || '',
    clickable: stepOrSnapshot?.clickable ?? true,
    scrollable: stepOrSnapshot?.scrollable ?? false,
    password: stepOrSnapshot?.password ?? false,
    center: stepOrSnapshot?.center || null,
    bounds: stepOrSnapshot?.bounds || null,
    neighborTexts: stepOrSnapshot?.neighborTexts || [],
  };
}

async function queryVlmEndpoint({ snapshot, candidates, failedSelectors, options }) {
  const fetchFn = options.fetchImpl || globalThis.fetch;
  if (!options.endpoint || typeof fetchFn !== 'function') return null;

  const topPayload = candidates.slice(0, 6).map((c) => ({
    nodeId: c.nodeId,
    resourceId: c.targetNode.resourceId,
    text: c.targetNode.text,
    contentDesc: c.targetNode.contentDesc,
    className: c.targetNode.className,
    center: c.targetNode.center,
    heuristicConfidence: c.confidence,
  }));

  const body = {
    model: options.model || 'gpt-4o-mini',
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: 'You are an Android UI selector self-healer. Respond ONLY with JSON: {"nodeId":"nX","confidence":0.0-1.0,"reason":"..."}.',
      },
      {
        role: 'user',
        content: JSON.stringify({
          failedSelectors,
          originalSnapshot: snapshot,
          candidates: topPayload,
        }),
      },
    ],
  };

  const headers = { 'content-type': 'application/json' };
  if (options.apiKey) headers.authorization = `Bearer ${options.apiKey}`;

  const timeoutMs = Math.max(100, Number(options.timeoutMs ?? 5000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`VLM request timed out after ${timeoutMs}ms`)), timeoutMs);
  let res;
  try {
    res = await fetchFn(options.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) return null;

  const data = await res.json();
  const rawContent = data?.choices?.[0]?.message?.content ?? data?.content ?? '';
  const text = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent);
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return null;
  const parsed = JSON.parse(jsonMatch[0]);
  if (!parsed?.nodeId) return null;
  return parsed;
}

/**
 * Propose a self-healed target node for a broken selector against a live UI tree.
 * @param {{
 *   step: object,
 *   tree: object,
 *   minConfidence?: number,
 *   topK?: number,
 *   vlm?: { endpoint?: string, apiKey?: string, model?: string, fetchImpl?: Function }
 * }} params
 */
export async function proposeHeal({ step, tree, minConfidence = 0.48, topK = 5, vlm = null }) {
  const snapshot = normalizeSnapshot(step);
  const failedSelectors = step?.selectors || [];

  const ranked = (Array.isArray(tree?.nodes) ? tree.nodes : [])
    .filter((n) => (n?.bounds?.width || 0) > 0 && (n?.bounds?.height || 0) > 0)
    .map((candidate) => scoreCandidate(snapshot, candidate, tree))
    .sort((a, b) => b.confidence - a.confidence);

  const candidates = ranked.slice(0, topK);
  let chosen = candidates[0] || null;
  let provider = 'offline-heuristic';
  let vlmNote = null;

  if (vlm?.endpoint && candidates.length > 0) {
    try {
      const vlmPick = await queryVlmEndpoint({ snapshot, candidates, failedSelectors, options: vlm });
      if (vlmPick) {
        const matched = candidates.find((c) => c.nodeId === vlmPick.nodeId);
        if (matched) {
          chosen = {
            ...matched,
            confidence: Number(
              Math.min(0.99, Math.max(0.01, Number(vlmPick.confidence ?? matched.confidence))).toFixed(3),
            ),
            rationale: vlmPick.reason || matched.rationale,
          };
          chosen.tier = chosen.confidence >= 0.72 ? 'high' : chosen.confidence >= 0.48 ? 'medium' : 'low';
          provider = 'vlm-endpoint';
          vlmNote = `Ranked via VLM endpoint (${vlm.model || 'default'}).`;
        }
      }
    } catch (err) {
      vlmNote = `VLM fallback triggered (${err.message}); used offline heuristic.`;
    }
  }

  const healed = Boolean(chosen && chosen.confidence >= minConfidence);
  return {
    healed,
    stepId: step?.stepId || null,
    provider,
    vlmNote,
    threshold: minConfidence,
    failedSelectors,
    originalSnapshot: snapshot,
    proposal: chosen,
    candidates,
    proposedAt: new Date().toISOString(),
  };
}

/**
 * Apply a healed target node back onto a compiled skill (returning a new skill copy).
 * @param {object} skill
 * @param {string} stepId
 * @param {object} healResult
 */
export function applyHealPatch(skill, stepId, healResult) {
  if (!healResult?.proposal?.targetNode) {
    throw new Error('Heal result does not contain a targetNode proposal.');
  }
  const target = healResult.proposal.targetNode;
  const next = JSON.parse(JSON.stringify(skill));
  const step = next.steps.find((s) => s.stepId === stepId);
  if (!step) {
    throw new Error(`Step "${stepId}" not found in skill "${skill.name}".`);
  }

  const newSelectors = [];
  if (target.resourceId) {
    newSelectors.push({ strategy: 'resource-id', value: target.resourceId });
  }
  if (target.contentDesc) {
    newSelectors.push({ strategy: 'content-desc', value: target.contentDesc });
  }
  if (target.text) {
    newSelectors.push({ strategy: 'exact-text', value: target.text });
  }

  const seen = new Set(newSelectors.map((s) => `${s.strategy}:${s.value}`));
  for (const prev of step.selectors || []) {
    const key = `${prev.strategy}:${prev.value ?? prev.anchorText ?? ''}`;
    if (!seen.has(key)) {
      newSelectors.push(prev);
      seen.add(key);
    }
  }

  step.selectors = newSelectors;
  step.snapshot = {
    resourceId: target.resourceId || '',
    contentDesc: target.contentDesc || '',
    text: target.text || '',
    className: target.className || '',
    clickable: Boolean(target.clickable),
    scrollable: Boolean(target.scrollable),
    password: Boolean(target.password),
    center: target.center,
    bounds: target.bounds,
    neighborTexts: healResult.proposal.neighborTexts || step.snapshot?.neighborTexts || [],
  };
  step.healingHistory = step.healingHistory || [];
  step.healingHistory.push({
    at: new Date().toISOString(),
    provider: healResult.provider,
    confidence: healResult.proposal.confidence,
    newResourceId: target.resourceId,
    newText: target.text,
  });
  next.healedCount = (next.healedCount || 0) + 1;
  return next;
}
