---
id: backend-integration
name: Backend Integration
version: 1.0.0
appliesTo: [backend, any-agent]
tags: [backend, api, health, cors, etag, shutdown]
tokens: 260
updated: 2026-12-07
summary: Env-driven config, a health endpoint, CORS for cross-origin pulls, ETag/304 detection, safe static paths, graceful shutdown.
---

# Backend Integration

## Purpose
Make a service configurable, observable, cacheable, safe, and stoppable.

## When to use
Any HTTP server, API, or static host you write or deploy.

## Rules
1. Config from env only: `PORT`, `HOST`, `NODE_ENV`, origins. No secrets in code.
2. Bind `0.0.0.0:$PORT`. Never hard-code a host or port.
3. Expose `GET /health` returning `{"status":"ok"}` with HTTP 200. No auth.
4. Send CORS headers for cross-origin pulls: `Access-Control-Allow-Origin` from an env allowlist, `-Methods`, `-Headers`. Handle `OPTIONS` with 204.
5. Send `ETag` on readable resources. On matching `If-None-Match`, return 304 with no body.
6. Serve static files only after resolving the real path under the root. Reject `..` and absolute escapes with 403.
7. Set `Content-Type` from the extension; 404 unknown files.
8. Validate and bound all input. Return JSON errors with a status code.
9. Handle `SIGTERM`/`SIGINT`: stop accepting, close connections, exit. Use a timeout guard.
10. Log one line per request: method, path, status, ms.

## Output contract
Boots on the injected port, `/health` is 200, repeated GETs return 304 with a matching ETag, traversal attempts are 403, SIGTERM exits cleanly.

## Anti-patterns
Secrets in source. Health check that queries nothing. `Access-Control-Allow-Origin: *` with credentials. `path.join(root, req.url)` served raw. Ignoring SIGTERM.
