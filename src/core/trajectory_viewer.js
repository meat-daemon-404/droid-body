/**
 * Zero-CDN Self-Contained Interactive HTML Trajectory Viewer for droid-body v3.0.
 * Styled with Supabase's dark emerald engineering console aesthetic (`DESIGN.md`).
 *
 * Includes:
 *   - Playback scrubber (Play/Pause, 0.5x/1x/2x, Step Back/Forward, Keyboard arrows/Space)
 *   - Color-coded timeline marker track (executed / healed / HITL risk / policy denied / drift)
 *   - Live Android phone viewport SVG replay highlighting targeted nodes per step
 *   - Step Inspector: target metadata, self-healing diff proof, policy & HITL risk tags, state diff
 *   - Constraint & Drift Budget scorecard with rule-by-rule pass/warn/fail bars
 *   - Instant 中 / EN toggle & strict CSP (zero external CDNs, full XSS escaping)
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { verifyTrajectoryWithBudget } from './budget_verifier.js';
import { verifyTrajectoryIntegrity } from './trajectory.js';

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Generate a self-contained zero-CDN HTML trajectory viewer string.
 * @param {object} trajectory
 * @param {object | null} [budgetReport]
 * @param {{ lang?: 'en' | 'zh' }} [options]
 */
export function buildTrajectoryViewerHtml(trajectory, budgetReport = null, options = {}) {
  const integrity = verifyTrajectoryIntegrity(trajectory);
  const report = budgetReport || verifyTrajectoryWithBudget(trajectory, 'balanced');
  const initialLang = options.lang === 'zh' ? 'zh' : 'en';
  const payload = {
    trajectory,
    integrity,
    budgetReport: report,
    initialLang,
  };

  const title = `${escapeHtml(trajectory?.name || 'trajectory')} — droid-body v3.0 Trajectory Viewer`;
  const embedded = safeJsonForScript(payload);
  const safeDownloadHref =
    typeof options.jsonDownloadHref === 'string' &&
    options.jsonDownloadHref.trim() &&
    !/^\s*(javascript|data|vbscript):/i.test(options.jsonDownloadHref)
      ? escapeHtml(options.jsonDownloadHref.trim())
      : null;
  const safeMatrixHref =
    typeof options.matrixHref === 'string' &&
    options.matrixHref.trim() &&
    !/^\s*(javascript|data|vbscript):/i.test(options.matrixHref)
      ? escapeHtml(options.matrixHref.trim())
      : null;
  const matrixBtnHtml = safeMatrixHref
    ? `\n      <a class="btn" href="${safeMatrixHref}" style="text-decoration:none;border-color:rgba(62,207,142,0.45);color:#3ecf8e">Matrix 3×3</a>`
    : '';
  const downloadBtnHtml = safeDownloadHref
    ? `\n      <a class="btn" href="${safeDownloadHref}" download style="text-decoration:none">↓ JSON</a>`
    : '';

  return `<!doctype html>
<html lang="${initialLang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;" />
  <title>${title}</title>
  <style>
    :root {
      --primary: #3ecf8e;
      --primary-deep: #24b47e;
      --primary-soft: #4ade80;
      --on-primary: #171717;
      --bg-root: #121212;
      --bg-surface: #1c1c1c;
      --bg-soft: #202020;
      --bg-elevated: #252525;
      --bg-code: #141414;
      --border: #2c2c2c;
      --border-strong: #3a3a3a;
      --border-emerald: rgba(62, 207, 142, 0.45);
      --text: #ededed;
      --text-secondary: #c4c4c4;
      --text-muted: #8a8a8a;
      --text-faint: #666666;
      --amber: #ffdb13;
      --amber-soft: rgba(255, 219, 19, 0.14);
      --crimson: #e2005a;
      --crimson-soft: rgba(226, 0, 90, 0.16);
      --violet: #8b7ae8;
      --violet-soft: rgba(100, 79, 193, 0.18);
      --emerald-soft: rgba(62, 207, 142, 0.13);
      --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Helvetica, Arial, sans-serif;
      --font-mono: ui-monospace, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
    }
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; background: var(--bg-root); color: var(--text);
      font-family: var(--font-sans); font-size: 13px; line-height: 1.45;
      min-height: 100vh; overflow-x: hidden; -webkit-font-smoothing: antialiased;
    }
    .mono { font-family: var(--font-mono); }
    .topbar {
      height: 54px; display: flex; align-items: center; justify-content: space-between;
      padding: 0 18px; background: #171717; border-bottom: 1px solid var(--border); gap: 12px;
    }
    .brand { display: flex; align-items: center; gap: 8px; }
    .brand-mark {
      width: 26px; height: 26px; display: inline-flex; align-items: center; justify-content: center;
      border-radius: 6px; background: var(--emerald-soft); border: 1px solid var(--border-emerald);
    }
    .brand-name { font-size: 15px; font-weight: 600; letter-spacing: -0.02em; color: #fff; }
    .badge {
      display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 9px;
      border-radius: 9999px; font-family: var(--font-mono); font-size: 11px; white-space: nowrap;
      border: 1px solid var(--border); background: var(--bg-soft); color: var(--text-secondary);
    }
    .badge-emerald { background: var(--emerald-soft); border-color: var(--border-emerald); color: var(--primary); }
    .badge-amber { background: var(--amber-soft); border-color: rgba(255,219,19,0.45); color: var(--amber); }
    .badge-crimson { background: var(--crimson-soft); border-color: rgba(226,0,90,0.45); color: #ff6ba1; }
    .badge-violet { background: var(--violet-soft); border-color: rgba(139,122,232,0.45); color: #d3caff; }
    .dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
    .dot-emerald { background: var(--primary); }
    .dot-crimson { background: var(--crimson); }
    .top-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .btn {
      height: 30px; padding: 0 12px; border-radius: 6px; border: 1px solid var(--border-strong);
      background: var(--bg-soft); color: var(--text); font-family: var(--font-sans);
      font-size: 12px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
    }
    .btn:hover { background: var(--bg-elevated); }
    .btn-primary { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
    .btn-primary:hover { background: var(--primary-deep); }
    .container { max-width: 1440px; margin: 0 auto; padding: 14px 16px 24px; display: flex; flex-direction: column; gap: 12px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px; }
    .kpi-card {
      background: var(--bg-surface); border: 1px solid var(--border); border-radius: 10px;
      padding: 11px 14px; display: flex; flex-direction: column; gap: 2px;
    }
    .kpi-label { font-size: 11px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-value { font-size: 22px; font-weight: 500; letter-spacing: -0.02em; color: #fff; font-family: var(--font-mono); }
    .kpi-sub { font-size: 11px; color: var(--text-faint); font-family: var(--font-mono); }
    .scrubber-card {
      background: var(--bg-surface); border: 1px solid var(--border); border-radius: 12px;
      padding: 12px 16px; display: flex; flex-direction: column; gap: 10px;
    }
    .scrubber-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .controls { display: flex; align-items: center; gap: 6px; }
    .speed-btn.active { border-color: var(--border-emerald); color: var(--primary); background: var(--emerald-soft); }
    .timeline-track {
      display: grid; gap: 4px; width: 100%; align-items: center;
    }
    .track-step {
      height: 22px; border-radius: 4px; border: 1px solid var(--border); background: var(--bg-soft);
      cursor: pointer; display: flex; align-items: center; justify-content: center;
      font-family: var(--font-mono); font-size: 10px; color: var(--text-secondary);
      transition: transform 0.1s ease, border-color 0.1s ease;
    }
    .track-step:hover { border-color: #666; }
    .track-step.st-executed { border-color: rgba(62,207,142,0.45); background: rgba(62,207,142,0.12); color: var(--primary); }
    .track-step.st-healed_executed { border-color: rgba(139,122,232,0.55); background: rgba(139,122,232,0.18); color: #d3caff; }
    .track-step.st-paused_hitl { border-color: rgba(255,219,19,0.55); background: rgba(255,219,19,0.16); color: var(--amber); }
    .track-step.st-denied_policy, .track-step.st-selector_failed { border-color: rgba(226,0,90,0.6); background: rgba(226,0,90,0.18); color: #ff77aa; }
    .track-step.st-drift { border-color: rgba(139,122,232,0.7); background: rgba(100,79,193,0.25); color: #e2dbff; }
    .track-step.active { outline: 2px solid #ffffff; outline-offset: 1px; font-weight: 700; }
    input[type="range"] {
      width: 100%; accent-color: var(--primary); cursor: pointer; margin: 0;
    }
    .legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: 11px; color: var(--text-muted); }
    .legend span { display: inline-flex; align-items: center; gap: 5px; }
    .swatch { width: 9px; height: 9px; border-radius: 2px; display: inline-block; }
    .main-grid { display: grid; grid-template-columns: 310px minmax(0, 1fr) 360px; gap: 12px; align-items: start; }
    .card {
      background: var(--bg-surface); border: 1px solid var(--border); border-radius: 12px; overflow: hidden;
    }
    .card-head {
      height: 40px; padding: 0 14px; display: flex; align-items: center; justify-content: space-between;
      border-bottom: 1px solid var(--border); background: #1a1a1a; font-weight: 600; font-size: 12px;
    }
    .card-body { padding: 14px; display: flex; flex-direction: column; gap: 12px; }
    .phone-wrap { display: flex; justify-content: center; padding: 14px; }
    .phone-bezel {
      width: 244px; height: 520px; background: #0d0d0d; border: 2px solid #343434;
      border-radius: 26px; padding: 8px; display: flex; flex-direction: column;
      box-shadow: 0 12px 32px rgba(0,0,0,0.45);
    }
    .phone-bar {
      height: 20px; display: flex; justify-content: space-between; align-items: center;
      padding: 0 10px; font-family: var(--font-mono); font-size: 9px; color: var(--text-muted);
      background: #151515; border-radius: 16px 16px 0 0;
    }
    .phone-svg { flex: 1; width: 100%; background: #151515; border-radius: 0 0 16px 16px; display: block; }
    .step-header-box {
      background: var(--bg-soft); border: 1px solid var(--border); border-radius: 8px;
      padding: 12px; display: flex; flex-direction: column; gap: 8px;
    }
    .step-title { font-size: 15px; font-weight: 500; color: #fff; margin: 0; }
    .meta-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
    .meta-cell {
      background: var(--bg-code); border: 1px solid #262626; border-radius: 6px; padding: 7px 9px;
    }
    .meta-k { font-size: 10px; color: var(--text-faint); text-transform: uppercase; letter-spacing: 0.04em; }
    .meta-v { font-family: var(--font-mono); font-size: 10.5px; color: var(--text); margin-top: 2px; overflow-wrap: anywhere; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; table-layout: fixed; }
    th, td { text-align: left; padding: 6px 7px; border-bottom: 1px solid #252525; overflow-wrap: anywhere; word-break: break-word; vertical-align: top; }
    th { color: var(--text-muted); font-weight: 500; background: #171717; }
    .diff-wrap { overflow-x: auto; }
    .diff-table th:nth-child(1) { width: 78px; }
    .diff-table th:nth-child(2) { width: 32%; }
    .diff-table th:nth-child(3) { width: 32%; }
    .diff-table th:nth-child(4) { width: 84px; }
    .sub-title { font-size: 11px; font-weight: 600; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 4px; }
    .code-strip {
      background: var(--bg-code); border: 1px solid #262626; border-radius: 6px; padding: 8px 10px;
      font-family: var(--font-mono); font-size: 10.5px; color: var(--primary-soft); word-break: break-all;
    }
    .budget-row {
      background: #171717; border: 1px solid #262626; border-radius: 6px; padding: 8px 10px;
      display: flex; flex-direction: column; gap: 3px;
    }
    .budget-row-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; }
    .budget-row-meta { font-family: var(--font-mono); font-size: 10.5px; color: var(--text-muted); }
    .budget-list { display: flex; flex-direction: column; gap: 6px; max-height: 490px; overflow: auto; }
    .empty-note { color: var(--text-faint); font-size: 11.5px; font-style: italic; }
    .risk-box {
      background: var(--amber-soft); border: 1px solid rgba(255,219,19,0.4); border-radius: 8px;
      padding: 9px 11px; display: flex; flex-direction: column; gap: 4px;
    }
    .heal-box {
      background: var(--violet-soft); border: 1px solid rgba(139,122,232,0.45); border-radius: 8px;
      padding: 9px 11px; display: flex; flex-direction: column; gap: 6px;
    }
    .policy-box {
      background: var(--crimson-soft); border: 1px solid rgba(226,0,90,0.45); border-radius: 8px;
      padding: 9px 11px; display: flex; flex-direction: column; gap: 4px;
    }
    .step-list-table td { cursor: pointer; }
    .step-list-table tr:hover td { background: #222; }
    .step-list-table tr.active td { background: var(--emerald-soft); }
    @media (max-width: 1180px) {
      .main-grid { grid-template-columns: 1fr; }
      .kpi-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="top-group">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M9.2 1.5L2.8 9h4.6l-.8 5.5L13.2 7H8.6l.6-5.5z" fill="#3ecf8e"/>
          </svg>
        </span>
        <span class="brand-name">droid-body</span>
        <span class="badge">v3.0</span>
      </div>
      <span class="badge" id="hdr-scenario"></span>
      <span class="badge" id="hdr-seed"></span>
      <span class="badge" id="hdr-integrity"></span>
    </div>
    <div class="top-group">
      <span class="badge" id="hdr-budget"></span>${matrixBtnHtml}${downloadBtnHtml}
      <button class="btn" id="btn-lang">中 / EN</button>
    </div>
  </header>

  <main class="container">
    <section class="kpi-grid" id="kpi-grid"></section>

    <section class="scrubber-card">
      <div class="scrubber-top">
        <div class="controls">
          <button class="btn" id="btn-start" title="First step">|◀</button>
          <button class="btn" id="btn-prev" title="Previous step (Left Arrow)">◀</button>
          <button class="btn btn-primary" id="btn-play" title="Play / Pause (Space)">▶ Play</button>
          <button class="btn" id="btn-next" title="Next step (Right Arrow)">▶</button>
          <button class="btn" id="btn-end" title="Last step">▶|</button>
          <button class="btn speed-btn" data-speed="0.5">0.5x</button>
          <button class="btn speed-btn active" data-speed="1">1x</button>
          <button class="btn speed-btn" data-speed="2">2x</button>
        </div>
        <div class="mono" id="step-counter" style="color:#fff"></div>
      </div>
      <input type="range" id="scrubber-range" min="0" max="0" value="0" aria-label="Trajectory step scrubber" />
      <div class="timeline-track" id="timeline-track"></div>
      <div class="legend">
        <span><i class="swatch" style="background:#3ecf8e"></i><em data-i18n="legExec">Executed</em></span>
        <span><i class="swatch" style="background:#8b7ae8"></i><em data-i18n="legHeal">Healed / Drift</em></span>
        <span><i class="swatch" style="background:#ffdb13"></i><em data-i18n="legHitl">HITL Risk Gate</em></span>
        <span><i class="swatch" style="background:#e2005a"></i><em data-i18n="legDeny">Policy Denied / Failed</em></span>
      </div>
    </section>

    <section class="main-grid">
      <div class="card">
        <div class="card-head">
          <span data-i18n="viewportTitle">Android Viewport Replay</span>
          <span class="badge" id="phone-ver-badge">UI v1</span>
        </div>
        <div class="phone-wrap">
          <div class="phone-bezel">
            <div class="phone-bar">
              <span id="phone-time">10:00</span>
              <span id="phone-screen-label">launcher</span>
              <span>API 35</span>
            </div>
            <svg class="phone-svg" id="phone-svg" viewBox="0 0 1080 2400" preserveAspectRatio="xMidYMid meet"></svg>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <span data-i18n="inspectorTitle">Step Inspector</span>
          <span class="badge" id="step-status-badge"></span>
        </div>
        <div class="card-body" id="inspector-body"></div>
      </div>

      <div class="card">
        <div class="card-head">
          <span data-i18n="budgetTitle">Constraint &amp; Drift Budget</span>
          <span class="badge" id="budget-grade-badge"></span>
        </div>
        <div class="card-body">
          <div id="budget-summary" class="mono" style="font-size:11px;color:var(--text-secondary)"></div>
          <div class="budget-list" id="budget-list"></div>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <span data-i18n="allStepsTitle">Full Trajectory Timeline</span>
        <span class="mono" style="color:var(--text-muted);font-size:11px" id="digest-preview"></span>
      </div>
      <div style="overflow-x:auto">
        <table class="step-list-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Step</th>
              <th>Action</th>
              <th>Screen</th>
              <th>UI</th>
              <th>Strategy</th>
              <th>Status</th>
              <th>ms</th>
            </tr>
          </thead>
          <tbody id="all-steps-body"></tbody>
        </table>
      </div>
    </section>
  </main>

  <script id="trajectory-data" type="application/json">${embedded}</script>
  <script>
    (function () {
      const DATA = JSON.parse(document.getElementById('trajectory-data').textContent);
      const traj = DATA.trajectory || {};
      const steps = Array.isArray(traj.steps) ? traj.steps : [];
      const integrity = DATA.integrity || { valid: false };
      const budgetReport = DATA.budgetReport || { passed: false, score: 0, grade: 'F', checks: [], metrics: {} };

      const I18N = {
        en: {
          play: '▶ Play', pause: '⏸ Pause',
          legExec: 'Executed', legHeal: 'Healed / Drift', legHitl: 'HITL Risk Gate', legDeny: 'Policy Denied / Failed',
          viewportTitle: 'Android Viewport Replay', inspectorTitle: 'Step Inspector',
          budgetTitle: 'Constraint & Drift Budget', allStepsTitle: 'Full Trajectory Timeline',
          kpiSteps: 'Steps', kpiHealed: 'Healed', kpiDrift: 'UI Drift', kpiHitl: 'HITL Gates',
          kpiDenied: 'Policy Denials', kpiBudget: 'Budget Score',
          stateDiff: 'State Diff (Before → After)', targetMeta: 'Target & Selector',
          healProof: 'Self-Healing Proof', riskAlert: 'HITL Risk Interception', policyAlert: 'Policy Firewall Block',
          hashLink: 'SHA-256 Step Chain Link', noDiff: 'No device state mutations on this step.',
          noSteps: 'Trajectory contains no recorded steps.',
          valid: 'SHA-256 Valid', invalid: 'Tampered',
        },
        zh: {
          play: '▶ 播放', pause: '⏸ 暂停',
          legExec: '已执行', legHeal: '自愈 / 漂移', legHitl: 'HITL 风险拦截', legDeny: '策略拒绝 / 失败',
          viewportTitle: 'Android 视口回放', inspectorTitle: '步骤检查器',
          budgetTitle: '约束与漂移预算', allStepsTitle: '完整轨迹时间轴',
          kpiSteps: '总步数', kpiHealed: '自愈步数', kpiDrift: 'UI 漂移', kpiHitl: 'HITL 拦截',
          kpiDenied: '策略拒绝', kpiBudget: '预算得分',
          stateDiff: '状态差异（前 → 后）', targetMeta: '目标与选择器',
          healProof: '自愈置信度与 diff 证明', riskAlert: 'HITL 高危拦截', policyAlert: '策略防火墙拦截',
          hashLink: 'SHA-256 步骤哈希链', noDiff: '此步骤未修改设备状态。',
          noSteps: '当前轨迹不包含任何步骤。',
          valid: 'SHA-256 已验真', invalid: '链已篡改',
        }
      };

      let lang = DATA.initialLang === 'zh' ? 'zh' : 'en';
      let currentIndex = 0;
      let playing = false;
      let speed = 1;
      let timer = null;

      function t(k) { return (I18N[lang] && I18N[lang][k]) || I18N.en[k] || k; }
      function esc(v) {
        return String(v == null ? '' : v)
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
      }

      function statusClass(step) {
        if (!step) return 'st-executed';
        if (step.action === 'drift') return 'st-drift';
        if (step.status === 'healed_executed') return 'st-healed_executed';
        if (step.status === 'paused_hitl') return 'st-paused_hitl';
        if (step.status === 'denied_policy' || step.status === 'selector_failed') return 'st-denied_policy';
        return 'st-executed';
      }

      function badgeForStatus(status, action) {
        if (action === 'drift') return '<span class="badge badge-violet">drift</span>';
        if (status === 'healed_executed') return '<span class="badge badge-violet">healed_executed</span>';
        if (status === 'paused_hitl') return '<span class="badge badge-amber">paused_hitl</span>';
        if (status === 'denied_policy') return '<span class="badge badge-crimson">denied_policy</span>';
        if (status === 'selector_failed') return '<span class="badge badge-crimson">selector_failed</span>';
        return '<span class="badge badge-emerald">' + esc(status) + '</span>';
      }

      function renderStaticChrome() {
        document.documentElement.lang = lang;
        document.querySelectorAll('[data-i18n]').forEach((el) => {
          el.textContent = t(el.getAttribute('data-i18n'));
        });
        document.getElementById('hdr-scenario').textContent = (traj.name || 'trajectory');
        document.getElementById('hdr-seed').textContent = 'seed=' + (traj.seed ?? 0);
        const intEl = document.getElementById('hdr-integrity');
        intEl.className = 'badge ' + (integrity.valid ? 'badge-emerald' : 'badge-crimson');
        intEl.innerHTML = '<i class="dot ' + (integrity.valid ? 'dot-emerald' : 'dot-crimson') + '"></i>' + (integrity.valid ? t('valid') : t('invalid'));

        const bdgEl = document.getElementById('hdr-budget');
        bdgEl.className = 'badge ' + (budgetReport.passed ? 'badge-emerald' : 'badge-crimson');
        bdgEl.textContent = (budgetReport.passed ? 'PASS ' : 'FAIL ') + budgetReport.grade + ' · ' + budgetReport.score + '/100';

        document.getElementById('digest-preview').textContent = 'hash: ' + String(traj.trajectoryHash || '').slice(0, 18) + '...';

        const sum = traj.summary || {};
        const kpis = [
          [t('kpiSteps'), sum.totalSteps ?? steps.length, (sum.totalDurationMs ?? 0) + ' ms'],
          [t('kpiHealed'), sum.healedSteps ?? 0, sum.minHealConfidence != null ? 'min ' + Math.round(sum.minHealConfidence * 100) + '%' : 'baseline'],
          [t('kpiDrift'), sum.driftEvents ?? 0, 'v1 → ' + ((traj.finalState && traj.finalState.uiVersion) || 'v1')],
          [t('kpiHitl'), sum.hitlIntercepts ?? 0, (sum.hitlSkippedDrift ? sum.hitlSkippedDrift + ' drift-skip' : (sum.hitlApproved || 0) + ' approved')],
          [t('kpiDenied'), sum.policyDenials ?? 0, (sum.selectorFailures || 0) + ' sel-fail'],
          [t('kpiBudget'), budgetReport.score + '/100', 'grade ' + budgetReport.grade],
        ];
        document.getElementById('kpi-grid').innerHTML = kpis.map(([lbl, val, sub]) =>
          '<div class="kpi-card"><div class="kpi-label">' + esc(lbl) + '</div><div class="kpi-value">' + esc(val) + '</div><div class="kpi-sub">' + esc(sub) + '</div></div>'
        ).join('');

        // Budget list
        const bGrade = document.getElementById('budget-grade-badge');
        bGrade.className = 'badge ' + (budgetReport.passed ? 'badge-emerald' : 'badge-crimson');
        bGrade.textContent = budgetReport.grade + ' · ' + budgetReport.score;
        document.getElementById('budget-summary').textContent = budgetReport.summaryText || '';
        document.getElementById('budget-list').innerHTML = (budgetReport.checks || []).map((c) => {
          const cls = c.passed ? 'badge-emerald' : (c.severity === 'warn' ? 'badge-amber' : 'badge-crimson');
          const lbl = c.passed ? 'PASS' : (c.severity === 'warn' ? 'WARN' : 'FAIL');
          return '<div class="budget-row">' +
            '<div class="budget-row-top"><span>' + esc(c.label) + '</span><span class="badge ' + cls + '">' + lbl + '</span></div>' +
            '<div class="budget-row-meta">actual=' + esc(c.actual) + ' | limit=' + esc(c.limit) + '</div>' +
            '</div>';
        }).join('');

        // Timeline track
        const track = document.getElementById('timeline-track');
        track.style.gridTemplateColumns = 'repeat(' + Math.max(1, steps.length) + ', minmax(0, 1fr))';
        track.innerHTML = steps.map((s, i) =>
          '<button class="track-step ' + statusClass(s) + '" data-idx="' + i + '" title="' + esc(s.stepId + ': ' + s.description) + '">' + (i + 1) + '</button>'
        ).join('');
        track.querySelectorAll('.track-step').forEach((btn) => {
          btn.addEventListener('click', () => { stopPlay(); selectStep(Number(btn.dataset.idx)); });
        });

        const range = document.getElementById('scrubber-range');
        range.max = String(Math.max(0, steps.length - 1));

        // Full table
        const tbody = document.getElementById('all-steps-body');
        tbody.innerHTML = steps.map((s, i) =>
          '<tr data-idx="' + i + '">' +
            '<td class="mono">' + (i + 1) + '</td>' +
            '<td class="mono">' + esc(s.stepId) + '</td>' +
            '<td>' + esc(s.action) + '</td>' +
            '<td class="mono">' + esc(s.screenAfter) + '</td>' +
            '<td class="mono">' + esc(s.uiVersionAfter) + '</td>' +
            '<td class="mono" style="color:var(--text-muted)">' + esc(s.strategy || '—') + '</td>' +
            '<td>' + badgeForStatus(s.status, s.action) + '</td>' +
            '<td class="mono">' + esc(s.durationMs) + '</td>' +
          '</tr>'
        ).join('');
        tbody.querySelectorAll('tr').forEach((tr) => {
          tr.addEventListener('click', () => { stopPlay(); selectStep(Number(tr.dataset.idx)); });
        });

        document.getElementById('btn-play').textContent = playing ? t('pause') : t('play');
      }

      function renderPhoneSvg(step) {
        const svg = document.getElementById('phone-svg');
        const badge = document.getElementById('phone-ver-badge');
        badge.textContent = 'UI ' + (step.uiVersionAfter || 'v1');
        badge.className = 'badge ' + (step.uiVersionAfter === 'v2' ? 'badge-violet' : 'badge-emerald');
        document.getElementById('phone-screen-label').textContent = step.screenAfter || '';
        document.getElementById('phone-time').textContent = step.timestamp ? step.timestamp.slice(11, 16) : '10:00';

        const nodes = step.viewportNodes || [];
        const targetId = step.target && step.target.id;
        const targetRes = step.target && step.target.resourceId;
        const parts = [];

        for (const n of nodes) {
          if (n.depth === 0 || !n.bounds || n.bounds.width <= 0) continue;
          const b = n.bounds;
          const isTarget = targetRes ? n.resourceId === targetRes : Boolean(targetId && n.id === targetId);
          const isBtn = String(n.className || '').endsWith('Button');
          const isInput = String(n.className || '').endsWith('EditText');
          const isScroll = String(n.className || '').endsWith('ScrollView');

          let fill = 'transparent';
          let stroke = 'rgba(255,255,255,0.12)';
          let sw = 4;
          if (isScroll) { fill = 'rgba(255,255,255,0.02)'; stroke = '#2c2c2c'; }
          else if (isBtn) { fill = '#222222'; stroke = '#3a3a3a'; }
          else if (isInput) { fill = '#191919'; stroke = '#383838'; }
          else if (String(n.resourceId || '').includes('msg_bubble_')) {
            fill = String(n.text || '').startsWith('You:') ? 'rgba(62,207,142,0.16)' : '#232323';
            stroke = String(n.text || '').startsWith('You:') ? 'rgba(62,207,142,0.4)' : '#353535';
          }

          if (isTarget) {
            if (step.status === 'denied_policy' || step.status === 'selector_failed') {
              stroke = '#e2005a'; fill = 'rgba(226,0,90,0.22)'; sw = 12;
            } else if (step.status === 'paused_hitl') {
              stroke = '#ffdb13'; fill = 'rgba(255,219,19,0.2)'; sw = 12;
            } else if (step.status === 'healed_executed' || step.heal) {
              stroke = '#8b7ae8'; fill = 'rgba(139,122,232,0.24)'; sw = 12;
            } else {
              stroke = '#3ecf8e'; fill = 'rgba(62,207,142,0.2)'; sw = 12;
            }
          }

          parts.push('<rect x="' + b.left + '" y="' + b.top + '" width="' + b.width + '" height="' + b.height + '" rx="22" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + sw + '" />');
          if (!isScroll && n.text) {
            const label = String(n.text).slice(0, 32);
            const tx = isBtn ? b.left + b.width / 2 : b.left + 26;
            const ty = b.top + b.height / 2 + 10;
            const anchor = isBtn ? 'middle' : 'start';
            const fsize = String(n.resourceId || '').includes('clock') ? 82 : (isBtn ? 30 : 27);
            parts.push('<text x="' + tx + '" y="' + ty + '" fill="' + (isTarget ? '#ffffff' : '#d0d0d0') + '" font-family="sans-serif" font-size="' + fsize + '" text-anchor="' + anchor + '">' + esc(label) + '</text>');
          }
        }

        if (step.toast) {
          parts.push('<rect x="70" y="2130" width="940" height="110" rx="22" fill="rgba(24,24,24,0.94)" stroke="#3ecf8e" stroke-width="5" />');
          parts.push('<text x="540" y="2198" fill="#3ecf8e" font-family="monospace" font-size="32" text-anchor="middle">' + esc(String(step.toast).slice(0, 38)) + '</text>');
        }
        svg.innerHTML = parts.join('');
      }

      function selectStep(idx) {
        if (steps.length === 0) {
          document.getElementById('inspector-body').innerHTML = '<div class="empty-note">' + t('noSteps') + '</div>';
          document.getElementById('step-counter').textContent = '0 / 0';
          return;
        }
        currentIndex = Math.max(0, Math.min(steps.length - 1, idx));
        const step = steps[currentIndex];
        document.getElementById('scrubber-range').value = String(currentIndex);
        document.getElementById('step-counter').textContent = (currentIndex + 1) + ' / ' + steps.length + ' · ' + step.stepId;

        document.querySelectorAll('.track-step').forEach((el, i) => el.classList.toggle('active', i === currentIndex));
        document.querySelectorAll('#all-steps-body tr').forEach((el, i) => el.classList.toggle('active', i === currentIndex));

        document.getElementById('step-status-badge').outerHTML = '<span id="step-status-badge">' + badgeForStatus(step.status, step.action) + '</span>';
        renderPhoneSvg(step);

        let html = '<div class="step-header-box">' +
          '<h3 class="step-title">' + esc(step.description || step.action) + '</h3>' +
          '<div class="meta-grid">' +
            '<div class="meta-cell"><div class="meta-k">Action</div><div class="meta-v">' + esc(step.action) + '</div></div>' +
            '<div class="meta-cell"><div class="meta-k">Screen</div><div class="meta-v">' + esc(step.screenBefore + ' → ' + step.screenAfter) + '</div></div>' +
            '<div class="meta-cell"><div class="meta-k">UI Version</div><div class="meta-v">' + esc(step.uiVersionBefore + ' → ' + step.uiVersionAfter) + '</div></div>' +
            '<div class="meta-cell"><div class="meta-k">Strategy</div><div class="meta-v">' + esc(step.strategy || '—') + '</div></div>' +
          '</div>' +
        '</div>';

        if (step.policy && step.policy.decision === 'deny') {
          html += '<div class="policy-box"><strong>' + t('policyAlert') + ' (' + esc(step.policy.rule) + ')</strong><span>' + esc(step.policy.reason) + '</span></div>';
        }
        if (step.risk && step.risk.highRisk) {
          html += '<div class="risk-box"><strong>' + t('riskAlert') + ' · ' + esc(String(step.risk.severity || 'high').toUpperCase()) + '</strong>' +
            '<div class="mono" style="font-size:11px">categories: ' + esc((step.risk.categories || []).join(', ')) +
            (step.hitl ? ' | decision: ' + esc(step.hitl.decision) + (step.hitl.skippedDrift ? ' (SKIPPED_DRIFT)' : '') : '') + '</div></div>';
        }
        if (step.heal) {
          html += '<div class="heal-box"><strong>' + t('healProof') + ' · ' + Math.round((step.heal.confidence || 0) * 100) + '% (' + esc(step.heal.tier || '') + ')</strong>' +
            '<div class="mono" style="font-size:10.5px">' + esc(step.heal.rationale || '') + '</div>';
          if (Array.isArray(step.heal.diffProof) && step.heal.diffProof.length) {
            html += '<div class="diff-wrap"><table class="diff-table"><thead><tr><th>Field</th><th>Before</th><th>After</th><th>Status</th></tr></thead><tbody>' +
              step.heal.diffProof.map((d) => '<tr><td class="mono">' + esc(d.field) + '</td><td class="mono" style="color:#9a9a9a">' + esc(d.before) + '</td><td class="mono" style="color:#3ecf8e">' + esc(d.after) + '</td><td class="mono">' + esc(d.status) + '</td></tr>').join('') +
              '</tbody></table></div>';
          }
          html += '</div>';
        }

        if (step.target) {
          html += '<div><div class="sub-title">' + t('targetMeta') + '</div>' +
            '<div class="code-strip">' + esc(step.target.resourceId || step.target.text || step.target.id) +
            (step.target.center ? ' @ (' + step.target.center.x + ', ' + step.target.center.y + ')' : '') +
            (step.input ? ' | input="' + esc(step.input) + '"' : '') + '</div></div>';
        }

        html += '<div><div class="sub-title">' + t('stateDiff') + '</div>';
        if (Array.isArray(step.stateDiff) && step.stateDiff.length) {
          html += '<table><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>' +
            step.stateDiff.map((d) => '<tr><td class="mono">' + esc(d.field) + '</td><td class="mono" style="color:#9a9a9a">' + esc(JSON.stringify(d.before)) + '</td><td class="mono" style="color:#3ecf8e">' + esc(JSON.stringify(d.after)) + '</td></tr>').join('') +
            '</tbody></table>';
        } else {
          html += '<div class="empty-note">' + t('noDiff') + '</div>';
        }
        html += '</div>';

        html += '<div><div class="sub-title">' + t('hashLink') + '</div>' +
          '<div class="code-strip">' + esc(String(step.stepHash || '').slice(0, 24)) + ' ← ' + esc(String(step.prevStepHash || '').slice(0, 16)) + '</div></div>';

        document.getElementById('inspector-body').innerHTML = html;
      }

      function stopPlay() {
        playing = false;
        if (timer) { clearInterval(timer); timer = null; }
        document.getElementById('btn-play').textContent = t('play');
      }

      function startPlay() {
        if (steps.length === 0) return;
        if (currentIndex >= steps.length - 1) currentIndex = 0;
        playing = true;
        document.getElementById('btn-play').textContent = t('pause');
        const intervalMs = Math.max(250, Math.round(900 / speed));
        timer = setInterval(() => {
          if (currentIndex >= steps.length - 1) { stopPlay(); return; }
          selectStep(currentIndex + 1);
        }, intervalMs);
      }

      document.getElementById('btn-play').addEventListener('click', () => playing ? stopPlay() : startPlay());
      document.getElementById('btn-start').addEventListener('click', () => { stopPlay(); selectStep(0); });
      document.getElementById('btn-prev').addEventListener('click', () => { stopPlay(); selectStep(currentIndex - 1); });
      document.getElementById('btn-next').addEventListener('click', () => { stopPlay(); selectStep(currentIndex + 1); });
      document.getElementById('btn-end').addEventListener('click', () => { stopPlay(); selectStep(steps.length - 1); });
      document.getElementById('scrubber-range').addEventListener('input', (e) => { stopPlay(); selectStep(Number(e.target.value)); });
      document.getElementById('btn-lang').addEventListener('click', () => {
        lang = lang === 'en' ? 'zh' : 'en';
        renderStaticChrome();
        selectStep(currentIndex);
      });
      document.querySelectorAll('.speed-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          speed = Number(btn.dataset.speed) || 1;
          document.querySelectorAll('.speed-btn').forEach((b) => b.classList.toggle('active', b === btn));
          if (playing) { stopPlay(); startPlay(); }
        });
      });
      document.addEventListener('keydown', (e) => {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
        if (e.key === 'ArrowRight') { stopPlay(); selectStep(currentIndex + 1); }
        else if (e.key === 'ArrowLeft') { stopPlay(); selectStep(currentIndex - 1); }
        else if (e.key === ' ') { e.preventDefault(); playing ? stopPlay() : startPlay(); }
      });

      renderStaticChrome();
      selectStep(0);
    })();
  </script>
</body>
</html>
`;
}

/**
 * Atomically write a self-contained HTML trajectory viewer file.
 */
export function writeTrajectoryViewerHtml(outPath, trajectory, budgetReport = null, options = {}) {
  const html = buildTrajectoryViewerHtml(trajectory, budgetReport, options);
  const abs = path.resolve(outPath);
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(abs)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, html, 'utf8');
    fs.renameSync(tmp, abs);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
  return abs;
}
