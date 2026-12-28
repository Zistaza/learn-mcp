import { builtinModules } from "node:module";
import path from "node:path";
import {
  cloudflareTest,
  readD1Migrations,
} from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { resolveCliVar } from "./src/db/client.ts";
import { loadMigrationsFromDir } from "./src/db/migrate.ts";

const NODE_BUILTINS = [
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
];

export default defineConfig(async () => {
  const migrationsPath = path.join(import.meta.dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);
  const pgMigrations = loadMigrationsFromDir(
    path.join(import.meta.dirname, "db", "migrations"),
  );
  const databaseUrl = resolveCliVar("DATABASE_URL") ?? "";
  const testDatabaseUrl = resolveCliVar("TEST_DATABASE_URL") ?? "";
  const testConnectorDatabaseUrl = resolveCliVar("TEST_CONNECTOR_DATABASE_URL") ?? "";
  const enterpriseMigrationUrl =
    resolveCliVar("DATABASE_URL_HYPERDRIVE_ENTERPRISE_ACME_MIGRATION") ?? "";

  return {
    resolve: {
      builtins: [...NODE_BUILTINS, /^cloudflare:/],
    },
    test: {
      fileParallelism: false,
      testTimeout: 15_000,
      env: {
        TEST_DATABASE_URL: testDatabaseUrl,
        TEST_CONNECTOR_DATABASE_URL: testConnectorDatabaseUrl,
        DATABASE_URL_HYPERDRIVE_ENTERPRISE_ACME_MIGRATION: enterpriseMigrationUrl,
        EMBEDDER_MODE: "test",
      },
      deps: {
        optimizer: {
          ssr: {
            enabled: true,
            include: ["pg"],
          },
        },
      },
    },
    plugins: [
      cloudflareTest({
        config: true,
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            TEST_PG_MIGRATIONS: pgMigrations,
            BETTER_AUTH_SECRET:
              process.env.BETTER_AUTH_SECRET ??
              "test-only-better-auth-secret-32-chars-minimum",
            BETTER_AUTH_URL: "http://127.0.0.1:8787",
            DATABASE_URL: databaseUrl,
            TEST_DATABASE_URL: testDatabaseUrl,
            ENTERPRISE_MIGRATION_URL: enterpriseMigrationUrl,
            EMBEDDER_MODE: "test",
          },
        },
      }),
    ],
  };
});
