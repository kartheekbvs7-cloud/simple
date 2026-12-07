# agent-skills

Portable, token-lean skills for any AI agent, served over plain HTTP so a harness
can pull the latest version at runtime — no SDK, no vendored copies, no redeploy.

Five skills, ~1260 tokens total for the whole catalog:

| Skill | Applies to | ~tokens | What it changes |
|---|---|---|---|
| [`human-first-output`](skills/human-first-output.md) | any-agent | 240 | Answer-first plain prose, no filler or AI-ese |
| [`token-lean-reasoning`](skills/token-lean-reasoning.md) | any-agent | 250 | Fewest tokens for equal or better reliability |
| [`frontend-integration`](skills/frontend-integration.md) | frontend, any-agent | 250 | Bind `0.0.0.0` + `PORT`, relative paths, SPA fallback |
| [`backend-integration`](skills/backend-integration.md) | backend, any-agent | 260 | Env config, `/health`, CORS, ETag/304, safe paths |
| [`universal-integration`](skills/universal-integration.md) | any-agent, harness | 260 | Fetch manifest → inject matching skills → re-fetch on change |

The first two make output cheaper and more human. The next two make generated
frontends and backends deployable on the first try. The last one is the wiring
contract a harness follows to use the other four.

## Live server

This is already deployed and answering:

```
https://simple-qxj5.onrender.com
```

Your harness only needs that one base URL. Set it once and never hard-code skill
text again:

```bash
export SKILLS_URL=https://simple-qxj5.onrender.com
curl -s $SKILLS_URL/api/health        # {"status":"ok","version":"1.0.0","skills":5}
```

On Render's free instance the service sleeps when idle, so the first request
after a pause can take ~50s to wake. Warm it before a session, or treat the cold
fetch as one slow retry (the harness already fails soft to its last cache).

## Use it in a harness (fastest path)

Three steps, no SDK and no install:

1. **Set the base URL** — `SKILLS_URL=https://simple-qxj5.onrender.com`.
2. **Fetch the catalog once per session** — `GET $SKILLS_URL/compact.json` returns
   all 5 skills with `appliesTo`, `tags`, `tokens`, and `sha256`, and no bodies.
3. **Inject only the matches** — for each skill whose `tags`/`appliesTo` fit the
   task, `GET $SKILLS_URL/skills/<id>.md` and paste the body into the **system**
   prompt as its own labelled section.

That is the whole integration. The `resolveSkills()` snippet below is the loop in
code, including the `sha256` cache so unchanged skills cost zero downloads.

## Pull the skills

One request gives an agent the whole catalog with change-detection hashes and no
bodies:

```bash
curl -s https://simple-qxj5.onrender.com/compact.json
```

```json
{
  "name": "agent-skills",
  "version": "1.0.0",
  "format": "agent-skills/compact/1",
  "updatedAt": "2026-12-07T00:00:00.000Z",
  "skills": [
    {
      "id": "human-first-output",
      "appliesTo": ["any-agent"],
      "tags": ["writing", "clarity", "plain-language", "tone"],
      "tokens": 240,
      "summary": "Write like a competent human - answer first, plain words, short sentences, zero filler and no AI-ese.",
      "file": "skills/human-first-output.md",
      "sha256": "ffeee77a…",
      "updated": "2026-12-07"
    }
  ]
}
```

Then fetch only the skills whose `appliesTo` or `tags` match the task:

```bash
curl -s https://simple-qxj5.onrender.com/skills/human-first-output.md
```

On the live server that returns the real markdown, e.g. the first line of the
`human-first-output` body is `# Human-First Output`, followed by its Purpose /
When to use / Rules sections. Every `/api/*` and `/skills/*` route above is
already serving from this deployment, so a harness can be pointed at it today.

There is no build step and no npm dependency at runtime. `npm install` is not
required.

## HTTP API

Every response carries `Cache-Control: public, max-age=0, must-revalidate` and a
strong `ETag`, and sends `If-None-Match` back as `304 Not Modified` when the
content is unchanged. `Access-Control-Allow-Origin: *` lets a browser-based
harness pull the catalog directly.

| Route | Returns |
|---|---|
| `GET /` | `index.html` — the live skills browser |
| `GET /api/health` | `{status, uptime, version, skills}` |
| `GET /api/manifest` | Full manifest, rebuilt from disk on every skill-file change |
| `GET /manifest.json` | Same manifest (stable, harness-friendly alias) |
| `GET /compact.json` | Manifest plus one-line `summary` per skill |
| `GET /api/skills` | Array of skill summaries, no bodies |
| `GET /api/skills/:id` | `{id, file, sha256, frontmatter, body}` |
| `GET /api/skills/:id/raw` | Raw markdown, `text/markdown; charset=utf-8` |
| `GET /skills/:id.md` | Raw markdown file |
| anything else | Static file under the repo root, else `index.html` |

