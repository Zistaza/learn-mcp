#!/usr/bin/env node
/**
 * Apply migrations to all tenant databases: shared and each dedicated enterprise database.
 *
 * This script:
 * 1. Applies migrations to the shared database (from DATABASE_URL)
 * 2. Queries the tenant registry for enterprise tenants with dedicated databases
 * 3. For each enterprise tenant, resolves their DATABASE_URL and applies migrations
 *
 * Usage:
 *   npm run migrate:all
 *
 * Requirements:
 * - DATABASE_URL in .dev.vars (the shared database connection string)
 * - For each enterprise tenant, a DATABASE_URL_<BINDING_NAME> variable
 *   For example: DATABASE_URL_HYPERDRIVE_ENTERPRISE_ACME
 */

import { runMigrations, loadMigrationsFromDir } from "../src/db/migrate.ts";
import { resolveCliVar } from "../src/db/client.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "../db/migrations");

interface TenantRecord {
  org_id: string;
  tier: string;
  binding_name: string | null;
}

async function main() {
  console.log("🔄 Migrating all tenant databases...\n");

  // Load migrations once
  const migrations = loadMigrationsFromDir(MIGRATIONS_DIR);
  console.log(`📦 Loaded ${migrations.length} migration(s)\n`);

  // 1. Migrate the shared database
  const sharedUrl = resolveCliVar("DATABASE_URL");
  if (!sharedUrl) {
    console.error("❌ DATABASE_URL not found in environment.");
    console.error("   Set it in .dev.vars or export DATABASE_URL=<connection-string>");
    process.exit(1);
  }

  console.log("📊 Migrating shared database...");
  try {
    const result = await runMigrations(sharedUrl, migrations);
    console.log(`   ✅ Applied: ${result.applied.length > 0 ? result.applied.join(", ") : "none"}`);
    console.log(`   ⏭️  Skipped: ${result.skipped.length > 0 ? result.skipped.join(", ") : "none"}\n`);
  } catch (err) {
    console.error(`   ❌ Failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  // 2. Find enterprise tenants with dedicated databases
  // Note: In a real deployment, this would query the D1 tenant registry
  // For now, we read from environment variables following a naming convention

  const enterpriseBindings = [
    "HYPERDRIVE_ENTERPRISE_ACME",
    // Add more enterprise bindings here as they are provisioned
  ];

  for (const bindingName of enterpriseBindings) {
    const urlVarName = `DATABASE_URL_${bindingName}_MIGRATION`;
    const enterpriseUrl = resolveCliVar(urlVarName);

    if (!enterpriseUrl) {
      console.log(`⚠️  Skipping ${bindingName}: ${urlVarName} not set in environment`);
      continue;
    }

    console.log(`📊 Migrating enterprise database: ${bindingName}...`);
    try {
      const result = await runMigrations(enterpriseUrl, migrations);
      console.log(`   ✅ Applied: ${result.applied.length > 0 ? result.applied.join(", ") : "none"}`);
      console.log(`   ⏭️  Skipped: ${result.skipped.length > 0 ? result.skipped.join(", ") : "none"}\n`);
    } catch (err) {
      console.error(`   ❌ Failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    }
  }

  console.log("✅ All tenant databases migrated successfully");
}

main().catch((err) => {
  console.error("❌ Migration failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
