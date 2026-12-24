Live MCP URL: https://learn-mcp-step-07.zistaza.workers.dev/mcp

# Step 07 — Multi-Tenant MCP Servers & Databases

## Live Server & Environments

- **Live MCP URL:** `https://learn-mcp-step-07.zistaza.workers.dev/mcp`
- **Cloudflare Worker:** `learn-mcp-step-07` ([cloudflare.config.ts](cloudflare.config.ts)), last deployed `2026-12-24T20:36:23Z`
- **Cloudflare D1 (Auth + Tenant Registry):** `learn-mcp-step-07-auth` (`153dfa48-4356-4582-bf28-de7342e0839b`)
- **Workers KV (Settings Cache):** `learn-mcp-step-07-settings` (`2b702af190c74cc79433bd4ad815ff3e`, keyed by `org:<orgId>:settings`)
- **Cloudflare Hyperdrive:**
  - `HYPERDRIVE` (`learn-mcp-step-07-hyperdrive`, id `d019d88c00464985b961f6f68bece2b8`, `caching.disabled: true`, role `stockroom_connector` -> shared `neondb`)
  - `HYPERDRIVE_ENTERPRISE_ACME` (`learn-mcp-step-07-hyperdrive-enterprise-acme`, id `340867678a704275944ac4d628da4ef3`, `caching.disabled: true`, role `stockroom_connector` -> dedicated `stockroom_enterprise`)
- **Client Screenshots:** `claude.png`, `claude-2.png`, `claude-3.png`, `claude-4.png`, `claude-5.png`; `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`, `chatgpt-4.png`
  - Claude: `claude.png` and `claude-3.png` show the member refusal (403) in yamen's Company; `claude-2.png` shows the admin settings update in yamen's Company; `claude-4.png` shows `zinatyamin@gmail.com` in jeena's Company seeing its 10 orders including `ORD-2026-010`; `claude-5.png` shows `zistaza23@gmail.com` in zee's Company seeing its 9 orders and refusing `ORD-2026-010` as not found.
  - ChatGPT: `chatgpt.png` shows order `ORD-2026-010` created in jeena's Company; `chatgpt-2.png` shows zee's Company refusing the cross-company lookup of `ORD-2026-010`; `chatgpt-3.png` shows the company picker on the consent page; `chatgpt-4.png` shows zee's Company settings updated as admin.

---

## Multi-Tenant Architecture Summary

See [TENANCY.md](TENANCY.md) for the full comparison of Shared Schema + RLS, Schema per Tenant, and Database per Tenant.

- **Single tenant context per request:** `/mcp` calls `resolveTenantContext` ([context.ts](src/tenant/context.ts)) once per request, reading `org_id` only from the verified JWT / session, re-checking live membership & role in D1 `member`, and resolving `{ tier, bindingName }` from D1 `tenants`.
- **Tier-agnostic tools behind one router:** All business tools (`describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order`, `get_company_settings`, `update_company_settings`) go through `withTenantDb` ([router.ts](src/tenant/router.ts)). Shared-tier companies hit `HYPERDRIVE` with `set_config('app.tenant_id', $1, true)` inside the transaction; enterprise-tier companies hit their allowlisted dedicated Hyperdrive binding (`HYPERDRIVE_ENTERPRISE_ACME`).
- **Tenant-scoped helpers ([helpers.ts](src/tenant/helpers.ts)):** `tenantKey(ctx, ...parts)`, `tenantObjectName(ctx, suffix?)`, and `createTenantEnvelope(ctx, requestId)`.
- **Company management tools ([company-tools.ts](src/tenant/company-tools.ts)):** `list_my_companies` (instructs the user to reconnect to switch companies), `get_company_settings`, admin-only `update_company_settings` (invalidates KV cache), admin-only `invite_member` (paired with `/accept-invitation` requiring a signed-in verified email match), and admin-only `remove_member` (immediate next-call revocation).
- **Least-privilege + forced RLS:** Application Hyperdrive configs connect as `stockroom_connector` (`NOBYPASSRLS`, no DDL, no `TRUNCATE`), while migrations run separately via owner scripts (`npm run db:migrate:all`).

---

## Additional Tenant Isolation Details

### Cross-Tenant Security Tests

The README requires the cross-tenant test suite to verify that one company cannot access another company's data, including:

