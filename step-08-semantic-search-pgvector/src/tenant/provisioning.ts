/**
 * Organization provisioning: ensure every organization gets a tenant registry entry.
 *
 * When a user signs up or creates an organization, we must provision a tenant
 * record so the tenant router knows which tier and database to use.
 */

export interface ProvisionTenantOptions {
  orgId: string;
  tier?: "shared" | "enterprise";
  bindingName?: string | null;
}

/**
 * Ensure a tenant record exists for the given organization.
 * Idempotent: safe to call multiple times for the same orgId.
 *
 * Note: This uses D1, not Neon, because the tenant registry needs to be
 * accessible before we know which Neon database to connect to.
 */
export async function ensureTenantRecord(
  db: D1Database,
  options: ProvisionTenantOptions,
): Promise<void> {
  const { orgId, tier = "shared", bindingName = null } = options;

  if (!orgId || typeof orgId !== "string") {
    throw new Error("ensureTenantRecord requires a valid orgId.");
  }

  // Check if tenant record already exists
  const existing = await db
    .prepare("SELECT org_id FROM tenants WHERE org_id = ? LIMIT 1")
    .bind(orgId)
    .first<{ org_id: string }>();

  if (existing) {
    // Already provisioned, nothing to do
    return;
  }

  // Insert new tenant record
  const now = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO tenants (org_id, tier, binding_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(orgId, tier, bindingName, now, now)
    .run();
}

/**
 * Backfill tenant records for all existing organizations that don't have one yet.
 * This is a recovery operation that should be safe to run at any time.
 */
export async function backfillTenantRecords(db: D1Database): Promise<number> {
  // Get all organizations
  const organizations = await db
    .prepare("SELECT id FROM organization")
    .all<{ id: string }>();

  if (!organizations.results || organizations.results.length === 0) {
    return 0;
  }

  // Get existing tenant records
  const existingTenants = await db
    .prepare("SELECT org_id FROM tenants")
    .all<{ org_id: string }>();

  const existingOrgIds = new Set(
    existingTenants.results?.map((t) => t.org_id) ?? [],
  );

  // Find organizations without tenant records
  const missingOrgIds = organizations.results
    .map((org) => org.id)
    .filter((id) => !existingOrgIds.has(id));

  if (missingOrgIds.length === 0) {
    return 0;
  }

  // Provision missing tenants
  const now = new Date().toISOString();
  for (const orgId of missingOrgIds) {
    await db
      .prepare(
        "INSERT INTO tenants (org_id, tier, binding_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(orgId, "shared", null, now, now)
      .run();
  }

  return missingOrgIds.length;
}
