import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch.ts";
import { ensureTenantRecord } from "./tenant/provisioning.ts";

export function resolveBaseUrl(
  env: Cloudflare.Env,
  requestOrigin?: string,
): string {
  if (requestOrigin) {
    try {
      const parsed = new URL(requestOrigin);
      if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") {
        return parsed.origin;
      }
    } catch {
      // Fall back to configured base URL when requestOrigin is invalid.
    }
  }
  return (env.BETTER_AUTH_URL || requestOrigin || "http://127.0.0.1:8787")
    .trim()
    .replace(/\/+$/, "");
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

  // Provision tenant record for the new organization
  await ensureTenantRecord(db, { orgId, tier: "shared" });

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

export function createAuth(env: Cloudflare.Env, requestOrigin?: string) {
  const baseUrl = resolveBaseUrl(env, requestOrigin);
  const mcpResource = `${baseUrl}/mcp`;

  return betterAuth({
    baseURL: baseUrl,
    secret: env.BETTER_AUTH_SECRET,
    database: env.AUTH_DB,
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
      organization({
        organizationHooks: {
          afterCreateOrganization: async ({ organization: createdOrg }) => {
            await ensureTenantRecord(env.AUTH_DB, {
              orgId: createdOrg.id,
              tier: "shared",
            });
          },
        },
      }),
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource: mcpResource,
        resourceSeedScope: "process",
        scopes: [
          "openid",
          "profile",
          "email",
          "offline_access",
          "sales:read",
          "company:admin",
        ],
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
