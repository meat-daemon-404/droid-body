// droid-body interactive control console (zero external dependencies)

const RISK_RE = /\b(payment|pay|checkout|transfer|delete|uninstall|reset|erase|wipe|send|post|publish|grant permission|allow location|password|otp|passcode|vault|clear chat|clear data|trash)\b/i;

const state = {
  data: null,
  manifest: null,
  selectedNodeId: null,
  filterText: '',
  activeTab: 'tree',
  showOverlay: true,
};

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function highlightXml(xml) {
  return esc(xml).replace(
    /(&lt;\/?[a-zA-Z0-9_:-]+)|(\s[a-zA-Z0-9_:-]+)(=)(&quot;[^&]*&quot;)/g,
    (match, tag, attr, eq, val) => {
      if (tag) return `<span class="xml-tag">${tag}</span>`;
      return `<span class="xml-attr">${attr}</span>${eq}<span class="xml-val">${val}</span>`;
    },
  );
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error || `HTTP ${res.status}`);
  }
  return json;
}

function pct(n, total) {
  return `${((n / total) * 100).toFixed(3)}%`;
}

function renderTopBar() {
  const d = state.data;
  const v2 = d.device.uiVersion === 'v2';
  const uiLabel = document.getElementById('ui-version-label');
  const uiDot = document.getElementById('ui-version-dot');
  const mutateBtn = document.getElementById('btn-mutate');
  const recBtn = document.getElementById('btn-record');
  const recLabel = document.getElementById('btn-record-label');
  const chainLabel = document.getElementById('header-chain-label');
  const chainDot = document.getElementById('chain-dot');

  uiLabel.textContent = v2 ? 'UI v2 (mutated drift)' : 'UI v1 (baseline)';
  uiDot.className = `dot ${v2 ? 'dot-amber' : 'dot-green'}`;
  mutateBtn.textContent = v2 ? 'Restore App UI v1' : 'Mutate App UI v2';
  mutateBtn.classList.toggle('btn-mutated', v2);

  recBtn.classList.toggle('btn-recording', d.recording);
  recLabel.textContent = d.recording ? `Recording (${d.recordedSteps})` : 'Record Trace';

  const valid = d.audit.verification.valid;
  chainLabel.textContent = valid
    ? `SHA-256 Verified (${d.audit.verification.totalEntries})`
    : `Chain Tampered @ #${d.audit.verification.brokenAtSeq}`;
  chainDot.className = `dot ${valid ? 'dot-green' : 'dot-red'}`;

  const healBadge = document.getElementById('heal-tab-badge');
  healBadge.classList.toggle('hidden', !d.lastHeal);
}

