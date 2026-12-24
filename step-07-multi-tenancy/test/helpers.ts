import type { D1Migration } from "@cloudflare/vitest-plugin";
import { SELF, applyD1Migrations, env } from "cloudflare:test";

const BASE = "http://127.0.0.1:8787";

export async function applyAuthMigrations(): Promise<void> {
  const typedEnv = env as Cloudflare.Env & { TEST_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(typedEnv.AUTH_DB, typedEnv.TEST_MIGRATIONS);
}

export function extractSetCookies(res: Response): string {
  const cookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : (res.headers.get("set-cookie")?.split(/,(?=[^;]+=[^;]+)/) ?? []);
  return cookies
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return base64Url(new Uint8Array(digest));
}

export async function workerFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("Host")) headers.set("Host", "127.0.0.1:8787");
  if (init.method && init.method !== "GET" && !headers.has("Origin")) {
    headers.set("Origin", BASE);
  }
  return SELF.fetch(`${BASE}${path}`, {
    ...init,
    headers,
    redirect: "manual",
  });
}

export async function signUpAndCreateOrg(params: {
  name: string;
  email: string;
  password: string;
  orgName: string;
  orgSlug: string;
}): Promise<{ cookie: string; userId: string; orgId: string }> {
  const signUpRes = await workerFetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: params.name,
      email: params.email,
      password: params.password,
    }),
  });
  if (!signUpRes.ok) {
    throw new Error(`Sign-up failed: ${signUpRes.status} ${await signUpRes.text()}`);
  }
  const signUpBody = (await signUpRes.json()) as { user: { id: string } };
  let cookie = extractSetCookies(signUpRes);

  const orgRes = await workerFetch("/api/auth/organization/create", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
    },
    body: JSON.stringify({
      name: params.orgName,
      slug: params.orgSlug,
    }),
  });
  if (!orgRes.ok) {
    throw new Error(`Org create failed: ${orgRes.status} ${await orgRes.text()}`);
  }
  const orgBody = (await orgRes.json()) as { id: string };
  const nextCookie = extractSetCookies(orgRes);
  if (nextCookie) cookie = `${cookie}; ${nextCookie}`;

  await workerFetch("/api/auth/organization/set-active", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
    },
    body: JSON.stringify({ organizationId: orgBody.id }),
  });

  return { cookie, userId: signUpBody.user.id, orgId: orgBody.id };
}

export async function registerOAuthClientAndGetToken(params: {
  cookie: string;
  clientId: string;
  scope?: string;
}): Promise<string> {
  const typedEnv = env as Cloudflare.Env;
  const redirectUri = "https://client.example.com/callback";
  const scope = params.scope ?? "openid profile email sales:read";
  const resource = `${BASE}/mcp`;

  // Ensure Better Auth's mcp() plugin has seeded the oauthResource row in D1.
  await workerFetch("/.well-known/oauth-protected-resource/mcp");

  await typedEnv.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO oauthClient
      (id, clientId, redirectUris, grantTypes, responseTypes, tokenEndpointAuthMethod, requirePKCE, skipConsent, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      params.clientId,
      JSON.stringify([redirectUri]),
      JSON.stringify(["authorization_code", "refresh_token"]),
      JSON.stringify(["code"]),
      "none",
      1,
      0,
      Date.now(),
      Date.now(),
    )
    .run();

  await typedEnv.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO oauthClientResource
      (id, clientId, resourceId, createdAt)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), params.clientId, resource, Date.now())
    .run();

  const verifier = "verifier-string-with-at-least-43-characters-0123456789";
  const challenge = await sha256Base64Url(verifier);
  const authParams = new URLSearchParams({
    response_type: "code",
    client_id: params.clientId,
    redirect_uri: redirectUri,
    scope,
    state: "test-state-123",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  });

  const authRes = await workerFetch(
    `/api/auth/oauth2/authorize?${authParams.toString()}`,
    {
      headers: { Cookie: params.cookie },
    },
  );
  const authLocation = authRes.headers.get("location") ?? "";
  let codeUrl = "";

  if (authLocation.includes("code=")) {
    codeUrl = authLocation;
  } else {
    const queryStart = authLocation.indexOf("?");
    const oauthQuery =
      queryStart >= 0 ? authLocation.slice(queryStart + 1) : authParams.toString();

    const consentRes = await workerFetch("/api/auth/oauth2/consent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: params.cookie,
      },
      body: JSON.stringify({
        accept: true,
        oauth_query: oauthQuery,
      }),
    });
    if (!consentRes.ok) {
      throw new Error(
        `Consent failed: ${consentRes.status} ${await consentRes.text()} (authStatus=${authRes.status}, location=${authLocation})`,
      );
    }
    const consentBody = (await consentRes.json()) as { url: string };
    codeUrl = consentBody.url;
  }

  const code = new URL(codeUrl).searchParams.get("code");
  if (!code) {
    throw new Error(`Missing authorization code in redirect: ${codeUrl}`);
  }

  const tokenRes = await workerFetch("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: params.clientId,
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    }).toString(),
  });
  if (!tokenRes.ok) {
    throw new Error(`Token exchange failed: ${tokenRes.status} ${await tokenRes.text()}`);
  }
  const tokenJson = (await tokenRes.json()) as { access_token: string };
  return tokenJson.access_token;
}

export async function callMcpTool(
  accessToken: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{
  status: number;
  isError?: boolean;
  text: string;
  parsed?: unknown;
}> {
  const res = await workerFetch("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    return { status: res.status, text: rawText };
  }

  let jsonPayload = rawText;
  if (rawText.includes("data:")) {
    const dataLine = rawText
      .split(/\r?\n/)
      .find((line) => line.startsWith("data:"));
    if (dataLine) jsonPayload = dataLine.slice(5).trim();
  }

  const rpc = JSON.parse(jsonPayload) as {
    result?: {
      isError?: boolean;
      content?: Array<{ type: string; text?: string }>;
    };
    error?: { message: string };
  };
  const contentText = rpc.result?.content?.[0]?.text ?? rawText;
  let parsed: unknown;
  try {
    parsed = JSON.parse(contentText);
  } catch {
    parsed = undefined;
  }

  return {
    status: res.status,
    isError: rpc.result?.isError,
    text: contentText,
    parsed,
  };
}
