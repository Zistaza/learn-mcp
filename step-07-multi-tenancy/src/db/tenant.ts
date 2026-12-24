import type { Client } from "pg";
import { withPgClient } from "./client.ts";

/**
 * Tenant isolation helper: sets app.tenant_id for one transaction,
 * runs the callback, then commits. This ensures row-level security
 * filters every query to the current company's rows.
 *
 * The setting is transaction-scoped (true in set_config), so a pooled
 * connection never carries a company over to the next request.
 */
export async function forTenant<T>(
  databaseUrl: string,
  orgId: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  if (!orgId || typeof orgId !== "string") {
    throw new Error("forTenant requires a valid orgId from the verified token.");
  }

  return withPgClient(databaseUrl, async (client) => {
    // Begin transaction
    await client.query("BEGIN");

    try {
      // Set the company for this transaction only (third parameter true = transaction-scoped)
      // This setting drives every row-level security policy's USING and WITH CHECK clauses
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [
        orgId,
      ]);

      // Run the tool's queries
      const result = await fn(client);

      // Commit the transaction
      await client.query("COMMIT");

      return result;
    } catch (error) {
      // Rollback on any error
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}

/**
 * Version of forTenant for migration/seed scripts that need to set
 * the company temporarily. This doesn't start a new transaction if
 * one is already open (the caller manages the transaction).
 */
export async function setTenantForTransaction(
  client: Client,
  orgId: string,
): Promise<void> {
  if (!orgId || typeof orgId !== "string") {
    throw new Error("setTenantForTransaction requires a valid orgId.");
  }
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}
