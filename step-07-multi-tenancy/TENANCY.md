# Multi-Tenant Architecture Decision Record
**Step:** 07
**Server:** Stockroom Sales Assistant
**Date:** 2026-12-21
**Status:** Architectural decision for shared-schema + dedicated-database hybrid model

## Purpose

This document records the multi-tenant isolation architecture for the Stockroom MCP server. It compares three isolation models, documents our chosen hybrid approach (shared tables with row-level security for most companies, dedicated Neon databases for enterprise customers), and specifies how tenant context propagates through every part of the system.

## Business Context

Stockroom serves many small distributors on a shared plan and enterprise customers who require dedicated databases. One deployment must serve all tenants, and a single data leak between companies would end Stockroom's business. This architecture must:

- Keep each company's data completely isolated from others
- Support both shared and dedicated database models behind one API
- Scale from dozens to hundreds of companies without per-company code
- Allow enterprise customers to meet compliance requirements
- Prevent one tenant's heavy usage from affecting others (noisy neighbour problem)

## The Three Isolation Models

### 1. Shared Schema with Row-Level Security (Pool)

**What it is:** All companies share the same tables in one database. Every business table has an `org_id` column, and PostgreSQL row-level security policies enforce that each transaction can only see rows where `org_id` matches the company set for that transaction.

**Strengths:**
- **Lowest cost:** One database serves all companies
- **Simple migrations:** One migration applies to everyone at once
- **Efficient for many small tenants:** No per-company overhead

**Limitations:**
- **Shared resource contention:** One tenant's large query can affect others' response times (noisy neighbour)
- **Compliance perception:** Some enterprise customers require physical database separation, even when RLS provides logical isolation
- **Database-level limits are shared:** Connection pools, storage I/O, and other database resources are shared across all tenants
- **Catalog growth:** With many companies, indexes and statistics still cover the combined dataset
- **Backup and restore trade-offs:** One backup covers all tenants, which is simpler to manage but means you cannot back up or restore a single company independently. Restoring one company's data requires filtering by `org_id` from a full backup, and a restore operation affects all tenants sharing the database

**When to use:** Default model for most companies, especially small to medium customers on standard plans.

### 2. Schema per Tenant (Bridge)

**What it is:** Each company gets its own PostgreSQL schema within one database. Queries are routed to the correct schema based on tenant context.

**Strengths:**
- **Better isolation than shared tables:** Schemas provide namespace separation
- **Same database, lower blast radius:** A query without tenant scoping affects only one schema
- **Can support per-tenant extensions:** Each schema can have different indexes or settings

**Limitations:**
- **Migration complexity grows with tenant count:** Each migration must run N times (once per schema)
- **Catalog bloat:** PostgreSQL's system catalog grows linearly with the number of schemas × tables
- **Still shares database-level resources:** Connection limits, I/O capacity, and memory are still shared
- **Higher maintenance burden:** Hundreds of schemas make routine operations (backups, monitoring, schema drift detection) more complex
- **Backup and restore trade-offs:** One backup covers all schemas, which is simpler than backing up N databases but more complex than one shared schema. Restoring one company requires filtering by schema from a full backup, which is easier than filtering by `org_id` rows but still affects the entire database during restore operations

**When to use:** When stronger isolation than shared RLS is needed but dedicated databases are too expensive. Not used in this bootcamp, but documented as a middle ground.

### 3. Database per Tenant (Silo)

**What it is:** Each company gets its own dedicated Neon database (or Neon project). Queries are routed to the company's database based on tenant context.

**Strengths:**
- **Strongest database-level isolation:** Each tenant's data is in a separate database, providing logical separation at the database boundary
- **Reduced database-level contention:** One company's queries cannot directly slow another company's database, though shared underlying infrastructure may still be a factor
- **Independent resource scaling:** Each database can be scaled, backed up, and restored independently
- **Compliance-friendly:** Provides database-level separation that helps meet requirements for customers who mandate data isolation
- **Easier to offboard:** Closing a company means dropping one database