- Guessed order IDs belonging to another company.
- Unauthorized note and resource URIs.
- Another company's Workers KV settings through guessed or manipulated keys.
- Queries with the tenant-specific `WHERE` clause removed, where PostgreSQL RLS must still block cross-tenant access.
- Attempts to switch to a company the signed-in user does not belong to by supplying another company ID.
- Access after a member has been removed.
- Access after a user's role has been demoted, especially when attempting admin-only operations.

The cross-tenant suite is reported as passing 6/6 tests. The exact coverage of each scenario should be confirmed against `test/tenancy/cross-tenant.test.ts` before claiming that every scenario above has a passing test.

### Tenant-Scoped Infrastructure

The tenant helper module provides the reusable foundations required by the README:

- `tenantKey(ctx, ...parts)` generates company-scoped keys for Workers KV, including `org:<orgId>:settings`.
- `tenantObjectName(ctx, suffix?)` generates company-scoped Durable Object names.
- `createTenantEnvelope(ctx, requestId)` creates a tenant envelope carrying the organization ID, user ID and request ID for background work.

These helpers establish the tenant identity conventions for future Durable Objects, queue messages, Workflow runs, tasks and events. They should be used by those integrations in later steps, with the tenant context and authorization re-checked when background work is handled.

**Scope clarification:** The existence of these helpers does not mean that actual Durable Object, queue or Workflow integrations have already been implemented. Document those integrations separately when they are built.

### Company Database Tier Mapping

The README requires isolation to be demonstrated across both database tiers:

- Shared-tier companies use the shared Neon database through `HYPERDRIVE`, protected by PostgreSQL RLS.
- The enterprise-tier company uses its dedicated Neon database through `HYPERDRIVE_ENTERPRISE_ACME`.

Confirm the actual organization-to-tier assignments from the D1 `tenants` records and the database configuration. Record the verified company names and tiers here rather than assuming their assignments from their names.

## Verification Checklist Notes

- **Migrations:** `npm run db:migrate:all` passes. Shared `neondb` and dedicated `stockroom_enterprise` each have all 7 migrations applied; re-running reports `Applied: none` and all migrations skipped.
- **Typecheck:** `npm run typecheck` passes.
- **Tests:** `npm test` passes: 6 test files, 56 tests (including `test/tenancy/cross-tenant.test.ts` 6/6, `test/rls-matrix.test.ts` 30/30, `test/tenant/helpers.test.ts` 12/12), run on 2026-12-25.
- **Seed data:** jeena's Company (`41c12b85-57c2-4f3b-9973-d65b8f8372f4`), zee's Company (`bc8c9271-bc79-4a30-8610-22985d95ad86`) and yamen's Company (`06cfe266-334e-40a8-8809-711fd1b22e49`) each have 6 customers, 6 products and 9 demo orders (`ORD-2026-001` to `009`). `ORD-2026-010` (CUST-101, 2 x SKU-RICE-25KG) exists only in jeena's Company.
- **Live client tests:** verified in Claude and ChatGPT against the deployed Worker:
  - ChatGPT: signed in as `zinatyamin@gmail.com` (jeena's Company, admin) created `ORD-2026-010`; signed in as `zistaza23@gmail.com` (zee's Company, admin) got `order not found` for `ORD-2026-010` and updated zee's settings; the `/consent` page showed the company picker (jeena's Company / yamen's Company).
  - Claude: `yamenptha@gmail.com` (yamen's Company, admin) updated settings; `zinatyamin@gmail.com` connected to yamen's Company as member was refused with 403 `Only admins and owners can update company settings. Your role: member.`; `zinatyamin@gmail.com` connected to jeena's Company (admin) got its 10 orders including `ORD-2026-010`; `zistaza23@gmail.com` connected to zee's Company (admin) got its 9 orders (`ORD-2026-001` to `009`) and `ORD-2026-010` not found.
- **Note:** `test/relational-db.test.ts` drops and recreates the business tables in the `DATABASE_URL` database as part of its migration test. After running `npm test`, re-seed the demo companies with `npm run db:seed -- <orgId>` (done after the final test run).

---

## Reflection

- **What I learned:** How shared databases with RLS and dedicated databases can provide tenant isolation in a multi-tenant MCP server.

- **What was hard and how I got past it:** Testing tenant isolation across multiple companies and fixing issues with authentication, database routing, and permissions.

- **What I will learn next:** How to build more secure, scalable multi-tenant AI applications using MCP, authentication, and database isolation.