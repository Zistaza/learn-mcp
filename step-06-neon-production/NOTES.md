# Step 06 — Production Data Tools on Neon

## Live Server & Environments

- **Live MCP URL:** https://learn-mcp-step-06.zistaza.workers.dev/mcp
- **Cloudflare Worker:** `learn-mcp-step-06`
- **Cloudflare D1 (Auth Only):** `learn-mcp-step-06-auth`
  - ID: `e8b78d0e-3ef1-4acb-8c19-24da7875ebe5`
- **Neon project:** `learn-mcp-step-05`
  - Production branch: `step-06`
  - Development branch: `step-06-dev`
- **Hyperdrive:** `learn-mcp-step-06-hyperdrive`
  - ID: `fb2a16eca13648bc88231a877b7be052`
  - Query caching: Disabled
- **Database connector role:** `stockroom_connector` (`NOBYPASSRLS`)
- **Client screenshots:**
  - `claude.png` — Claude Code `list_orders` verification.
  - `chatgpt.png` — ChatGPT `list_orders` verification.
  - `chatgpt1.png` — ChatGPT `create_order` verification.

---

## Implementation Status

### Completed

- [x] Copied Step 05 implementation into Step 06 and updated references.
- [x] Created migration 005 for the least-privilege connector role.
- [x] Created migration 006 for row-level security on all business tables.
- [x] Created separate Neon production and development branches.
- [x] Configured Cloudflare Hyperdrive for production database access.
- [x] Disabled Hyperdrive query caching.
- [x] Created `src/db/tenant.ts` with the `forTenant` helper.
- [x] Created `src/db/production-tools.ts` with:
  - `list_orders` — pagination and filters.
  - `get_sales_summary` — monthly, product, and customer summaries.
  - `create_order` — validated transactional order creation.
- [x] Updated `src/server.ts` to register the production tools.
- [x] Updated database queries to use tenant context and explicit tenant filters.
- [x] Updated seed logic to work with row-level security.
- [x] Added comprehensive RLS and production-tool tests.
- [x] Applied migrations 005 and 006 to the production Neon branch.
- [x] Deployed the Cloudflare Worker successfully.
- [x] Verified that production requests reach the authenticated MCP endpoint.

### Validation Results

- **Automated tests:** 38 passed across 4 test files.
- **TypeScript typecheck:** Passed.
- **RLS matrix:** Cross-tenant isolation, fail-closed behavior, and write restrictions passed using the NOBYPASSRLS connector role.
- **Planted bug tests:** Passed.
- **Production `list_orders`:** Verified in both Claude Code and ChatGPT.
- **Production `get_sales_summary`:** Verified.
- **Production `create_order`:** Successfully created and read back `ORD-2026-010` in ChatGPT.

A production test order was created and read back successfully:

| Field | Result |
|---|---|
| Order ID | `ORD-2026-010` |
| Date | 2026-12-20 |
| Customer | Al-Noor Grocers |
| Status | Pending |
| Total | PKR 2,950.00 |

### Client Verification

**Claude Code**

- Connected to the deployed Step 06 MCP server.
- Called `list_orders` using the default filters and page size of 20.
- Retrieved all 10 orders.
- Confirmed that `nextCursor` was `null`.
- No data was created or modified during this verification.

**ChatGPT**

- Connected to the deployed Step 06 MCP server.
- Verified order listing and pagination.
- Successfully created the production test order `ORD-2026-010`.
- Retrieved the created order using `list_orders`.

### Remaining Submission Tasks

- [x] Test the deployed Step 06 server in Claude Code.
- [x] Test the deployed Step 06 server in ChatGPT.
- [x] Capture Claude and ChatGPT screenshots.
- [x] Verify production order creation in ChatGPT.
- [x] Add screenshots to the project.
- [x] Review and finalize the reflections below.
- [x] Commit and push the completed project.
- [x] Create and push the `step-06-done` Git tag.

---

## Architecture Changes from Step 05

### Production Data Access

