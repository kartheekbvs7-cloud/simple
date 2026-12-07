#!/usr/bin/env node
// Zero-dependency skills server.
//
// Serves the skill catalog over plain HTTP so any agent harness can pull the
// latest skills without an SDK or a redeploy:
//   GET /                       index.html (repo root)
//   GET /api/health            {status, uptime, version}
//   GET /api/manifest          live manifest built by scanning skills/*.md
//   GET /api/skills            array of skill summaries
//   GET /api/skills/:id        parsed skill (frontmatter + body)
//   GET /api/skills/:id/raw    raw markdown (text/markdown)
//   GET /skills/:id.md         raw markdown file
//   anything else              static file under the repo root, or index.html
//
// Config comes from the environment only. PORT and HOST always have a value in
// a hosted runtime (Render, Vercel, Docker); the defaults keep plain `node
// server.js` working locally.
'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const ROOT = __dirname;
const SKILLS_DIR = path.join(ROOT, 'skills');
const INDEX_FILE = path.join(ROOT, 'index.html');

const MANIFEST_NAME = 'agent-skills';
const MANIFEST_FORMAT = 'agent-skills/1';
const COMPACT_FORMAT = 'agent-skills/compact/1';
const API_VERSION = readPackageVersion();
const STARTED_AT = Date.now();

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'If-None-Match, Content-Type',
  'Access-Control-Expose-Headers': 'ETag, Cache-Control',
  'Access-Control-Max-Age': '86400',
};

const CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=0, must-revalidate',
};

const SKILL_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json',
};

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

// --- skill parsing ---------------------------------------------------------

function parseFrontmatter(text) {
  if (!text.startsWith('---\n')) return { fields: {}, body: text };
  const end = text.indexOf('\n---\n', 4);
  if (end === -1) return { fields: {}, body: text };
  const fields = {};
  for (const line of text.slice(4, end).split('\n')) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const at = line.indexOf(':');
    if (at === -1) continue;
    fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  let body = text.slice(end + 5);
  if (body.startsWith('\n')) body = body.slice(1);
  return { fields, body };
}

function listValue(raw) {
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  const inner =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  return inner
    .split(',')
    .map((item) => item.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}

function readSkillFiles() {
  let names;
  try {
    names = fs.readdirSync(SKILLS_DIR);
  } catch {
    return [];
  }
  return names.filter((name) => name.endsWith('.md')).sort();
}

function buildSkill(id, fileName) {
  const fileNameResolved = fileName || `${id}.md`;
  if (!SKILL_ID.test(id) || !SKILL_ID.test(fileNameResolved.replace(/\.md$/, ''))) return null;
  const file = path.join(SKILLS_DIR, fileNameResolved);
  let bytes;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    bytes = fs.readFileSync(file);
  } catch {
    return null;
  }
  const raw = bytes.toString('utf8');
  const { fields, body } = parseFrontmatter(raw);
  const parsedId = fields.id || fileNameResolved.replace(/\.md$/, '');
  if (parsedId !== id) return null;
  return {
    id,
    name: fields.name || parsedId,
    version: fields.version || API_VERSION,
    appliesTo: listValue(fields.appliesTo),
    tags: listValue(fields.tags),
    tokens: Number(fields.tokens) || 0,
    summary: fields.summary || '',
    file: `skills/${fileNameResolved}`,
    sha256: sha256(bytes),
    updated: fields.updated || '',
    frontmatter: fields,
    body,
    raw,
  };
}

function scanSkills() {
  const skills = [];
  for (const fileName of readSkillFiles()) {
    const id = fileName.replace(/\.md$/, '');
    const skill = buildSkill(id, fileName);
    if (skill) skills.push(skill);
  }
  skills.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return skills;
}

function summarize(skill, withSummary) {
  const entry = {
    id: skill.id,
    name: skill.name,
    version: skill.version,
    appliesTo: skill.appliesTo,
    tags: skill.tags,
    tokens: skill.tokens,
    file: skill.file,
    sha256: skill.sha256,
    updated: skill.updated,
  };
  if (withSummary) entry.summary = skill.summary;
  return entry;
}

function updatedAtOf(skills) {
  const dates = skills.map((skill) => skill.updated).filter(Boolean).sort();
  return dates.length ? `${dates[dates.length - 1]}T00:00:00.000Z` : '1970-01-01T00:00:00.000Z';
}

function buildManifest(skills) {
  return {
    name: MANIFEST_NAME,
    version: API_VERSION,
    format: MANIFEST_FORMAT,
    updatedAt: updatedAtOf(skills),
    skills: skills.map((skill) => summarize(skill, false)),
  };
}

function buildCompact(skills) {
  return {
    name: MANIFEST_NAME,
    version: API_VERSION,
    format: COMPACT_FORMAT,
    updatedAt: updatedAtOf(skills),
    skills: skills.map((skill) => summarize(skill, true)),
  };
}

