
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { resolveCliVar } from "./src/db/client.ts";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-07",
    compatibilityDate: "2026-12-20",
    entrypoint,
    env: {
      AUTH_DB: bindings.d1({
        name: "learn-mcp-step-07-auth",
        id: "153dfa48-4356-4582-bf28-de7342e0839b",
      }),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-07.zistaza.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),

      // Shared database Hyperdrive
      HYPERDRIVE: bindings.hyperdrive({
        id: "d019d88c00464985b961f6f68bece2b8",
        dev: {
          connectionString:
            resolveCliVar("TEST_DATABASE_URL") ??
            resolveCliVar("DATABASE_URL") ??
            "",
        },
      }),

      // Dedicated enterprise database Hyperdrive
      HYPERDRIVE_ENTERPRISE_ACME: bindings.hyperdrive({
        id: "340867678a704275944ac4d628da4ef3",
        dev: {
          connectionString:
            resolveCliVar("DATABASE_URL_HYPERDRIVE_ENTERPRISE_ACME") ?? "",
        },
      }),

      // Workers KV for company settings cache
      SETTINGS_KV: bindings.kv({
        id: "2b702af190c74cc79433bd4ad815ff3e",
      }),
    },
  },
});
