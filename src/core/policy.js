/**
 * Declarative Action Policy Engine for droid-body v2.0.
 * Supports JSON and a clean zero-dependency YAML subset:
 *   - blockedPackages: exact match or wildcard prefix (e.g. "com.bank.*")
 *   - forceHitlCategories: extra/mandatory HITL risk categories
 *   - forceHitlPatterns: regex/keyword strings forcing human approval
 *   - maxActionsPerMinute: sliding 60s window rate limit for tap/input actions
 *   - allowedHours: optional working-hours window { enabled, startHour, endHour, tzOffsetMinutes }
 */

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_POLICY = Object.freeze({
  version: '2.0',
  name: 'default-local-policy',
  blockedPackages: [],
  forceHitlCategories: ['payment', 'destructive', 'outbound', 'permission', 'credential'],
  forceHitlPatterns: [],
  maxActionsPerMinute: 0, // 0 = unlimited (preserves full backwards compatibility)
  allowedHours: {
    enabled: false,
    startHour: 8,
    endHour: 22,
    tzOffsetMinutes: 0,
  },
});

function parseYamlScalar(raw) {
  const s = raw.trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * Minimal zero-dependency YAML subset parser for declarative droid-body policies.
 * Handles top-level scalars, string lists (`- item`), and 1-level nested maps (`allowedHours:`).
 * @param {string} text
 */
export function parseSimplePolicyYaml(text) {
  const result = {};
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  let currentKey = null;

  for (const rawLine of lines) {
    const lineNoComment = rawLine.replace(/\s+#.*$/, '');
    if (!lineNoComment.trim() || lineNoComment.trim().startsWith('#')) continue;

    const indent = lineNoComment.search(/\S/);
    const trimmed = lineNoComment.trim();

    if (trimmed.startsWith('- ') && currentKey) {
      if (!Array.isArray(result[currentKey])) result[currentKey] = [];
      result[currentKey].push(parseYamlScalar(trimmed.slice(2)));
      continue;
    }

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const rest = trimmed.slice(colonIdx + 1).trim();

    if (indent === 0) {
      if (!rest) {
        currentKey = key;
        result[key] = null;
      } else {
        result[key] = parseYamlScalar(rest);
        currentKey = null;
      }
    } else if (currentKey) {
      if (!result[currentKey] || typeof result[currentKey] !== 'object' || Array.isArray(result[currentKey])) {
        result[currentKey] = {};
      }
      result[currentKey][key] = parseYamlScalar(rest);
    }
  }

  return result;
}

/**
 * Loads a policy from a `.json`, `.yaml`, or `.yml` file.
 * @param {string} filePath
 */
export function loadPolicyFile(filePath) {
  const abs = path.resolve(filePath);
  const raw = fs.readFileSync(abs, 'utf8');
  const ext = path.extname(abs).toLowerCase();
  const data = ext === '.yaml' || ext === '.yml' ? parseSimplePolicyYaml(raw) : JSON.parse(raw);
  return normalizePolicy(data);
}

/**
 * Normalizes and merges a partial policy over DEFAULT_POLICY.
 * @param {object} [input]
 */
export function normalizePolicy(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const ah = src.allowedHours && typeof src.allowedHours === 'object' ? src.allowedHours : {};
  const startHour = Number(ah.startHour ?? DEFAULT_POLICY.allowedHours.startHour);
  const endHour = Number(ah.endHour ?? DEFAULT_POLICY.allowedHours.endHour);
  const maxRate = Number(src.maxActionsPerMinute ?? 0);

  return {
    version: String(src.version || '2.0'),
    name: String(src.name || 'custom-policy'),
    blockedPackages: Array.isArray(src.blockedPackages)
      ? src.blockedPackages.map((p) => String(p).trim()).filter(Boolean)
      : [],
    forceHitlCategories: Array.isArray(src.forceHitlCategories)
      ? src.forceHitlCategories.map((c) => String(c).trim().toLowerCase()).filter(Boolean)
      : [...DEFAULT_POLICY.forceHitlCategories],
    forceHitlPatterns: Array.isArray(src.forceHitlPatterns)
      ? src.forceHitlPatterns.map((p) => String(p).trim()).filter(Boolean)
      : [],
    maxActionsPerMinute: Number.isFinite(maxRate) && maxRate > 0 ? Math.floor(maxRate) : 0,
    allowedHours: {
      enabled: Boolean(ah.enabled),
      startHour: Number.isFinite(startHour) ? Math.max(0, Math.min(23, startHour)) : 8,
      endHour: Number.isFinite(endHour) ? Math.max(0, Math.min(23, endHour)) : 22,
      tzOffsetMinutes: Number.isFinite(Number(ah.tzOffsetMinutes)) ? Math.round(Number(ah.tzOffsetMinutes)) : 0,
    },
  };
}

function matchesPackagePattern(packageName, pattern) {
  const pkg = String(packageName || '').toLowerCase();
  const pat = String(pattern || '').toLowerCase();
  if (!pkg || !pat) return false;
  if (pat.endsWith('.*')) {
    const prefix = pat.slice(0, -1); // keep trailing dot
    return pkg.startsWith(prefix) || pkg === pat.slice(0, -2);
  }
  if (pat.endsWith('*')) {
    return pkg.startsWith(pat.slice(0, -1));
  }
  return pkg === pat;
}

function isWithinAllowedHours(nowMs, allowedHours) {
  if (!allowedHours?.enabled) return true;
  const shifted = new Date(nowMs + (allowedHours.tzOffsetMinutes || 0) * 60000);
  const hour = shifted.getUTCHours();
  const { startHour, endHour } = allowedHours;
  if (startHour === endHour) return true;
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  // Overnight window (e.g., 22 -> 6)
  return hour >= startHour || hour < endHour;
}

/**
 * Stateful declarative Action Policy Engine.
 */
export class ActionPolicyEngine {
  /**
   * @param {object} [policy]
   * @param {{ nowMs?: () => number }} [options]
   */
  constructor(policy = DEFAULT_POLICY, options = {}) {
    this.policy = normalizePolicy(policy);
    this.nowMs = options.nowMs || (() => Date.now());
    this.actionTimestamps = [];
  }

  setPolicy(policy) {
    this.policy = normalizePolicy(policy);
    return this.getPolicy();
  }

  getPolicy() {
    return structuredClone(this.policy);
  }

  resetRateWindow() {
    this.actionTimestamps = [];
  }

  /**
   * Evaluates an action against blacklist, working-hours window, rate limit, and forced HITL rules.
   * @param {{ action?: string, packageName?: string, node?: object | null, description?: string, input?: string | null, riskCategories?: string[] }} ctx
   * @returns {{ decision: 'allow' | 'deny' | 'hitl', rule: string | null, reason: string | null, windowCount: number }}
   */
  evaluate(ctx = {}) {
    const now = this.nowMs();
    const action = String(ctx.action || 'tap');
    const pkg = ctx.packageName || ctx.node?.packageName || '';

    // 1) Sensitive package blacklist
    for (const pat of this.policy.blockedPackages) {
      if (matchesPackagePattern(pkg, pat)) {
        return {
          decision: 'deny',
          rule: 'blocked_package',
          reason: `Package "${pkg}" is blocked by policy rule "${pat}".`,
          windowCount: this.#pruneWindow(now).length,
        };
      }
    }

    // 2) Working-hours window check
    if (!isWithinAllowedHours(now, this.policy.allowedHours)) {
      return {
        decision: 'deny',
        rule: 'outside_allowed_hours',
        reason: `Action "${action}" blocked outside allowed hours (${this.policy.allowedHours.startHour}:00-${this.policy.allowedHours.endHour}:00).`,
        windowCount: this.#pruneWindow(now).length,
      };
    }

    // 3) Per-minute sliding-window rate limit for mutating actions
    const isMutating = action === 'tap' || action === 'input' || action === 'swipe';
    const windowList = this.#pruneWindow(now);
    if (isMutating && this.policy.maxActionsPerMinute > 0) {
      if (windowList.length >= this.policy.maxActionsPerMinute) {
        return {
          decision: 'deny',
          rule: 'rate_limit_exceeded',
          reason: `Rate limit exceeded: ${windowList.length}/${this.policy.maxActionsPerMinute} actions in the last 60s.`,
          windowCount: windowList.length,
        };
      }
    }

    // 4) Extra force-HITL patterns & categories
    const haystack = [
      ctx.description || '',
      ctx.node?.text || '',
      ctx.node?.contentDesc || '',
      ctx.node?.resourceId || '',
      ctx.input || '',
    ]
      .filter(Boolean)
      .join(' | ');

    for (const pat of this.policy.forceHitlPatterns) {
      let matched = false;
      try {
        matched = new RegExp(pat, 'i').test(haystack);
      } catch {
        matched = haystack.toLowerCase().includes(pat.toLowerCase());
      }
      if (matched) {
        return {
          decision: 'hitl',
          rule: 'force_hitl_pattern',
          reason: `Action matched declarative HITL pattern "${pat}".`,
          windowCount: windowList.length,
        };
      }
    }

    const cats = Array.isArray(ctx.riskCategories) ? ctx.riskCategories : [];
    const forcedCat = cats.find((c) => this.policy.forceHitlCategories.includes(String(c).toLowerCase()));
    if (forcedCat) {
      return {
        decision: 'hitl',
        rule: 'force_hitl_category',
        reason: `Risk category "${forcedCat}" requires HITL approval per policy.`,
        windowCount: windowList.length,
      };
    }

    if (isMutating) {
      this.actionTimestamps.push(now);
    }

    return {
      decision: 'allow',
      rule: null,
      reason: null,
      windowCount: this.actionTimestamps.length,
    };
  }

  #pruneWindow(now) {
    const cutoff = now - 60_000;
    this.actionTimestamps = this.actionTimestamps.filter((ts) => ts > cutoff);
    return this.actionTimestamps;
  }
}
