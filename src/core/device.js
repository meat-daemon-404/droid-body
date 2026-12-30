/**
 * Interactive Mock Android Device Runtime (4 realistic screens + UI v1/v2 drift mutation)
 * and clean read-only / opt-in `adb` shell command builder.
 */

import { parseUiTreeXml, serializeUiTreeXml, hitTest } from './ui_tree.js';

export const SCREEN_LIST = ['launcher', 'notes', 'messages', 'settings'];
export const SCREEN_WIDTH = 1080;
export const SCREEN_HEIGHT = 2400;

function makeNode(partial, counter, parentId, depth, pkg) {
  const [left, top, right, bottom] = partial.bounds;
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  const id = `n${++counter.value}`;
  return {
    id,
    index: partial.index ?? 0,
    text: partial.text ?? '',
    resourceId: partial.resourceId ?? '',
    className: partial.className ?? 'android.view.View',
    packageName: partial.packageName ?? pkg,
    contentDesc: partial.contentDesc ?? '',
    checkable: Boolean(partial.checkable),
    checked: Boolean(partial.checked),
    clickable: Boolean(partial.clickable),
    enabled: partial.enabled !== false,
    focusable: Boolean(partial.focusable || partial.clickable || partial.className === 'android.widget.EditText'),
    focused: Boolean(partial.focused),
    scrollable: Boolean(partial.scrollable),
    longClickable: Boolean(partial.longClickable),
    password: Boolean(partial.password),
    selected: Boolean(partial.selected),
    bounds: { left, top, right, bottom, width, height },
    center: { x: Math.round(left + width / 2), y: Math.round(top + height / 2) },
    depth,
    parentId,
    siblingIndex: partial.index ?? 0,
    path: '',
    childrenIds: [],
    actionId: partial.actionId || null,
  };
}

function buildTreeFromSpec(spec, pkg) {
  const counter = { value: 0 };
  const nodes = [];
  const byId = new Map();

  function visit(item, parentId, depth, sibIdx) {
    const node = makeNode({ ...item, index: sibIdx }, counter, parentId, depth, pkg);
    const parent = parentId ? byId.get(parentId) : null;
    const short = node.className.split('.').pop();
    node.path = parent ? `${parent.path}/${short}[${sibIdx}]` : `/${short}[${sibIdx}]`;
    nodes.push(node);
    byId.set(node.id, node);
    if (parent) parent.childrenIds.push(node.id);
    if (Array.isArray(item.children)) {
      item.children.forEach((child, idx) => visit(child, node.id, depth + 1, idx));
    }
    return node.id;
  }

  const rootId = visit(spec, null, 0, 0);
  return {
    rotation: 0,
    screenSize: { width: SCREEN_WIDTH, height: SCREEN_HEIGHT },
    packageName: pkg,
    rootId,
    nodes,
    byId,
  };
}

/**
 * Interactive Mock Android Emulator with deterministic UI trees across 4 screens
 * and realistic `v1` -> `v2` layout/selector drift simulation.
 */
export class MockAndroidDevice {
  /**
   * @param {{ screen?: string, uiVersion?: 'v1' | 'v2' }} [options]
   */
  constructor(options = {}) {
    this.serial = 'emulator-5554';
    this.model = 'Pixel 8 Pro (Mock)';
    this.androidVersion = '15 (API 35)';
    this.screenSize = { width: SCREEN_WIDTH, height: SCREEN_HEIGHT };
    this.currentScreen = SCREEN_LIST.includes(options.screen) ? options.screen : 'messages';
    this.uiVersion = options.uiVersion === 'v2' ? 'v2' : 'v1';

    this.state = {
      searchQuery: '',
      notes: [
        { id: 'note-1', title: 'Sprint Retro', body: 'Self-healing selector demo passed on UI v2.' },
        { id: 'note-2', title: 'Release Checklist', body: 'Run node --test before pushing main.' },
      ],
      activeNoteDraft: 'CI green on Node 20 and Node 24. Ready to ship.',
      messages: [
        { id: 'm1', sender: 'Maya', text: 'Did the Android selector compiler survive the redesign?', time: '14:02' },
        { id: 'm2', sender: 'You', text: 'Running deterministic replay + HITL gate right now.', time: '14:04' },
      ],
      composerText: 'Release v1.0 verified — all 6 suites green.',
      locationGranted: false,
      vaultUnlocked: false,
      planTier: 'Free',
      toast: null,
      lastAction: null,
    };
  }

