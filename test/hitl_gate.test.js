import test from 'node:test';
import assert from 'node:assert/strict';
import { assessActionRisk, HitlGate } from '../src/core/hitl_gate.js';

test('assessActionRisk intercepts all five high-risk categories and permits benign actions', () => {
  const cases = [
    { label: 'Pay $19.00 Upgrade', cat: 'payment' },
    { label: 'Delete Note', cat: 'destructive' },
    { label: 'Send Message', cat: 'outbound' },
    { label: 'Grant Location Permission', cat: 'permission' },
    { label: 'Enter OTP Verification Code', cat: 'credential' },
  ];
  for (const c of cases) {
    const r = assessActionRisk({ action: 'tap', node: { text: c.label } });
    assert.equal(r.highRisk, true, `Expected "${c.label}" to be flagged`);
    assert.ok(r.categories.includes(c.cat), `Expected category "${c.cat}" for "${c.label}"`);
  }

  const pwdField = assessActionRisk({ action: 'input', node: { text: 'Pin', password: true } });
  assert.equal(pwdField.highRisk, true);
  assert.ok(pwdField.categories.includes('credential'));

  const benign = assessActionRisk({ action: 'tap', node: { text: 'Open Notes', resourceId: 'app_notes' } });
  assert.equal(benign.highRisk, false);
});

test('HitlGate approve/deny lifecycle and SHA-256 tamper detection', () => {
  let tick = 0;
  const gate = new HitlGate({ now: () => `2026-12-29T14:00:0${tick++}Z` });

  const payEval = gate.evaluate({
    action: 'tap',
    node: { id: 'n5', text: 'Checkout $19.00', resourceId: 'btn_checkout' },
    screen: 'settings',
  });
  assert.equal(payEval.allowed, false);
  assert.equal(payEval.approval.status, 'pending');

  const delEval = gate.evaluate({
    action: 'tap',
    node: { id: 'n6', text: 'Uninstall App', resourceId: 'btn_uninstall' },
    screen: 'settings',
  });
  assert.equal(delEval.allowed, false);

  const approved = gate.approve(payEval.approval.id, { reviewer: 'alice', note: 'OK to upgrade' });
  assert.equal(approved.status, 'approved');
  assert.throws(() => gate.deny(payEval.approval.id), /already approved/);

  const denied = gate.deny(delEval.approval.id, { reviewer: 'alice', note: 'No uninstall' });
  assert.equal(denied.status, 'denied');

  const checkOk = gate.verifyAuditChain();
  assert.equal(checkOk.valid, true);
  assert.equal(checkOk.totalEntries, 4);

  // Tamper with an entry payload and verify detection!
  gate.auditLog[1].payload.reviewer = 'mallory';
  const checkTampered = gate.verifyAuditChain();
  assert.equal(checkTampered.valid, false);
  assert.equal(checkTampered.brokenAtSeq, 2);
});