**Limitations:**
- **Higher cost:** Each database incurs separate storage and compute costs
- **Migration overhead:** Migrations must be applied to every database, requiring automation
- **Database-level isolation, not guaranteed physical separation:** Dedicated Neon databases provide logical separation at the database boundary. However, they typically share underlying infrastructure resources (storage clusters, network paths, control plane) unless the Neon configuration explicitly guarantees physical separation. Very high load on one database could, in principle, affect others sharing the same infrastructure. The degree of isolation depends on the specific Neon service tier and configuration
- **Connection management:** Each database needs its own connection pool (Hyperdrive config)
- **Does not automatically satisfy all compliance requirements:** Database-level separation provides one component of compliance. Full compliance also depends on access controls, encryption (in transit and at rest), audit logs, data residency, and other factors beyond database isolation alone
- **Backup and restore trade-offs:** Each database can be backed up and restored independently, which provides strong isolation (a restore of database A does not affect database B) and enables per-company backup schedules and retention policies. However, this independence multiplies operational complexity: each database must be monitored, backed up, and restored separately, increasing management overhead and storage costs for backups

**When to use:** For enterprise customers who pay for dedicated resources, require compliance documentation, or consistently generate high load.

## Decision: Hybrid Model

**We use a hybrid approach:**

- **Shared schema with row-level security** for most companies (standard tier)
- **Dedicated Neon database** for enterprise customers (enterprise tier)

### Why This Model

1. **Cost-effective scaling:** Small and medium customers share infrastructure, keeping unit costs low
2. **Enterprise flexibility:** Large customers who need or pay for dedicated resources get them
3. **Same code, different tiers:** Tools and business logic are tier-agnostic; the tenant router handles all routing
4. **Compliance optionality:** Enterprise customers get database-level separation as one component of their compliance strategy
5. **Noisy neighbour containment:** Heavy users can be moved to dedicated databases without code changes, reducing database-level contention (though shared underlying infrastructure may still be a factor)

### How It Works

- Every company record in the `tenants` table has:
  - `org_id`: the company identifier
  - `tier`: `"shared"` or `"enterprise"`
  - `binding_name`: `null` for shared-tier companies, or the name of an explicitly configured Hyperdrive binding in `cloudflare.config.ts` for enterprise companies
- The **tenant router** reads the tier and binding name, then returns the appropriate database client:
  - **Shared tier:** Uses the shared Hyperdrive config, with `set_config('app.tenant_id', <orgId>, true)` to set the company for one transaction
  - **Enterprise tier:** Uses the Hyperdrive binding specified in `binding_name`, which must match a binding explicitly configured in `cloudflare.config.ts`
- **Tools never see the tier.** They receive a scoped database transaction and work the same way regardless of which tier the company is on
- **Migrations run everywhere.** An npm script applies numbered migrations to the shared database and to every dedicated database, keeping schemas in sync

## Tenant Context: The Single Source of Truth

### Where Tenant Context Comes From

**The tenant context is resolved once per request** by the `tenant` module and contains:

```typescript
{
  orgId: string    // The company this request is for
  userId: string   // The signed-in user making the request
  role: string     // The user's role in this company (e.g., "owner", "admin", "member")
  tier: string     // The company's isolation tier: "shared" or "enterprise"
}
```

**The company (`orgId`) comes ONLY from the verified authentication token**, chosen when the user connects to the server. No tool, resource, or prompt ever accepts a company ID or user ID as input.

**Membership and role are checked against the database on every request.** Even if a user has a valid token, the tenant module:
1. Extracts the `orgId` from the token
2. Queries the membership table to confirm the user is still a member of that company
3. Reads their current role from the membership record
4. If membership is not found, the request is refused immediately

This design ensures:
- A removed member loses access on their next call, even if their token hasn't expired
- A demoted admin immediately loses admin privileges on their next call
- Authority is always based on current state, not on what was true when the token was issued

### How Tenant Context Propagates

Tenant context must flow through every part of the system where data is stored, cached, logged, or processed:

#### 1. Tools, Resources, and Prompts

Every handler receives the resolved tenant context as its first argument. Handlers never:
- Accept `orgId` or `userId` as tool input
- Look up the tenant themselves
- Assume the tenant from a previous call

#### 2. Database Queries