  navigate(screen) {
    if (!SCREEN_LIST.includes(screen)) {
      throw new Error(`Unknown screen "${screen}". Expected one of: ${SCREEN_LIST.join(', ')}.`);
    }
    this.currentScreen = screen;
    this.state.lastAction = `navigate:${screen}`;
    this.state.toast = null;
    return this.getSnapshot();
  }

  /**
   * Toggle or set app UI version (`v1` original vs `v2` mutated layout/selectors).
   * @param {'v1' | 'v2'} version
   */
  mutateUiVersion(version) {
    const next = version === 'v2' ? 'v2' : 'v1';
    this.uiVersion = next;
    this.state.toast = next === 'v2' ? 'App UI updated to v2 (resource-ids & labels mutated).' : 'Restored baseline App UI v1.';
    this.state.lastAction = `ui_version:${next}`;
    return this.getSnapshot();
  }

  #buildScreenTree() {
    const v2 = this.uiVersion === 'v2';
    if (this.currentScreen === 'launcher') {
      const pkg = 'com.droidbody.launcher';
      return buildTreeFromSpec(
        {
          className: 'android.widget.FrameLayout',
          resourceId: `${pkg}:id/${v2 ? 'home_shell_v2' : 'launcher_root'}`,
          bounds: [0, 0, 1080, 2400],
          children: [
            {
              className: 'android.widget.TextView',
              resourceId: `${pkg}:id/${v2 ? 'clock_display' : 'status_clock'}`,
              text: '14:08',
              bounds: [72, 160, 440, 320],
            },
            {
              className: 'android.widget.TextView',
              resourceId: `${pkg}:id/${v2 ? 'date_label' : 'status_date'}`,
              text: 'Tue, Dec 29 · API 35',
              bounds: [72, 320, 620, 390],
            },
            {
              className: 'android.widget.EditText',
              resourceId: `${pkg}:id/${v2 ? 'omni_search_bar' : 'launcher_search'}`,
              text: this.state.searchQuery || (v2 ? 'Find apps or actions' : 'Search apps'),
              contentDesc: v2 ? 'Find apps' : 'Search apps',
              clickable: true,
              bounds: [72, 460, 1008, 600],
              actionId: 'search_input',
            },
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'tile_memo_pad' : 'app_notes'}`,
              text: v2 ? 'Memos' : 'Notes',
              contentDesc: v2 ? 'Open Memos' : 'Open Notes',
              clickable: true,
              bounds: [v2 ? 88 : 72, v2 ? 730 : 710, v2 ? 360 : 352, v2 ? 990 : 970],
              actionId: 'open_notes',
            },
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'tile_inbox_chat' : 'app_messages'}`,
              text: v2 ? 'Inbox Chat' : 'Messages',
              contentDesc: v2 ? 'Open Inbox Chat' : 'Open Messages',
              clickable: true,
              bounds: [v2 ? 412 : 396, v2 ? 730 : 710, v2 ? 684 : 676, v2 ? 990 : 970],
              actionId: 'open_messages',
            },
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'tile_preferences' : 'app_settings'}`,
              text: v2 ? 'Preferences' : 'AppSettings',
              contentDesc: v2 ? 'Open Preferences' : 'Open AppSettings',
              clickable: true,
              bounds: [v2 ? 736 : 720, v2 ? 730 : 710, v2 ? 1008 : 1000, v2 ? 990 : 970],
              actionId: 'open_settings',
            },
            {
              className: 'android.widget.TextView',
              resourceId: `${pkg}:id/${v2 ? 'runtime_banner_v2' : 'agent_status_card'}`,
              text: `droid-body · ${this.uiVersion.toUpperCase()} · ${this.state.planTier} Tier`,
              bounds: [72, 1120, 1008, 1290],
            },
          ],
        },
        pkg,
      );
    }

    if (this.currentScreen === 'notes') {
      const pkg = 'com.droidbody.notes';
      return buildTreeFromSpec(
        {
          className: 'android.widget.FrameLayout',
          resourceId: `${pkg}:id/${v2 ? 'memo_canvas_v2' : 'notes_root'}`,
          bounds: [0, 0, 1080, 2400],
          children: [
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'nav_home_btn' : 'btn_back_home'}`,
              text: 'Home',
              contentDesc: 'Return Home',
              clickable: true,
              bounds: [56, 130, 220, 240],
              actionId: 'open_launcher',
            },
            {
              className: 'android.widget.TextView',
              resourceId: `${pkg}:id/${v2 ? 'memo_header' : 'notes_title'}`,
              text: v2 ? 'Memos' : 'Notes',
              bounds: [250, 140, 760, 232],
            },
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'action_new_memo' : 'btn_new_note'}`,
              text: v2 ? 'Create Memo' : 'New Note',
              contentDesc: v2 ? 'Create Memo' : 'New Note',
              clickable: true,
              bounds: [760, 130, 1024, 240],
              actionId: 'new_note',
            },
            {
              className: 'android.widget.ScrollView',
              resourceId: `${pkg}:id/${v2 ? 'memo_feed' : 'notes_list'}`,
              scrollable: true,
              bounds: [56, 290, 1024, 930],
              children: this.state.notes.map((n, idx) => ({
                className: 'android.widget.TextView',
                resourceId: `${pkg}:id/note_item_${idx}`,
                text: `${n.title}: ${n.body}`,
                clickable: true,
                bounds: [80, 320 + idx * 210, 1000, 500 + idx * 210],
                actionId: `select_note_${idx}`,
              })),
            },
            {
              className: 'android.widget.EditText',
              resourceId: `${pkg}:id/${v2 ? 'memo_body_editor' : 'note_editor_input'}`,
              text: this.state.activeNoteDraft,
              contentDesc: v2 ? 'Memo text field' : 'Note text field',
              clickable: true,
              bounds: [56, 980, 1024, 1540],
              actionId: 'note_input',
            },
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'action_keep_memo' : 'btn_save_note'}`,
              text: v2 ? 'Keep Memo' : 'Save Note',
              contentDesc: v2 ? 'Keep current memo' : 'Save current note',
              clickable: true,
              bounds: [v2 ? 72 : 56, v2 ? 1640 : 1610, v2 ? 520 : 510, v2 ? 1780 : 1750],
              actionId: 'save_note',
            },
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'action_trash_memo' : 'btn_delete_note'}`,
              text: v2 ? 'Trash Entry' : 'Delete Note',
              contentDesc: v2 ? 'Trash selected entry' : 'Delete selected note',
              clickable: true,
              bounds: [v2 ? 560 : 556, v2 ? 1640 : 1610, v2 ? 1008 : 1024, v2 ? 1780 : 1750],
              actionId: 'delete_note',
            },
          ],
        },
        pkg,
      );
    }

    if (this.currentScreen === 'settings') {
      const pkg = 'com.droidbody.settings';
      return buildTreeFromSpec(
        {
          className: 'android.widget.FrameLayout',
          resourceId: `${pkg}:id/${v2 ? 'prefs_root_v2' : 'settings_root'}`,
          bounds: [0, 0, 1080, 2400],
          children: [
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'nav_home_btn' : 'btn_back_home'}`,
              text: 'Home',
              contentDesc: 'Return Home',
              clickable: true,
              bounds: [56, 130, 220, 240],
              actionId: 'open_launcher',
            },
            {
              className: 'android.widget.TextView',
              resourceId: `${pkg}:id/${v2 ? 'prefs_header' : 'settings_title'}`,
              text: v2 ? 'Preferences' : 'AppSettings',
              bounds: [250, 140, 960, 232],
            },
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'action_allow_location' : 'btn_grant_location'}`,
              text: this.state.locationGranted
                ? 'Location Access Enabled'
                : v2
                  ? 'Allow Location Access'
                  : 'Grant Location Permission',
              contentDesc: 'Grant runtime location permission',
              clickable: true,
              bounds: [56, 360, 1024, 560],
              actionId: 'grant_location',
            },
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'action_security_vault' : 'btn_password_vault'}`,
              text: v2 ? 'Passcode & OTP Vault' : 'Password / OTP Vault',
              contentDesc: 'Open credential vault',
              clickable: true,
              password: true,
              bounds: [56, 620, 1024, 820],
              actionId: 'open_vault',
            },
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'action_checkout_pro' : 'btn_pay_upgrade'}`,
              text: this.state.planTier === 'Pro'
                ? 'Pro Plan Active'
                : v2
                  ? 'Checkout $19.00'
                  : 'Pay $19.00 Upgrade',
              contentDesc: 'Checkout Pro subscription payment',
              clickable: true,
              bounds: [56, 880, 1024, 1080],
              actionId: 'pay_upgrade',
            },
            {
              className: 'android.widget.Button',
              resourceId: `${pkg}:id/${v2 ? 'action_wipe_data' : 'btn_reset_app'}`,
              text: v2 ? 'Erase & Factory Reset' : 'Reset App Data',
              contentDesc: 'Reset all local app data',
              clickable: true,
              bounds: [56, 1140, 1024, 1340],
              actionId: 'reset_app',
            },
          ],
        },
        pkg,
      );
    }

    // Default: messages
    const pkg = 'com.droidbody.messages';
    return buildTreeFromSpec(
      {
        className: 'android.widget.FrameLayout',
        resourceId: `${pkg}:id/${v2 ? 'inbox_container_v2' : 'messages_root'}`,
        bounds: [0, 0, 1080, 2400],
        children: [
          {
            className: 'android.widget.Button',
            resourceId: `${pkg}:id/${v2 ? 'nav_home_btn' : 'btn_back_home'}`,
            text: 'Home',
            contentDesc: 'Return Home',
            clickable: true,
            bounds: [56, 130, 220, 240],
            actionId: 'open_launcher',
          },
          {
            className: 'android.widget.TextView',
            resourceId: `${pkg}:id/${v2 ? 'thread_heading' : 'messages_title'}`,
            text: v2 ? 'Inbox Chat · Maya' : 'Messages · Maya',
            bounds: [250, 140, 770, 232],
          },
          {
            className: 'android.widget.Button',
            resourceId: `${pkg}:id/${v2 ? 'action_wipe_thread' : 'btn_clear_chat'}`,
            text: v2 ? 'Clear Data' : 'Clear Chat',
            contentDesc: 'Delete conversation history',
            clickable: true,
            bounds: [770, 130, 1024, 240],
            actionId: 'clear_chat',
          },
          {
            className: 'android.widget.ScrollView',
            resourceId: `${pkg}:id/${v2 ? 'chat_timeline_v2' : 'message_list'}`,
            scrollable: true,
            bounds: [56, 290, 1024, 1600],
            children: this.state.messages.slice(-4).map((msg, idx) => ({
              className: 'android.widget.TextView',
              resourceId: `${pkg}:id/msg_bubble_${idx}`,
              text: `${msg.sender}: ${msg.text}`,
              bounds: [msg.sender === 'You' ? 210 : 72, 340 + idx * 240, msg.sender === 'You' ? 1000 : 870, 520 + idx * 240],
            })),
          },
          {
            className: 'android.widget.EditText',
            resourceId: `${pkg}:id/${v2 ? 'composer_field_v2' : 'input_message'}`,
            text: this.state.composerText,
            contentDesc: v2 ? 'Reply box' : 'Message input',
            clickable: true,
            bounds: [v2 ? 72 : 56, v2 ? 1765 : 1740, v2 ? 718 : 700, v2 ? 1905 : 1880],
            actionId: 'message_input',
          },
          {
            className: 'android.widget.Button',
            resourceId: `${pkg}:id/${v2 ? 'composer_send_primary' : 'btn_send'}`,
            text: v2 ? 'Dispatch Reply' : 'Send Message',
            contentDesc: v2 ? 'Dispatch outgoing reply' : 'Send outgoing message',
            clickable: true,
            bounds: [v2 ? 744 : 728, v2 ? 1765 : 1740, v2 ? 1012 : 1024, v2 ? 1905 : 1880],
            actionId: 'send_message',
          },
        ],
      },
      pkg,
    );
  }

  /**
   * Dump live accessibility UI tree as real Android `uiautomator dump` XML.
   */
  dumpUiXml() {
    return serializeUiTreeXml(this.#buildScreenTree());
  }

  /**
   * Return normalized parsed UI tree object for the current screen.
   */
  getUiTree() {
    return parseUiTreeXml(this.dumpUiXml());
  }

  /**
   * Return the full runtime device snapshot for the UI & API.
   */
  getSnapshot() {
    const rawTree = this.#buildScreenTree();
    const xml = serializeUiTreeXml(rawTree);
    const tree = parseUiTreeXml(xml);
    return {
      serial: this.serial,
      model: this.model,
      androidVersion: this.androidVersion,
      screenSize: this.screenSize,
      currentScreen: this.currentScreen,
      availableScreens: SCREEN_LIST,
      uiVersion: this.uiVersion,
      state: JSON.parse(JSON.stringify(this.state)),
      xml,
      tree: {
        rotation: tree.rotation,
        screenSize: tree.screenSize,
        packageName: tree.packageName,
        rootId: tree.rootId,
        nodeCount: tree.nodes.length,
        interactiveCount: tree.nodes.filter((n) => n.clickable || n.scrollable).length,
        nodes: tree.nodes,
      },
    };
  }

  /**
   * Execute a tap on a node ID from the current UI tree.
   */
  tapNode(nodeId) {
    const rawTree = this.#buildScreenTree();
    const node = rawTree.byId.get(nodeId);
    if (!node) {
      throw new Error(`Node "${nodeId}" not found on screen "${this.currentScreen}".`);
    }
    this.#applyAction(node.actionId, node);
    return { tappedNode: node, snapshot: this.getSnapshot() };
  }

  /**
   * Execute a tap at screen coordinates (x, y).
   */
  tapCoords(x, y) {
    const tree = this.getUiTree();
    const node = hitTest(tree, x, y, { interactiveOnly: true }) || hitTest(tree, x, y);
    if (!node) {
      throw new Error(`No node found at (${x}, ${y}).`);
    }
    return this.tapNode(node.id);
  }

  /**
   * Input text into an EditText node.
   */
  inputText(nodeId, value) {
    const rawTree = this.#buildScreenTree();
    const node = rawTree.byId.get(nodeId);
    if (!node) {
      throw new Error(`Node "${nodeId}" not found on screen "${this.currentScreen}".`);
    }
    const text = String(value ?? '');
    if (node.actionId === 'message_input') {
      this.state.composerText = text;
    } else if (node.actionId === 'note_input') {
      this.state.activeNoteDraft = text;
    } else if (node.actionId === 'search_input') {
      this.state.searchQuery = text;
    }
    this.state.toast = `Updated input field (${text.length} chars).`;
    this.state.lastAction = `input:${node.resourceId}`;
    return { inputNode: node, snapshot: this.getSnapshot() };
  }

  #applyAction(actionId, node) {
    this.state.lastAction = `tap:${node.resourceId || node.text}`;
    switch (actionId) {
      case 'open_launcher':
        this.currentScreen = 'launcher';
        this.state.toast = null;
        break;
      case 'open_notes':
        this.currentScreen = 'notes';
        this.state.toast = 'Opened Notes';
        break;
      case 'open_messages':
        this.currentScreen = 'messages';
        this.state.toast = 'Opened Messages';
        break;
      case 'open_settings':
        this.currentScreen = 'settings';
        this.state.toast = 'Opened AppSettings';
        break;
      case 'new_note':
        this.state.activeNoteDraft = '';
        this.state.toast = 'Created new note draft.';
        break;
      case 'save_note':
        this.state.notes.unshift({
          id: `note-${Date.now()}`,
          title: `Note ${this.state.notes.length + 1}`,
          body: this.state.activeNoteDraft || '(empty)',
        });
        this.state.toast = 'Note saved locally.';
        break;
      case 'delete_note':
        if (this.state.notes.length > 0) this.state.notes.shift();
        this.state.toast = 'Deleted top note.';
        break;
      case 'send_message':
        if (this.state.composerText.trim()) {
          this.state.messages.push({
            id: `m-${Date.now()}`,
            sender: 'You',
            text: this.state.composerText.trim(),
            time: '14:09',
          });
          this.state.composerText = '';
          this.state.toast = 'Outbound message dispatched.';
        }
        break;
      case 'clear_chat':
        this.state.messages = [];
        this.state.toast = 'Conversation cleared.';
        break;
      case 'grant_location':
        this.state.locationGranted = true;
        this.state.toast = 'Location permission granted.';
        break;
      case 'open_vault':
        this.state.vaultUnlocked = !this.state.vaultUnlocked;
        this.state.toast = this.state.vaultUnlocked ? 'Vault unlocked (mock).' : 'Vault locked.';
        break;
      case 'pay_upgrade':
        this.state.planTier = 'Pro';
        this.state.toast = 'Checkout complete: Pro plan active.';
        break;
      case 'reset_app':
        this.state.locationGranted = false;
        this.state.vaultUnlocked = false;
        this.state.planTier = 'Free';
        this.state.toast = 'App data reset to defaults.';
        break;
      default:
        this.state.toast = `Tapped ${node.text || node.contentDesc || node.resourceId}`;
        break;
    }
  }
}

const SERIAL_RE = /^[a-zA-Z0-9._:-]+$/;
const COMPONENT_RE = /^[a-zA-Z][a-zA-Z0-9_.]*\/\.?[a-zA-Z0-9_.$]+$/;

function sanitizeSerial(serial) {
  if (!serial) return null;
  const s = String(serial);
  if (s.startsWith('-') || !SERIAL_RE.test(s)) {
    throw new Error(`Invalid adb serial "${serial}".`);
  }
  return s;
}

function escapeAdbInputText(text) {
  const raw = String(text ?? '');
  if (!raw.length) {
    throw new Error('inputText requires a non-empty string.');
  }
  if (/[\r\n\0]/.test(raw)) {
    throw new Error('inputText must not contain control newlines or NUL bytes.');
  }
  return raw
    .replace(/([\\'"$`!;|&<>()#*?[\]~])/g, '\\$1')
    .replace(/\t/g, ' ')
    .replace(/ /g, '%s');
}

