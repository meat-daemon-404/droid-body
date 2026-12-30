/**
 * Deterministic High-Risk Human-in-the-Loop (HITL) Approval Gate with
 * a tamper-evident SHA-256 hash-chained audit ledger.
 */

import { createHash, randomUUID } from 'node:crypto';

const GENESIS_HASH = '0'.repeat(64);

/**
 * Deterministic risk rules covering all five high-risk categories.
 * Each rule matches word-boundary / phrase patterns across node labels,
 * resource IDs, action descriptions, and password input flags.
 */
export const RISK_POLICIES = [
  {
    category: 'payment',
    severity: 'critical',
    label: 'Financial / Payment',
    pattern: /\b(payment|pay|checkout|transfer|purchase|buy now|charge|billing|wallet pay|invoice|wire|remit)\b/i,
    reason: 'Action may initiate a monetary charge, checkout, or transfer.',
  },
  {
    category: 'destructive',
    severity: 'critical',
    label: 'Destructive / Delete',
    pattern: /\b(delete|uninstall|reset|erase|wipe|destroy|remove account|factory reset|clear chat|clear data|trash|format)\b/i,
    reason: 'Action may permanently remove app data, notes, chats, or packages.',
  },
  {
    category: 'outbound',
    severity: 'high',
    label: 'Outbound Send / Publish',
    pattern: /\b(send|post|publish|broadcast|tweet|dispatch reply|dispatch message|share publicly|submit form|send message)\b/i,
    reason: 'Action transmits external content or messages to another party.',
  },
  {
    category: 'permission',
    severity: 'high',
    label: 'Permission / Privilege Grant',
    pattern: /\b(grant permission|allow permission|grant location|allow camera|camera access|location access|contacts access|microphone|device admin|accessibility service|install unknown)\b/i,
    reason: 'Action grants sensitive Android OS or runtime permissions.',
  },
  {
    category: 'credential',
    severity: 'critical',
    label: 'Password / OTP / Secret',
    pattern: /\b(password|otp|passcode|pin code|2fa|verification code|secret key|auth token|seed phrase|credential|vault)\b/i,
    reason: 'Action reads, enters, or exposes authentication secrets or OTP codes.',
  },
];

const SEVERITY_RANK = { low: 0, medium: 1, high: 2, critical: 3 };

function canonicalJson(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (seen.has(value)) {
    throw new TypeError('Cannot canonicalize circular payload in audit ledger.');
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => canonicalJson(item, seen)).join(',')}]`;
    }
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k], seen)}`).join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

function computeEntryHash({ prevHash, seq, timestamp, eventType, payload }) {
  const preimage = `${prevHash}|${seq}|${timestamp}|${eventType}|${canonicalJson(payload)}`;
  return createHash('sha256').update(preimage, 'utf8').digest('hex');
}

/**
 * Evaluate whether a target node / action requires HITL approval.
 * @param {{ action?: string, node?: object | null, input?: string | null, description?: string }} ctx
 * @returns {{
 *   highRisk: boolean,
 *   severity: 'low' | 'medium' | 'high' | 'critical',
 *   score: number,
 *   categories: string[],
 *   matchedTerms: string[],
 *   reasons: string[]
 * }}
 */
export function assessActionRisk(ctx = {}) {
  const node = ctx.node || {};
  const haystack = [
    ctx.action || '',
    ctx.description || '',
    node.text || '',
    node.contentDesc || '',
    node.resourceId || '',
    String(node.resourceId || '').replace(/[_./-]+/g, ' '),
    ctx.input || '',
  ]
    .filter(Boolean)
    .join(' | ');

  const categories = new Set();
  const matchedTerms = new Set();
  const reasons = [];
  let maxSeverity = 'low';

  for (const rule of RISK_POLICIES) {
    const m = haystack.match(rule.pattern);
    if (m) {
      categories.add(rule.category);
      matchedTerms.add(m[0].toLowerCase());
      reasons.push(rule.reason);
      if (SEVERITY_RANK[rule.severity] > SEVERITY_RANK[maxSeverity]) {
        maxSeverity = rule.severity;
      }
    }
  }

  // Flag native Android password fields regardless of label text.
  if (node.password) {
    categories.add('credential');
    matchedTerms.add('password-field');
    if (!reasons.includes(RISK_POLICIES[4].reason)) {
      reasons.push(RISK_POLICIES[4].reason);
    }
    maxSeverity = 'critical';
  }

  const highRisk = categories.size > 0;
  const score = highRisk
    ? Math.min(100, (maxSeverity === 'critical' ? 85 : 65) + (categories.size - 1) * 10)
    : 5;

  return {
    highRisk,
    severity: maxSeverity,
    score,
    categories: [...categories],
    matchedTerms: [...matchedTerms],
    reasons,
  };
}

