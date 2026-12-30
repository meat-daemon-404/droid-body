/**
 * Zero-dependency Android uiautomator XML parser, normalizer, query helper,
 * and serializer. Handles real `uiautomator dump` hierarchies cleanly.
 */

const ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/**
 * Decode standard and numeric XML entities.
 * @param {string} value
 * @returns {string}
 */
export function decodeXmlEntities(value) {
  if (!value) return '';
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, code) => {
    if (code in ENTITY_MAP) return ENTITY_MAP[code];
    if (code.startsWith('#x')) {
      const cp = Number.parseInt(code.slice(2), 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (code.startsWith('#')) {
      const cp = Number.parseInt(code.slice(1), 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return match;
  });
}

/**
 * Escape a string for safe XML attribute emission.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeXmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Parse Android bounds string `[left,top][right,bottom]`.
 * @param {string} boundsStr
 * @returns {{ left: number, top: number, right: number, bottom: number, width: number, height: number, center: { x: number, y: number } }}
 */
export function parseBounds(boundsStr) {
  const match = String(boundsStr || '').match(/^\s*\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]\s*$/);
  if (!match) {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, center: { x: 0, y: 0 } };
  }
  const left = Number.parseInt(match[1], 10);
  const top = Number.parseInt(match[2], 10);
  const right = Number.parseInt(match[3], 10);
  const bottom = Number.parseInt(match[4], 10);
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return {
    left,
    top,
    right,
    bottom,
    width,
    height,
    center: {
      x: Math.round(left + width / 2),
      y: Math.round(top + height / 2),
    },
  };
}

/**
 * Format bounds object back to Android `[x1,y1][x2,y2]` string.
 * @param {{ left: number, top: number, right: number, bottom: number }} b
 * @returns {string}
 */
export function formatBounds(b) {
  return `[${Math.round(b.left)},${Math.round(b.top)}][${Math.round(b.right)},${Math.round(b.bottom)}]`;
}

function parseBool(value) {
  return String(value || '').toLowerCase() === 'true';
}

function parseAttributes(attrText) {
  const attrs = {};
  const attrRegex = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = attrRegex.exec(attrText)) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

/**
 * Parse an Android `uiautomator dump` XML string into a normalized UI tree.
 * @param {string} xml
 * @returns {{
 *   rotation: number,
 *   screenSize: { width: number, height: number },
 *   packageName: string,
 *   rootId: string | null,
 *   nodes: Array<object>,
 *   byId: Map<string, object>,
 *   rawXml: string
 * }}
 */
