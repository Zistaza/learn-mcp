/**
 * Company management tools: list companies, manage settings, invite/remove members.
 *
 * These tools let users see which companies they belong to, configure per-company
 * settings cached in KV, and manage membership (admin-only operations).
 */

import { z } from "zod";
import type { TenantContext } from "./helpers.ts";
import { tenantKey } from "./helpers.ts";
import { ensureTenantRecord } from "./provisioning.ts";
import { withTenantDb } from "./router.ts";

const ADMIN_ROLES = new Set(["owner", "admin"]);

export class AuthorizationError extends Error {
  readonly status = 403;
  readonly requiredRole = "admin";
  readonly yourRole: string;

  constructor(message: string, yourRole: string) {
    super(message);
    this.name = "AuthorizationError";
    this.yourRole = yourRole;
  }
}

export function isAdminRole(role: string): boolean {
  return role
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .some((part) => ADMIN_ROLES.has(part));
}

export interface CompanyInfo {
  orgId: string;
  name: string;
  role: string;
  tier: string;
}

/**
 * List all companies the authenticated user belongs to.
 */
export async function listMyCompanies(
  authDb: D1Database,
  userId: string,
): Promise<CompanyInfo[]> {
  const memberships = await authDb
    .prepare(
      `SELECT m.organizationId, o.name, m.role
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC`,
    )
    .bind(userId)
    .all<{ organizationId: string; name: string; role: string }>();

  if (!memberships.results || memberships.results.length === 0) {
    return [];
  }

  // Look up tier for each organization
  const orgIds = memberships.results.map((m) => m.organizationId);
  const tenants = await authDb
    .prepare(
      `SELECT org_id, tier FROM tenants WHERE org_id IN (${orgIds.map(() => "?").join(", ")})`,
    )
    .bind(...orgIds)
    .all<{ org_id: string; tier: string }>();

  const tierMap = new Map(
    tenants.results?.map((t) => [t.org_id, t.tier]) ?? [],
  );

  return memberships.results.map((m) => ({
    orgId: m.organizationId,
    name: m.name,
    role: m.role,
    tier: tierMap.get(m.organizationId) ?? "shared",
  }));
}

export interface CompanySettings {
  orgId: string;
  currency: string;
  fiscalYearStartMonth: number;
  salesThresholdPkr: number;
  featureFlags: Record<string, unknown>;
}

/**
 * Get company settings from cache (KV) or database (Neon).
 * If KV is not provided, reads directly from database.
 */