/**
 * Stateful HITL Approval Gate + SHA-256 hash-chained Audit Ledger.
 */
export class HitlGate {
  /**
   * @param {{ now?: () => string, entries?: Array<object>, approvals?: Array<object> }} [options]
   */
  constructor(options = {}) {
    this.now = options.now || (() => new Date().toISOString());
    this.approvals = new Map();
    this.auditLog = [];

    if (Array.isArray(options.approvals)) {
      for (const req of options.approvals) {
        this.approvals.set(req.id, req);
      }
    }
    if (Array.isArray(options.entries)) {
      this.auditLog = options.entries.map((entry) => ({ ...entry }));
    }
  }

  /**
   * Append a tamper-evident entry to the SHA-256 audit chain.
   * @param {string} eventType
   * @param {object} payload
   */
  recordAudit(eventType, payload = {}) {
    const prevHash = this.auditLog.length > 0 ? this.auditLog[this.auditLog.length - 1].entryHash : GENESIS_HASH;
    const seq = this.auditLog.length + 1;
    const timestamp = this.now();
    const safePayload = JSON.parse(JSON.stringify(payload ?? {}));
    const entryHash = computeEntryHash({ prevHash, seq, timestamp, eventType, payload: safePayload });
    const entry = {
      seq,
      timestamp,
      eventType,
      payload: safePayload,
      prevHash,
      entryHash,
    };
    this.auditLog.push(entry);
    return entry;
  }

  /**
   * Intercept an action. Returns `{ allowed: true, risk }` for safe actions, or
   * `{ allowed: false, risk, approval }` when queued for human review.
   */
  evaluate(ctx) {
    const risk = assessActionRisk(ctx);
    if (!risk.highRisk) {
      return { allowed: true, risk, approval: null };
    }

    const id = `hitl-${randomUUID().slice(0, 8)}`;
    const node = ctx.node || {};
    const approval = {
      id,
      status: 'pending',
      action: ctx.action || 'tap',
      actionSummary:
        ctx.description ||
        `${ctx.action || 'tap'} "${node.text || node.contentDesc || node.resourceId || 'unknown'}"`,
      screen: ctx.screen || 'unknown',
      actor: ctx.actor || 'local-agent',
      targetNode: {
        id: node.id || null,
        text: node.text || '',
        contentDesc: node.contentDesc || '',
        resourceId: node.resourceId || '',
        className: node.className || '',
        center: node.center || { x: 0, y: 0 },
      },
      inputPreview: ctx.input ? (node.password ? '[REDACTED]' : String(ctx.input).slice(0, 120)) : null,
      risk,
      createdAt: this.now(),
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
    };

    this.approvals.set(id, approval);
    this.recordAudit('HITL_INTERCEPT', {
      approvalId: id,
      actor: approval.actor,
      actionSummary: approval.actionSummary,
      categories: risk.categories,
      severity: risk.severity,
      matchedTerms: risk.matchedTerms,
      screen: approval.screen,
    });

    return { allowed: false, risk, approval };
  }

  /**
   * Explicitly approve a pending HITL request.
   * @param {string} id
   * @param {{ reviewer?: string, note?: string }} [options]
   */
  approve(id, options = {}) {
    return this.#decide(id, 'approved', options);
  }