/**
 * Safe read-only-by-default `adb` shell command builder.
 * Mutating actions require explicit `{ allowWrite: true }`.
 */
export function buildAdbCommand(action, params = {}, options = {}) {
  const p = params && typeof params === 'object' ? params : {};
  const opts = options && typeof options === 'object' ? options : {};
  const allowWrite = Boolean(opts.allowWrite);
  const serial = sanitizeSerial(p.serial || opts.serial || null);
  const base = serial ? ['adb', '-s', serial] : ['adb'];

  const writeActions = new Set(['tap', 'inputText', 'swipe', 'keyevent', 'launch', 'uninstall']);
  if (writeActions.has(action) && !allowWrite) {
    throw new Error(
      `ADB action "${action}" blocked by read-only safety mode. Pass { allowWrite: true } to opt in.`,
    );
  }

  switch (action) {
    case 'devices':
      return {
        readOnly: true,
        argv: ['adb', 'devices', '-l'],
        command: 'adb devices -l',
      };
    case 'dumpUiXml':
      return {
        readOnly: true,
        argv: [...base, 'exec-out', 'uiautomator', 'dump', '/dev/tty'],
        command: `${base.join(' ')} exec-out uiautomator dump /dev/tty`,
      };
    case 'screenshot':
      return {
        readOnly: true,
        argv: [...base, 'exec-out', 'screencap', '-p'],
        command: `${base.join(' ')} exec-out screencap -p`,
      };
    case 'tap': {
      const x = Math.round(Number(p.x));
      const y = Math.round(Number(p.y));
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
        throw new Error('tap requires non-negative numeric x and y coordinates.');
      }
      return {
        readOnly: false,
        argv: [...base, 'shell', 'input', 'tap', String(x), String(y)],
        command: `${base.join(' ')} shell input tap ${x} ${y}`,
      };
    }
    case 'inputText': {
      const escaped = escapeAdbInputText(p.text);
      return {
        readOnly: false,
        argv: [...base, 'shell', 'input', 'text', escaped],
        command: `${base.join(' ')} shell input text ${escaped}`,
      };
    }
    case 'swipe': {
      const coords = ['x1', 'y1', 'x2', 'y2'].map((k) => Math.round(Number(p[k])));
      if (coords.some((n) => !Number.isFinite(n) || n < 0)) {
        throw new Error('swipe requires non-negative x1, y1, x2, y2.');
      }
      const durationMs = Math.max(50, Math.round(Number(p.durationMs ?? 300)));
      return {
        readOnly: false,
        argv: [...base, 'shell', 'input', 'swipe', ...coords.map(String), String(durationMs)],
        command: `${base.join(' ')} shell input swipe ${coords.join(' ')} ${durationMs}`,
      };
    }
    case 'keyevent': {
      const code = Number.parseInt(p.keyCode, 10);
      if (!Number.isFinite(code) || code < 0) {
        throw new Error('keyevent requires a non-negative integer keyCode.');
      }
      return {
        readOnly: false,
        argv: [...base, 'shell', 'input', 'keyevent', String(code)],
        command: `${base.join(' ')} shell input keyevent ${code}`,
      };
    }
    case 'launch': {
      const component = String(p.component || '');
      if (!COMPONENT_RE.test(component)) {
        throw new Error(`Invalid Android component/package "${component}". Expected pkg/.Activity format.`);
      }
      return {
        readOnly: false,
        argv: [...base, 'shell', 'am', 'start', '-n', component],
        command: `${base.join(' ')} shell am start -n ${component}`,
      };
    }
    default:
      throw new Error(`Unsupported adb action "${action}".`);
  }
}
