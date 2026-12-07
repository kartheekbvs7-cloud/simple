---
id: universal-integration
name: Universal Integration
version: 1.0.0
appliesTo: [any-agent, harness, integration]
tags: [harness, manifest, system-prompt, versioning, caching]
tokens: 260
updated: 2026-12-07
summary: Any harness fetches the manifest, pulls only matching skills, injects them into the system prompt, and re-fetches on version change.
---

# Universal Integration

## Purpose
Let any agent harness plug this skill set in over plain HTTP, with no SDK.

## When to use
Wiring these skills into a runtime, CLI, IDE agent, or custom loop.

## Rules
1. Fetch `GET /manifest.json` once per session, or `GET /compact.json` for the summary-only catalog.
2. Compare each entry's `sha256` to the cached one; that detects an updated skill without downloading bodies.
3. Keep the cache on a match. Treat the top-level `version` as the schema release, not the change signal.
4. On a change or miss, fetch only skills whose `appliesTo` or `tags` match the task. Never fetch all five by default.
5. Fetch each skill as `GET /skills/<id>.md`. Send `If-None-Match` from the last `ETag`; treat 304 as unchanged.
6. Inject matched skill bodies into the system prompt as separate labelled sections. Never inline them into user messages.
7. Order them: `token-lean-reasoning`, `human-first-output`, then the domain skills.
8. Budget: keep injected skills under `tokens` from the manifest. Drop lowest-relevance skills first.
9. Re-check the manifest on session start or every N minutes. On a version bump, re-inject.
10. Fail soft: if the fetch fails, run with the last cached copies and continue.

## Output contract
The harness resolves skills from one URL, injects only the relevant ones, and picks up new versions without a redeploy.

## Anti-patterns
Hard-coding skill text in the harness. Fetching all skills for every request. Injecting skills as user turns. Treating a network error as fatal.