export function parseUiTreeXml(xml) {
  if (typeof xml !== 'string' || !xml.trim()) {
    throw new Error('UI tree XML must be a non-empty string.');
  }

  // Strip XML declaration and comments cleanly.
  const cleaned = xml
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  const tagRegex = /<(\/?)([a-zA-Z_:][\w:.-]*)((?:\s+[^<>]*?)?)(\/?)>/g;
  const stack = [];
  const nodes = [];
  const byId = new Map();
  let rotation = 0;
  let sawHierarchy = false;
  let nodeCounter = 0;
  let rootId = null;

  let match;
  while ((match = tagRegex.exec(cleaned)) !== null) {
    const isClosing = match[1] === '/';
    const tagName = match[2];
    const attrText = match[3] || '';
    const isSelfClosing = match[4] === '/';

    if (isClosing) {
      if (stack.length === 0) {
        throw new Error(`Unexpected closing tag </${tagName}> in UI tree XML.`);
      }
      const popped = stack.pop();
      if (popped.tagName !== tagName) {
        throw new Error(`Mismatched XML tag: expected </${popped.tagName}>, got </${tagName}>.`);
      }
      continue;
    }

    const attrs = parseAttributes(attrText);

    if (tagName === 'hierarchy') {
      sawHierarchy = true;
      rotation = Number.parseInt(attrs.rotation ?? '0', 10) || 0;
      if (!isSelfClosing) {
        stack.push({ tagName, nodeId: null, childCount: 0 });
      }
      continue;
    }

    if (tagName === 'node') {
      const parentFrame = stack[stack.length - 1] || null;
      const parentId = parentFrame?.nodeId ?? null;
      const siblingIndex = parentFrame ? parentFrame.childCount : 0;
      if (parentFrame) parentFrame.childCount += 1;

      const parsedBounds = parseBounds(attrs.bounds);
      const id = `n${++nodeCounter}`;
      const depth = stack.filter((f) => f.tagName === 'node').length;
      const parentNode = parentId ? byId.get(parentId) : null;
      const classShort = (attrs.class || 'android.view.View').split('.').pop();
      const path = parentNode ? `${parentNode.path}/${classShort}[${siblingIndex}]` : `/${classShort}[${siblingIndex}]`;

      const normalized = {
        id,
        index: Number.parseInt(attrs.index ?? String(siblingIndex), 10) || 0,
        text: attrs.text || '',
        resourceId: attrs['resource-id'] || '',
        className: attrs.class || 'android.view.View',
        packageName: attrs.package || '',
        contentDesc: attrs['content-desc'] || '',
        checkable: parseBool(attrs.checkable),
        checked: parseBool(attrs.checked),
        clickable: parseBool(attrs.clickable),
        enabled: attrs.enabled === undefined ? true : parseBool(attrs.enabled),
        focusable: parseBool(attrs.focusable),
        focused: parseBool(attrs.focused),
        scrollable: parseBool(attrs.scrollable),
        longClickable: parseBool(attrs['long-clickable']),
        password: parseBool(attrs.password),
        selected: parseBool(attrs.selected),
        bounds: {
          left: parsedBounds.left,
          top: parsedBounds.top,
          right: parsedBounds.right,
          bottom: parsedBounds.bottom,
          width: parsedBounds.width,
          height: parsedBounds.height,
        },
        center: parsedBounds.center,
        depth,
        parentId,
        siblingIndex,
        path,
        childrenIds: [],
      };

      nodes.push(normalized);
      byId.set(id, normalized);
      if (parentNode) {
        parentNode.childrenIds.push(id);
      } else if (!rootId) {
        rootId = id;
      }

      if (!isSelfClosing) {
        stack.push({ tagName, nodeId: id, childCount: 0 });
      }
      continue;
    }

    if (!isSelfClosing) {
      stack.push({ tagName, nodeId: null, childCount: 0 });
    }
  }

  if (stack.length > 0) {
    throw new Error(`Unclosed XML tag <${stack[stack.length - 1].tagName}> in UI tree XML.`);
  }
  if (!sawHierarchy && nodes.length === 0) {
    throw new Error('UI tree XML does not contain a <hierarchy> or <node> element.');
  }

  let maxRight = 1080;
  let maxBottom = 2400;
  for (const n of nodes) {
    if (n.bounds.right > maxRight) maxRight = n.bounds.right;
    if (n.bounds.bottom > maxBottom) maxBottom = n.bounds.bottom;
  }

  const rootNode = rootId ? byId.get(rootId) : nodes[0] || null;
  const packageName = rootNode?.packageName || nodes.find((n) => n.packageName)?.packageName || '';

  return {
    rotation,
    screenSize: { width: maxRight, height: maxBottom },
    packageName,
    rootId,
    nodes,
    byId,
    rawXml: xml,
  };
}

/**
 * Return plain JSON-safe representation of a parsed UI tree (omitting the Map).
 * @param {ReturnType<typeof parseUiTreeXml>} tree
 */
export function serializeTreeJson(tree) {
  return {
    rotation: tree.rotation,
    screenSize: tree.screenSize,
    packageName: tree.packageName,
    rootId: tree.rootId,
    nodeCount: tree.nodes.length,
    interactiveCount: tree.nodes.filter((n) => n.clickable || n.scrollable || n.focusable).length,
    nodes: tree.nodes,
  };
}

/**
 * Query nodes matching a predicate.
 * @param {ReturnType<typeof parseUiTreeXml>} tree
 * @param {(node: object) => boolean} predicate
 */
export function findNodes(tree, predicate) {
  return tree.nodes.filter(predicate);
}

/**
 * Return sibling nodes for context/neighbor features.
 * @param {ReturnType<typeof parseUiTreeXml>} tree
 * @param {object} node
 */
export function getSiblings(tree, node) {
  if (!node || !node.parentId) return [];
  const parent = tree.byId.get(node.parentId);
  if (!parent) return [];
  return parent.childrenIds
    .filter((id) => id !== node.id)
    .map((id) => tree.byId.get(id))
    .filter(Boolean);
}

