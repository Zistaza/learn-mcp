import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { resolveCliVar } from "./src/db/client.ts";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-09",
    compatibilityDate: "2026-12-28",
    entrypoint,
    env: {
      // Workers AI binding for @cf/baai/bge-m3 (1,024-dimensional embeddings)
      AI: bindings.ai(),

      // Auth D1 database (replace id after `npx cf d1 create --name learn-mcp-step-09-auth --primary-location-hint apac`)
      AUTH_DB: bindings.d1({
        name: "learn-mcp-step-09-auth",
        id: "06c16636-402c-4f56-ada9-ea9c0469b8f1",
      }),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-09.zistaza.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),

      // Shared database Hyperdrive (replace id after creating Step 09 Hyperdrive config)
      HYPERDRIVE: bindings.hyperdrive({
        id: "d1c8997cebe74c87abe4ab2082c80121",
        dev: {
          connectionString:
            resolveCliVar("TEST_DATABASE_URL") ??
            resolveCliVar("DATABASE_URL") ??
            "postgresql://postgres:postgres@127.0.0.1:5432/step09_placeholder",
        },
      }),

      // Dedicated enterprise database Hyperdrive (replace id after creating Step 09 enterprise Hyperdrive config)
      HYPERDRIVE_ENTERPRISE_ACME: bindings.hyperdrive({
        id: "71a4e4a03e644761b49c4f2d0d1b8f8d",
        dev: {
          connectionString:
            resolveCliVar("DATABASE_URL_HYPERDRIVE_ENTERPRISE_ACME") ??
            "postgresql://postgres:postgres@127.0.0.1:5432/step09_enterprise_placeholder",
        },
      }),

      // Workers KV for company settings cache (replace id after `npx cf kv namespace create SETTINGS_KV`)
      SETTINGS_KV: bindings.kv({
        id: "29bb01a470ee48298e3d4550a3b49e23",
      }),
    },
  },
});
