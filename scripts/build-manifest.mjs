#!/usr/bin/env node
// Regenerates skills/manifest.json and skills/compact.json from skills/*.md.
// Zero dependencies. Run from the repo root: node scripts/build-manifest.mjs
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SKILLS_DIR = 'skills';
const NAME = 'agent-skills';
const VERSION = '1.0.0';
const FORMAT = 'agent-skills/1';

function parseFrontmatter(text) {
  if (!text.startsWith('---\n')) throw new Error('missing leading frontmatter');
  const end = text.indexOf('\n---\n', 4);
  if (end === -1) throw new Error('unterminated frontmatter');
  const fields = {};
  for (const line of text.slice(4, end).split('\n')) {
    if (!line.trim()) continue;
    const at = line.indexOf(':');
    if (at === -1) continue;
    fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return fields;
}

function listValue(raw, key, id) {
  if (!raw || !raw.startsWith('[') || !raw.endsWith(']')) {
    throw new Error(`${id}: ${key} must be a bracketed list`);
  }
  return raw
    .slice(1, -1)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const files = readdirSync(SKILLS_DIR)
  .filter((file) => file.endsWith('.md'))
  .sort();

const skills = files.map((file) => {
  const path = join(SKILLS_DIR, file);
  const bytes = readFileSync(path);
  const fields = parseFrontmatter(bytes.toString('utf8'));
  const id = fields.id;
  if (!id) throw new Error(`${file}: missing id`);
  if (id !== file.replace(/\.md$/, '')) throw new Error(`${file}: id ${id} must match filename`);
  return {
    id,
    name: fields.name,
    version: fields.version,
    appliesTo: listValue(fields.appliesTo, 'appliesTo', id),
    tags: listValue(fields.tags, 'tags', id),
    tokens: Number(fields.tokens),
    summary: fields.summary,
    file: path.split('\\').join('/'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    updated: fields.updated,
  };
});

skills.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

const updatedAt = `${skills.map((skill) => skill.updated).sort().at(-1)}T00:00:00.000Z`;

const manifest = {
  name: NAME,
  version: VERSION,
  format: FORMAT,
  updatedAt,
  skills: skills.map(({ summary, ...entry }) => entry),
};

const compact = {
  name: NAME,
  version: VERSION,
  format: 'agent-skills/compact/1',
  updatedAt,
  skills,
};

const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
write(join(SKILLS_DIR, 'manifest.json'), manifest);
write(join(SKILLS_DIR, 'compact.json'), compact);

console.log(`wrote ${manifest.skills.length} skills -> skills/manifest.json, skills/compact.json`);