// The catalog is rebuilt from disk, but only when a skill file actually changes.
// The signature is cheap (names + mtime + size) and keeps edits live without a restart.
let catalogCache = { signature: null, value: null };

function catalogSignature() {
  const parts = [];
  for (const fileName of readSkillFiles()) {
    try {
      const stat = fs.statSync(path.join(SKILLS_DIR, fileName));
      parts.push(`${fileName}:${stat.mtimeMs}:${stat.size}`);
    } catch {
      parts.push(`${fileName}:missing`);
    }
  }
  return parts.join('|');
}

function getCatalog() {
  const signature = catalogSignature();
  if (catalogCache.value && catalogCache.signature === signature) return catalogCache.value;
  const skills = scanSkills();
  const manifest = buildManifest(skills);
  const compact = buildCompact(skills);
  const value = {
    skills,
    manifest,
    compact,
    manifestEtag: etagOf(Buffer.from(JSON.stringify(manifest))),
    compactEtag: etagOf(Buffer.from(JSON.stringify(compact))),
  };
  catalogCache = { signature, value };
  return value;
}

// --- http helpers ----------------------------------------------------------

function etagOf(value) {
  return `"${crypto.createHash('sha256').update(value).digest('hex')}"`;
}

function etagMatches(header, etag) {
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header
    .split(',')
    .map((part) => part.trim().replace(/^W\//, ''))
    .some((part) => part === etag);
}

function send(req, res, status, headers, body) {
  const payload = body === undefined || body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(body);
  const finalHeaders = { ...CORS_HEADERS, ...headers };
  if (payload) finalHeaders['Content-Length'] = String(payload.length);
  res.writeHead(status, finalHeaders);
  if (req.method === 'HEAD' || !payload) {
    res.end();
    return;
  }
  res.end(payload);
}

function sendJson(req, res, status, value, extraHeaders, etag) {
  const body = Buffer.from(`${JSON.stringify(value)}\n`);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...CACHE_HEADERS,
    ...extraHeaders,
  };
  if (etag) headers.ETag = etag;
  send(req, res, status, headers, body);
}

function sendError(req, res, status, code, message) {
  sendJson(req, res, status, { error: code, message }, {}, null);
}

function sendNotModified(req, res, etag, contentType, extraHeaders) {
  send(req, res, 304, {
    ETag: etag,
    ...(contentType ? { 'Content-Type': contentType } : {}),
    ...CACHE_HEADERS,
    ...extraHeaders,
  }, null);
}

// Cached resource: answers 304 when the caller's If-None-Match still matches.
function sendCacheable(req, res, etag, contentType, body, extraHeaders) {
  if (etagMatches(req.headers['if-none-match'], etag)) {
    sendNotModified(req, res, etag, contentType, extraHeaders);
    return true;
  }
  send(req, res, 200, {
    'Content-Type': contentType,
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    ...CACHE_HEADERS,
    ...extraHeaders,
  }, body);
  return true;
}

function sendJsonCacheable(req, res, value, extraHeaders) {
  const body = Buffer.from(`${JSON.stringify(value)}\n`);
  return sendCacheable(req, res, etagOf(body), 'application/json; charset=utf-8', body, extraHeaders);
}

// --- static files ----------------------------------------------------------

function decodePath(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

function resolveInsideRoot(pathname) {
  const decoded = decodePath(pathname);
  if (decoded === null || decoded.includes('\0')) return null;
  const normalized = decoded.replace(/\\/g, '/');
  const segments = normalized.split('/').filter((segment) => segment && segment !== '.');
  if (segments.some((segment) => segment === '..')) return null;
  // Hidden entries (.git, .env, .taut, ...) are never public. The repo-root
  // shell is the one exception: `./index.html` must keep resolving, because
  // browsers resolve an empty document base URL to a bare `./` segment.
  const isIndexShell = segments.length === 1 && segments[0] === 'index.html';
  if (!isIndexShell && segments.some((segment) => segment.startsWith('.'))) return null;
  const resolved = path.resolve(ROOT, segments.join('/'));
  if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) return null;
  return resolved;
}

function contentTypeFor(file) {
  return MIME_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function serveFile(req, res, file, extraHeaders) {
  const bytes = fs.readFileSync(file);
  return sendCacheable(req, res, etagOf(bytes), contentTypeFor(file), bytes, extraHeaders);
}

function looksLikeFile(pathname) {
  return /\.[a-z0-9]+$/i.test(pathname);
}

function serveStatic(req, res, pathname) {
  const target = resolveInsideRoot(pathname);

  if (target) {
    let file = target;
    try {
      if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    } catch {
      file = null;
    }
    if (file) {
      try {
        return serveFile(req, res, file, {});
      } catch {
        // fall through to SPA fallback / 404
      }
    }
  }

  // Client-side routing: unknown non-file, non-API routes render the shell.
  if (!looksLikeFile(pathname) && pathname !== '/') {
    try {
      return serveFile(req, res, INDEX_FILE, {});
    } catch {
      // index.html missing -> 404 below
    }
  }

  return sendError(req, res, 404, 'not_found', `No resource at ${pathname}`);
}

// --- routing ---------------------------------------------------------------

function handleRequest(req, res) {
  const url = new URL(req.url, 'http://placeholder.invalid');
  const pathname = url.pathname;

  if (pathname === '/api/health' || pathname === '/health') {
    return sendJsonCacheable(req, res, {
      status: 'ok',
      uptime: Math.round((Date.now() - STARTED_AT) / 1000),
      version: API_VERSION,
      skills: getCatalog().skills.length,
    });
  }

  if (pathname === '/api/manifest' || pathname === '/manifest.json') {
    const catalog = getCatalog();
    return sendCacheable(
      req,
      res,
      catalog.manifestEtag,
      'application/json; charset=utf-8',
      Buffer.from(`${JSON.stringify(catalog.manifest, null, 2)}\n`),
      {},
    );
  }

  if (pathname === '/compact.json') {
    const catalog = getCatalog();
    return sendCacheable(
      req,
      res,
      catalog.compactEtag,
      'application/json; charset=utf-8',
      Buffer.from(`${JSON.stringify(catalog.compact, null, 2)}\n`),
      {},
    );
  }

  if (pathname === '/api/skills') {
    return sendJsonCacheable(req, res, getCatalog().compact.skills, {});
  }

  const apiSkill = pathname.match(/^\/api\/skills\/([^/]+?)(\/raw)?$/);
  if (apiSkill) {
    const id = apiSkill[1];
    const wantsRaw = Boolean(apiSkill[2]);
    const skill = SKILL_ID.test(id)
      ? getCatalog().skills.find((item) => item.id === id)
      : undefined;
    if (!skill) {
      return sendError(req, res, 404, 'skill_not_found', `Unknown skill id: ${id}`);
    }
    if (wantsRaw) {
      return sendCacheable(
        req,
        res,
        etagOf(skill.raw),
        'text/markdown; charset=utf-8',
        Buffer.from(skill.raw),
        {},
      );
    }
    const payload = {
      id: skill.id,
      file: skill.file,
      sha256: skill.sha256,
      frontmatter: skill.frontmatter,
      body: skill.body,
    };
    return sendJsonCacheable(req, res, payload, {});
  }

  const directSkill = pathname.match(/^\/skills\/([^/]+)\.md$/);
  if (directSkill) {
    const id = directSkill[1];
    const skill = SKILL_ID.test(id)
      ? getCatalog().skills.find((item) => item.id === id)
      : undefined;
    if (!skill) {
      return sendError(req, res, 404, 'skill_not_found', `Unknown skill id: ${id}`);
    }
    return sendCacheable(
      req,
      res,
      etagOf(skill.raw),
      'text/markdown; charset=utf-8',
      Buffer.from(skill.raw),
      {},
    );
  }

  if (pathname.startsWith('/api/')) {
    return sendError(req, res, 404, 'not_found', `No API route at ${pathname}`);
  }

  return serveStatic(req, res, pathname);
}

const server = http.createServer((req, res) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    console.log(
      `${req.method} ${req.url} ${res.statusCode} ${Date.now() - startedAt}ms`,
    );
  });

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { ...CORS_HEADERS, ...CACHE_HEADERS });
    res.end();
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    sendError(req, res, 405, 'method_not_allowed', `${req.method} is not allowed`);
    return;
  }

  try {
    handleRequest(req, res);
  } catch (error) {
    console.error('request failed:', error && error.message ? error.message : error);
    if (!res.headersSent) {
      sendError(req, res, 500, 'internal_error', 'Internal server error');
    } else {
      res.end();
    }
  }
});

function shutdown(signal) {
  console.log(`${signal} received, closing server`);
  server.close(() => {
    console.log('server closed');
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.listen(PORT, HOST, () => {
  const address = server.address();
  const boundPort = address && typeof address === 'object' ? address.port : PORT;
  const boundHost = address && typeof address === 'object' ? address.address : HOST;
  console.log(`agent-skills server listening on host ${boundHost} port ${boundPort}`);
  console.log(`skills: ${scanSkills().length} | root: ${ROOT}`);
});

// Exported for tests and for embedding the same routing rules elsewhere.
module.exports = server;
module.exports.server = server;
module.exports.resolveInsideRoot = resolveInsideRoot;
module.exports.parseFrontmatter = parseFrontmatter;
