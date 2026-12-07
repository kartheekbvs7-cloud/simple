---
id: frontend-integration
name: Frontend Integration
version: 1.0.0
appliesTo: [frontend, any-agent]
tags: [frontend, hosting, spa, assets, ports]
tokens: 250
updated: 2026-12-07
summary: Bind 0.0.0.0 and read PORT/HOST, use relative asset paths, add SPA fallback, never hard-code localhost or ports.
---

# Frontend Integration

## Purpose
Ship frontends that load from any origin: local, sandbox preview, or proxy.

## When to use
Any HTML, JS, or bundled app you configure to be served.

## Rules
1. Bind `0.0.0.0`, never `127.0.0.1`. Read `PORT` and `HOST` from env.
2. Fall back only in code: `process.env.PORT || 3000`. Never bake a port into files.
3. Reference assets relatively (`./app.js`) or root-relative (`/app.js`). Build with a base of `/`.
4. Never write `localhost`, `127.0.0.1`, or `http://` origins into source, config, or fetch calls.
5. Call your own API at the same origin with relative paths: `fetch('/api/items')`.
6. Serve `index.html` for unknown non-file routes when the app has client-side routing.
7. Serve real files before the SPA fallback so assets never return HTML.
8. Keep routing and assets inside the project. No external proxies.
9. Set correct `Content-Type` and a cache header per asset.
10. Verify: load `/`, then deep-link a route, then a nested asset.

## Output contract
Server starts on the injected port, serves `/` with no console errors, deep links resolve, assets load from any origin.

## Anti-patterns
Hard-coded `localhost:3000`. Absolute asset URLs. Fallback that swallows `/assets/*`. Client routes that 404 on refresh.
