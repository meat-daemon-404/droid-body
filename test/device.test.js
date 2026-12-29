import test from 'node:test';
import assert from 'node:assert/strict';
import { MockAndroidDevice, buildAdbCommand, SCREEN_LIST } from '../src/core/device.js';

test('MockAndroidDevice supports all 4 screens, interaction, and v1/v2 UI drift mutation', () => {
  const device = new MockAndroidDevice({ screen: 'launcher', uiVersion: 'v1' });
  assert.deepEqual(SCREEN_LIST, ['launcher', 'notes', 'messages', 'settings']);

  for (const screen of SCREEN_LIST) {
    const snap = device.navigate(screen);
    assert.equal(snap.currentScreen, screen);
    assert.ok(snap.xml.includes('<hierarchy'));
    assert.ok(snap.tree.nodeCount >= 6);
  }

  // Interactive navigation & note creation
  device.navigate('launcher');
  const openNotes = device.getUiTree().nodes.find((n) => n.resourceId.endsWith('app_notes'));
  device.tapNode(openNotes.id);
  assert.equal(device.currentScreen, 'notes');

  const beforeNotes = device.state.notes.length;
  const saveBtn = device.getUiTree().nodes.find((n) => n.resourceId.endsWith('btn_save_note'));
  device.tapNode(saveBtn.id);
  assert.equal(device.state.notes.length, beforeNotes + 1);

  // Mutation shifts resource-ids and copy
  device.navigate('messages');
  const v1Send = device.getUiTree().nodes.find((n) => n.resourceId.endsWith('btn_send'));
  assert.equal(v1Send.text, 'Send Message');

  device.mutateUiVersion('v2');
  const v2Send = device.getUiTree().nodes.find((n) => n.resourceId.endsWith('composer_send_primary'));
  assert.equal(v2Send.text, 'Dispatch Reply');
  assert.equal(device.getUiTree().nodes.find((n) => n.resourceId.endsWith('btn_send')), undefined);
});

test('buildAdbCommand enforces read-only safety default and blocks injection', () => {
  const dump = buildAdbCommand('dumpUiXml', { serial: 'emulator-5554' });
  assert.equal(dump.readOnly, true);
  assert.equal(dump.command, 'adb -s emulator-5554 exec-out uiautomator dump /dev/tty');

  // Mutating commands blocked without opt-in
  assert.throws(() => buildAdbCommand('tap', { x: 100, y: 200 }), /read-only/);
  assert.throws(() => buildAdbCommand('inputText', { text: 'hi' }), /read-only/);

  // Explicit opt-in escapes shell metacharacters
  const tap = buildAdbCommand('tap', { serial: 'emulator-5554', x: 540, y: 1200 }, { allowWrite: true });
  assert.equal(tap.readOnly, false);
  assert.equal(tap.command, 'adb -s emulator-5554 shell input tap 540 1200');

  const txt = buildAdbCommand('inputText', { text: 'hi; rm -rf /' }, { allowWrite: true });
  assert.ok(txt.command.includes('\\;'));

  assert.throws(() => buildAdbCommand('devices', { serial: 'bad;id' }), /Invalid adb serial/);
  assert.throws(() => buildAdbCommand('launch', { component: 'a;whoami' }, { allowWrite: true }), /Invalid Android component/);
});
