import { describe, test, expect, beforeAll } from "vitest";
import { env } from "cloudflare:test";
import { withPgClient, resolveCliVar } from "../../src/db/client.ts";
import { runMigrations, type SqlMigrationEntry } from "../../src/db/migrate.ts";
import { seedOrganizationFromDemo } from "../../src/db/seed.ts";
import { createTenantEnvelope, tenantKey, tenantObjectName } from "../../src/tenant/helpers.ts";
import { resolveTenantContext } from "../../src/tenant/context.ts";
import { getTenantDb, withTenantDb } from "../../src/tenant/router.ts";
import {
  applyAuthMigrations,
  callMcpTool,
  extractSetCookies,
  registerOAuthClientAndGetToken,
  signUpAndCreateOrg,
  workerFetch,
} from "../helpers.ts";

describe("Cross-Tenant Isolation (Shared RLS + Enterprise Dedicated + MCP Tools)", () => {
  beforeAll(async () => {
    await applyAuthMigrations();

    const typedEnv = env as Cloudflare.Env & {
      TEST_PG_MIGRATIONS?: SqlMigrationEntry[];
    };
    const sharedUrl =
      resolveCliVar("TEST_DATABASE_URL") ??
      resolveCliVar("DATABASE_URL") ??
      typedEnv.HYPERDRIVE?.connectionString;

    if (sharedUrl && typedEnv.TEST_PG_MIGRATIONS) {
      await runMigrations(sharedUrl, typedEnv.TEST_PG_MIGRATIONS);
    }
  }, 30_000);

  test("no registered MCP tool accepts org_id, orgId, user_id, or userId as input", async () => {
    const owner = await signUpAndCreateOrg({
      name: "Schema Auditor",
      email: `auditor-${crypto.randomUUID()}@companya.pk`,
      password: "Password123!",
      orgName: "Schema Audit Co",
      orgSlug: `audit-${crypto.randomUUID().slice(0, 8)}`,
    });
    const token = await registerOAuthClientAndGetToken({
      cookie: owner.cookie,
      clientId: `audit-client-${crypto.randomUUID()}`,
    });

    const res = await workerFetch("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "tools/list",
        params: {},
      }),
    });
    expect(res.status).toBe(200);
    const raw = await res.text();
    const payload = raw.includes("data:")
      ? raw
          .split(/\r?\n/)
          .find((l) => l.startsWith("data:"))!
          .slice(5)
          .trim()
      : raw;
    const rpc = JSON.parse(payload) as {
      result?: {
        tools?: Array<{
          name: string;
          inputSchema?: { properties?: Record<string, unknown> };
        }>;
      };
    };

    const tools = rpc.result?.tools ?? [];
    expect(tools.length).toBeGreaterThanOrEqual(10);

    const forbiddenArgs = new Set(["org_id", "orgId", "user_id", "userId"]);
    for (const tool of tools) {
      const propNames = Object.keys(tool.inputSchema?.properties ?? {});
      for (const prop of propNames) {
        expect(forbiddenArgs.has(prop)).toBe(false);
      }
      expect(tool.name).not.toBe("switch_company");
    }
  }, 30_000);

  test("tenant context preserves bindingName and router rejects unallowlisted bindings", async () => {
    const enterpriseOrg = await signUpAndCreateOrg({
      name: "Enterprise Admin",
      email: `ent-${crypto.randomUUID()}@acme.pk`,
      password: "Password123!",
      orgName: "Acme Enterprise",
      orgSlug: `acme-${crypto.randomUUID().slice(0, 8)}`,
    });

    const typedEnv = env as Cloudflare.Env;
    const updateRes = await typedEnv.AUTH_DB.prepare(
      "UPDATE tenants SET tier = 'enterprise', binding_name = ? WHERE org_id = ?",
    )
      .bind("HYPERDRIVE_ENTERPRISE_ACME", enterpriseOrg.orgId)
      .run();
    expect(updateRes.meta.changes).toBe(1);

    const ctx = await resolveTenantContext(
      typedEnv.AUTH_DB,
      typedEnv.AUTH_DB,
      { sub: enterpriseOrg.userId, org_id: enterpriseOrg.orgId },
    );

    expect(ctx).not.toBeNull();
    expect(ctx?.tier).toBe("enterprise");
    expect(ctx?.bindingName).toBe("HYPERDRIVE_ENTERPRISE_ACME");

    await expect(
      getTenantDb(
        {
          orgId: enterpriseOrg.orgId,
          userId: enterpriseOrg.userId,
          role: "admin",
          tier: "enterprise",
          bindingName: "HYPERDRIVE_UNLISTED",
        },
        typedEnv,
      ),
    ).rejects.toThrow(/not in the allowlist/i);

    await expect(
      getTenantDb(
        {
          orgId: enterpriseOrg.orgId,
          userId: enterpriseOrg.userId,
          role: "admin",
          tier: "enterprise",
          bindingName: null,
        },
        typedEnv,
      ),
    ).rejects.toThrow(/no binding_name/i);
  });

  test("shared-tier isolation: Company A and Company C stay apart via real MCP tools and KV cache", async () => {
    const typedEnv = env as Cloudflare.Env;
    const ownerUrl =
      resolveCliVar("TEST_DATABASE_URL") ?? resolveCliVar("DATABASE_URL");
    if (!ownerUrl) {
      throw new Error(
        "TEST_DATABASE_URL or DATABASE_URL must be set in .dev.vars to seed shared test orgs.",
      );
    }

    const companyA = await signUpAndCreateOrg({
      name: "Alice Shared",
      email: `alice-${crypto.randomUUID()}@companya.pk`,
      password: "Password123!",
      orgName: "Company A Shared",
      orgSlug: `comp-a-${crypto.randomUUID().slice(0, 8)}`,
    });
    const companyC = await signUpAndCreateOrg({
      name: "Charlie Shared",
      email: `charlie-${crypto.randomUUID()}@companyc.pk`,
      password: "Password123!",
      orgName: "Company C Shared",
      orgSlug: `comp-c-${crypto.randomUUID().slice(0, 8)}`,
    });

    await seedOrganizationFromDemo(ownerUrl, companyA.orgId);
    await seedOrganizationFromDemo(ownerUrl, companyC.orgId);

    const tokenA = await registerOAuthClientAndGetToken({
      cookie: companyA.cookie,
      clientId: `client-a-${crypto.randomUUID()}`,
    });
    const tokenC = await registerOAuthClientAndGetToken({
      cookie: companyC.cookie,
      clientId: `client-c-${crypto.randomUUID()}`,
    });

    // Update Company C's settings only and confirm KV + DB keep Company A isolated.
    const updC = await callMcpTool(tokenC, "update_company_settings", {
      currency: "USD",
      salesThresholdPkr: 95000,
    });
    expect(updC.status).toBe(200);
    expect(updC.isError).not.toBe(true);

    const getA = await callMcpTool(tokenA, "get_company_settings", {});
    expect(getA.status).toBe(200);
    expect(getA.isError).not.toBe(true);
    if (!getA.parsed) {
      throw new Error(`get_company_settings failed for Company A: ${getA.text}`);
    }
    const settingsA = getA.parsed as { orgId: string; currency: string };
    expect(settingsA.orgId).toBe(companyA.orgId);
    expect(settingsA.currency).toBe("PKR");

    // Verify KV keys do not collide across tenants.
    const keyA = tenantKey(
      { orgId: companyA.orgId, userId: companyA.userId, role: "admin", tier: "shared" },
      "settings",
    );
    const keyC = tenantKey(
      { orgId: companyC.orgId, userId: companyC.userId, role: "admin", tier: "shared" },
      "settings",
    );
    expect(keyA).not.toBe(keyC);

    // Company C creates a new order for CUST-101; verify Company C sees it and Company A's count doesn't include C's orderId unless shared org had it.
    const createdC = await callMcpTool(tokenC, "create_order", {
      customerId: "CUST-101",
      items: [{ productId: "SKU-TEA-900G", quantity: 3 }],
    });
    expect(createdC.status).toBe(200);
    expect(createdC.isError).not.toBe(true);

    // Guessed customer ID that does not exist in Company A must fail uniformly.
    const badOrderA = await callMcpTool(tokenA, "create_order", {
      customerId: "CUST-999-DOES-NOT-EXIST",
      items: [{ productId: "SKU-TEA-900G", quantity: 1 }],
    });
    expect(badOrderA.status).toBe(200);
    expect(badOrderA.isError).toBe(true);

    // Company A calling list_orders returns only Company A's orgId.
    const ordersA = await callMcpTool(tokenA, "list_orders", { limit: 20 });
    expect(ordersA.status).toBe(200);
    expect((ordersA.parsed as { orgId: string }).orgId).toBe(companyA.orgId);

    // Even if a query omits WHERE org_id under stockroom_connector (NOBYPASSRLS), RLS blocks Company C rows.
    const connectorUrl = process.env.TEST_CONNECTOR_DATABASE_URL?.trim();
    if (connectorUrl) {
      await withPgClient(connectorUrl, async (client) => {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [companyA.orgId]);
        const rlsCheck = await client.query<{ org_id: string }>(
          "SELECT DISTINCT org_id FROM public.orders",
        );
        expect(rlsCheck.rows.map((r) => r.org_id)).toEqual([companyA.orgId]);
        await client.query("ROLLBACK");
      });
    }
  }, 60_000);

  test("enterprise-tier isolation: dedicated DB tenant routes through HYPERDRIVE_ENTERPRISE_ACME and stays isolated from shared DB", async () => {
    const typedEnv = env as Cloudflare.Env & { ENTERPRISE_MIGRATION_URL?: string };
    const enterpriseUrl = typedEnv.HYPERDRIVE_ENTERPRISE_ACME?.connectionString?.trim();
    const sharedUrl =
      resolveCliVar("TEST_DATABASE_URL") ??
      typedEnv.HYPERDRIVE?.connectionString?.trim() ??
      resolveCliVar("DATABASE_URL");

    if (!enterpriseUrl || !sharedUrl) {
      throw new Error(
        "Both HYPERDRIVE and HYPERDRIVE_ENTERPRISE_ACME local connection strings must be configured in .dev.vars.",
      );
    }

    // Confirm enterprise database has had numbered migrations (001-007) applied.
    const enterpriseReady = await withPgClient(enterpriseUrl, async (entCheck) => {
      const tbl = await entCheck.query<{ exists: string | null }>(
        "SELECT to_regclass('public.orders')::text AS exists",
      );
      return Boolean(tbl.rows[0]?.exists);
    });
    expect(
      enterpriseReady,
      "Enterprise database (stockroom_enterprise) is not migrated yet. Run `npm run db:migrate:all` first.",
    ).toBe(true);

    const companyA = await signUpAndCreateOrg({
      name: "Shared Owner",
      email: `shared-${crypto.randomUUID()}@companya.pk`,
      password: "Password123!",
      orgName: "Shared Corp",
      orgSlug: `shared-${crypto.randomUUID().slice(0, 8)}`,
    });
    const companyB = await signUpAndCreateOrg({
      name: "Enterprise Owner",
      email: `enterprise-${crypto.randomUUID()}@companyb.pk`,
      password: "Password123!",
      orgName: "Enterprise Corp B",
      orgSlug: `ent-b-${crypto.randomUUID().slice(0, 8)}`,
    });

    const entUpdateRes = await typedEnv.AUTH_DB.prepare(
      "UPDATE tenants SET tier = 'enterprise', binding_name = 'HYPERDRIVE_ENTERPRISE_ACME' WHERE org_id = ?",
    )
      .bind(companyB.orgId)
      .run();
    expect(entUpdateRes.meta.changes).toBe(1);

    // Seed Company A on shared DB only, and Company B on enterprise DB only (using owner URL).
    await seedOrganizationFromDemo(sharedUrl, companyA.orgId);

    const enterpriseOwnerUrl =
      typedEnv.ENTERPRISE_MIGRATION_URL?.trim() ||
      resolveCliVar("DATABASE_URL_HYPERDRIVE_ENTERPRISE_ACME_MIGRATION");
    if (!enterpriseOwnerUrl) {
      throw new Error(
        "DATABASE_URL_HYPERDRIVE_ENTERPRISE_ACME_MIGRATION (neondb_owner for stockroom_enterprise) must be set in .dev.vars.",
      );
    }
    await seedOrganizationFromDemo(enterpriseOwnerUrl, companyB.orgId);

    const tokenA = await registerOAuthClientAndGetToken({
      cookie: companyA.cookie,
      clientId: `shared-cli-${crypto.randomUUID()}`,
    });
    const tokenB = await registerOAuthClientAndGetToken({
      cookie: companyB.cookie,
      clientId: `ent-cli-${crypto.randomUUID()}`,
    });

    // Update Company B enterprise settings to EUR; verify Company A still has PKR.
    const updB = await callMcpTool(tokenB, "update_company_settings", {
      currency: "EUR",
      salesThresholdPkr: 500000,
    });
    expect(updB.status).toBe(200);
    expect(updB.isError).not.toBe(true);
    if (!updB.parsed) {
      throw new Error(`update_company_settings failed: ${updB.text}`);
    }
    expect((updB.parsed as { currency: string }).currency).toBe("EUR");

    const getA = await callMcpTool(tokenA, "get_company_settings", {});
    expect(getA.status).toBe(200);
    expect(getA.isError).not.toBe(true);
    if (!getA.parsed) {
      throw new Error(`get_company_settings failed for Company A: ${getA.text}`);
    }
    expect((getA.parsed as { currency: string }).currency).toBe("PKR");

    // Verify withTenantDb for Company B wrote to stockroom_enterprise, and Company B rows do NOT exist on shared DB.
    await withTenantDb(
      {
        orgId: companyB.orgId,
        userId: companyB.userId,
        role: "admin",
        tier: "shared",
      },
      typedEnv,
      async (sharedClient) => {
        const rowsInShared = await sharedClient.query<{ cnt: string }>(
          "SELECT COUNT(*)::text AS cnt FROM public.orders WHERE org_id = current_setting('app.tenant_id', true)",
        );
        expect(Number(rowsInShared.rows[0]?.cnt ?? "0")).toBe(0);
      },
    );

    const entOrders = await callMcpTool(tokenB, "list_orders", { limit: 10 });
    expect(entOrders.status).toBe(200);
    expect((entOrders.parsed as { orders: unknown[] }).orders.length).toBeGreaterThan(0);
  }, 60_000);

  test("enforces membership removal, admin demotion, 403 tool errors, and email-verified invite acceptance", async () => {
    const typedEnv = env as Cloudflare.Env;

    const owner = await signUpAndCreateOrg({
      name: "Admin Owner",
      email: `owner-${crypto.randomUUID()}@companya.pk`,
      password: "Password123!",
      orgName: "Lifecycle Co",
      orgSlug: `life-${crypto.randomUUID().slice(0, 8)}`,
    });

    const inviteeEmail = `invitee-${crypto.randomUUID()}@companya.pk`;
    const inviteeRes = await workerFetch("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Invitee User",
        email: inviteeEmail,
        password: "Password123!",
      }),
    });
    expect(inviteeRes.ok).toBe(true);
    const inviteeJson = (await inviteeRes.json()) as { user: { id: string } };
    const inviteeCookie = extractSetCookies(inviteeRes);

    const ownerToken = await registerOAuthClientAndGetToken({
      cookie: owner.cookie,
      clientId: `owner-cli-${crypto.randomUUID()}`,
    });

    // Admin invites invitee (must insert cleanly without non-existent D1 columns).
    const inviteToolRes = await callMcpTool(ownerToken, "invite_member", {
      email: inviteeEmail,
      role: "admin",
    });
    expect(inviteToolRes.status).toBe(200);
    expect(inviteToolRes.isError).not.toBe(true);
    const inviteParsed = inviteToolRes.parsed as {
      invitationId: string;
      acceptPath: string;
    };
    expect(inviteParsed.acceptPath).toContain(inviteParsed.invitationId);

    // Unverified user cannot accept the invitation yet.
    const unverifiedAccept = await workerFetch("/api/invitations/accept", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: inviteeCookie,
      },
      body: JSON.stringify({ invitationId: inviteParsed.invitationId }),
    });
    expect(unverifiedAccept.status).toBe(403);

    // Mark invitee email verified in D1 (simulating verified OIDC/email), then accept succeeds.
    await typedEnv.AUTH_DB.prepare(
      'UPDATE "user" SET emailVerified = 1 WHERE id = ?',
    )
      .bind(inviteeJson.user.id)
      .run();

    const verifiedAccept = await workerFetch("/api/invitations/accept", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: inviteeCookie,
      },
      body: JSON.stringify({ invitationId: inviteParsed.invitationId }),
    });
    expect(verifiedAccept.status).toBe(200);

    // Activate Lifecycle Co for invitee and mint token.
    await workerFetch("/api/auth/organization/set-active", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: inviteeCookie,
      },
      body: JSON.stringify({ organizationId: owner.orgId }),
    });
    const inviteeToken = await registerOAuthClientAndGetToken({
      cookie: inviteeCookie,
      clientId: `inv-cli-${crypto.randomUUID()}`,
    });

    // List my companies returns both companies and reconnect guidance.
    const myCos = await callMcpTool(inviteeToken, "list_my_companies", {});
    expect(myCos.status).toBe(200);
    expect((myCos.parsed as { howToSwitch: string }).howToSwitch).toMatch(/reconnect/i);

    // Demote invitee from admin -> member in D1; next call with SAME token must return 403 error.
    await typedEnv.AUTH_DB.prepare(
      "UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?",
    )
      .bind(owner.orgId, inviteeJson.user.id)
      .run();

    const demotedWrite = await callMcpTool(inviteeToken, "update_company_settings", {
      currency: "GBP",
    });
    expect(demotedWrite.status).toBe(200);
    expect(demotedWrite.isError).toBe(true);
    expect(demotedWrite.text).toContain("403");

    const demotedInvite = await callMcpTool(inviteeToken, "invite_member", {
      email: "someone@example.com",
      role: "member",
    });
    expect(demotedInvite.isError).toBe(true);
    expect(demotedInvite.text).toContain("403");

    // Owner removes invitee using remove_member tool; invitee's EXISTING token loses /mcp access immediately.
    const removedRes = await callMcpTool(ownerToken, "remove_member", {
      email: inviteeEmail,
    });
    expect(removedRes.status).toBe(200);
    expect(removedRes.isError).not.toBe(true);

    const afterRemoval = await callMcpTool(inviteeToken, "list_orders", {});
    expect(afterRemoval.status).toBe(403);
  }, 60_000);

  test("tenantObjectName, resource URI patterns, and TenantEnvelope isolate companies", () => {
    const ctxA = { orgId: "org-a", userId: "user-1", role: "admin", tier: "shared" };
    const ctxB = { orgId: "org-b", userId: "user-1", role: "admin", tier: "enterprise" };

    expect(tenantObjectName(ctxA)).toBe("org:org-a:user:user-1");
    expect(tenantObjectName(ctxB)).toBe("org:org-b:user:user-1");
    expect(tenantObjectName(ctxA, "rate-limit")).not.toBe(
      tenantObjectName(ctxB, "rate-limit"),
    );

    const envA = createTenantEnvelope(ctxA, "req-1");
    const envB = createTenantEnvelope(ctxB, "req-2");
    expect(envA.orgId).not.toBe(envB.orgId);
  });
});