function renderPhone() {
  const snap = state.data.device;
  const nodes = snap.tree.nodes;
  const dom = document.getElementById('phone-dom');
  const overlay = document.getElementById('phone-overlay');
  const pkgEl = document.getElementById('phone-pkg');
  const toastEl = document.getElementById('phone-toast');

  pkgEl.textContent = snap.tree.packageName || 'com.droidbody.launcher';

  document.querySelectorAll('.screen-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.screen === snap.currentScreen);
  });

  // Render crisp visual mock Android elements inside phone screen
  dom.innerHTML = nodes
    .map((n) => {
      const b = n.bounds;
      const style = `left:${pct(b.left, 1080)};top:${pct(b.top, 2400)};width:${pct(b.width, 1080)};height:${pct(b.height, 2400)};`;
      const clsTail = n.className.split('.').pop();
      const label = n.text || '';
      let cls = 'mock-el ';
      if (n.depth === 0) cls += 'mock-root';
      else if (clsTail === 'ScrollView') cls += 'mock-scroll';
      else if (clsTail === 'EditText') cls += 'mock-input';
      else if (clsTail === 'Button') {
        const lower = label.toLowerCase();
        if (lower.includes('send') || lower.includes('dispatch') || lower.includes('save') || lower.includes('keep')) {
          cls += 'mock-btn mock-btn-primary';
        } else if (lower.includes('delete') || lower.includes('trash') || lower.includes('reset') || lower.includes('clear') || lower.includes('erase')) {
          cls += 'mock-btn mock-btn-danger';
        } else if (lower.includes('pay') || lower.includes('checkout') || lower.includes('grant') || lower.includes('allow') || lower.includes('password') || lower.includes('passcode')) {
          cls += 'mock-btn mock-btn-warn';
        } else {
          cls += 'mock-btn';
        }
      } else if (n.resourceId.includes('clock')) cls += 'mock-clock';
      else if (n.resourceId.includes('title') || n.resourceId.includes('heading') || n.resourceId.includes('header')) cls += 'mock-title';
      else if (n.resourceId.includes('msg_bubble_')) {
        cls += label.startsWith('You:') ? 'mock-bubble-me' : 'mock-bubble-other';
      } else cls += 'mock-text';

      return `<div class="${cls}" style="${style}">${n.depth > 0 && clsTail !== 'ScrollView' ? esc(label) : ''}</div>`;
    })
    .join('');

  // SVG node bounds overlay
  overlay.style.display = state.showOverlay ? 'block' : 'none';
  const healedNodeId = state.data.lastHeal?.proposal?.targetNode?.id || null;
  overlay.innerHTML = nodes
    .filter((n) => n.depth > 0 && n.bounds.width > 0 && n.bounds.height > 0)
    .map((n) => {
      const b = n.bounds;
      const isRisky = RISK_RE.test(`${n.text} ${n.contentDesc} ${n.resourceId}`) || n.password;
      let kind = 'passive';
      if (n.clickable) kind = isRisky ? 'risky' : 'clickable';
      else if (n.scrollable) kind = 'scrollable';
      const selectedCls = n.id === state.selectedNodeId ? 'selected' : '';
      const healedCls = n.id === healedNodeId ? 'healed-target' : '';
      return `<rect class="svg-node-box ${kind} ${selectedCls} ${healedCls}" data-node-id="${esc(n.id)}" x="${b.left}" y="${b.top}" width="${b.width}" height="${b.height}" rx="18" ry="18"><title>${esc(n.id)} · ${esc(n.resourceId)} · "${esc(n.text)}"</title></rect>`;
    })
    .join('');

  overlay.querySelectorAll('.svg-node-box').forEach((rect) => {
    rect.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = rect.dataset.nodeId;
      handleSelectAndTap(id);
    });
  });

  if (snap.state.toast) {
    toastEl.textContent = snap.state.toast;
    toastEl.classList.remove('hidden');
  } else {
    toastEl.classList.add('hidden');
  }

  const selNode = nodes.find((n) => n.id === state.selectedNodeId);
  const strip = document.getElementById('selected-node-info');
  strip.textContent = selNode
    ? `${selNode.id} · ${selNode.resourceId.split(':id/')[1] || selNode.resourceId} (${selNode.center.x},${selNode.center.y})`
    : 'Tap a bounds box to inspect or trigger HITL';
}

