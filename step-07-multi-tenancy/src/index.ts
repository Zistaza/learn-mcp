import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { env as workerEnv } from "cloudflare:workers";
import { createAuth, resolveBaseUrl } from "./auth.ts";
import {
  renderAcceptInvitationPage,
  renderConsentPage,
  renderLoginPage,
} from "./pages.ts";
import { createSalesMcpServer } from "./server.ts";
import { acceptInvitationForSignedInUser } from "./tenant/company-tools.ts";
import { resolveTenantContext } from "./tenant/context.ts";

const mcpHandler = createMcpHandler(
  () => createSalesMcpServer(() => workerEnv),
  { route: "/mcp" },
);

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "WWW-Authenticate",
} as const;

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function extractBearerToken(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.replace(/^(Bearer|DPoP)\s+/i, "").trim();
}

export default {
  async fetch(
    request: Request,
    env: Cloudflare.Env,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === "/" || url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "learn-mcp-step-07",
        mcpEndpoint: "/mcp",
      });
    }

    if (url.pathname === "/login") {
      return renderLoginPage(url.search);
    }

    if (url.pathname === "/consent") {
      return renderConsentPage(url.searchParams);
    }

    if (url.pathname === "/accept-invitation") {
      return renderAcceptInvitationPage(url.searchParams);
    }

    const auth = createAuth(env, url.origin);

    if (url.pathname === "/api/invitations/accept" && request.method === "POST") {
      const sessionData = await auth.api.getSession({
        headers: request.headers,
      });
      if (!sessionData?.user) {
        return Response.json(
          { error: "Unauthorized", message: "Sign in before accepting an invitation." },
          { status: 401 },
        );
      }

      const body = (await request.json().catch(() => ({}))) as {
        invitationId?: unknown;
      };
      const invitationId =
        typeof body.invitationId === "string" ? body.invitationId.trim() : "";
      if (!invitationId) {
        return Response.json(
          { error: "Bad request", message: "invitationId is required." },
          { status: 400 },
        );
      }

      try {
        const accepted = await acceptInvitationForSignedInUser(env.AUTH_DB, {
          userId: sessionData.user.id,
          userEmail: sessionData.user.email,
          emailVerified: Boolean(sessionData.user.emailVerified),
          invitationId,
        });
        return Response.json(accepted, { status: 200 });
      } catch (err) {
        return Response.json(
          {
            error: "Invitation rejected",
            message: err instanceof Error ? err.message : String(err),
          },
          { status: 403 },
        );
      }
    }

    if (
      url.pathname.startsWith("/.well-known/") ||
      url.pathname.startsWith("/api/auth/")
    ) {
      const response = await auth.handler(request);
      if (url.pathname.startsWith("/.well-known/")) {
        return withCors(response);
      }
      return response;
    }

    if (url.pathname === "/mcp") {
      const resource = `${resolveBaseUrl(env, url.origin)}/mcp`;
      const protectedHandler = requireMcpAuth(
        auth,
        async (authedRequest, claims) => {
          // Resolve full tenant context (orgId, userId, role, tier, bindingName) once per request
          const tenantCtx = await resolveTenantContext(
            env.AUTH_DB,
            env.AUTH_DB,
            claims,
          );
          if (!tenantCtx) {
            return withCors(
              Response.json(
                {
                  jsonrpc: "2.0",
                  error: {
                    code: -32001,
                    message:
                      "Forbidden: user is not an active member of a company.",
                  },
                  id: null,
                },
                { status: 403 },
              ),
            );
          }

          const scopes =
            typeof claims.scope === "string"
              ? claims.scope.split(/\s+/).filter(Boolean)
              : [];

          const response = await mcpHandler.fetch(authedRequest, {
            authInfo: {
              token: extractBearerToken(authedRequest),
              clientId: String(claims.azp ?? claims.client_id ?? "mcp-client"),
              scopes,
              extra: {
                authContext: tenantCtx,
              },
            },
          });

          return withCors(response);
        },
        {
          resource,
          requiredScopes: ["sales:read"],
          challengeScopes: ["sales:read"],
        },
      );

      return withCors(await protectedHandler(request));
    }

    return new Response("Not found", { status: 404 });
  },
};
