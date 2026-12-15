import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { createAuth, resolveBaseUrl } from "./auth";
import { renderConsentPage, renderLoginPage } from "./pages";
import {
  createNotesMcpServer,
  extractAuthContextFromAuthInfo,
  resolveLiveAuthContext,
} from "./server";

function withDiscoveryCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, MCP-Protocol-Version",
  );
  headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// Built once at module level; per-request auth info arrives via handler.fetch(..., { authInfo }).
const mcpHandler = createMcpHandler((ctx) => {
  const authCtx = extractAuthContextFromAuthInfo(ctx.authInfo);
  return createNotesMcpServer(env, authCtx, () =>
    mcpHandler.notify.resourcesChanged(),
  );
});

export default {
  async fetch(request: Request, workerEnv: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-04",
        status: "ok",
        mcp: "/mcp",
      });
    }

    if (url.pathname === "/login") {
      return renderLoginPage(url.search);
    }

    if (url.pathname === "/consent") {
      return renderConsentPage(url.searchParams);
    }

    if (
      url.pathname.startsWith("/.well-known/") ||
      url.pathname.startsWith("/api/auth/")
    ) {
      if (request.method === "OPTIONS") {
        return withDiscoveryCors(new Response(null, { status: 204 }));
      }
      const auth = createAuth(workerEnv, url.origin);
      const authResponse = await auth.handler(request);
      return url.pathname.startsWith("/.well-known/") ||
        url.pathname.startsWith("/api/auth/oauth2/") ||
        url.pathname === "/api/auth/jwks"
        ? withDiscoveryCors(authResponse)
        : authResponse;
    }

    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") {
        return mcpHandler.fetch(request);
      }

      const auth = createAuth(workerEnv, url.origin);
      const resource = `${resolveBaseUrl(workerEnv, url.origin)}/mcp`;

      const protectedHandler = requireMcpAuth(
        auth,
        async (authedRequest, accessTokenClaims) => {
          const authCtx = await resolveLiveAuthContext(
            workerEnv,
            accessTokenClaims,
          );
          if (!authCtx) {
            return Response.json(
              {
                jsonrpc: "2.0",
                error: {
                  code: -32003,
                  message:
                    "Forbidden: active company membership is required for this server.",
                },
                id: null,
              },
              { status: 403 },
            );
          }

          const rawAuth = authedRequest.headers.get("authorization") ?? "";
          const token = rawAuth.replace(/^Bearer\s+/i, "");

          return mcpHandler.fetch(authedRequest, {
            authInfo: {
              token,
              clientId: String(
                accessTokenClaims.azp ?? accessTokenClaims.client_id ?? "",
              ),
              scopes:
                typeof accessTokenClaims.scope === "string"
                  ? accessTokenClaims.scope.split(/\s+/).filter(Boolean)
                  : [],
              expiresAt:
                typeof accessTokenClaims.exp === "number"
                  ? accessTokenClaims.exp
                  : undefined,
              extra: { authCtx },
            },
          });
        },
        { resource },
      );

      const response = await protectedHandler(request);
      return response.headers.has("Access-Control-Allow-Origin")
        ? response
        : withDiscoveryCors(response);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