All database access goes through the **tenant router**, which:
- Takes the tenant context
- Returns a scoped database client (shared with RLS set, or dedicated)
- Ensures row-level security policies enforce `org_id` on every business table

Business tables have `org_id` and RLS policies:
```sql
CREATE POLICY tenant_isolation ON orders
  USING (org_id = current_setting('app.tenant_id', true)::text)
  WITH CHECK (org_id = current_setting('app.tenant_id', true)::text);
```

The connector role has no `BYPASSRLS` privilege, so RLS always applies.

#### 3. Workers KV

Cache keys and settings are built with the tenant helper:

```typescript
tenantKey(ctx, ...parts)  // Returns "org:<orgId>:<part1>:<part2>"
```

**Example:**
- Settings: `org:acme-corp:settings`
- Cache: `org:acme-corp:cache:order:12345`

This ensures two companies never share a KV entry.

#### 4. Durable Objects

Durable Object names are built with the tenant helper:

```typescript
tenantObjectName(ctx)        // Returns "org:<orgId>:user:<userId>"
tenantObjectName(ctx, key)   // Returns "org:<orgId>:<key>"
```

**Example:**
- Per-user draft: `org:acme-corp:user:alice-123`
- Per-company rate limit: `org:acme-corp:rate-limit`

#### 5. Background Work (Queues, Workflows, Tasks, Events)

Every message, Workflow run, task, and event carries a **tenant envelope**:

```typescript
type TenantEnvelope = {
  orgId: string
  userId: string
  requestId: string
}
```

**Re-checking rights before consequential actions:**

Background work can run long after the request that started it. The user may have been removed or demoted in the meantime. Therefore, handlers must:

1. **Re-check membership and role** in the database before each consequential action (write, send, payment, approval)
2. **Stop with a clear reason** if the right is no longer present
3. **Record the outcome** in audit logs

Work that runs with no person behind it (scheduled jobs, system maintenance) runs under its own service identity with the least scope it needs, and audit logs document this.

#### 6. Logs and Traces

Every log entry and trace span includes:
- `orgId`: which company the request is for
- `userId`: which user initiated the action
- `requestId`: the unique request identifier

This ensures audit logs can be filtered by company and comply with data access reporting requirements.

#### 7. MCP Skills and Caching

**Per-company skills** (introduced in step 10):
- Skills can be scoped to a specific company
- Skill lists and reads are filtered by `orgId`
- Skills served to one company are never listed for another

**Cache scope:**
- Any MCP result that depends on the caller's identity is returned with `cacheScope: "private"`
- This prevents a shared cache (in the MCP client) from handing one company's answer to another

#### 8. Elicitation Confirmations

When a tool requires user confirmation (step 16), the `requestState` token:
- Is sealed with an HMAC
- Is bound to the specific `orgId` and `userId` who started the call
- Includes an expiry timestamp
- Cannot be reused by a different user or company

If another user tries to confirm the same action, the server refuses it.

## Tenant Router Design

**Location:** `src/tenant/router.ts`

**Responsibility:** Given a tenant context, return the appropriate database client.

**Interface:**
```typescript
async function getTenantDb(
  ctx: TenantContext,
  env: Env
): Promise<ScopedDbClient>
```

**Behavior:**
- If `ctx.tier === "shared"`: Return a client for the shared Hyperdrive binding. Within a database transaction, call `set_config('app.tenant_id', ctx.orgId, true)` before any business queries, ensuring the tenant context applies to all subsequent queries in that transaction
- If `ctx.tier === "enterprise"`: Return a client for a dedicated Hyperdrive binding

**Step 07 implementation:** Cloudflare Worker bindings are configured at deployment time in `cloudflare.config.ts`. For this step, a single enterprise customer's Hyperdrive binding is added explicitly to the configuration. The tenant router contains an allowlisted mapping (for example, a switch statement or object literal) that maps the stored `binding_name` from the tenants table to the corresponding statically configured Hyperdrive binding in `env`. Only explicitly allowlisted binding names are accepted; arbitrary binding names are rejected. This demonstrates the architecture with one enterprise tenant.

