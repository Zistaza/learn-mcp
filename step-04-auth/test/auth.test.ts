/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createCimdResourceFetcher } from "../src/cimd-fetch";
import { noteKey } from "../src/server";

type JsonRpcResponse = {
  jsonrpc: string;
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

function mergeCookies(existing: string, response: Response): string {
  const map = new Map<string, string>();
  for (const part of existing.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) map.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  const setCookies = response.headers.getSetCookie
    ? response.headers.getSetCookie()
    : [];
  for (const header of setCookies) {
    const pair = header.split(";")[0]?.trim();
    if (!pair) continue;
    const eq = pair.indexOf("=");
    if (eq > 0) map.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return { verifier, challenge };
}

async function signUpAndGetToken(params: {
  name: string;
  email: string;
  password: string;
  organizationId?: string;
}): Promise<{ accessToken: string; userId: string; orgId: string }> {
  let cookies = "";

  // 1. Register an OAuth client via DCR fallback.
  const regRes = await SELF.fetch(
    "http://127.0.0.1:8787/api/auth/oauth2/register",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Test MCP Client",
        redirect_uris: ["http://127.0.0.1:9999/callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    },
  );
  expect(regRes.status).toBe(201);
  const regJson = (await regRes.json()) as { client_id: string };

  // 2. Sign up the user (creates a personal company + admin membership via databaseHooks).
  const signupRes = await SELF.fetch(
    "http://127.0.0.1:8787/api/auth/sign-up/email",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: params.name,
        email: params.email,
        password: params.password,
      }),
    },
  );
  expect(signupRes.status).toBe(200);
  cookies = mergeCookies(cookies, signupRes);
  const signupJson = (await signupRes.json()) as { user: { id: string } };
  const userId = signupJson.user.id;

  // Optionally switch active organization if caller provided one.
  if (params.organizationId) {
    const setActiveRes = await SELF.fetch(
      "http://127.0.0.1:8787/api/auth/organization/set-active",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://127.0.0.1:8787",
          Cookie: cookies,
        },
        body: JSON.stringify({ organizationId: params.organizationId }),
      },
    );
    expect(setActiveRes.status).toBe(200);
    cookies = mergeCookies(cookies, setActiveRes);
  }

  // 3. Start OAuth authorize with PKCE + RFC 8707 resource.
  const { verifier, challenge } = await pkcePair();
  const authUrl = new URL("http://127.0.0.1:8787/api/auth/oauth2/authorize");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", regJson.client_id);
  authUrl.searchParams.set("redirect_uri", "http://127.0.0.1:9999/callback");
  authUrl.searchParams.set("scope", "openid profile email notes:read notes:write");
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", "test-state");
  authUrl.searchParams.set("resource", "http://127.0.0.1:8787/mcp");

  const authRes = await SELF.fetch(authUrl.toString(), {
    method: "GET",
    headers: { Cookie: cookies },
    redirect: "manual",
  });
  expect(authRes.status).toBe(302);
  cookies = mergeCookies(cookies, authRes);
  const consentLocation = authRes.headers.get("location") ?? "";
  expect(consentLocation).toContain("/consent?");
  const consentQuery = new URL(consentLocation, "http://127.0.0.1:8787").search.slice(1);

  // 4. Approve consent.
  const consentRes = await SELF.fetch(
    "http://127.0.0.1:8787/api/auth/oauth2/consent",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:8787",
        Cookie: cookies,
      },
      body: JSON.stringify({ accept: true, oauth_query: consentQuery }),
    },
  );
  expect(consentRes.status).toBe(200);
  const consentJson = (await consentRes.json()) as { url: string };
  const callbackUrl = new URL(consentJson.url);
  const code = callbackUrl.searchParams.get("code");
  expect(code).toBeTruthy();

  // 5. Exchange authorization code for JWT access token.
  const tokenBody = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: regJson.client_id,
    code: code!,
    code_verifier: verifier,
    redirect_uri: "http://127.0.0.1:9999/callback",
    resource: "http://127.0.0.1:8787/mcp",
  });
  const tokenRes = await SELF.fetch(
    "http://127.0.0.1:8787/api/auth/oauth2/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: tokenBody.toString(),
    },
  );
  expect(tokenRes.status).toBe(200);
  const tokenJson = (await tokenRes.json()) as { access_token: string };

  const memberRow = await env.AUTH_DB.prepare(
    "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
  )
    .bind(userId)
    .first<{ organizationId: string }>();
  expect(memberRow?.organizationId).toBeTruthy();

  return {
    accessToken: tokenJson.access_token,
    userId,
    orgId: params.organizationId ?? memberRow!.organizationId,
  };
}

