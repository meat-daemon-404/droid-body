import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBounds,
  formatBounds,
  parseUiTreeXml,
  serializeUiTreeXml,
  hitTest,
  getNeighborTexts,
  summarizeTree,
} from '../src/core/ui_tree.js';

const SAMPLE_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="com.example:id/root" class="android.widget.FrameLayout" package="com.example" content-desc="" clickable="false" enabled="true" focusable="false" scrollable="false" password="false" bounds="[0,0][1080,2400]">
    <node index="0" text="Pay &amp; Checkout" resource-id="com.example:id/btn_pay" class="android.widget.Button" package="com.example" content-desc="Complete &quot;Order&quot;" clickable="true" enabled="true" focusable="true" scrollable="false" password="false" bounds="[100,1600][980,1760]" />
    <node index="1" text="Cancel" resource-id="com.example:id/btn_cancel" class="android.widget.Button" package="com.example" content-desc="" clickable="true" enabled="true" focusable="true" scrollable="false" password="false" bounds="[100,1800][980,1920]" />
  </node>
</hierarchy>`;

test('parseBounds and formatBounds calculate dimensions and center accurately', () => {
  const b = parseBounds('[100,1600][980,1760]');
  assert.equal(b.left, 100);
  assert.equal(b.top, 1600);
  assert.equal(b.width, 880);
  assert.equal(b.height, 160);
  assert.deepEqual(b.center, { x: 540, y: 1680 });
  assert.equal(formatBounds(b), '[100,1600][980,1760]');
});

test('parseUiTreeXml normalizes hierarchy, decodes entities, and links siblings', () => {
  const tree = parseUiTreeXml(SAMPLE_XML);
  assert.equal(tree.packageName, 'com.example');
  assert.equal(tree.nodes.length, 3);

  const payBtn = tree.nodes.find((n) => n.resourceId === 'com.example:id/btn_pay');
  assert.ok(payBtn);
  assert.equal(payBtn.text, 'Pay & Checkout');
  assert.equal(payBtn.contentDesc, 'Complete "Order"');
  assert.equal(payBtn.clickable, true);
  assert.equal(payBtn.depth, 1);
  assert.deepEqual(payBtn.center, { x: 540, y: 1680 });
  assert.deepEqual(getNeighborTexts(tree, payBtn), ['Cancel']);

  const hit = hitTest(tree, 540, 1680, { interactiveOnly: true });
  assert.equal(hit?.resourceId, 'com.example:id/btn_pay');

  const summary = summarizeTree(tree);
  assert.equal(summary.totalNodes, 3);
  assert.equal(summary.interactiveNodes, 2);
});

test('serializeUiTreeXml round-trips cleanly', () => {
  const tree = parseUiTreeXml(SAMPLE_XML);
  const roundTripped = serializeUiTreeXml(tree);
  const reparsed = parseUiTreeXml(roundTripped);
  assert.equal(reparsed.nodes.length, tree.nodes.length);
  assert.equal(reparsed.nodes[1].text, 'Pay & Checkout');
  assert.equal(reparsed.nodes[1].contentDesc, 'Complete "Order"');
});

test('parseUiTreeXml rejects empty or malformed XML', () => {
  assert.throws(() => parseUiTreeXml(''), /non-empty/);
  assert.throws(() => parseUiTreeXml('<hierarchy><node bounds="[0,0][10,10]">'), /Unclosed/);
  assert.throws(() => parseUiTreeXml('<hierarchy><node /></wrong>'), /Mismatched/);
});