`OPTIONS` returns `204` with the CORS headers; other non-`GET`/`HEAD` methods
return `405`.

Skill files are re-scanned whenever a file's size or mtime changes, so editing
`skills/*.md` goes live without restarting the server.

## Integrate it into a harness

This is the loop `universal-integration` describes, in code:

```js
const BASE = process.env.SKILLS_URL; // e.g. https://simple-qxj5.onrender.com
const cache = new Map();             // id -> { sha256, body }

async function resolveSkills({ appliesTo = [], tags = [] } = {}) {
  const catalog = await fetch(`${BASE}/compact.json`).then((r) => r.json());
  const wanted = catalog.skills.filter(
    (s) =>
      appliesTo.some((a) => s.appliesTo.includes(a)) ||
      tags.some((t) => s.tags.includes(t)),
  );

  const out = [];
  for (const entry of wanted) {
    const hit = cache.get(entry.id);
    if (hit && hit.sha256 === entry.sha256) {
      out.push(hit.body);              // unchanged: no download
      continue;
    }
    const res = await fetch(`${BASE}/skills/${entry.id}.md`, {
      headers: hit ? { 'If-None-Match': `"${hit.sha256}"` } : {},
    });
    if (res.status === 304) {
      out.push(hit.body);
      continue;
    }
    const body = await res.text();
    cache.set(entry.id, { sha256: entry.sha256, body });
    out.push(body);
  }
  return out;
}

const skills = await resolveSkills({ appliesTo: ['any-agent', 'frontend'] });
const systemPrompt = [
  systemPromptBase,
  ...skills.map((body, i) => `## Skill ${i + 1}\n\n${body}`),
].join('\n\n');
```

Rules that matter:

- Inject skill bodies as labelled sections of the **system** prompt, never as user turns.
- Order them `token-lean-reasoning`, `human-first-output`, then domain skills.
- Compare `sha256` before downloading; keep the cache on a match.
- Treat a failed fetch as non-fatal — run with the last cached copies.
- Re-check the manifest at session start (or every N minutes), not once per request.

## Add or change a skill

1. Add `skills/<id>.md` with YAML frontmatter:

   ```markdown
   ---
   id: my-skill
   name: My Skill
   version: 1.0.0
   appliesTo: [any-agent]
   tags: [example]
   tokens: 200
   updated: 2026-12-07
   summary: One line a harness can show without downloading the body.
   ---
   ```

2. Rebuild the committed catalog files:

   ```bash
   npm run manifest
   ```

3. Run the tests (see below), then commit and push.

`skills/manifest.json` and `skills/compact.json` are generated artifacts. The
server rebuilds them in memory from `skills/*.md`, so a stale file only affects
tools that read the JSON directly — but keep them in sync anyway; the test suite
fails when they drift.

## Run locally

```bash
git clone https://github.com/kartheekbvs7-cloud/simple.git
cd simple
node server.js          # HOST=0.0.0.0  PORT=3000 by default
```

Open the printed origin. `HOST` and `PORT` are read from the environment and
nothing is hard-coded, so the same file runs in a sandbox preview, Docker, or any
PaaS. `npm start` and `npm run dev` both run `node server.js`.

## Deploy on Render

The repo ships a `render.yaml` blueprint, so the service is created from the
repo with no dashboard clicking:

1. Render dashboard → **New** → **Blueprint** → pick this repository.
2. Render reads `render.yaml` and creates the `agent-skills` web service.
3. Health checks poll `/api/health`; the service binds `0.0.0.0` and the
   `PORT` Render injects.

Blueprints are free to add, the repo has no runtime dependencies, and the free
instance type is enough for serving markdown. The current deployment lives at
`https://simple-qxj5.onrender.com`, and a harness points at
`https://simple-qxj5.onrender.com/compact.json`.

A plain **New → Web Service** works too:

| Setting | Value |
|---|---|
| Runtime | Node |
| Build command | *(leave empty — no dependencies)* |
| Start command | `node server.js` |
| Health check path | `/api/health` |

Do not set `HOST` or `PORT` manually on Render; the platform provides them.

## Tests

```bash
python3 -m unittest discover -s tests -v
```

Python's `unittest` is the only requirement; the suite shells out to `node` for
the server and shell checks and skips those cases when `node` is absent. It
covers the manifest/compact artifacts against the skill files, every documented
route, ETag/304 handling, CORS preflight, SPA fallback, path-traversal and
hidden-file guards, and the "no hard-coded host or port" constraint.

## Layout

```
server.js                  zero-dependency HTTP server
index.html                 live skills browser (single file, no CDN)
skills/*.md                the five skills
skills/manifest.json       generated catalog (hashes, no bodies)
skills/compact.json        generated catalog + summaries
scripts/build-manifest.mjs regenerates both JSON files
tests/                     Python unittest suite
render.yaml                Render blueprint
```

## License

MIT.