async function mcpCall(
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; headers: Headers; body: JsonRpcResponse }> {
  const headers: Record<string, string> = {
    Host: "127.0.0.1:8787",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await SELF.fetch("http://127.0.0.1:8787/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });

  const text = await res.text();
  let parsed: JsonRpcResponse;
  if (res.headers.get("content-type")?.includes("text/event-stream")) {
    const dataLine = text
      .split("\n")
      .find((line) => line.startsWith("data: "));
    parsed = JSON.parse(dataLine ? dataLine.slice(6) : "{}");
  } else {
    parsed = JSON.parse(text || "{}");
  }
  return { status: res.status, headers: res.headers, body: parsed };
}

beforeAll(async () => {
  const testEnv = env as unknown as {
    TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
  };
  await applyD1Migrations(env.AUTH_DB, testEnv.TEST_MIGRATIONS);
});

describe("Step 04: OAuth discovery and unauthorized handling", () => {
  it("returns 401 with WWW-Authenticate resource_metadata when /mcp has no token", async () => {
    const res = await mcpCall(null, "tools/list");
    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
    expect(wwwAuth).toContain("resource_metadata=");
  });

  it("rejects tampered or wrong-audience bearer tokens with 401", async () => {
    const res = await mcpCall("invalid.jwt.token", "tools/list");
    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("invalid_token");
  });

  it("publishes protected resource metadata and authorization server metadata (CIMD + DCR fallback)", async () => {
    const prmRes = await SELF.fetch(
      "http://127.0.0.1:8787/.well-known/oauth-protected-resource/mcp",
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prm.resource).toBe("http://127.0.0.1:8787/mcp");
    expect(prm.authorization_servers).toEqual(["http://127.0.0.1:8787/api/auth"]);

    const asRes = await SELF.fetch(
      "http://127.0.0.1:8787/.well-known/oauth-authorization-server/api/auth",
    );
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      client_id_metadata_document_supported?: boolean;
      registration_endpoint?: string;
    };
    expect(asMeta.client_id_metadata_document_supported).toBe(true);
    expect(asMeta.registration_endpoint).toContain("/oauth2/register");
  });
});

describe("Step 04: CIMD fetcher security", () => {
  it.each([301, 302, 303, 307, 308])(
    "refuses HTTP %i redirects when fetching Client ID Metadata Documents",
    async (status) => {
      const fetcher = createCimdResourceFetcher(
        async () =>
          new Response(null, {
            status,
            headers: { Location: "https://evil.example/client.json" },
          }),
      );

      await expect(
        fetcher("https://chatgpt.com/oauth/client.json"),
      ).rejects.toThrow(/refused HTTP redirect/i);
    },
  );

  it("lets 304 Not Modified through for If-None-Match revalidation", async () => {
    const fetcher = createCimdResourceFetcher(
      async () =>
        new Response(null, {
          status: 304,
          headers: { ETag: '"v1"' },
        }),
    );

    const res = await fetcher("https://chatgpt.com/oauth/client.json", {
      headers: { "If-None-Match": '"v1"' },
    });
    expect(res.status).toBe(304);
  });

  it("rejects non-HTTPS and private/loopback hosts", async () => {
    const fetcher = createCimdResourceFetcher(
      async () => new Response("{}", { status: 200 }),
    );
    await expect(
      fetcher("http://chatgpt.com/oauth/client.json"),
    ).rejects.toThrow(/HTTPS/i);
    await expect(fetcher("https://127.0.0.1/client.json")).rejects.toThrow(
      /not publicly routable/i,
    );
    await expect(
      fetcher("https://169.254.169.254/latest/meta-data/"),
    ).rejects.toThrow(/not publicly routable/i);
  });
});

describe("Step 04: Per-user notes isolation and admin role checks", () => {
  it("isolates notes per company and user and enforces admin-only list_company_members", async () => {
    const alice = await signUpAndGetToken({
      name: "Alice Khan",
      email: `alice-${crypto.randomUUID()}@example.com`,
      password: "Password123!",
    });

    const bob = await signUpAndGetToken({
      name: "Bob Tariq",
      email: `bob-${crypto.randomUUID()}@example.com`,
      password: "Password123!",
    });

    // Alice creates a note -> stored under org:<aliceOrg>:user:<aliceId>:note:<noteId>.
    const createRes = await mcpCall(alice.accessToken, "tools/call", {
      name: "create_note",
      arguments: {
        customer: "Karachi Foods",
        content: "Needs updated price list on Friday",
      },
    });
    expect(createRes.status).toBe(200);
    const createdStructured = createRes.body.result?.structuredContent as {
      note: { id: string };
    };
    const aliceNoteId = createdStructured.note.id;
    const expectedKey = noteKey(alice.orgId, alice.userId, aliceNoteId);
    expect(await env.NOTES.get(expectedKey)).toBeTruthy();

    // Bob cannot list, get, delete, or read Alice's note even with its exact ID.
    const bobList = await mcpCall(bob.accessToken, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    expect(
      (bobList.body.result?.structuredContent as { count: number }).count,
    ).toBe(0);

    const bobGet = await mcpCall(bob.accessToken, "tools/call", {
      name: "get_note",
      arguments: { id: aliceNoteId },
    });
    expect(bobGet.body.result?.isError).toBe(true);

    const bobDelete = await mcpCall(bob.accessToken, "tools/call", {
      name: "delete_note",
      arguments: { id: aliceNoteId },
    });
    expect(bobDelete.body.result?.isError).toBe(true);
    expect(await env.NOTES.get(expectedKey)).toBeTruthy();

    const bobResourceRead = await mcpCall(bob.accessToken, "resources/read", {
      uri: `note://${aliceNoteId}`,
    });
    expect(bobResourceRead.body.error).toBeTruthy();

    // Alice (admin of her personal company) can call list_company_members.
    const aliceMembers = await mcpCall(alice.accessToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(aliceMembers.body.result?.isError).toBeFalsy();
    const membersData = aliceMembers.body.result?.structuredContent as {
      organizationId: string;
      members: Array<{ userId: string; role: string }>;
    };
    expect(membersData.organizationId).toBe(alice.orgId);
    expect(membersData.members.map((m) => m.userId)).toEqual([alice.userId]);

    // Add Bob to Alice's company as a "member", then issue Bob a token scoped to Alice's company.
    await env.AUTH_DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        alice.orgId,
        bob.userId,
        "member",
        new Date().toISOString(),
      )
      .run();

    // Demote Alice to "member" in D1 and verify her ALREADY-ISSUED token
    // immediately loses admin rights on the very next request.
    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?",
    )
      .bind(alice.userId, alice.orgId)
      .run();

    const demotedRes = await mcpCall(alice.accessToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(demotedRes.body.result?.isError).toBe(true);
    expect(
      (demotedRes.body.result?.structuredContent as { status: number }).status,
    ).toBe(403);
  });
});