**Future scalable approaches (not implemented in Step 07):** Supporting many enterprise tenants requires a different routing mechanism, such as:
- A registry table mapping `orgId` to connection details, with connections established at runtime (not bindings)
- A proxy service that routes queries based on tenant context
- Cloudflare's dynamic binding capabilities if they become available

The current design keeps the routing decision in one place, so the transition to a scalable approach requires changing only the tenant router, not the tools.

**Key principle:** Tools import `getTenantDb`, not the raw Hyperdrive bindings. This ensures no tool can bypass tenant routing.

## Company Tools

The server exposes the following MCP tools for company management:

### list_my_companies

**Purpose:** List all companies the authenticated user belongs to.

**Inputs:** None (company membership is derived from the verified token's user ID)

**Outputs:** Array of companies with their names, the user's role in each, and the tier

**Authorization:** Any authenticated user

**Annotations:** `readOnlyHint: true`

**Usage:** When a user belongs to multiple companies, this tool shows them which companies they can access. To work in a different company, the user must reconnect to the MCP server and select that company during the OAuth flow or connection setup.

### get_company_settings

**Purpose:** Retrieve the current company's settings (currency, fiscal year start, sales threshold, feature flags).

**Inputs:** None (company comes from the verified token)

**Outputs:** Company settings object

**Authorization:** Any member of the company

**Annotations:** `readOnlyHint: true`

**Data flow:**
1. Check KV cache under `tenantKey(ctx, "settings")`
2. If miss, read from Neon `company_settings` table (RLS applies)
3. Cache the result with 5-minute TTL
4. Return settings

### update_company_settings (admin only)

**Purpose:** Update the current company's settings.

**Inputs:** Partial settings object (only fields to update)

**Outputs:** Updated settings

**Authorization:** Admin or owner role only

**Annotations:** None (not marked `readOnlyHint` or `destructiveHint` as it modifies configuration, not data)

**Authorization errors:** If a member (non-admin) calls this tool, return a structured error:
```json
{
  "error": "Authorization failed",
  "message": "Only admins and owners can update company settings",
  "requiredRole": "admin",
  "yourRole": "member"
}
```

**Data flow:**
1. Check caller has admin or owner role (from tenant context)
2. If not, return 403-style authorization error
3. If authorized, write to Neon `company_settings` table
4. Clear KV cache entry at `tenantKey(ctx, "settings")`
5. Return updated settings

### invite_member (admin only)

**Purpose:** Invite a new member to the current company by email.

**Inputs:** `{ email: string, role?: "member" | "admin" }`

**Outputs:** Invitation record

**Authorization:** Admin or owner role only

**Annotations:** None

**Authorization errors:** Same 403-style error as `update_company_settings` if called by a non-admin.

**Implementation note:** Better Auth's organization plugin provides endpoints for invitations, but those endpoints expect a signed-in browser session with cookies, not the connector's OAuth token. Therefore, this tool uses Better Auth's database adapter directly:

1. Check caller has admin or owner role (from tenant context)
2. If not, return 403-style authorization error
3. Use Better Auth's database adapter to create an invitation record linked to `ctx.orgId`
4. The database adapter operates inside the tenant context, so RLS applies
5. Return the invitation

**Limitation:** The server does not send email. The invited user must:
1. Sign in separately (using OAuth or `/login`)
2. Open `/accept-invitation?id=<invitationId>` while signed in
3. Accept the invitation if their **verified** email matches the invitation email (`emailVerified` is checked server-side on `POST /api/invitations/accept` before adding membership)

**Email-verification nuance:** Accounts created via plain email/password sign-up start with `emailVerified = false` because no outbound email verification service is configured yet; in that case `/api/invitations/accept` refuses acceptance until the account's email is verified. This limitation is documented in the "Known Gaps" section and may be lifted in a future step.

### remove_member (admin only)

**Purpose:** Remove a member from the current company.

**Inputs:** `{ email: string }` (the member's verified email address)

**Outputs:** Confirmation of removal

**Authorization:** Admin or owner role only

**Annotations:** `destructiveHint: true` (removes a person's access)

**Authorization errors:** Same 403-style error as `update_company_settings` if called by a non-admin.

**Data flow:**
1. Check caller has admin or owner role (from tenant context)
2. If not, return 403-style authorization error
3. Resolve the email to a user ID by querying the memberships table (filtered by `ctx.orgId`)
4. If the email doesn't match any member, return an error
5. Use Better Auth's database adapter to delete the membership record
6. The removed member's token remains valid until expiry, but on their next request, the tenant module will find no membership and refuse the call

**Result:** Removal takes effect on the next call, typically within seconds.

## Company Lifecycle

### Creating a Company

When a user signs up, Better Auth's organization plugin creates:
1. An organization record (the company)
2. A membership linking the user to that organization with the "admin" role

The server then:
1. Inserts a row in the `tenants` table with the `org_id`, default `tier: "shared"`, and `binding_name: null` (shared-tier companies use the shared Hyperdrive binding; enterprise companies get a binding name that matches an explicitly configured Hyperdrive binding in `cloudflare.config.ts`)
2. Creates an initial settings entry in KV under `org:<orgId>:settings`

### Inviting Members

**Admin-only tool:** `invite_member`

- Takes an email address (not an `orgId`, which comes from the token)
- Creates an invitation record linked to the caller's organization
- **Important limitation:** The server does not send email. An invited user must:
  1. Sign in separately (using OAuth)
  2. Accept the invitation while signed in, if their verified email matches the invitation

This limitation is documented in TENANCY.md and may be lifted in a future step or by learners extending the server.

### Switching Companies

If a user belongs to multiple companies:
- The company is chosen when the user connects to the MCP server (selected during the OAuth flow or connection setup)
- **No `switch_company` tool exists.** The company lives in the token for its entire life
- To work in a different company, the user disconnects and reconnects, selecting the other company

**Why no switching tool:**
- The company is an authentication concern, not a business-logic concern
- Taking `orgId` as tool input would create a vector for privilege escalation
- One token = one company = clear, auditable scope

### Removing Members

**Admin-only tool:** `remove_member`

- Takes the member's verified email address (not a user ID, which tools must never accept as input)
- The server resolves the user ID internally after checking the caller has admin authorization and the email matches a member of the caller's company
- Deletes the membership record from the organization
- The removed member's token remains valid until it expires, but:
  - On their next request, the tenant module queries the membership table
  - Finds no membership
  - Refuses the request

**Result:** Removal takes effect on the next call, not 10 minutes later.

### Closing a Company

When a company cancels its subscription or requests account closure:

1. **Stop all sign-ins:** Remove all memberships from the organization
2. **Delete data in every store:**
   - **Neon rows:** For shared-tier companies, `DELETE FROM <table> WHERE org_id = ?` for each business table. For dedicated databases, `DROP DATABASE` after confirming no other company uses it
   - **Workers KV:** List all keys, filter by the `org:<orgId>:` prefix, and delete each one. KV does not support bulk prefix deletion
   - **Durable Objects:** Each object instance must be deleted individually. The application must track which Durable Object IDs are associated with the company, or enumerate them if the naming pattern allows
   - **Queue messages and Workflow runs:** Messages already in a queue cannot be cancelled. The consumer must check the tenant envelope and skip work for closed companies. Workflow runs can be cancelled if the Workflow engine provides a cancellation API for active runs
3. **Record closure in audit logs:** Who requested it, when, and what was deleted
4. **Remove tenant record:** Delete the row from the `tenants` table

**Data retention:** Companies may request data exports before closure (not implemented in this step). Personal data must not be kept without a lawful basis.

### Single Sign-On (Optional)

Using Better Auth's SSO plugin, a company can link its own OIDC identity provider to its organization:

- Staff who sign in through that provider are automatically added to that company's organization
- Role assignment can be mapped from the identity provider's claims or set to a default
- This differs from step 4's OAuth (where the user signs in with Google/GitHub and picks a company) in that the identity provider itself determines company membership

**What happens when someone belongs to two companies:**
- The connection setup (OAuth authorize flow or MCP client configuration) lets the user pick which company to work in
- The token represents one company only
- To switch, the user reconnects and picks the other company

## Cross-Tenant Test Strategy

**Goal:** Prove that no tool, resource, prompt, cache, or background job can reach another company's data.

**Location:** `test/tenancy/cross-tenant.test.ts` (plus RLS data matrix and static SQL check in `test/rls-matrix.test.ts`)

**Test companies:**
- **Company A:** `shared` tier, using the shared database with RLS (`HYPERDRIVE`)
- **Company B:** `enterprise` tier, using a dedicated Neon database (`stockroom_enterprise` via `HYPERDRIVE_ENTERPRISE_ACME`)
- **Company C (for RLS tests):** `shared` tier, using the shared database with RLS (`HYPERDRIVE`)

Companies A and C are both on the shared tier and use the same database, so they test that RLS prevents cross-tenant access within the shared database. Company B tests enterprise tier isolation.

**Test cases (all must block cross-tenant access to pass the suite):**

1. **Guessed order/customer IDs (MCP tool path):** Company A calls real MCP tools (`list_orders`, `create_order`, `answer_business_question`) and cannot read or reference Company C's rows or Company B's enterprise rows
2. **Tool schema input audit (`tools/list`):** Asserts zero registered MCP tools accept `org_id`, `orgId`, `user_id`, or `userId` and no `switch_company` tool exists
3. **KV key isolation (`SETTINGS_KV`):** Company C updates settings (`USD`) via `update_company_settings` while Company A's `get_company_settings` remains `PKR`; KV keys use `tenantKey(ctx, "settings")`
4. **Enterprise tier routing (`HYPERDRIVE_ENTERPRISE_ACME`):** `resolveTenantContext` preserves `bindingName`, `withTenantDb` routes Company B (`enterprise`) to `stockroom_enterprise` while shared DB holds 0 rows for Company B, and unallowlisted binding names are rejected
5. **Query with WHERE clause removed (RLS check):** Tested against `stockroom_connector` (`NOBYPASSRLS`) in `test/rls-matrix.test.ts` and `test/tenancy/cross-tenant.test.ts` — RLS returns zero cross-tenant rows, and the AST/raw-SQL check in `test/rls-matrix.test.ts` rejects any query missing `WHERE org_id = current_setting('app.tenant_id', true)`
6. **Access after removal:** A user removed via `remove_member` calls `/mcp` with their existing valid OAuth token and receives HTTP `403` on the very next call
7. **Demoted admin attempting admin-only operations:** A demoted admin calls `update_company_settings` and `invite_member` with their existing token and receives structured `403` authorization errors
8. **Verified-email invitation acceptance (`/api/invitations/accept`):** Rejects unverified or mismatched-email accounts and accepts matching verified-email accounts into the company

**Test verification status (from `npm test` and live client testing, 2026-12-25):**

| Check | Status | Notes |
|-------|--------|-------|
| Pure unit helpers (`test/tenant/helpers.test.ts`) | PASS (12/12) | Verified KV keys, DO names, `TenantEnvelope` |
| TypeScript check (`npm run typecheck`) | PASS | Clean |
| End-to-end shared & enterprise isolation (`test/tenancy/cross-tenant.test.ts`) | PASS (6/6) | Runs with `npm test`; shared-tier and dedicated `stockroom_enterprise` isolation, KV cache, removal and demotion cases |
| RLS matrix & planted bugs (`test/rls-matrix.test.ts`) | PASS (30/30) | Verifies `stockroom_connector` (`NOBYPASSRLS`), forced RLS, `WITH CHECK (true)` bug, missing `forTenant` bug, missing `WHERE` query check |
| Live Claude & ChatGPT multi-company tests | PASS | Screenshots in this folder: `claude.png` (+ extras) and `chatgpt.png` (+ extras) |

## Tenant Helpers Reference

### tenantKey(ctx: TenantContext, ...parts: string[]): string

Builds a Workers KV key scoped to the company.

**Example:**
```typescript
const settingsKey = tenantKey(ctx, "settings")
// Returns: "org:acme-corp:settings"

const cacheKey = tenantKey(ctx, "cache", "order", orderId)
// Returns: "org:acme-corp:cache:order:12345"
```

**Rule:** Every KV key that holds company-specific data must use this helper.

### tenantObjectName(ctx: TenantContext, suffix?: string): string

Builds a Durable Object name scoped to the company and optionally the user.

**Examples:**
```typescript
const draftName = tenantObjectName(ctx)
// Returns: "org:acme-corp:user:alice-123"

const rateLimitName = tenantObjectName(ctx, "rate-limit")
// Returns: "org:acme-corp:rate-limit"
```

**Rule:** Every Durable Object ID must use this helper.

### TenantEnvelope

Type for queue messages, Workflow params, tasks, and events.

**Definition:**
```typescript
type TenantEnvelope = {
  orgId: string      // Which company the work is for
  userId: string     // Which user initiated it
  requestId: string  // Unique request ID for tracing
}
```

**Usage:**
```typescript
await env.IMPORT_QUEUE.send({
  ...tenantEnvelope,  // { orgId, userId, requestId }
  fileUrl: "...",
  rowCount: 500
})
```

**Rule in handlers:**
1. Extract the envelope from the message
2. Re-check that `userId` is still a member of `orgId` with the required role
3. If not, stop and log the reason
4. Proceed only if the check passes

## Unit Tests for Tenant Helpers

The tenant helper functions (`tenantKey`, `tenantObjectName`) and the `TenantEnvelope` type must have unit tests to verify their behavior in isolation.

**Test file location:** `test/tenant/helpers.test.ts` (12 tests)

**Required test cases:**

### tenantKey() tests

1. **Basic key generation:** Given a tenant context with `orgId: "acme-corp"`, calling `tenantKey(ctx, "settings")` returns `"org:acme-corp:settings"`
2. **Multiple parts:** Calling `tenantKey(ctx, "cache", "order", "12345")` returns `"org:acme-corp:cache:order:12345"`
3. **Empty parts array:** Calling `tenantKey(ctx)` returns `"org:acme-corp"`
4. **Special characters in orgId:** Given `orgId: "acme:corp"`, the colon is preserved: `tenantKey(ctx, "settings")` returns `"org:acme:corp:settings"`
5. **Different orgIds produce different keys:** Two contexts with different `orgId` values must produce different keys for the same parts

### tenantObjectName() tests

1. **User-scoped object:** Given `orgId: "acme-corp"` and `userId: "alice-123"`, calling `tenantObjectName(ctx)` returns `"org:acme-corp:user:alice-123"`
2. **Company-scoped object with suffix:** Calling `tenantObjectName(ctx, "rate-limit")` returns `"org:acme-corp:rate-limit"`
3. **Different users produce different names:** Two contexts with the same `orgId` but different `userId` must produce different object names when no suffix is provided
4. **Different companies produce different names:** Two contexts with different `orgId` values must produce different object names for the same suffix

### TenantEnvelope tests

1. **Type validation:** A valid envelope has `orgId`, `userId`, and `requestId` as strings
2. **Envelope spreading:** An envelope can be spread into an object: `{ ...envelope, payload: "data" }` produces an object with all four keys
3. **Envelope extraction:** Given a message object with extra fields, extracting `{ orgId, userId, requestId }` produces a valid envelope without the extra fields

**Test status:** PASS (12/12) in `test/tenant/helpers.test.ts`, run as part of `npm test`

**Why unit tests matter here:**

These helpers are security boundaries. A bug in `tenantKey` that forgets the `orgId` prefix would leak data across companies. A bug in `tenantObjectName` that uses only the suffix would let different companies share the same Durable Object. Unit tests catch these bugs before they reach integration tests or production.

## Per-Company Settings and Configuration

**Storage:**
- **Source of truth:** Neon, in a `company_settings` table with `org_id` and RLS
- **Cache:** Workers KV under `org:<orgId>:settings`, with a TTL (e.g., 5 minutes)

**Examples of per-company settings:**
- Currency (USD, EUR, GBP)
- Fiscal year start month
- Sales threshold for alerts
- Feature flags (which MCP tools are enabled for this company)

**Update flow:**
1. Admin calls `update_company_settings` tool
2. Server checks caller has admin role
3. Server writes to Neon
4. Server clears the KV cache entry
5. Next read fetches from Neon and repopulates the cache

**Why cache in KV:**
- Settings are read on every request (for currency formatting, feature flags)
- Neon queries add latency; KV is sub-millisecond
- Settings rarely change, so a 5-minute TTL is acceptable

## Migration Strategy

**Requirement:** Shared and dedicated databases must stay in sync.

**Script:** `npm run db:migrate:all` (`scripts/migrate-all-tenants.ts`)

**Behavior:**
1. Apply pending migrations to the shared database
2. Query the `tenants` table for all `enterprise` tier companies
3. For each dedicated database, apply the same migrations
4. Log results for each database (success, already applied, or error)
5. Fail the script if any database cannot be migrated

**CI integration:** Migrations run in a deploy step before the new Worker version goes live, ensuring no code expects a schema that doesn't exist yet.

## Security Boundaries Enforced

| Boundary | Enforcement |
|----------|-------------|
| Company in token | Verified by Better Auth; `orgId` extracted from verified authentication token |
| Membership check | Queried from database on every request; no caching of membership |
| Role check | Queried from database on every request; role in token is not trusted alone |
| Row-level security | PostgreSQL RLS policies on every business table; connector role has no `BYPASSRLS` |
| Tool input | No tool accepts `orgId` or `userId` as input |
| KV isolation | Every key uses `tenantKey()` helper |
| Durable Object isolation | Every object name uses `tenantObjectName()` helper |
| Background work | Every message carries `TenantEnvelope`; rights re-checked before each write |
| Cache scope | Results depending on caller return `cacheScope: "private"` |
| Elicitation | `requestState` is HMAC-sealed and bound to `orgId` + `userId` |

## Limitations and Trade-offs

### Intended Security Properties

This architecture is designed to provide the following security properties, which must be verified through implementation and testing:

- **Logical isolation:** No tool call, query, or background job should be able to access another company's data through the application layer
- **Defense in depth:** Even if a tool forgets its `WHERE` clause, RLS should block the query
- **Immediate revocation:** Removed members and demoted admins should lose access on their next request

**These properties depend on correct implementation of every component.** The cross-tenant and RLS test suites (`test/tenancy/cross-tenant.test.ts`, `test/rls-matrix.test.ts`) verify that isolation holds in practice, including planted bugs that the tests catch.

### What This Architecture Does NOT Guarantee

- **Elimination of all shared infrastructure contention:** Dedicated databases reduce tenant-level contention at the database layer, but databases typically share underlying infrastructure (storage clusters, network paths, control plane). The degree of isolation depends on the specific Neon configuration and service tier
- **Automatic compliance:** Database-level separation provides one component of compliance. Full compliance also depends on access controls, encryption (in transit and at rest), audit logs, data residency, breach notification procedures, and business processes
- **Protection against infrastructure outages:** If the shared Neon database or Hyperdrive goes down, all shared-tier companies are affected together
- **Cost savings for heavy users on shared tier:** Noisy neighbours on shared tier can still affect each other. The mitigation is per-company rate limits and moving heavy users to the dedicated tier

### Known Gaps (Planned for Future Steps)

- **Email for invitations:** Invited members currently must sign in separately and accept manually. Email integration (e.g., via Resend or SendGrid) is planned but not in this step.
- **Audit log per-company export:** Audit logs currently span all companies. A per-company export tool is planned.
- **Automated tier migration:** Moving a company from shared to dedicated (or vice versa) currently requires manual database setup. Automation is planned.
- **Multi-region data residency:** All data currently lives in one Neon region. Multi-region support for companies with data residency requirements is planned.

## Related Documentation

- [Step 06 README](../step-06-neon-production/README.md): Row-level security and Hyperdrive setup
- [Step 08 README](../step-08-semantic-search-pgvector/README.md): Tenant-scoped search with pgvector
- [Step 10 README](../step-10-skills-over-mcp/README.md): Per-company skills
- [Step 11 README](../step-11-durable-objects/README.md): Tenant-scoped Durable Objects
- [Step 12 README](../step-12-queues/README.md): Tenant envelope in queue messages
- [Step 16 README](../step-16-security-hardening/README.md): Threat model and elicitation binding
- [Book: Chapter 18, Securing Connectors](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/)
- [Book: Chapter 19, Business Data and Retrieval](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/)

---

**Last updated:** 2026-12-25
**Next review:** After Step 08 adds tenant-scoped semantic search