  /**
   * Explicitly deny a pending HITL request.
   * @param {string} id
   * @param {{ reviewer?: string, note?: string }} [options]
   */
  deny(id, options = {}) {
    return this.#decide(id, 'denied', options);
  }

  #decide(id, decision, options = {}) {
    const req = this.approvals.get(id);
    if (!req) {
      throw new Error(`HITL approval request "${id}" not found.`);
    }
    if (req.status !== 'pending') {
      throw new Error(`HITL approval request "${id}" is already ${req.status}.`);
    }
    req.status = decision;
    req.decidedAt = this.now();
    req.decidedBy = options.reviewer || 'human-operator';
    req.decisionNote = options.note || (decision === 'approved' ? 'Approved in console.' : 'Blocked by operator.');

    this.recordAudit(decision === 'approved' ? 'HITL_APPROVED' : 'HITL_DENIED', {
      approvalId: req.id,
      actionSummary: req.actionSummary,
      categories: req.risk.categories,
      reviewer: req.decidedBy,
      note: req.decisionNote,
    });
    return req;
  }

  getApproval(id) {
    return this.approvals.get(id) || null;
  }

  listApprovals(statusFilter = null) {
    const items = [...this.approvals.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    if (!statusFilter) return items;
    return items.filter((item) => item.status === statusFilter);
  }

  getAuditLog() {
    return [...this.auditLog];
  }

  /**
   * Verify the integrity of every link in the SHA-256 hash chain.
   */
  verifyAuditChain() {
    let expectedPrev = GENESIS_HASH;
    for (let i = 0; i < this.auditLog.length; i += 1) {
      const entry = this.auditLog[i];
      const expectedSeq = i + 1;
      if (!entry || typeof entry !== 'object') {
        return {
          valid: false,
          totalEntries: this.auditLog.length,
          brokenAtSeq: expectedSeq,
          reason: `Corrupt audit entry at index ${i} (expected object).`,
          expectedHash: null,
          actualHash: null,
          headHash: null,
        };
      }
      if (entry.seq !== expectedSeq) {
        return {
          valid: false,
          totalEntries: this.auditLog.length,
          brokenAtSeq: entry.seq ?? expectedSeq,
          reason: `Sequence mismatch: expected ${expectedSeq}, got ${entry.seq}`,
          expectedHash: null,
          actualHash: entry.entryHash || null,
          headHash: this.auditLog[this.auditLog.length - 1]?.entryHash || GENESIS_HASH,
        };
      }
      if (entry.prevHash !== expectedPrev) {
        return {
          valid: false,
          totalEntries: this.auditLog.length,
          brokenAtSeq: entry.seq,
          reason: 'prevHash does not match previous entryHash.',
          expectedHash: expectedPrev,
          actualHash: entry.prevHash,
          headHash: this.auditLog[this.auditLog.length - 1]?.entryHash || GENESIS_HASH,
        };
      }
      const recomputed = computeEntryHash({
        prevHash: entry.prevHash,
        seq: entry.seq,
        timestamp: entry.timestamp,
        eventType: entry.eventType,
        payload: entry.payload,
      });
      if (recomputed !== entry.entryHash) {
        return {
          valid: false,
          totalEntries: this.auditLog.length,
          brokenAtSeq: entry.seq,
          reason: 'entryHash mismatch — payload or metadata was modified.',
          expectedHash: recomputed,
          actualHash: entry.entryHash,
          headHash: this.auditLog[this.auditLog.length - 1]?.entryHash || GENESIS_HASH,
        };
      }
      expectedPrev = entry.entryHash;
    }

    return {
      valid: true,
      totalEntries: this.auditLog.length,
      brokenAtSeq: null,
      reason: 'All SHA-256 chain links verified.',
      expectedHash: null,
      actualHash: null,
      headHash: expectedPrev,
    };
  }

  exportSnapshot() {
    return {
      schema: 'droid-body.audit/v1',
      genesisHash: GENESIS_HASH,
      verification: this.verifyAuditChain(),
      entries: this.getAuditLog(),
      approvals: this.listApprovals(),
    };
  }
}

export { GENESIS_HASH, computeEntryHash };