function renderTreeTab() {
  const snap = state.data.device;
  const nodes = snap.tree.nodes;
  const q = state.filterText.trim().toLowerCase();
  const filtered = nodes.filter((n) => {
    if (!q) return true;
    return `${n.id} ${n.resourceId} ${n.text} ${n.contentDesc} ${n.className}`.toLowerCase().includes(q);
  });

  document.getElementById('tree-stats').textContent = `${nodes.length} nodes · ${snap.tree.interactiveCount} interactive`;

  const tbody = document.getElementById('node-table-body');
  tbody.innerHTML = filtered
    .map((n) => {
      const clsShort = n.className.split('.').pop();
      const resShort = n.resourceId.split(':id/')[1] || n.resourceId || '(none)';
      const flags = [];
      if (n.clickable) flags.push('<span class="pill pill-emerald">tap</span>');
      if (n.scrollable) flags.push('<span class="pill pill-violet">scroll</span>');
      if (n.password) flags.push('<span class="pill pill-crimson">pwd</span>');
      if (!n.password && n.clickable && RISK_RE.test(`${n.text} ${n.contentDesc} ${n.resourceId}`)) {
        flags.push('<span class="pill pill-amber">hitl</span>');
      }
      return `<tr class="node-row ${n.id === state.selectedNodeId ? 'selected' : ''}" data-node-id="${esc(n.id)}">
        <td class="mono">${esc(n.id)}</td>
        <td>
          <div class="res-id-text">${esc(resShort)}</div>
          <div class="class-text">${esc(clsShort)}</div>
        </td>
        <td>${esc(n.text || n.contentDesc || '—')}</td>
        <td class="mono">${n.center.x},${n.center.y}</td>
        <td>${flags.join(' ') || '<span class="class-text">view</span>'}</td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('.node-row').forEach((tr) => {
    tr.addEventListener('click', () => {
      state.selectedNodeId = tr.dataset.nodeId;
      renderPhone();
      renderTreeTab();
    });
  });

  document.getElementById('xml-code').innerHTML = highlightXml(snap.xml);
}

function renderSkillTab() {
  const skill = state.data.activeSkill;
  const replay = state.data.lastReplay;
  document.getElementById('skill-filename').textContent = `${skill.name}.skill.json`;
  document.getElementById('skill-schema-pill').textContent = skill.schema;
  document.getElementById('skill-healed-pill').textContent = `${skill.healedCount || 0} healed`;
  document.getElementById('trace-count').textContent = String(state.data.recordedSteps || 0);

  const replayMap = new Map((replay?.steps || []).map((s) => [s.stepId, s]));
  const list = document.getElementById('skill-steps-list');
  list.innerHTML = skill.steps
    .map((step) => {
      const rep = replayMap.get(step.stepId);
      let statusBadge = `<span class="pill pill-soft">${esc(step.action)}</span>`;
      if (rep) {
        if (rep.status === 'executed') statusBadge = `<span class="pill pill-emerald">executed · ${esc(rep.strategy)}</span>`;
        else if (rep.status === 'healed_executed') statusBadge = `<span class="pill pill-violet">healed · ${esc(rep.strategy)}</span>`;
        else if (rep.status === 'paused_hitl') statusBadge = `<span class="pill pill-amber">paused · HITL</span>`;
        else statusBadge = `<span class="pill pill-crimson">${esc(rep.status)}</span>`;
      } else if (step.riskHint?.highRisk) {
        statusBadge = `<span class="pill pill-amber">HITL · ${esc(step.riskHint.categories.join(','))}</span>`;
      }

      const selectorsHtml = (step.selectors || [])
        .map((sel) => {
          const val = sel.value || sel.anchorText || (sel.neighborTexts || []).join(', ') || sel.role;
          return `<div class="selector-row"><span class="selector-strat">${esc(sel.strategy)}</span><span>${esc(val)}</span></div>`;
        })
        .join('');

      return `<div class="step-card">
        <div class="step-card-head">
          <div class="step-title">
            <span class="step-id">${esc(step.stepId)}</span>
            <span>${esc(step.description)}</span>
          </div>
          ${statusBadge}
        </div>
        ${step.input ? `<div class="class-text">input: "${esc(step.input)}"</div>` : ''}
        ${selectorsHtml ? `<div class="selector-rows">${selectorsHtml}</div>` : ''}
      </div>`;
    })
    .join('');
}

function renderHealTab() {
  const heal = state.data.lastHeal;
  const applyBtn = document.getElementById('btn-apply-heal');
  const providerPill = document.getElementById('heal-provider-pill');
  const container = document.getElementById('heal-content');

  if (!heal || !heal.proposal) {
    applyBtn.disabled = true;
    providerPill.textContent = 'idle';
    container.innerHTML = `<div class="empty-state">
      <div>No active selector drift detected on <strong>UI ${esc(state.data.device.uiVersion)}</strong>.</div>
      <div class="class-text">Click <strong>Mutate App UI v2</strong> in the header to break resource-ids and labels, then watch the Self-Healer score candidates with diff proof.</div>
      <button class="btn btn-outline btn-sm" id="inline-mutate-btn">Simulate UI v2 Drift Now</button>
    </div>`;
    document.getElementById('inline-mutate-btn')?.addEventListener('click', () => triggerMutate('v2'));
    return;
  }

  applyBtn.disabled = !heal.healed;
  providerPill.textContent = heal.provider;

  const p = heal.proposal;
  const confPct = Math.round(p.confidence * 100);
  const confColor = p.tier === 'high' ? '#3ecf8e' : p.tier === 'medium' ? '#ffdb13' : '#e2005a';
  const bd = p.scoreBreakdown;

  const rows = p.diffProof
    .map((d) => {
      const badgeCls =
        d.status === 'unchanged' || d.status === 'compatible' || d.status === 'nearby'
          ? 'pill-emerald'
          : d.status === 'synonym-shift' || d.status === 'renamed-similar'
            ? 'pill-violet'
            : 'pill-amber';
      return `<tr>
        <td class="mono">${esc(d.field)}</td>
        <td class="mono" style="color:#9a9a9a">${esc(d.before)}</td>
        <td class="mono" style="color:#3ecf8e">${esc(d.after)}</td>
        <td><span class="pill ${badgeCls}">${esc(d.status)}</span></td>
      </tr>`;
    })
    .join('');

  container.innerHTML = `
    <div class="heal-summary-card">
      <div class="heal-top-row">
        <div>
          <strong style="color:#fff">Proposed Target for <span class="mono">${esc(heal.stepId)}</span></strong>
          <div class="class-text">${esc(p.rationale)}</div>
        </div>
        <span class="pill ${p.tier === 'high' ? 'pill-emerald' : p.tier === 'medium' ? 'pill-amber' : 'pill-crimson'}">${confPct}% confidence (${esc(p.tier)})</span>
      </div>
      <div class="conf-bar"><div class="conf-fill" style="width:${confPct}%;background:${confColor}"></div></div>
      <div class="breakdown-grid">
        ${[
          ['Semantic (36%)', bd.semantic],
          ['Resource ID (22%)', bd.resourceId],
          ['Class Role (14%)', bd.classRole],
          ['Interaction (10%)', bd.interaction],
          ['Spatial (10%)', bd.spatial],
          ['Neighbors (8%)', bd.neighbors],
        ]
          .map(
            ([label, score]) => `<div class="breakdown-item">
              <div class="breakdown-label"><span>${label}</span><span class="mono">${Math.round(score * 100)}%</span></div>
              <div class="mini-bar"><span style="width:${Math.round(score * 100)}%"></span></div>
            </div>`,
          )
          .join('')}
      </div>
    </div>

    <div class="subcard">
      <div class="subcard-head">
        <span>Before (v1) → After (v2) Diff Proof</span>
        <span class="mono class-text">node ${esc(p.nodeId)}</span>
      </div>
      <table class="data-table diff-table">
        <thead><tr><th>Attribute</th><th>Original (v1)</th><th>Healed (v2)</th><th>Match</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderHitlPane() {
  const approvals = state.data.approvals || [];
  const pending = approvals.filter((a) => a.status === 'pending');
  const resolved = approvals.filter((a) => a.status !== 'pending').slice(0, 4);

  const badge = document.getElementById('hitl-pending-badge');
  badge.textContent = `${pending.length} pending`;
  badge.className = `pill ${pending.length > 0 ? 'pill-amber' : 'pill-emerald'}`;

  const body = document.getElementById('hitl-body');
  if (pending.length === 0) {
    body.innerHTML = `<div class="empty-state" style="padding:14px">
      <div style="color:#3ecf8e;font-weight:500">All clear — no pending high-risk actions.</div>
      <div class="class-text">Tap a guarded button on the phone or trigger a scenario:</div>
      <div class="quick-triggers">
        <button class="btn-ghost-xs" data-trigger="messages:send_message">Send Msg</button>
        <button class="btn-ghost-xs" data-trigger="notes:delete_note">Delete Note</button>
        <button class="btn-ghost-xs" data-trigger="settings:pay_upgrade">Pay $19</button>
        <button class="btn-ghost-xs" data-trigger="settings:grant_location">Grant Loc</button>
      </div>
    </div>` +
      resolved
        .map(
          (r) => `<div class="hitl-history-item">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.actionSummary)}</span>
            <span class="pill ${r.status === 'approved' ? 'pill-emerald' : 'pill-crimson'}">${esc(r.status)}</span>
          </div>`,
        )
        .join('');

    body.querySelectorAll('[data-trigger]').forEach((btn) => {
      btn.addEventListener('click', () => triggerRiskDemo(btn.dataset.trigger));
    });
    return;
  }

  body.innerHTML =
    pending
      .map((req) => {
        const cats = (req.risk?.categories || [])
          .map((c) => `<span class="pill pill-crimson">${esc(c)}</span>`)
          .join('');
        const terms = (req.risk?.matchedTerms || [])
          .map((t) => `<span class="pill pill-amber">"${esc(t)}"</span>`)
          .join('');
        return `<div class="hitl-card" data-approval-id="${esc(req.id)}">
          <div class="hitl-card-head">
            <span class="mono" style="font-size:10.5px;color:#ffdb13">${esc(req.id)} · ${esc(req.risk.severity.toUpperCase())}</span>
            <span class="pill pill-soft">${esc(req.actor)}</span>
          </div>
          <div class="hitl-summary">${esc(req.actionSummary)}</div>
          <div class="hitl-meta">${cats}${terms}</div>
          <div class="hitl-detail">${esc(req.targetNode?.resourceId || req.targetNode?.text)} @ (${req.targetNode?.center?.x ?? 0}, ${req.targetNode?.center?.y ?? 0})</div>
          <div class="hitl-actions">
            <button class="btn btn-primary btn-sm" data-decide="approve" data-id="${esc(req.id)}">Approve</button>
            <button class="btn btn-danger btn-sm" data-decide="deny" data-id="${esc(req.id)}">Deny</button>
          </div>
        </div>`;
      })
      .join('') +
    resolved
      .map(
        (r) => `<div class="hitl-history-item">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.actionSummary)}</span>
          <span class="pill ${r.status === 'approved' ? 'pill-emerald' : 'pill-crimson'}">${esc(r.status)}</span>
        </div>`,
      )
      .join('');

  body.querySelectorAll('[data-decide]').forEach((btn) => {
    btn.addEventListener('click', () => decideApproval(btn.dataset.id, btn.dataset.decide));
  });
}

function renderAuditPane() {
  const audit = state.data.audit;
  const banner = document.getElementById('audit-banner');
  const bannerText = document.getElementById('audit-banner-text');
  banner.classList.toggle('invalid', !audit.verification.valid);
  bannerText.textContent = audit.verification.valid
    ? `VALID · ${audit.verification.totalEntries} entries · head ${audit.verification.headHash.slice(0, 12)}`
    : `INVALID @ #${audit.verification.brokenAtSeq}: ${audit.verification.reason}`;

  const list = document.getElementById('audit-list');
  const entries = [...audit.entries].reverse();
  list.innerHTML = entries
    .map((e) => {
      const time = e.timestamp ? e.timestamp.slice(11, 19) : '';
      return `<div class="audit-row">
        <div class="audit-row-top">
          <span class="audit-event">${esc(e.eventType)}</span>
          <span class="audit-seq">#${e.seq} · ${esc(time)}</span>
        </div>
        <div class="audit-hash">${esc(e.entryHash.slice(0, 14))} ← ${esc(e.prevHash.slice(0, 10))}</div>
        <div class="audit-payload">${esc(JSON.stringify(e.payload))}</div>
      </div>`;
    })
    .join('');
}

function renderMcpTools() {
  if (!state.manifest) return;
  const list = document.getElementById('mcp-tools-list');
  list.innerHTML = state.manifest.tools
    .map(
      (t) => `<div class="mcp-tool-item">
        <div class="mcp-tool-name">${esc(t.name)}</div>
        <div class="mcp-tool-desc">${esc(t.description)}</div>
      </div>`,
    )
    .join('');
}

function renderAll() {
  if (!state.data) return;
  renderTopBar();
  renderPhone();
  renderTreeTab();
  renderSkillTab();
  renderHealTab();
  renderHitlPane();
  renderAuditPane();
  renderMcpTools();
}

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.center-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tab}`);
  });
}

async function handleSelectAndTap(nodeId) {
  state.selectedNodeId = nodeId;
  const res = await api('/api/device/tap', {
    method: 'POST',
    body: JSON.stringify({ nodeId }),
  });
  state.data = res.state;
  renderAll();
}

async function triggerMutate(version) {
  state.data = await api('/api/device/mutate', {
    method: 'POST',
    body: JSON.stringify({ version }),
  });
  if (state.data.device.uiVersion === 'v2' && state.data.lastHeal) {
    switchTab('heal');
  }
  renderAll();
}

async function triggerRiskDemo(spec) {
  const [screen, actionKey] = spec.split(':');
  state.data = await api('/api/device/navigate', {
    method: 'POST',
    body: JSON.stringify({ screen }),
  });
  const nodes = state.data.device.tree.nodes;
  const target = nodes.find((n) => n.resourceId.includes(actionKey.replace('_', '')) || n.actionId === actionKey)
    || nodes.find((n) => n.clickable && RISK_RE.test(`${n.text} ${n.resourceId}`));
  if (target) {
    const res = await api('/api/device/tap', {
      method: 'POST',
      body: JSON.stringify({ nodeId: target.id }),
    });
    state.data = res.state;
  }
  renderAll();
}

async function decideApproval(approvalId, decision) {
  const res = await api('/api/hitl/decide', {
    method: 'POST',
    body: JSON.stringify({ approvalId, decision }),
  });
  state.data = res.state;
  renderAll();
}

function wireEvents() {
  document.querySelectorAll('.screen-tab').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.selectedNodeId = null;
      state.data = await api('/api/device/navigate', {
        method: 'POST',
        body: JSON.stringify({ screen: btn.dataset.screen }),
      });
      renderAll();
    });
  });

  document.querySelectorAll('.center-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('toggle-overlay').addEventListener('change', (e) => {
    state.showOverlay = e.target.checked;
    renderPhone();
  });

  document.getElementById('tree-filter').addEventListener('input', (e) => {
    state.filterText = e.target.value;
    renderTreeTab();
  });

  document.getElementById('btn-record').addEventListener('click', async () => {
    state.data = await api('/api/record/toggle', { method: 'POST', body: '{}' });
    renderAll();
  });

  document.getElementById('btn-mutate').addEventListener('click', () => {
    const next = state.data.device.uiVersion === 'v1' ? 'v2' : 'v1';
    triggerMutate(next);
  });

  document.getElementById('btn-replay').addEventListener('click', async () => {
    const res = await api('/api/skill/replay', {
      method: 'POST',
      body: JSON.stringify({ autoHeal: true, stopOnHitl: true }),
    });
    state.data = res.state;
    switchTab('skill');
    renderAll();
  });

  document.getElementById('btn-compile-trace').addEventListener('click', async () => {
    try {
      const name = document.getElementById('compile-name').value.trim() || undefined;
      const res = await api('/api/skill/compile', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      state.data = res.state;
      renderAll();
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('btn-run-heal').addEventListener('click', async () => {
    const res = await api('/api/heal/propose', { method: 'POST', body: '{}' });
    state.data = res.state;
    renderAll();
  });

  document.getElementById('btn-apply-heal').addEventListener('click', async () => {
    const res = await api('/api/heal/apply', { method: 'POST', body: '{}' });
    state.data = res.state;
    switchTab('skill');
    renderAll();
  });

  document.getElementById('btn-verify-audit').addEventListener('click', async () => {
    const res = await api('/api/audit/verify');
    state.data.audit = res;
    renderTopBar();
    renderAuditPane();
  });

  document.getElementById('header-chain-btn').addEventListener('click', async () => {
    const res = await api('/api/audit/verify');
    state.data.audit = res;
    renderTopBar();
    renderAuditPane();
  });

  document.getElementById('btn-copy-xml').addEventListener('click', () => {
    navigator.clipboard?.writeText(state.data.device.xml || '').catch(() => {});
  });

  document.getElementById('btn-adb-preview').addEventListener('click', async () => {
    const action = document.getElementById('adb-action-select').value;
    const allowWrite = document.getElementById('adb-allow-write').checked;
    const out = document.getElementById('adb-output');
    try {
      const params =
        action === 'tap'
          ? { x: 876, y: 1810 }
          : action === 'inputText'
            ? { text: 'Hello from droid-body' }
            : action === 'launch'
              ? { component: 'com.droidbody.messages/.MainActivity' }
              : {};
      const res = await api('/api/adb/preview', {
        method: 'POST',
        body: JSON.stringify({ action, params, allowWrite }),
      });
      out.textContent = `${res.command}\n# readOnly=${res.readOnly}`;
    } catch (err) {
      out.textContent = `BLOCKED: ${err.message}`;
    }
  });

  document.getElementById('btn-mcp-test').addEventListener('click', async () => {
    const out = document.getElementById('mcp-rpc-out');
    const res = await api('/api/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    out.textContent = JSON.stringify(res, null, 2);
    out.classList.remove('hidden');
  });
}

async function init() {
  wireEvents();
  const [data, manifest] = await Promise.all([api('/api/state'), api('/api/mcp/manifest')]);
  state.data = data;
  state.manifest = manifest;
  renderAll();
}

init().catch((err) => {
  document.body.innerHTML = `<pre style="color:#ff6ba1;padding:24px">droid-body failed to load: ${esc(err.message)}</pre>`;
});
