/**
 * Zero-CDN Self-Contained Interactive HTML Matrix Scorecard for droid-body v3.1.
 * Styled with Supabase's dark emerald engineering console aesthetic (`DESIGN.md`).
 *
 * Includes:
 *   - 3×3 Scenario × Policy Preset Heatmap Grid (clickable cells)
 *   - Inline SVG Grouped Bar Chart (Budget Score by Scenario × Preset)
 *   - Detailed Cell Inspector (rule-by-rule checks, policy limits, replay parity, SHA-256 hash)
 *   - Filterable 9-run Evaluation Ledger (`All` / `PASS` / `FAIL`)
 *   - Instant 中 / EN toggle & strict CSP (zero external CDNs, full XSS escaping)
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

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

function safeHref(href) {
  if (typeof href !== 'string') return null;
  const trimmed = href.trim();
  if (!trimmed || /^\s*(javascript|data|vbscript):/i.test(trimmed)) return null;
  return escapeHtml(trimmed);
}

/**
 * Generate a self-contained zero-CDN HTML Matrix Scorecard string.
 * @param {object} matrix
 * @param {{ lang?: 'en' | 'zh', viewerHref?: string, jsonDownloadHref?: string }} [options]
 */
export function buildMatrixViewerHtml(matrix, options = {}) {
  const initialLang = options.lang === 'zh' ? 'zh' : 'en';
  const embedded = safeJsonForScript({ matrix, initialLang });
  const viewerHref = safeHref(options.viewerHref);
  const jsonHref = safeHref(options.jsonDownloadHref);

  const navLinks = [
    viewerHref ? `<a class="btn" href="${viewerHref}" style="text-decoration:none">← Trajectory Viewer</a>` : '',
    jsonHref ? `<a class="btn" href="${jsonHref}" download style="text-decoration:none">↓ Matrix JSON</a>` : '',
  ].filter(Boolean).join('');

  return `<!doctype html>
<html lang="${initialLang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;" />
  <title>droid-body v3.1 — Multi-Scenario × Policy Matrix Scorecard</title>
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
      min-height: 54px; display: flex; align-items: center; justify-content: space-between;
      padding: 8px 18px; background: #171717; border-bottom: 1px solid var(--border); gap: 10px; flex-wrap: wrap;
    }
    .top-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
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
    .btn {
      height: 30px; padding: 0 11px; border-radius: 6px; border: 1px solid var(--border-strong);
      background: var(--bg-soft); color: var(--text); font-family: var(--font-sans);
      font-size: 12px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
    }
    .btn:hover { background: var(--bg-elevated); }
    .btn.active { border-color: var(--border-emerald); background: var(--emerald-soft); color: var(--primary); }
    .container { max-width: 1440px; margin: 0 auto; padding: 14px 16px 28px; display: flex; flex-direction: column; gap: 12px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px; }
    .kpi-card {
      background: var(--bg-surface); border: 1px solid var(--border); border-radius: 10px;
      padding: 11px 14px; display: flex; flex-direction: column; gap: 2px;
    }
    .kpi-label { font-size: 11px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-value { font-size: 22px; font-weight: 500; letter-spacing: -0.02em; color: #fff; font-family: var(--font-mono); }
    .kpi-sub { font-size: 11px; color: var(--text-faint); font-family: var(--font-mono); }
    .main-grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); gap: 12px; align-items: start; }
    .card { background: var(--bg-surface); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
    .card-head {
      height: 42px; padding: 0 14px; display: flex; align-items: center; justify-content: space-between;
      border-bottom: 1px solid var(--border); background: #1a1a1a; font-weight: 600; font-size: 12.5px; gap: 8px;
    }
    .card-body { padding: 14px; display: flex; flex-direction: column; gap: 12px; }
    .matrix-table { width: 100%; border-collapse: separate; border-spacing: 8px; table-layout: fixed; }
    .matrix-table th {
      text-align: center; padding: 6px 8px; color: var(--text-secondary); font-weight: 600; font-size: 12px;
      background: #171717; border: 1px solid var(--border); border-radius: 8px;
    }
    .matrix-table th.row-hdr { text-align: left; width: 220px; padding: 10px 12px; vertical-align: middle; }
    .scenario-sub { display: block; font-size: 10.5px; font-weight: 400; color: var(--text-muted); margin-top: 2px; font-family: var(--font-mono); }
    .cell-btn {
      width: 100%; text-align: left; padding: 12px; border-radius: 10px; border: 1px solid var(--border);
      background: var(--bg-soft); color: var(--text); cursor: pointer; display: flex; flex-direction: column; gap: 6px;
      transition: transform 0.1s ease, border-color 0.12s ease; font-family: var(--font-sans);
    }
    .cell-btn:hover { transform: translateY(-1px); border-color: #666; }
    .cell-btn.pass-high { background: rgba(62, 207, 142, 0.12); border-color: rgba(62, 207, 142, 0.48); }
    .cell-btn.pass-mid { background: rgba(255, 219, 19, 0.10); border-color: rgba(255, 219, 19, 0.45); }
    .cell-btn.fail { background: rgba(226, 0, 90, 0.14); border-color: rgba(226, 0, 90, 0.55); }
    .cell-btn.selected { outline: 2px solid #ffffff; outline-offset: 2px; }
    .cell-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .cell-score { font-family: var(--font-mono); font-size: 20px; font-weight: 600; color: #fff; }
    .cell-metrics { display: flex; flex-wrap: wrap; gap: 6px 10px; font-family: var(--font-mono); font-size: 10.5px; color: var(--text-secondary); }
    .chart-box { background: var(--bg-code); border: 1px solid #262626; border-radius: 8px; padding: 10px; }
    .chart-svg { width: 100%; height: auto; display: block; }
    .inspector-box { display: flex; flex-direction: column; gap: 10px; }
    .meta-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .meta-cell { background: var(--bg-code); border: 1px solid #262626; border-radius: 6px; padding: 7px 9px; }
    .meta-k { font-size: 10px; color: var(--text-faint); text-transform: uppercase; letter-spacing: 0.04em; }
    .meta-v { font-family: var(--font-mono); font-size: 11px; color: var(--text); margin-top: 2px; overflow-wrap: anywhere; }
    .check-list { display: flex; flex-direction: column; gap: 6px; max-height: 410px; overflow: auto; }
    .check-row { background: #171717; border: 1px solid #262626; border-radius: 6px; padding: 7px 10px; }
    .check-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; }
    .check-meta { font-family: var(--font-mono); font-size: 10.5px; color: var(--text-muted); margin-top: 2px; }
    .ledger-table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    .ledger-table th, .ledger-table td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #252525; }
    .ledger-table th { background: #171717; color: var(--text-muted); font-weight: 500; }
    .ledger-table tr { cursor: pointer; }
    .ledger-table tbody tr:hover td { background: #222; }
    .ledger-table tbody tr.selected td { background: var(--emerald-soft); }
    .code-strip {
      background: var(--bg-code); border: 1px solid #262626; border-radius: 6px; padding: 8px 10px;
      font-family: var(--font-mono); font-size: 10.5px; color: var(--primary-soft); overflow-wrap: anywhere;
    }
    .sub-title { font-size: 10.5px; font-weight: 600; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; }
    .legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: 11px; color: var(--text-muted); }
    .legend span { display: inline-flex; align-items: center; gap: 5px; }
    .swatch { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
    @media (max-width: 1160px) {
      .main-grid { grid-template-columns: 1fr; }
      .kpi-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      .matrix-table th.row-hdr { width: 160px; }
    }
    @media (max-width: 680px) {
      .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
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
        <span class="badge">v3.1 Matrix</span>
      </div>
      <span class="badge" id="hdr-seed"></span>
      <span class="badge" id="hdr-hash"></span>
      <span class="badge" id="hdr-integrity"></span>
    </div>
    <div class="top-group">
      ${navLinks}
      <button class="btn" id="btn-lang">中 / EN</button>
    </div>
  </header>

  <main class="container">
    <section class="kpi-grid" id="kpi-grid"></section>

    <section class="main-grid">
      <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
        <div class="card">
          <div class="card-head">
            <span data-i18n="matrixTitle">Scenario × Policy Preset Matrix (3 × 3)</span>
            <span class="mono" style="font-size:11px;color:var(--text-muted)" data-i18n="clickHint">Click any cell to inspect</span>
          </div>
          <div class="card-body">
            <div style="overflow-x:auto">
              <table class="matrix-table" id="matrix-table"></table>
            </div>
            <div class="legend">
              <span><i class="swatch" style="background:#3ecf8e"></i><em data-i18n="legPassHigh">PASS ≥ 90</em></span>
              <span><i class="swatch" style="background:#ffdb13"></i><em data-i18n="legPassMid">PASS &lt; 90</em></span>
              <span><i class="swatch" style="background:#e2005a"></i><em data-i18n="legFail">FAIL (Policy / Budget)</em></span>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <span data-i18n="chartTitle">Budget Score Comparison by Scenario &amp; Preset</span>
            <div class="legend">
              <span><i class="swatch" style="background:#ffdb13"></i>strict</span>
              <span><i class="swatch" style="background:#3ecf8e"></i>balanced</span>
              <span><i class="swatch" style="background:#8b7ae8"></i>permissive</span>
            </div>
          </div>
          <div class="card-body">
            <div class="chart-box">
              <svg id="score-chart" class="chart-svg" viewBox="0 0 680 230" role="img" aria-label="Matrix budget score chart"></svg>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <span data-i18n="inspectorTitle">Cell Detail Inspector</span>
          <span class="badge" id="insp-badge"></span>
        </div>
        <div class="card-body inspector-box" id="inspector-body"></div>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <span data-i18n="ledgerTitle">All Matrix Evaluations</span>
        <div class="top-group">
          <button class="btn filter-btn active" data-filter="all">All (9)</button>
          <button class="btn filter-btn" data-filter="pass">PASS</button>
          <button class="btn filter-btn" data-filter="fail">FAIL</button>
        </div>
      </div>
      <div style="overflow-x:auto">
        <table class="ledger-table">
          <thead>
            <tr>
              <th>Scenario</th>
              <th>Preset</th>
              <th>Seed</th>
              <th>Steps</th>
              <th>Healed</th>
              <th>Drift</th>
              <th>Denials</th>
              <th>Parity</th>
              <th>Score</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody id="ledger-body"></tbody>
        </table>
      </div>
    </section>
  </main>

  <script id="matrix-data" type="application/json">${embedded}</script>
  <script>
    (function () {
      const DATA = JSON.parse(document.getElementById('matrix-data').textContent);
      const matrix = DATA.matrix || {};
      const cells = Array.isArray(matrix.cells) ? matrix.cells : [];
      const scenarios = Array.isArray(matrix.scenarios) ? matrix.scenarios : [];
      const presets = Array.isArray(matrix.presets) ? matrix.presets : [];
      const summary = matrix.summary || {};

      const I18N = {
        en: {
          matrixTitle: 'Scenario × Policy Preset Matrix (3 × 3)',
          clickHint: 'Click any cell to inspect',
          chartTitle: 'Budget Score Comparison by Scenario & Preset',
          inspectorTitle: 'Cell Detail Inspector',
          ledgerTitle: 'All Matrix Evaluations',
          legPassHigh: 'PASS ≥ 90',
          legPassMid: 'PASS < 90',
          legFail: 'FAIL (Policy / Budget)',
          kpiCells: 'Cells',
          kpiPassRate: 'Pass Rate',
          kpiAvg: 'Avg Score',
          kpiRange: 'Min / Max',
          kpiHealed: 'Healed Total',
          kpiParity: 'Replay Parity',
          checksTitle: 'Budget & Constraint Checks',
          policyTitle: 'Applied Policy Limits',
          hashTitle: 'SHA-256 Trajectory Digest',
        },
        zh: {
          matrixTitle: '多场景 × 多策略预设矩阵 (3 × 3)',
          clickHint: '点击任意单元格查看详情',
          chartTitle: '各场景 × 策略预算得分对比',
          inspectorTitle: '单元格详情检查器',
          ledgerTitle: '全部矩阵评测记录',
          legPassHigh: '通过 ≥ 90',
          legPassMid: '通过 < 90',
          legFail: '拦截失败（策略/预算）',
          kpiCells: '评测单元',
          kpiPassRate: '通过率',
          kpiAvg: '平均得分',
          kpiRange: '最低 / 最高',
          kpiHealed: '累计自愈',
          kpiParity: '回放一致率',
          checksTitle: '约束与漂移预算检查项',
          policyTitle: '生效策略阈值',
          hashTitle: 'SHA-256 轨迹摘要',
        },
      };

      const PRESET_COLOR = { strict: '#ffdb13', balanced: '#3ecf8e', permissive: '#8b7ae8' };

      let lang = DATA.initialLang === 'zh' ? 'zh' : 'en';
      let selectedId = cells[0] ? cells[0].cellId : null;
      let filter = 'all';

      function t(k) { return (I18N[lang] && I18N[lang][k]) || I18N.en[k] || k; }
      function esc(v) {
        return String(v == null ? '' : v)
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
      }

      function cellTone(cell) {
        if (!cell.passed) return 'fail';
        return cell.score >= 90 ? 'pass-high' : 'pass-mid';
      }

      function badgeForCell(cell) {
        if (!cell.passed) return '<span class="badge badge-crimson">FAIL ' + esc(cell.grade) + '</span>';
        return '<span class="badge ' + (cell.score >= 90 ? 'badge-emerald' : 'badge-amber') + '">PASS ' + esc(cell.grade) + '</span>';
      }

      function renderHeaderAndKpis() {
        document.documentElement.lang = lang;
        document.querySelectorAll('[data-i18n]').forEach((el) => {
          el.textContent = t(el.getAttribute('data-i18n'));
        });
        document.getElementById('hdr-seed').textContent = 'seed=' + (matrix.seed ?? 42);
        document.getElementById('hdr-hash').textContent = 'hash=' + String(matrix.matrixHash || '').slice(0, 14);
        const intEl = document.getElementById('hdr-integrity');
        const allOk = Boolean(summary.allIntegrityValid && summary.allAuditValid);
        intEl.className = 'badge ' + (allOk ? 'badge-emerald' : 'badge-crimson');
        intEl.innerHTML = '<i class="dot ' + (allOk ? 'dot-emerald' : 'dot-crimson') + '"></i>' + (allOk ? 'SHA-256 Verified' : 'Integrity Issue');

        const kpis = [
          [t('kpiCells'), summary.totalCells ?? cells.length, (summary.passedCells ?? 0) + ' pass / ' + (summary.failedCells ?? 0) + ' fail'],
          [t('kpiPassRate'), (summary.passRate ?? 0) + '%', scenarios.length + '×' + presets.length + ' grid'],
          [t('kpiAvg'), (summary.avgScore ?? 0) + '/100', 'budget score'],
          [t('kpiRange'), (summary.minScore ?? 0) + ' / ' + (summary.maxScore ?? 0), 'min / max'],
          [t('kpiHealed'), summary.totalHealedSteps ?? 0, (summary.totalPolicyDenials ?? 0) + ' denials'],
          [t('kpiParity'), summary.avgReplayParity != null ? summary.avgReplayParity + '%' : 'n/a', summary.allDeterministic ? '100% det.' : 'checked'],
        ];
        document.getElementById('kpi-grid').innerHTML = kpis.map(([lbl, val, sub]) =>
          '<div class="kpi-card"><div class="kpi-label">' + esc(lbl) + '</div><div class="kpi-value">' + esc(val) + '</div><div class="kpi-sub">' + esc(sub) + '</div></div>'
        ).join('');
      }

      function renderMatrixTable() {
        const tbl = document.getElementById('matrix-table');
        const thead = '<thead><tr><th class="row-hdr">Scenario / Preset</th>' +
          presets.map((p) => '<th>' + esc(p.name) + '<span class="scenario-sub">' + esc(p.label) + '</span></th>').join('') +
          '</tr></thead>';

        const tbodyRows = scenarios.map((sc) => {
          const rowCells = presets.map((pr) => {
            const cell = cells.find((c) => c.scenario === sc.name && c.preset === pr.name);
            if (!cell) return '<td>—</td>';
            const selCls = cell.cellId === selectedId ? ' selected' : '';
            return '<td><button class="cell-btn ' + cellTone(cell) + selCls + '" data-cell-id="' + esc(cell.cellId) + '">' +
              '<div class="cell-top"><span class="cell-score">' + esc(cell.score) + '</span>' + badgeForCell(cell) + '</div>' +
              '<div class="cell-metrics">' +
                '<span>steps:' + esc(cell.totalSteps) + '</span>' +
                '<span>heal:' + esc(cell.healedSteps) + '</span>' +
                '<span>deny:' + esc(cell.policyDenials) + '</span>' +
                (cell.replayParity != null ? '<span>par:' + esc(cell.replayParity) + '%</span>' : '') +
              '</div>' +
              '</button></td>';
          }).join('');
          return '<tr><th class="row-hdr">' + esc(sc.name) + '<span class="scenario-sub">' + esc(sc.title) + '</span></th>' + rowCells + '</tr>';
        }).join('');

        tbl.innerHTML = thead + '<tbody>' + tbodyRows + '</tbody>';
        tbl.querySelectorAll('.cell-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedId = btn.dataset.cellId;
            renderMatrixTable();
            renderInspector();
            renderLedger();
          });
        });
      }

      function renderChart() {
        const svg = document.getElementById('score-chart');
        const W = 680, H = 230;
        const padL = 44, padR = 20, padT = 20, padB = 46;
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;
        const parts = [];

        [0, 25, 50, 75, 100].forEach((val) => {
          const y = padT + plotH - (val / 100) * plotH;
          parts.push('<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="#262626" stroke-width="1" />');
          parts.push('<text x="' + (padL - 8) + '" y="' + (y + 4) + '" fill="#8a8a8a" font-family="monospace" font-size="10" text-anchor="end">' + val + '</text>');
        });

        const groupCount = Math.max(1, scenarios.length);
        const groupW = plotW / groupCount;
        const barCount = Math.max(1, presets.length);
        const barW = Math.min(44, (groupW - 44) / barCount);
        const barGap = 8;
        const totalBarsW = barCount * barW + (barCount - 1) * barGap;

        scenarios.forEach((sc, gIdx) => {
          const gx = padL + gIdx * groupW + (groupW - totalBarsW) / 2;
          presets.forEach((pr, bIdx) => {
            const cell = cells.find((c) => c.scenario === sc.name && c.preset === pr.name);
            const score = cell ? cell.score : 0;
            const h = Math.max(3, (score / 100) * plotH);
            const x = gx + bIdx * (barW + barGap);
            const y = padT + plotH - h;
            const color = PRESET_COLOR[pr.name] || '#3ecf8e';
            const stroke = cell && !cell.passed ? '#e2005a' : color;
            const sw = cell && !cell.passed ? 2 : 0;
            parts.push('<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="4" fill="' + color + '" fill-opacity="0.88" stroke="' + stroke + '" stroke-width="' + sw + '"><title>' + esc(sc.name + ' / ' + pr.name + ': ' + score + '/100') + '</title></rect>');
            parts.push('<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (y - 5).toFixed(1) + '" fill="#e5e5e5" font-family="monospace" font-size="10" text-anchor="middle">' + score + '</text>');
          });
          const labelX = padL + gIdx * groupW + groupW / 2;
          parts.push('<text x="' + labelX.toFixed(1) + '" y="' + (H - 18) + '" fill="#c4c4c4" font-family="monospace" font-size="11" text-anchor="middle">' + esc(sc.name) + '</text>');
        });

        svg.innerHTML = parts.join('');
      }

      function renderInspector() {
        const cell = cells.find((c) => c.cellId === selectedId) || cells[0];
        const inspBadge = document.getElementById('insp-badge');
        const body = document.getElementById('inspector-body');
        if (!cell) {
          body.innerHTML = '<div style="color:var(--text-muted)">No matrix cell selected.</div>';
          return;
        }
        inspBadge.outerHTML = '<span id="insp-badge">' + badgeForCell(cell) + '</span>';

        const sortedChecks = [...(cell.checks || [])].sort((a, b) => {
          const rank = (c) => (!c.passed && c.severity === 'error' ? 0 : !c.passed ? 1 : 2);
          return rank(a) - rank(b);
        });
        const checksHtml = sortedChecks.map((ck) => {
          const cls = ck.passed ? 'badge-emerald' : (ck.severity === 'warn' ? 'badge-amber' : 'badge-crimson');
          const lbl = ck.passed ? 'PASS' : (ck.severity === 'warn' ? 'WARN' : 'FAIL');
          return '<div class="check-row">' +
            '<div class="check-top"><span>' + esc(ck.label) + '</span><span class="badge ' + cls + '">' + lbl + '</span></div>' +
            '<div class="check-meta">actual=' + esc(ck.actual) + ' | limit=' + esc(ck.limit) + '</div>' +
          '</div>';
        }).join('');

        const pol = cell.policyConfig || {};
        body.innerHTML =
          '<div><strong style="font-size:14px;color:#fff">' + esc(cell.scenario) + ' × ' + esc(cell.preset) + '</strong>' +
          '<div class="mono" style="font-size:11px;color:var(--text-muted);margin-top:2px">' + esc(cell.summaryText) + '</div></div>' +
          '<div class="meta-grid">' +
            '<div class="meta-cell"><div class="meta-k">Score / Grade</div><div class="meta-v">' + esc(cell.score) + '/100 (' + esc(cell.grade) + ')</div></div>' +
            '<div class="meta-cell"><div class="meta-k">Replay Parity</div><div class="meta-v">' + (cell.replayParity != null ? esc(cell.replayParity) + '% (' + esc(cell.replayMatched) + '/' + esc(cell.totalSteps) + ')' : 'n/a') + '</div></div>' +
            '<div class="meta-cell"><div class="meta-k">Drift / Healed</div><div class="meta-v">' + esc(cell.driftEvents) + ' drift · ' + esc(cell.healedSteps) + ' healed</div></div>' +
            '<div class="meta-cell"><div class="meta-k">HITL / Policy Deny</div><div class="meta-v">' + esc(cell.hitlIntercepts) + ' HITL · ' + esc(cell.policyDenials) + ' denied</div></div>' +
          '</div>' +
          '<div><div class="sub-title" style="margin-bottom:4px">' + t('policyTitle') + '</div>' +
          '<div class="code-strip">blocked=' + esc((pol.blockedPackages || []).join(',') || 'none') +
          ' | rate=' + esc(pol.maxActionsPerMinute) + '/min | hours=' + esc(pol.allowedHoursEnabled ? '08:00-20:00' : 'any') +
          ' | seed=' + esc(cell.seed) + '</div></div>' +
          '<div><div class="sub-title" style="margin-bottom:6px">' + t('checksTitle') + ' (' + (cell.checks || []).length + ')</div>' +
          '<div class="check-list">' + checksHtml + '</div></div>' +
          '<div><div class="sub-title" style="margin-bottom:4px">' + t('hashTitle') + '</div>' +
          '<div class="code-strip">' + esc(cell.trajectoryHash) + '</div></div>';
      }

      function renderLedger() {
        const tbody = document.getElementById('ledger-body');
        const filtered = cells.filter((c) => {
          if (filter === 'pass') return c.passed;
          if (filter === 'fail') return !c.passed;
          return true;
        });
        tbody.innerHTML = filtered.map((c) =>
          '<tr data-cell-id="' + esc(c.cellId) + '" class="' + (c.cellId === selectedId ? 'selected' : '') + '">' +
            '<td class="mono">' + esc(c.scenario) + '</td>' +
            '<td class="mono">' + esc(c.preset) + '</td>' +
            '<td class="mono">' + esc(c.seed) + '</td>' +
            '<td class="mono">' + esc(c.totalSteps) + '</td>' +
            '<td class="mono">' + esc(c.healedSteps) + '</td>' +
            '<td class="mono">' + esc(c.driftEvents) + '</td>' +
            '<td class="mono">' + esc(c.policyDenials) + '</td>' +
            '<td class="mono">' + (c.replayParity != null ? esc(c.replayParity) + '%' : '—') + '</td>' +
            '<td class="mono">' + esc(c.score) + '/100</td>' +
            '<td>' + badgeForCell(c) + '</td>' +
          '</tr>'
        ).join('');
        tbody.querySelectorAll('tr').forEach((tr) => {
          tr.addEventListener('click', () => {
            selectedId = tr.dataset.cellId;
            renderMatrixTable();
            renderInspector();
            renderLedger();
          });
        });
        document.querySelectorAll('.filter-btn').forEach((btn) => {
          if (btn.dataset.filter === 'all') btn.textContent = 'All (' + cells.length + ')';
          else if (btn.dataset.filter === 'pass') btn.textContent = 'PASS (' + cells.filter((c) => c.passed).length + ')';
          else btn.textContent = 'FAIL (' + cells.filter((c) => !c.passed).length + ')';
          btn.classList.toggle('active', btn.dataset.filter === filter);
        });
      }

      document.querySelectorAll('.filter-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          filter = btn.dataset.filter;
          renderLedger();
        });
      });

      document.getElementById('btn-lang').addEventListener('click', () => {
        lang = lang === 'en' ? 'zh' : 'en';
        renderHeaderAndKpis();
        renderInspector();
      });

      renderHeaderAndKpis();
      renderMatrixTable();
      renderChart();
      renderInspector();
      renderLedger();
    })();
  </script>
</body>
</html>
`;
}

/**
 * Atomically write a self-contained HTML matrix scorecard file.
 */
export function writeMatrixViewerHtml(outPath, matrix, options = {}) {
  const html = buildMatrixViewerHtml(matrix, options);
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
