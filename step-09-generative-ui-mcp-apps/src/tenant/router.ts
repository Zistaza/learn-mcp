import type { Client } from "pg";
import { createPgClient } from "../db/client.ts";
import type { TenantContext } from "./helpers.ts";

/**
 * Tenant router: given a tenant context, return the appropriate database client.
 *
 * - Shared tier: uses the shared Hyperdrive binding
 * - Enterprise tier: uses a dedicated Hyperdrive binding specified in binding_name
 *
 * The router contains an allowlist of valid binding names. Only explicitly
 * configured bindings are accepted.
 */

export interface TenantDbClient {
  client: Client;
  close: () => Promise<void>;
}

async function connectScopedPgClient(
  connectionString: string,
): Promise<TenantDbClient> {
  let closing = false;
  const client = createPgClient(connectionString, (err) => {
    if (
      closing &&
      (err.message === "This socket has been closed." ||
        err.message === "This socket has been closed" ||
        err.message === "Connection terminated unexpectedly")
    ) {
      return;
    }
    console.error("[pg client error]", err.message);
  });

  try {
    await client.connect();
  } catch (err) {
    console.error("[pg client connect failed]", err);
    // Ensure we clean up even if connect fails
    await client.end().catch(() => {});
    throw err;
  }

  return {
    client,
    close: async () => {
      closing = true;
      try {
        await client.end();
      } catch (err) {
        // Ignore errors during close
        console.error("[pg client close error]", err);
      }
    },
  };
}

/**
 * Get a database client for the tenant's tier.
 * Callers must call close() when done.
 */
export async function getTenantDb(
  ctx: TenantContext,
  env: Cloudflare.Env,
): Promise<TenantDbClient> {
  if (ctx.tier === "shared") {
    // Shared tier: use the main Hyperdrive binding
    const connectionString = env.HYPERDRIVE?.connectionString?.trim();
    if (!connectionString) {
      throw new Error("HYPERDRIVE connection is not configured.");
    }

    return connectScopedPgClient(connectionString);
  }

  if (ctx.tier === "enterprise") {
    // Enterprise tier: use a dedicated Hyperdrive binding
    // The binding name must be explicitly configured in both:
    // 1. The tenant registry (tenants.binding_name)
    // 2. The allowlist below (security: prevent arbitrary binding access)

    const bindingName = ctx.bindingName?.trim();
    if (!bindingName) {
      throw new Error(
        `Enterprise tenant ${ctx.orgId} has no binding_name in the tenant registry. ` +
          `Update the tenants table with the Hyperdrive binding name.`,
      );
    }

    // Allowlist of valid enterprise Hyperdrive bindings
    // Add each enterprise tenant's binding here after creating it in Cloudflare
    const ALLOWED_ENTERPRISE_BINDINGS = [
      "HYPERDRIVE_ENTERPRISE_ACME",
      // Add more as needed: "HYPERDRIVE_ENTERPRISE_CORP_B", etc.
    ];

    if (!ALLOWED_ENTERPRISE_BINDINGS.includes(bindingName)) {
      throw new Error(
        `Binding name "${bindingName}" for tenant ${ctx.orgId} is not in the allowlist. ` +
          `Add it to ALLOWED_ENTERPRISE_BINDINGS in src/tenant/router.ts after creating the Hyperdrive config.`,
      );
    }

    // Access the binding from env
    const binding = (env as unknown as Record<string, Hyperdrive | undefined>)[
      bindingName
    ];
    if (!binding || typeof binding !== "object") {
      throw new Error(
        `Hyperdrive binding "${bindingName}" is not configured in cloudflare.config.ts. ` +
          `Add it with bindings.hyperdrive() before using it.`,
      );
    }

    const connectionString = binding.connectionString?.trim();
    if (!connectionString) {
      throw new Error(
        `Hyperdrive binding "${bindingName}" has no connection string.`,
      );
    }

    return connectScopedPgClient(connectionString);
  }

  throw new Error(`Unknown tenant tier: ${ctx.tier}`);
}

/**
 * Run a function within a tenant-scoped database transaction.
 * Sets app.tenant_id for the transaction, runs the callback, and commits.
 */
export async function withTenantDb<T>(
  ctx: TenantContext,
  env: Cloudflare.Env,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  if (!ctx.orgId || typeof ctx.orgId !== "string") {
    throw new Error(
      "withTenantDb requires a valid orgId from the verified token.",
    );
  }

  const { client, close } = await getTenantDb(ctx, env);

  try {
    // Begin transaction
    await client.query("BEGIN");

    try {
      // Set the company for this transaction only
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [
        ctx.orgId,
      ]);

      // Run the callback
      const result = await fn(client);

      // Commit
      await client.query("COMMIT");

      return result;
    } catch (error) {
      // Rollback on error
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    await close();
  }
}