/**
 * Return neighbor labels (sibling + parent text/desc) for resilient fuzzy matching.
 * @param {ReturnType<typeof parseUiTreeXml>} tree
 * @param {object} node
 * @returns {string[]}
 */
export function getNeighborTexts(tree, node) {
  const texts = new Set();
  for (const sib of getSiblings(tree, node)) {
    const label = (sib.text || sib.contentDesc || '').trim();
    if (label) texts.add(label);
  }
  if (node?.parentId) {
    const parent = tree.byId.get(node.parentId);
    if (parent) {
      const pLabel = (parent.text || parent.contentDesc || '').trim();
      if (pLabel) texts.add(pLabel);
    }
  }
  return [...texts].slice(0, 6);
}

/**
 * Find the deepest interactive (or smallest) node whose bounds contain (x, y).
 * @param {ReturnType<typeof parseUiTreeXml>} tree
 * @param {number} x
 * @param {number} y
 * @param {{ interactiveOnly?: boolean }} [options]
 */
export function hitTest(tree, x, y, options = {}) {
  const candidates = tree.nodes.filter((n) => {
    if (options.interactiveOnly && !(n.clickable || n.scrollable || n.className.endsWith('EditText'))) {
      return false;
    }
    return (
      x >= n.bounds.left &&
      x <= n.bounds.right &&
      y >= n.bounds.top &&
      y <= n.bounds.bottom &&
      n.bounds.width > 0 &&
      n.bounds.height > 0
    );
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const areaA = a.bounds.width * a.bounds.height;
    const areaB = b.bounds.width * b.bounds.height;
    if (b.depth !== a.depth) return b.depth - a.depth;
    return areaA - areaB;
  });
  return candidates[0];
}

/**
 * Serialize a normalized tree back into Android `uiautomator dump` XML.
 * @param {{ rotation?: number, rootId?: string | null, nodes: Array<object> }} tree
 * @returns {string}
 */
export function serializeUiTreeXml(tree) {
  const map = new Map(tree.nodes.map((n) => [n.id, n]));
  const root = tree.rootId ? map.get(tree.rootId) : tree.nodes[0];

  function emitNode(node, indent) {
    const pad = '  '.repeat(indent);
    const attrs = [
      ['index', node.index ?? 0],
      ['text', node.text ?? ''],
      ['resource-id', node.resourceId ?? ''],
      ['class', node.className ?? 'android.view.View'],
      ['package', node.packageName ?? ''],
      ['content-desc', node.contentDesc ?? ''],
      ['checkable', Boolean(node.checkable)],
      ['checked', Boolean(node.checked)],
      ['clickable', Boolean(node.clickable)],
      ['enabled', node.enabled !== false],
      ['focusable', Boolean(node.focusable)],
      ['focused', Boolean(node.focused)],
      ['scrollable', Boolean(node.scrollable)],
      ['long-clickable', Boolean(node.longClickable)],
      ['password', Boolean(node.password)],
      ['selected', Boolean(node.selected)],
      ['bounds', formatBounds(node.bounds)],
    ]
      .map(([k, v]) => `${k}="${escapeXmlAttr(v)}"`)
      .join(' ');

    const children = (node.childrenIds || []).map((cid) => map.get(cid)).filter(Boolean);
    if (children.length === 0) {
      return `${pad}<node ${attrs} />`;
    }
    const inner = children.map((child) => emitNode(child, indent + 1)).join('\n');
    return `${pad}<node ${attrs}>\n${inner}\n${pad}</node>`;
  }

  const body = root ? emitNode(root, 1) : '';
  return `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>\n<hierarchy rotation="${tree.rotation ?? 0}">\n${body}\n</hierarchy>`;
}

/**
 * Compute a concise human-readable summary of a parsed UI tree.
 * @param {ReturnType<typeof parseUiTreeXml>} tree
 */
export function summarizeTree(tree) {
  const interactive = tree.nodes.filter((n) => n.clickable || n.scrollable || n.focusable);
  const labeled = tree.nodes.filter((n) => (n.text || n.contentDesc).trim().length > 0);
  return {
    packageName: tree.packageName,
    rotation: tree.rotation,
    screenSize: tree.screenSize,
    totalNodes: tree.nodes.length,
    interactiveNodes: interactive.length,
    labeledNodes: labeled.length,
    labels: labeled.map((n) => (n.text || n.contentDesc).trim()).slice(0, 12),
  };
}
