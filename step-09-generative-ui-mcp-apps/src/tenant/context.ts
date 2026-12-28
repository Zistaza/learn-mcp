import type { JWTPayload } from "jose";
import type { TenantContext } from "./helpers.ts";

/**
 * Resolve the tenant context (orgId, userId, role, tier) from the verified
 * authentication token and live database state.
 *
 * This module resolves the company once per request from the token and
 * re-checks membership and role in the database on every request, ensuring
 * removed members and demoted admins lose access immediately.
 */

function pickClaimString(
  claims: JWTPayload,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = claims[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

/**
 * Resolve the signed-in user's active company (orgId), live role, and tier from D1.
 * Returns null if the user has no membership in any company.
 */
export async function resolveTenantContext(
  authDb: D1Database,
  tenantsDb: D1Database,
  claims: JWTPayload,
): Promise<TenantContext | null> {
  const userId = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (!userId) return null;

  // 1. Try to get orgId from token claims
  let orgId = pickClaimString(claims, [
    "org_id",
    "organizationId",
    "activeOrganizationId",
  ]);

  // 2. If not in token, try to get from active session
  if (!orgId) {
    const activeSession = await authDb
      .prepare(
        `SELECT activeOrganizationId
         FROM session
         WHERE userId = ? AND activeOrganizationId IS NOT NULL
         ORDER BY updatedAt DESC
         LIMIT 1`,
      )
      .bind(userId)
      .first<{ activeOrganizationId: string | null }>();

    if (activeSession?.activeOrganizationId) {
      orgId = activeSession.activeOrganizationId;
    }
  }

  // 3. If still no orgId, fall back to first membership
  if (!orgId) {
    const fallbackMember = await authDb
      .prepare(
        `SELECT organizationId, role
         FROM member
         WHERE userId = ?
         ORDER BY createdAt ASC
         LIMIT 1`,
      )
      .bind(userId)
      .first<{ organizationId: string; role: string }>();

    if (!fallbackMember) return null;

    orgId = fallbackMember.organizationId;
  }

  // 4. Re-check current membership and role in database
  const membership = await authDb
    .prepare(
      `SELECT role
       FROM member
       WHERE organizationId = ? AND userId = ?
       LIMIT 1`,
    )
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!membership) return null;

  // 5. Look up the tenant's tier from the tenant registry
  // Note: We use a separate D1 database binding for the tenants table
  // because the AUTH_DB is specifically for Better Auth data.
  // In this implementation, we'll query the tenant registry from AUTH_DB
  // since we don't have a separate binding yet. This can be refactored later.
  const tenant = await tenantsDb
    .prepare(
      `SELECT tier, binding_name
       FROM tenants
       WHERE org_id = ?
       LIMIT 1`,
    )
    .bind(orgId)
    .first<{ tier: string; binding_name: string | null }>();

  // If no tenant record exists, default to shared tier
  // (This handles the case where organizations exist but haven't been provisioned yet)
  const tier = tenant?.tier ?? "shared";
  const bindingName = tenant?.binding_name ?? null;

  return {
    userId,
    orgId,
    role: membership.role,
    tier,
    bindingName,
  };
}
