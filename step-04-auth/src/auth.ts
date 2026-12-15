import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch";

export function resolveBaseUrl(env: Env, requestOrigin?: string): string {
  const configured = env.BETTER_AUTH_URL?.trim();
  const raw = configured || requestOrigin || "http://127.0.0.1:8787";
  return raw.replace(/\/+$/, "");
}

function slugifyCompanyName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return `${base || "company"}-${crypto.randomUUID().slice(0, 8)}`;
}

async function ensurePersonalCompany(
  db: D1Database,
  user: { id: string; name?: string | null; email?: string | null },
): Promise<string> {
  const existing = await db
    .prepare(
      "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
    )
    .bind(user.id)
    .first<{ organizationId: string }>();

  if (existing?.organizationId) {
    return existing.organizationId;
  }

  const label = user.name?.trim() || user.email?.split("@")[0] || "Personal";
  const orgId = crypto.randomUUID();
  const memberId = crypto.randomUUID();
  const now = new Date().toISOString();
  const companyName = `${label}'s Company`;
  const slug = slugifyCompanyName(label);

  await db
    .prepare(
      "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
    )
    .bind(orgId, companyName, slug, now)
    .run();

  await db
    .prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(memberId, orgId, user.id, "admin", now)
    .run();

  return orgId;
}

async function findPrimaryOrganizationId(
  db: D1Database,
  userId: string,
): Promise<string | undefined> {
  const row = await db
    .prepare(
      "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
    )
    .bind(userId)
    .first<{ organizationId: string }>();
  return row?.organizationId;
}

/**
 * Creates a Better Auth instance bound to this request's D1 database and base URL.
 *
 * Uses `@better-auth/mcp` as the single OAuth 2.1 authorization server (never combined
 * with a separate `oauthProvider()`), `@better-auth/cimd` for Client ID Metadata
 * Documents (preferred in MCP 2026-07-28), Dynamic Client Registration as the
 * fallback, `jwt()` for asymmetric token signing/JWKS, and `organization()` for
 * companies and roles.
 */
export function createAuth(env: Env, requestOrigin?: string) {
  const baseURL = resolveBaseUrl(env, requestOrigin);
  const mcpResource = `${baseURL}/mcp`;

  return betterAuth({
    database: env.AUTH_DB,
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    emailAndPassword: {
      enabled: true,
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await ensurePersonalCompany(env.AUTH_DB, user);
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const existingActive = (
              session as Record<string, unknown>
            ).activeOrganizationId;
            if (typeof existingActive === "string" && existingActive.length > 0) {
              return;
            }
            const orgId = await findPrimaryOrganizationId(
              env.AUTH_DB,
              session.userId,
            );
            if (!orgId) return;
            return {
              data: {
                ...session,
                activeOrganizationId: orgId,
              },
            };
          },
        },
      },
    },
    plugins: [
      jwt(),
      organization(),
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource: mcpResource,
        // Workers rebuild Better Auth per request, so cache resource seeding per isolate.
        resourceSeedScope: "process",
        scopes: [
          "openid",
          "profile",
          "email",
          "offline_access",
          "notes:read",
          "notes:write",
          "company:admin",
        ],
        // Keep DCR as the fallback for clients that haven't adopted CIMD yet.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        postLogin: {
          page: "/login",
          consentReferenceId: ({ session }) => {
            const active = (session as Record<string, unknown>)
              .activeOrganizationId;
            return typeof active === "string" && active.length > 0
              ? active
              : undefined;
          },
          shouldRedirect: () => false,
        },
        customAccessTokenClaims: async ({ user, referenceId }) => {
          const orgId =
            referenceId ||
            (user?.id
              ? await findPrimaryOrganizationId(env.AUTH_DB, user.id)
              : undefined);
          return orgId ? { org_id: orgId } : {};
        },
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
}

export type AppAuth = ReturnType<typeof createAuth>;