export async function getCompanySettings(
  ctx: TenantContext,
  env: Cloudflare.Env,
  kv?: KVNamespace | null,
): Promise<CompanySettings> {
  const cacheKey = tenantKey(ctx, "settings");

  // Try KV cache first if available
  if (kv) {
    try {
      const cached = await kv.get(cacheKey, "json");
      if (cached && typeof cached === "object") {
        return cached as CompanySettings;
      }
    } catch (err) {
      console.error("[getCompanySettings] KV cache read failed:", err);
      // Continue to database read
    }
  }

  // Cache miss or no KV: read from Neon
  try {
    const settings = await withTenantDb(ctx, env, async (client) => {
      const result = await client.query<{
        org_id: string;
        currency: string;
        fiscal_year_start_month: number;
        sales_threshold_pkr: string;
        feature_flags: unknown;
      }>(
        `SELECT org_id, currency, fiscal_year_start_month, sales_threshold_pkr, feature_flags
         FROM public.company_settings
         WHERE org_id = current_setting('app.tenant_id', true)
         LIMIT 1`,
      );

      if (result.rows.length === 0) {
        // No settings yet, return defaults
        return {
          orgId: ctx.orgId,
          currency: "PKR",
          fiscalYearStartMonth: 1,
          salesThresholdPkr: 0,
          featureFlags: {},
        };
      }

      const row = result.rows[0];
      return {
        orgId: row.org_id,
        currency: row.currency,
        fiscalYearStartMonth: row.fiscal_year_start_month,
        salesThresholdPkr: parseFloat(row.sales_threshold_pkr),
        featureFlags:
          typeof row.feature_flags === "object" && row.feature_flags !== null
            ? (row.feature_flags as Record<string, unknown>)
            : {},
      };
    });

    // Cache for 5 minutes if KV is available
    if (kv) {
      try {
        await kv.put(cacheKey, JSON.stringify(settings), { expirationTtl: 300 });
      } catch (err) {
        console.error("[getCompanySettings] KV cache write failed:", err);
        // Non-critical error, continue
      }
    }

    return settings;
  } catch (err) {
    console.error("[getCompanySettings] Database query failed:", err);
    throw new Error(
      `Failed to retrieve company settings: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export const UpdateCompanySettingsInputSchema = z.object({
  currency: z.string().optional().describe("Currency code (e.g., PKR, USD, EUR)"),
  fiscalYearStartMonth: z
    .number()
    .int()
    .min(1)
    .max(12)
    .optional()
    .describe("Fiscal year start month (1-12)"),
  salesThresholdPkr: z
    .number()
    .min(0)
    .optional()
    .describe("Sales threshold in PKR for alerts"),
  featureFlags: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Feature flags (arbitrary JSON object)"),
});

export type UpdateCompanySettingsInput = z.infer<
  typeof UpdateCompanySettingsInputSchema
>;

/**
 * Update company settings (admin-only). Writes to Neon and clears KV cache if available.
 */
export async function updateCompanySettings(
  ctx: TenantContext,
  env: Cloudflare.Env,
  kv: KVNamespace | null | undefined,
  input: UpdateCompanySettingsInput,
): Promise<CompanySettings> {
  if (!isAdminRole(ctx.role)) {
    throw new AuthorizationError(
      `Only admins and owners can update company settings. Your role: ${ctx.role}`,
      ctx.role,
    );
  }

  const updated = await withTenantDb(ctx, env, async (client) => {
    const existing = await client.query(
      `SELECT org_id
       FROM public.company_settings
       WHERE org_id = current_setting('app.tenant_id', true)
       LIMIT 1`,
    );

    if (existing.rows.length === 0) {
      await client.query(
        `INSERT INTO public.company_settings
         (org_id, currency, fiscal_year_start_month, sales_threshold_pkr, feature_flags, created_at, updated_at)
         VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4, NOW(), NOW())`,
        [
          input.currency ?? "PKR",
          input.fiscalYearStartMonth ?? 1,
          input.salesThresholdPkr ?? 0,
          JSON.stringify(input.featureFlags ?? {}),
        ],
      );
    } else {
      const setClauses: string[] = [];
      const values: unknown[] = [];
      let paramIndex = 1;

      if (input.currency !== undefined) {
        setClauses.push(`currency = $${paramIndex++}`);
        values.push(input.currency);
      }
      if (input.fiscalYearStartMonth !== undefined) {
        setClauses.push(`fiscal_year_start_month = $${paramIndex++}`);
        values.push(input.fiscalYearStartMonth);
      }
      if (input.salesThresholdPkr !== undefined) {
        setClauses.push(`sales_threshold_pkr = $${paramIndex++}`);
        values.push(input.salesThresholdPkr);
      }
      if (input.featureFlags !== undefined) {
        setClauses.push(`feature_flags = $${paramIndex++}`);
        values.push(JSON.stringify(input.featureFlags));
      }

      setClauses.push(`updated_at = NOW()`);

      await client.query(
        `UPDATE public.company_settings SET ${setClauses.join(", ")} WHERE org_id = current_setting('app.tenant_id', true)`,
        values,
      );
    }

    const result = await client.query<{
      org_id: string;
      currency: string;
      fiscal_year_start_month: number;
      sales_threshold_pkr: string;
      feature_flags: unknown;
    }>(
      `SELECT org_id, currency, fiscal_year_start_month, sales_threshold_pkr, feature_flags
       FROM public.company_settings
       WHERE org_id = current_setting('app.tenant_id', true)
       LIMIT 1`,
    );

    const row = result.rows[0];
    return {
      orgId: row.org_id,
      currency: row.currency,
      fiscalYearStartMonth: row.fiscal_year_start_month,
      salesThresholdPkr: parseFloat(row.sales_threshold_pkr),
      featureFlags:
        typeof row.feature_flags === "object" && row.feature_flags !== null
          ? (row.feature_flags as Record<string, unknown>)
          : {},
    };
  });

  if (kv) {
    const cacheKey = tenantKey(ctx, "settings");
    await kv.delete(cacheKey);
  }

  return updated;
}

export const InviteMemberInputSchema = z.object({
  email: z.string().email().describe("Email address of the person to invite"),
  role: z
    .enum(["member", "admin"])
    .optional()
    .default("member")
    .describe("Role for the invited member (defaults to member)"),
});

export type InviteMemberInput = z.infer<typeof InviteMemberInputSchema>;

/**
 * Invite a new member to the company (admin-only).
 *
 * Note: This server does not send email. The invited user must sign in
 * separately and accept the invitation on /accept-invitation using a verified email.
 */
export async function inviteMember(
  ctx: TenantContext,
  authDb: D1Database,
  input: InviteMemberInput,
): Promise<{
  invitationId: string;
  email: string;
  role: string;
  acceptPath: string;
  note: string;
}> {
  if (!isAdminRole(ctx.role)) {
    throw new AuthorizationError(
      `Only admins and owners can invite members. Your role: ${ctx.role}`,
      ctx.role,
    );
  }

  const invitationId = crypto.randomUUID();
  const now = new Date().toISOString();
  const normalizedEmail = input.email.trim().toLowerCase();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  // D1 Better Auth schema: (id, organizationId, email, role, status, inviterId, createdAt, expiresAt)
  await authDb
    .prepare(
      `INSERT INTO invitation
       (id, organizationId, email, role, status, inviterId, createdAt, expiresAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      invitationId,
      ctx.orgId,
      normalizedEmail,
      input.role,
      "pending",
      ctx.userId,
      now,
      expiresAt,
    )
    .run();

  return {
    invitationId,
    email: normalizedEmail,
    role: input.role,
    acceptPath: `/accept-invitation?id=${invitationId}`,
    note: "This server does not send email. Share the acceptance link; the invitee must sign in with a verified email matching the invitation.",
  };
}

/**
 * Accept a pending organization invitation for a signed-in user whose
 * verified email matches the invitation email.
 */
export async function acceptInvitationForSignedInUser(
  authDb: D1Database,
  params: {
    userId: string;
    userEmail: string;
    emailVerified: boolean;
    invitationId: string;
  },
): Promise<{ organizationId: string; role: string; alreadyMember: boolean }> {
  if (!params.emailVerified) {
    throw new Error(
      "Your email address must be verified before accepting an organization invitation.",
    );
  }

  const invitation = await authDb
    .prepare(
      `SELECT id, organizationId, email, role, status, expiresAt
       FROM invitation
       WHERE id = ?
       LIMIT 1`,
    )
    .bind(params.invitationId.trim())
    .first<{
      id: string;
      organizationId: string;
      email: string;
      role: string | null;
      status: string;
      expiresAt: string;
    }>();

  if (
    !invitation ||
    invitation.status !== "pending" ||
    invitation.email.trim().toLowerCase() !== params.userEmail.trim().toLowerCase()
  ) {
    throw new Error(
      "Invitation not found, already processed, or not valid for your email.",
    );
  }

  const expiryMs = Date.parse(invitation.expiresAt);
  if (!Number.isNaN(expiryMs) && expiryMs < Date.now()) {
    throw new Error("Invitation has expired.");
  }

  const existingMember = await authDb
    .prepare(
      "SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
    )
    .bind(invitation.organizationId, params.userId)
    .first<{ role: string }>();

  const assignedRole = invitation.role || "member";
  const now = new Date().toISOString();

  if (!existingMember) {
    await authDb
      .prepare(
        `INSERT INTO member (id, organizationId, userId, role, createdAt)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        invitation.organizationId,
        params.userId,
        assignedRole,
        now,
      )
      .run();
  }

  await ensureTenantRecord(authDb, {
    orgId: invitation.organizationId,
    tier: "shared",
  });

  await authDb
    .prepare("UPDATE invitation SET status = 'accepted' WHERE id = ?")
    .bind(invitation.id)
    .run();

  return {
    organizationId: invitation.organizationId,
    role: existingMember?.role ?? assignedRole,
    alreadyMember: Boolean(existingMember),
  };
}

export const RemoveMemberInputSchema = z.object({
  email: z.string().email().describe("Email address of the member to remove"),
});

export type RemoveMemberInput = z.infer<typeof RemoveMemberInputSchema>;

/**
 * Remove a member from the company (admin-only).
 *
 * The removed member's token remains valid until expiry, but their next
 * request will be refused because the tenant module finds no membership.
 */
export async function removeMember(
  ctx: TenantContext,
  authDb: D1Database,
  input: RemoveMemberInput,
): Promise<{ email: string; removed: boolean }> {
  if (!isAdminRole(ctx.role)) {
    throw new AuthorizationError(
      `Only admins and owners can remove members. Your role: ${ctx.role}`,
      ctx.role,
    );
  }

  // Look up the user by email
  const user = await authDb
    .prepare("SELECT id FROM user WHERE LOWER(email) = ? LIMIT 1")
    .bind(input.email.toLowerCase())
    .first<{ id: string }>();

  if (!user) {
    throw new Error(`No user found with email: ${input.email}`);
  }

  // Check if the user is a member of this company
  const membership = await authDb
    .prepare(
      "SELECT id, role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
    )
    .bind(ctx.orgId, user.id)
    .first<{ id: string; role: string }>();

  if (!membership) {
    throw new Error(
      `User ${input.email} is not a member of this organization.`,
    );
  }

  // Prevent removing the last owner
  if (membership.role.toLowerCase().includes("owner")) {
    const ownerCount = await authDb
      .prepare(
        "SELECT COUNT(*) as count FROM member WHERE organizationId = ? AND LOWER(role) LIKE '%owner%'",
      )
      .bind(ctx.orgId)
      .first<{ count: number }>();

    if (ownerCount && ownerCount.count <= 1) {
      throw new Error(
        "Cannot remove the last owner. Promote another member to owner first.",
      );
    }
  }

  // Prevent removing yourself if you're an owner (must have another admin do it)
  if (user.id === ctx.userId && membership.role.toLowerCase().includes("owner")) {
    throw new Error(
      "Cannot remove yourself as owner. Have another owner remove you.",
    );
  }

  // Delete the membership
  await authDb
    .prepare("DELETE FROM member WHERE id = ?")
    .bind(membership.id)
    .run();

  return {
    email: input.email,
    removed: true,
  };
}
