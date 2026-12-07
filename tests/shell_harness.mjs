// Integration harness for the skills browser shell.
//
// Runs the real inline <script> from index.html inside a minimal DOM stub with a
// real fetch pointed at a local server, then asserts on the rendered tree. This
// exercises the actual render path (list, click-to-load markdown, copy snippet,
// inline error handling) without a browser.
//
// Usage: node tests/shell_harness.mjs <base-url>
'use strict';

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BASE = process.argv[2];
if (!BASE) {
  console.error('usage: node tests/shell_harness.mjs <base-url>');
  process.exit(2);
}

const failures = [];
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok   ${name}`);
  } else {
    console.log(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`);
    failures.push(name);
  }
}

// --- minimal DOM ------------------------------------------------------------

const VOID_TAGS = new Set(['meta', 'link', 'img', 'br', 'hr', 'input', 'source']);
const ATTR = /([a-zA-Z-]+)(?:="([^"]*)")?/g;

function decodeEntities(value) {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

class Node {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this._text = '';
    this._html = '';
    this.parent = null;
    this._class = '';
    this.hidden = false;
  }
  // className behaves like the DOM: assigning it writes the class attribute.
  get className() {
    return this._class;
  }
  set className(value) {
    this._class = String(value);
    this.attributes['class'] = this._class;
  }
  get textContent() {
    if (this.tagName === '#TEXT') return this._text;
    if (this.children.length) return this.children.map((c) => c.textContent).join('');
    return this._text;
  }
  set textContent(value) {
    this.children = [];
    this._html = '';
    this._text = String(value);
  }
  get innerHTML() {
    return this._html;
  }
  set innerHTML(value) {
    this._html = String(value);
    this.children = [];
    this._text = '';
    if (this._html) parseInto(this._html, this);
  }
  appendChild(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    this.children = this.children.filter((item) => item !== child);
    child.parent = null;
    return child;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  dispatch(type) {
    for (const fn of this.listeners[type] || []) fn({ type, target: this });
  }
  descendants() {
    const out = [];
    for (const child of this.children) out.push(child, ...child.descendants());
    return out;
  }
  querySelectorAll(selector) {
    const all = this.descendants();
    if (selector === 'button[data-skill]') {
      return all.filter(
        (node) => node.tagName === 'BUTTON' && node.getAttribute('data-skill') !== null,
      );
    }
    return [];
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

// Small parser for the balanced, attribute-quoted markup the shell produces
// (and for the hand-written static markup in index.html).
function parseInto(html, parent) {
  const stack = [parent];
  const created = [];
  const token = /<\/?([a-zA-Z0-9]+)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g;
  let m;
  while ((m = token.exec(html)) !== null) {
    const full = m[0];
    if (m[3] !== undefined) {
      if (m[3]) {
        const textNode = new Node('#text');
        textNode._text = decodeEntities(m[3]);
        const target = stack[stack.length - 1];
        textNode.parent = target;
        target.children.push(textNode);
      }
      continue;
    }
    if (full.startsWith('</')) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const node = new Node(m[1]);
    ATTR.lastIndex = 0;
    let attr;
    while ((attr = ATTR.exec(m[2] || '')) !== null) {
      node.setAttribute(attr[1], attr[2] === undefined ? '' : attr[2]);
    }
    if (node.getAttribute('hidden') !== null) node.hidden = true;
    if (node.getAttribute('class') !== null) node.className = node.getAttribute('class');    const target = stack[stack.length - 1];
    node.parent = target;
    target.children.push(node);
    created.push(node);
    if (!full.endsWith('/>') && !VOID_TAGS.has(node.tagName.toLowerCase())) stack.push(node);
  }
  return created;
}

// --- document built from the real index.html --------------------------------

const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const bodyMarkup = html
  .slice(html.indexOf('<body>') + '<body>'.length, html.indexOf('</body>'))
  .replace(/<script>[\s\S]*?<\/script>/g, '');

function makeDocument(markup) {
  const doc = new Node('#document');
  doc.body = new Node('body');
  doc.body.innerHTML = markup;
  const ids = new Map();
  for (const node of doc.body.descendants()) {
    const id = node.getAttribute && node.getAttribute('id');
    if (id) ids.set(id, node);
  }
  doc.createElement = (tag) => new Node(tag);
  doc.getElementById = (id) => ids.get(id) || null;
  return doc;
}

const scriptSource = html.match(/<script>([\s\S]*?)<\/script>/)[1];
if (!scriptSource) {
  console.error('no inline script found in index.html');
  process.exit(2);
}

const copied = [];

function baseSandbox(doc, overrides) {
  const sandbox = {
    document: doc,
    console,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    encodeURIComponent,
    decodeURIComponent,
    JSON,
    Object,
    Array,
    String,
    Number,
    Error,
    isNaN,
    Date,
    Promise,
    navigator: {
      clipboard: {
        writeText: (text) => {
          copied.push(text);
          return Promise.resolve();
        },
      },
    },
    fetch: (input, init) => {
      const target = (typeof input === 'string' && input.startsWith('/')) ? BASE + input : input;
      return fetch(target, init);
    },
  };
  sandbox.window = {
    location: { origin: BASE, hash: '' },
    history: {
      replaceState: (_state, _title, url) => {
        sandbox.window.location.hash = String(url || '');
      },
    },
  };
  return Object.assign(sandbox, overrides || {});
}

const doc = makeDocument(bodyMarkup);
const sandbox = baseSandbox(doc);
vm.runInContext(scriptSource, vm.createContext(sandbox), { filename: 'index.html:inline' });

await new Promise((resolve) => setTimeout(resolve, 1000));

// --- assertions -------------------------------------------------------------

const text = (node) => (node ? node.textContent.replace(/\s+/g, ' ').trim() : '');
const normalize = (value) => String(value).replace(/\s+/g, ' ');

check('no error banner after a successful load', doc.getElementById('banner').hidden === true,
  text(doc.getElementById('banner')));

check('health pill reports ok',
  text(doc.getElementById('health-text')).startsWith('ok'),
  text(doc.getElementById('health-text')));

check('manifest version is rendered',
  /^v\d/.test(text(doc.getElementById('manifest-version'))),
  text(doc.getElementById('manifest-version')));

check('manifest updatedAt is rendered',
  /^\d{4}-\d{2}-\d{2}$/.test(text(doc.getElementById('manifest-updated'))),
  text(doc.getElementById('manifest-updated')));

check('header notes that agents pull from this server',
  /pull these skills/i.test(text(doc.body)),
  text(doc.body).slice(0, 120));

const buttons = doc.body.querySelectorAll('button[data-skill]');
const manifest = await (await fetch(`${BASE}/api/manifest`)).json();

check('every manifest skill is listed',
  buttons.length === manifest.skills.length,
  `rendered ${buttons.length} of ${manifest.skills.length}`);

check('rendered ids match the manifest exactly',
  JSON.stringify(buttons.map((b) => b.getAttribute('data-skill')).sort()) ===
    JSON.stringify(manifest.skills.map((s) => s.id).sort()));

const first = manifest.skills[0];
const firstText = normalize(text(buttons[0]));
const rowText = normalize(buttons[0].descendants().map((n) => n.textContent).join(' '));
check('list row shows name', firstText.includes(first.name), firstText);
check('list row shows version', firstText.includes(`v${first.version}`), firstText);
check('list row shows token estimate', rowText.includes(String(first.tokens)), rowText);
check('list row shows appliesTo',
  first.appliesTo.every((role) => firstText.includes(role)), firstText);
check('list row shows tags',
  first.tags.slice(0, 2).every((tag) => firstText.includes('#' + tag)), firstText);

check('first skill auto-selected and marked current',
  buttons[0].getAttribute('aria-current') === 'true',
  String(buttons[0].getAttribute('aria-current')));

const detailBody = doc.getElementById('detail-body');
const detailText = normalize(text(detailBody));
check('detail pane renders markdown headings',
  detailBody.descendants().some((n) => n.tagName === 'H3'),
  detailText.slice(0, 160));
check('detail pane renders list items',
  detailBody.descendants().some((n) => n.tagName === 'LI'),
  detailText.slice(0, 160));

const copyBtn = detailBody.descendants().find(
  (n) => n.tagName === 'BUTTON' && /Copy pull snippet/.test(n.textContent));
check('detail pane has a copy button', Boolean(copyBtn));

const snippetNode = detailBody.descendants().find((n) => n.getAttribute('class') === 'snippet');
const snippet = text(snippetNode);
check('pull snippet uses window.location.origin',
  snippet === `curl -s ${BASE}/skills/${first.id}.md`, snippet);

copyBtn.dispatch('click');
await new Promise((resolve) => setTimeout(resolve, 80));
check('copy button copies the pull snippet',
  copied.length === 1 && copied[0] === snippet,
  JSON.stringify(copied));

// Click a different skill; the detail pane must swap content.
const second = manifest.skills[manifest.skills.length - 1];
const secondBtn = buttons.find((b) => b.getAttribute('data-skill') === second.id);
const before = normalize(text(detailBody));
secondBtn.dispatch('click');
await new Promise((resolve) => setTimeout(resolve, 800));
const after = normalize(text(detailBody));
check('clicking a skill loads that skill',
  after !== before && after.includes(second.name.split(' ')[0]),
  after.slice(0, 160));
check('selection marker moves to the clicked skill',
  secondBtn.getAttribute('aria-current') === 'true' &&
    buttons[0].getAttribute('aria-current') === null);

// --- failure paths ----------------------------------------------------------

async function runWithStatus(status, routeSuffix) {
  const localDoc = makeDocument(bodyMarkup);
  const localCopied = [];
  const sandboxLocal = baseSandbox(localDoc, {
    console: { log() {}, warn() {}, error() {} },
    fetch: (input, init) => {
      const target = (typeof input === 'string' && input.startsWith('/')) ? BASE + input : input;
      if (routeSuffix && String(target).endsWith(routeSuffix)) {
        return Promise.resolve(new Response('{"error":"boom"}', { status, statusText: 'boom' }));
      }
      return fetch(target, init);
    },
  });
  sandboxLocal.navigator = { clipboard: { writeText: (t) => (localCopied.push(t), Promise.resolve()) } };
  vm.runInContext(scriptSource, vm.createContext(sandboxLocal), { filename: 'index.html:inline:fail' });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  return localDoc;
}

// Manifest failure -> visible inline banner, never a blank page.
{
  const failing = await runWithStatus(500, '/api/manifest');
  const banner = failing.getElementById('banner');
  const list = failing.getElementById('list-body');
  check('manifest failure shows an inline error',
    banner.hidden === false && text(banner).length > 0, text(banner));
  check('manifest failure names the failing path',
    text(banner).includes('/api/manifest'), text(banner));
  check('manifest failure still renders a list-pane message',
    text(list).length > 0, text(list));
}

// Raw-skill failure -> banner plus an inline detail message.
{
  const failing = await runWithStatus(503, '/raw');
  const banner = failing.getElementById('banner');
  const detail = failing.getElementById('detail-body');
  check('raw failure shows an inline error',
    banner.hidden === false && text(banner).length > 0, text(banner));
  check('raw failure message lands in the detail pane',
    /Could not load this skill/.test(text(detail)), text(detail));
}

console.log('');
if (failures.length) {
  console.log(`${failures.length} check(s) failed:`);
  for (const name of failures) console.log(`  - ${name}`);
  process.exit(1);
}
console.log('all browser-shell checks passed');
