/**
 * Matrix Regression Diff Engine for droid-body v3.2.0.
 *
 * Compares two `droid-body.matrix/v3.1` scorecard artifacts cell-by-cell,
 * classifying regressions, improvements, added/removed cells, and emitting
 * machine-readable JSON or GFM Markdown reports suitable for CI PR gates.
 */

export const MATRIX_DIFF_SCHEMA = 'droid-body.matrix-diff/v3.2';

function round1(n) {
  return Math.round(n * 10) / 10;
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function escapeMd(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

function cellKey(cell) {
  return cell?.cellId || `${cell?.scenario || 'unknown'}__${cell?.preset || 'unknown'}`;
}

function validateMatrixLike(matrix, label) {
  if (!matrix || typeof matrix !== 'object' || !Array.isArray(matrix.cells)) {
    throw new Error(`Invalid ${label} matrix: expected object with a "cells" array.`);
  }
}

/**
 * Diff a baseline matrix scorecard against a candidate matrix scorecard.
 * @param {object} baseline
 * @param {object} candidate
 * @param {{ maxScoreDrop?: number }} [options]
 */
export function diffMatrices(baseline, candidate, options = {}) {
  validateMatrixLike(baseline, 'baseline');
  validateMatrixLike(candidate, 'candidate');

  const maxScoreDrop = Number.isFinite(Number(options.maxScoreDrop))
    ? Math.max(0, Number(options.maxScoreDrop))
    : 0;

  const baseMap = new Map(baseline.cells.map((c) => [cellKey(c), c]));
  const candMap = new Map(candidate.cells.map((c) => [cellKey(c), c]));
  const allKeys = [...new Set([...baseMap.keys(), ...candMap.keys()])].sort();

  const regressions = [];
  const improvements = [];
  const unchanged = [];
  const added = [];
  const removed = [];
  const cells = [];

  for (const key of allKeys) {
    const b = baseMap.get(key) || null;
    const c = candMap.get(key) || null;

    if (!b && c) {
      const entry = {
        cellId: key,
        scenario: c.scenario,
        preset: c.preset,
        classification: c.passed ? 'added' : 'regression',
        reasons: c.passed ? ['new passing cell'] : ['new failing cell'],
        baseline: null,
        candidate: {
          passed: Boolean(c.passed),
          score: c.score ?? 0,
          grade: c.grade || '?',
          healedSteps: c.healedSteps ?? 0,
          policyDenials: c.policyDenials ?? 0,
          replayParity: c.replayParity ?? null,
        },
        scoreDelta: null,
        healedDelta: null,
        policyDenialsDelta: null,
        replayParityDelta: null,
      };
      added.push(entry);
      if (!c.passed) regressions.push(entry);
      cells.push(entry);
      continue;
    }

    if (b && !c) {
      const entry = {
        cellId: key,
        scenario: b.scenario,
        preset: b.preset,
        classification: 'removed',
        reasons: ['cell removed from candidate matrix'],
        baseline: {
          passed: Boolean(b.passed),
          score: b.score ?? 0,
          grade: b.grade || '?',
          healedSteps: b.healedSteps ?? 0,
          policyDenials: b.policyDenials ?? 0,
          replayParity: b.replayParity ?? null,
        },
        candidate: null,
        scoreDelta: null,
        healedDelta: null,
        policyDenialsDelta: null,
        replayParityDelta: null,
      };
      removed.push(entry);
      cells.push(entry);
      continue;
    }

    const scoreDelta = round1((c.score ?? 0) - (b.score ?? 0));
    const healedDelta = (c.healedSteps ?? 0) - (b.healedSteps ?? 0);
    const policyDenialsDelta = (c.policyDenials ?? 0) - (b.policyDenials ?? 0);
    const replayParityDelta =
      typeof b.replayParity === 'number' && typeof c.replayParity === 'number'
        ? round1(c.replayParity - b.replayParity)
        : null;
    const minHealConfidenceDelta =
      typeof b.minHealConfidence === 'number' && typeof c.minHealConfidence === 'number'
        ? round3(c.minHealConfidence - b.minHealConfidence)
        : null;

    const regReasons = [];
    const impReasons = [];

    if (b.passed && !c.passed) regReasons.push('flipped PASS -> FAIL');
    if (!b.passed && c.passed) impReasons.push('flipped FAIL -> PASS');

    if (scoreDelta < -maxScoreDrop) {
      regReasons.push(`score dropped ${b.score} -> ${c.score} (${scoreDelta})`);
    } else if (scoreDelta > 0) {
      impReasons.push(`score improved ${b.score} -> ${c.score} (+${scoreDelta})`);
    }

    if (b.integrityValid === true && c.integrityValid === false) {
      regReasons.push('trajectory SHA-256 integrity regressed');
    }
    if (b.auditValid === true && c.auditValid === false) {
      regReasons.push('runtime SHA-256 audit chain regressed');
    }
    if (b.deterministic === true && c.deterministic === false) {
      regReasons.push('replay lost determinism');
    } else if (b.deterministic === false && c.deterministic === true) {
      impReasons.push('replay regained 100% determinism');
    }
    if (replayParityDelta !== null && replayParityDelta < 0) {
      regReasons.push(`replay parity dropped ${b.replayParity}% -> ${c.replayParity}%`);
    } else if (replayParityDelta !== null && replayParityDelta > 0) {
      impReasons.push(`replay parity improved ${b.replayParity}% -> ${c.replayParity}%`);
    }
    if ((c.selectorFailures ?? 0) > (b.selectorFailures ?? 0)) {
      regReasons.push(`selector failures increased ${b.selectorFailures ?? 0} -> ${c.selectorFailures ?? 0}`);
    }

    const classification =
      regReasons.length > 0
        ? 'regression'
        : impReasons.length > 0
          ? 'improvement'
          : 'unchanged';

    const entry = {
      cellId: key,
      scenario: c.scenario || b.scenario,
      preset: c.preset || b.preset,
      classification,
      reasons: regReasons.length > 0 ? regReasons : impReasons,
      baseline: {
        passed: Boolean(b.passed),
        score: b.score ?? 0,
        grade: b.grade || '?',
        healedSteps: b.healedSteps ?? 0,
        policyDenials: b.policyDenials ?? 0,
        replayParity: b.replayParity ?? null,
        integrityValid: b.integrityValid ?? null,
        auditValid: b.auditValid ?? null,
        deterministic: b.deterministic ?? null,
      },
      candidate: {
        passed: Boolean(c.passed),
        score: c.score ?? 0,
        grade: c.grade || '?',
        healedSteps: c.healedSteps ?? 0,
        policyDenials: c.policyDenials ?? 0,
        replayParity: c.replayParity ?? null,
        integrityValid: c.integrityValid ?? null,
        auditValid: c.auditValid ?? null,
        deterministic: c.deterministic ?? null,
      },
      scoreDelta,
      healedDelta,
      policyDenialsDelta,
      replayParityDelta,
      minHealConfidenceDelta,
    };

    if (classification === 'regression') regressions.push(entry);
    else if (classification === 'improvement') improvements.push(entry);
    else unchanged.push(entry);
    cells.push(entry);
  }

  const bSum = baseline.summary || {};
  const cSum = candidate.summary || {};
  const summaryDeltas = {
    totalCellsDelta: (cSum.totalCells ?? candidate.cells.length) - (bSum.totalCells ?? baseline.cells.length),
    passedCellsDelta: (cSum.passedCells ?? 0) - (bSum.passedCells ?? 0),
    failedCellsDelta: (cSum.failedCells ?? 0) - (bSum.failedCells ?? 0),
    passRateDelta: round1((cSum.passRate ?? 0) - (bSum.passRate ?? 0)),
    avgScoreDelta: round1((cSum.avgScore ?? 0) - (bSum.avgScore ?? 0)),
    minScoreDelta: round1((cSum.minScore ?? 0) - (bSum.minScore ?? 0)),
    maxScoreDelta: round1((cSum.maxScore ?? 0) - (bSum.maxScore ?? 0)),
    healedStepsDelta: (cSum.totalHealedSteps ?? 0) - (bSum.totalHealedSteps ?? 0),
    policyDenialsDelta: (cSum.totalPolicyDenials ?? 0) - (bSum.totalPolicyDenials ?? 0),
    replayParityDelta:
      typeof bSum.avgReplayParity === 'number' && typeof cSum.avgReplayParity === 'number'
        ? round1(cSum.avgReplayParity - bSum.avgReplayParity)
        : null,
  };

  const hasRegressions = regressions.length > 0;

  return {
    schema: MATRIX_DIFF_SCHEMA,
    baselineHash: baseline.matrixHash || null,
    candidateHash: candidate.matrixHash || null,
    identicalHashes: Boolean(baseline.matrixHash && baseline.matrixHash === candidate.matrixHash),
    maxScoreDrop,
    hasRegressions,
    gatePassed: !hasRegressions,
    counts: {
      totalCells: cells.length,
      regressions: regressions.length,
      improvements: improvements.length,
      unchanged: unchanged.length,
      added: added.length,
      removed: removed.length,
    },
    baselineSummary: bSum,
    candidateSummary: cSum,
    summaryDeltas,
    regressions,
    improvements,
    added,
    removed,
    cells,
  };
}

function signed(val, suffix = '') {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'n/a';
  return `${val > 0 ? '+' : ''}${val}${suffix}`;
}

/**
 * Render a matrix regression diff as clean GFM Markdown.
 * @param {ReturnType<typeof diffMatrices>} diff
 */
export function formatMatrixDiffMarkdown(diff) {
  const verdict = diff.gatePassed ? 'PASS (no regressions)' : `FAIL (${diff.counts.regressions} regression(s))`;
  const lines = [
    `# droid-body Matrix Regression Diff`,
    '',
    `- **Verdict:** **${verdict}**`,
    `- **Baseline Hash:** \`${escapeMd(String(diff.baselineHash || 'n/a').slice(0, 16))}\``,
    `- **Candidate Hash:** \`${escapeMd(String(diff.candidateHash || 'n/a').slice(0, 16))}\``,
    `- **Identical Hashes:** \`${diff.identicalHashes}\``,
    '',
    '## Summary Deltas',
    '',
    '| Metric | Baseline | Candidate | Delta |',
    '| :--- | :---: | :---: | :---: |',
    `| Pass Rate | ${diff.baselineSummary.passRate ?? 'n/a'}% | ${diff.candidateSummary.passRate ?? 'n/a'}% | ${signed(diff.summaryDeltas.passRateDelta, '%')} |`,
    `| Avg Score | ${diff.baselineSummary.avgScore ?? 'n/a'} | ${diff.candidateSummary.avgScore ?? 'n/a'} | ${signed(diff.summaryDeltas.avgScoreDelta)} |`,
    `| Passed / Failed | ${diff.baselineSummary.passedCells ?? 0} / ${diff.baselineSummary.failedCells ?? 0} | ${diff.candidateSummary.passedCells ?? 0} / ${diff.candidateSummary.failedCells ?? 0} | ${signed(diff.summaryDeltas.passedCellsDelta)} pass |`,
    `| Healed Steps | ${diff.baselineSummary.totalHealedSteps ?? 0} | ${diff.candidateSummary.totalHealedSteps ?? 0} | ${signed(diff.summaryDeltas.healedStepsDelta)} |`,
    `| Policy Denials | ${diff.baselineSummary.totalPolicyDenials ?? 0} | ${diff.candidateSummary.totalPolicyDenials ?? 0} | ${signed(diff.summaryDeltas.policyDenialsDelta)} |`,
    `| Avg Replay Parity | ${diff.baselineSummary.avgReplayParity ?? 'n/a'}% | ${diff.candidateSummary.avgReplayParity ?? 'n/a'}% | ${signed(diff.summaryDeltas.replayParityDelta, '%')} |`,
    '',
  ];

  if (diff.regressions.length > 0) {
    lines.push('## Regressions', '');
    for (const r of diff.regressions) {
      lines.push(`- **\`${escapeMd(r.cellId)}\`**: ${escapeMd(r.reasons.join('; '))}`);
    }
    lines.push('');
  }

  if (diff.improvements.length > 0) {
    lines.push('## Improvements', '');
    for (const imp of diff.improvements) {
      lines.push(`- **\`${escapeMd(imp.cellId)}\`**: ${escapeMd(imp.reasons.join('; '))}`);
    }
    lines.push('');
  }

  lines.push('## Cell-by-Cell Comparison', '');
  lines.push('| Cell | Status | Base | Cand | Delta | Parity Delta |');
  lines.push('| :--- | :---: | :---: | :---: | :---: | :---: |');
  for (const c of diff.cells) {
    const bTxt = c.baseline ? `${c.baseline.passed ? 'PASS' : 'FAIL'} ${c.baseline.score}` : '—';
    const cTxt = c.candidate ? `${c.candidate.passed ? 'PASS' : 'FAIL'} ${c.candidate.score}` : '—';
    lines.push(
      `| \`${escapeMd(c.cellId)}\` | ${escapeMd(c.classification.toUpperCase())} | ${bTxt} | ${cTxt} | ${signed(c.scoreDelta)} | ${signed(c.replayParityDelta, '%')} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}
