Live MCP URL: https://learn-mcp-step-01.zist.workers.dev/mcp

# Step 01 Notes: Hello World MCP Server

## Done when

A live `/mcp` URL has two working tools (`greet`, `get_time`) that Claude calls correctly.

## What I built

A remote MCP server in TypeScript on Cloudflare Workers, served with `createMcpHandler` from `agents/mcp/server` and `@modelcontextprotocol/server` 2.4.0. It has two read-only tools: `greet` and `get_time`. Claude can call them over a public URL: greet returns a friendly welcome for a name, and get_time returns the current time in any timezone I ask for. Both tools only read data, so they are marked read-only. The server is deployed to my own Cloudflare account as the Worker learn-mcp-step-01.

## How to run, test and deploy

- `npm install`
- `npm run typecheck` (generates Cloudflare types, then checks with TypeScript)
- `npm run dev` runs it at http://127.0.0.1:8787/mcp
- `npm test` runs the Vitest stateless test
- `npm run deploy` publishes it

## Versions

Wrangler 4.170.0, agents 0.34.1, @modelcontextprotocol/server 2.4.0, zod 4.6.7, TypeScript 7.0.2, vitest 4.1.12, @cloudflare/vitest-pool-workers 0.23.0.

## Why a new server is built on every request

The handler calls my createServer function for every request, so each request gets its own fresh McpServer. If I created one server at module level, all requests would share it. Requests running at the same time could mix up each other's connection state and replies, and anything stored on that server would exist on one copy of the Worker but not on another. A fresh server per request keeps the server stateless, so any copy of the Worker can answer any call. My Vitest test sends 20 greet calls at once and each reply has its own name.

## Test results

- MCP Inspector, locally and on the live URL: tools/list, greet, and get_time (UTC, Asia/Karachi, and a bad timezone returning a clear error) all worked.
- Vitest: 20 concurrent greet calls each returned their own name. The test runs with compatibility date 2026-08-22, while production uses 2026-12-01, because the test package bundles an older Workers runtime. This is a real difference between test and production.

## Problems I hit and how I fixed them

- Wrangler said compatibility date 2026-12-02 was in the future. My clock is in Karachi, but Cloudflare uses UTC, so I used 2026-12-01.
- `@modelcontextprotocol/sdk` 1.x is the old package. The v2 package is `@modelcontextprotocol/server`, pinned to the version `agents` requires.
- The newest Vitest (5.x) did not match the Cloudflare pool, which needs 4.x.
- npm crashed with an `edgesOut` error when I installed Vitest. Stopping the dev server, deleting node_modules and reinstalling did not fix it, so it looked like a bug in npm 10.7.0. The Vitest install worked after I tried a newer npm major version. The newest npm needed a newer Node than mine, so I could not use it.
- `@cloudflare/vitest-pool-workers` has been renamed to `@cloudflare/vitest-plugin`. I did not migrate yet.

## Client support

- Claude: the custom connector is added and connected, and Claude called both tools. Screenshot: `claude.png`.
- ChatGPT: the Add option for a custom MCP server is greyed out on my plan, so I could not connect it. I tested with the MCP Inspector instead. No `chatgpt.png`.

## Known limits

The server has no sign-in yet (Step 04), so anyone with the URL can call the two read-only tools.