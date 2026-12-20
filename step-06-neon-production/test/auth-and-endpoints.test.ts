import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { createCimdResourceFetcher } from "../src/cimd-fetch.ts";
import {
  applyAuthMigrations,
  callMcpTool,
  extractSetCookies,
  registerOAuthClientAndGetToken,
  signUpAndCreateOrg,
  workerFetch,
} from "./helpers.ts";

describe("Step 05 auth, discovery, CIMD guard, and company RBAC", () => {
  beforeEach(async () => {
    await applyAuthMigrations();
  });

  it("serves health info and RFC 9728 protected resource metadata", async () => {
    const rootRes = await workerFetch("/");
    expect(rootRes.status).toBe(200);
    const rootJson = (await rootRes.json()) as { ok: boolean; service: string };
    expect(rootJson.ok).toBe(true);
    expect(rootJson.service).toBe("learn-mcp-step-06");

    const prmRes = await workerFetch(
      "/.well-known/oauth-protected-resource/mcp",
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      scopes_supported: string[];
    };
    expect(prm.resource).toBe("http://127.0.0.1:8787/mcp");
    expect(prm.scopes_supported).toContain("sales:read");
  });

  it("challenges unauthenticated /mcp requests with 401 WWW-Authenticate", async () => {
    const res = await workerFetch("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
    expect(wwwAuth).toContain(
      "/.well-known/oauth-protected-resource/mcp",
    );
  });

  it("rejects removed organization members live from D1 even with a valid token", async () => {
    const owner = await signUpAndCreateOrg({
      name: "Ali Raza",
      email: `ali-${crypto.randomUUID()}@karachifoods.pk`,
      password: "Password123!",
      orgName: "Karachi Foods",
      orgSlug: `karachi-${crypto.randomUUID().slice(0, 8)}`,
    });

    const token = await registerOAuthClientAndGetToken({
      cookie: owner.cookie,
      clientId: `client-${crypto.randomUUID()}`,
    });

    const typedEnv = env as Cloudflare.Env;
    await typedEnv.AUTH_DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = ?",
    )
      .bind(owner.orgId, owner.userId)
      .run();

    const mcpRes = await callMcpTool(token, "list_company_members", {});
    expect(mcpRes.status).toBe(403);
  });

  it("enforces owner/admin role and org isolation on list_company_members", async () => {
    const owner = await signUpAndCreateOrg({
      name: "Sara Khan",
      email: `sara-${crypto.randomUUID()}@lahoretraders.pk`,
      password: "Password123!",
      orgName: "Lahore Traders",
      orgSlug: `lahore-${crypto.randomUUID().slice(0, 8)}`,
    });

    const staffRes = await workerFetch("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Bilal Ahmed",
        email: `bilal-${crypto.randomUUID()}@lahoretraders.pk`,
        password: "Password123!",
      }),
    });
    expect(staffRes.ok).toBe(true);
    const staffJson = (await staffRes.json()) as { user: { id: string } };
    const staffCookie = extractSetCookies(staffRes);

    const typedEnv = env as Cloudflare.Env;
    await typedEnv.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        owner.orgId,
        staffJson.user.id,
        "member",
        Date.now(),
      )
      .run();

    const setActiveRes = await workerFetch("/api/auth/organization/set-active", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: staffCookie,
      },
      body: JSON.stringify({ organizationId: owner.orgId }),
    });
    expect(setActiveRes.ok).toBe(true);

    const staffToken = await registerOAuthClientAndGetToken({
      cookie: staffCookie,
      clientId: `staff-client-${crypto.randomUUID()}`,
    });
    const denied = await callMcpTool(staffToken, "list_company_members", {});
    expect(denied.status).toBe(200);
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain("Forbidden");

    const ownerToken = await registerOAuthClientAndGetToken({
      cookie: owner.cookie,
      clientId: `owner-client-${crypto.randomUUID()}`,
    });
    const allowed = await callMcpTool(ownerToken, "list_company_members", {});
    expect(allowed.status).toBe(200);
    expect(allowed.isError).not.toBe(true);
    const body = allowed.parsed as {
      orgId: string;
      members: Array<{ userId: string; role: string }>;
    };
    expect(body.orgId).toBe(owner.orgId);
    expect(body.members.map((m) => m.userId)).toContain(staffJson.user.id);
  });

  it("blocks CIMD SSRF redirects and loopback/private URLs while allowing 304", async () => {
    const redirectFetch = createCimdResourceFetcher(async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://internal.example.com" },
      }),
    );
    await expect(
      redirectFetch("https://client.example.com/oauth.json"),
    ).rejects.toThrow(/redirect/i);

    const notModifiedFetch = createCimdResourceFetcher(async () =>
      new Response(null, { status: 304 }),
    );
    const res304 = await notModifiedFetch("https://client.example.com/oauth.json");
    expect(res304.status).toBe(304);

    await expect(
      notModifiedFetch("http://client.example.com/oauth.json"),
    ).rejects.toThrow(/HTTPS/i);
    await expect(
      notModifiedFetch("https://169.254.169.254/latest/meta-data"),
    ).rejects.toThrow(/publicly routable/i);
  });
});