- **Hyperdrive:** Provides pooled database connections between Cloudflare Workers and Neon.
- **Least-privilege role:** `stockroom_connector` uses `NOBYPASSRLS` and does not have schema-changing or TRUNCATE privileges.
- **Row-level security:** All business tables have RLS enabled and forced.
- **Separate environments:** Production and development use separate Neon branches.

### New Production Tools

- `list_orders`: Cursor-based pagination and filters for order data.
- `get_sales_summary`: Aggregations grouped by month, product, and customer.
- `create_order`: Validates input and creates orders and order items inside a transaction.

### Tenant Isolation

- Database operations use `forTenant(databaseUrl, orgId, fn)`.
- The tenant ID is set within the transaction using `set_config('app.tenant_id', $1, true)`.
- RLS policies use the current tenant setting to restrict access.
- Missing tenant context fails closed and returns no business rows.
- Queries also include explicit tenant filters as a separate application-level protection.

### Security Gaps Closed

- Connector role has `NOBYPASSRLS`.
- No `SECURITY DEFINER` functions are used for data access.
- Views and database access were checked for security-invoker behavior.
- Connector role does not have TRUNCATE privileges.
- Hyperdrive query caching is disabled.
- Error responses avoid revealing whether another company's records exist.
- Sensitive row data is not written to application logs.

---

## Planted Bugs and Detection Methods

This step implements three security tests demonstrating different aspects of row-level security and tenant isolation.

### Bug 1: Vulnerable `WITH CHECK (true)` policy

**What it is:** A policy that filters reads correctly with `USING`, but allows writes with `WITH CHECK (true)`. This can permit a tenant to insert or update rows belonging to another organization.

**How it is detected:**

- An owner connection temporarily plants the vulnerable policy in the development database.
- The connector connection uses `stockroom_connector` with `NOBYPASSRLS`.
- The test attempts a cross-tenant write.
- The test verifies that the vulnerable policy permits the write, demonstrating the security failure.
- A `finally` block restores the correct policy.

**Check type:** Runtime enforcement test using a non-owner, NOBYPASSRLS connector role.

### Bug 2: Query outside `forTenant`

**What it is:** A database query runs without setting `app.tenant_id` through the tenant transaction helper.

**How it is detected:**

- The test connects using `stockroom_connector`.
- It executes a SELECT without setting tenant context.
- The query returns zero rows, even though business data exists.

**Check type:** Runtime enforcement test proving that missing tenant context fails closed.

### Bug 3: Missing explicit tenant filter

**What it is:** A business-table query relies only on RLS and does not include an explicit tenant condition.

**Why it matters:** RLS is an important database-level protection, but application queries should also explicitly scope business data to the authenticated organization.

**How it is detected:**

- A source-level validator examines SQL statements in production query files.
- Business-table queries are checked for explicit `WHERE` tenant conditions.
- JOIN conditions alone do not count as tenant filters.
- Regression tests verify that missing tenant filters are rejected.

**Check type:** Static source analysis, separate from runtime RLS enforcement.

**Key lesson:** Runtime RLS tests cannot prove that every application query contains an explicit tenant filter. Both runtime enforcement and source-level query checks are needed.

---

## Reflections

*Review these draft reflections and adjust them to describe your own experience.*

### 1. What did I learn about production database security?

I learned that application-level tenant filtering alone is not sufficient. PostgreSQL row-level security provides another layer of protection by enforcing tenant isolation inside the database. I also learned why the application should connect using a least-privilege role with `NOBYPASSRLS`, rather than relying on an owner account.

### 2. Why are both runtime RLS tests and explicit query checks important?

I learned that RLS tests verify whether the database blocks unauthorized access, but they do not prove that every application query has an explicit tenant filter. A query can still rely entirely on RLS and pass runtime isolation tests. Static query validation helps detect this separate weakness.

### 3. What did I learn about preparing an MCP server for production?

I learned how Cloudflare Hyperdrive provides pooled database connections, why development and production should use separate database branches, and why database writes should be validated and executed transactionally. I also gained practical experience testing pagination, summaries, order creation, and tenant isolation against a deployed server.