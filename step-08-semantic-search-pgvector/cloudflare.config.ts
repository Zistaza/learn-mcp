import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { resolveCliVar } from "./src/db/client.ts";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-08",
    compatibilityDate: "2026-12-25",
    entrypoint,
    env: {
      // Workers AI binding for @cf/baai/bge-m3 (1,024-dimensional embeddings)
      AI: bindings.ai(),

      // Auth D1 database (replace id after `npx cf d1 create --name learn-mcp-step-08-auth`)
      AUTH_DB: bindings.d1({
        name: "learn-mcp-step-08-auth",
        id: "72cbf1ac-5b70-4d13-8b95-e16929cb505a",
      }),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-08.zistaza.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),

      // Shared database Hyperdrive (replace id after creating Step 08 Hyperdrive config)
      HYPERDRIVE: bindings.hyperdrive({
        id: "bccc7392e0ba4df193de2627024daebd",
        dev: {
          connectionString:
            resolveCliVar("TEST_DATABASE_URL") ??
            resolveCliVar("DATABASE_URL") ??
            "postgresql://postgres:postgres@127.0.0.1:5432/step08_placeholder",
        },
      }),

      // Dedicated enterprise database Hyperdrive (replace id after creating Step 08 enterprise Hyperdrive config)
      HYPERDRIVE_ENTERPRISE_ACME: bindings.hyperdrive({
        id: "93b61aa2938044acaa3233007ab984c6",
        dev: {
          connectionString:
            resolveCliVar("DATABASE_URL_HYPERDRIVE_ENTERPRISE_ACME") ??
            "postgresql://postgres:postgres@127.0.0.1:5432/step08_enterprise_placeholder",
        },
      }),

      // Workers KV for company settings cache (replace id after `npx cf kv namespace create ...`)
      SETTINGS_KV: bindings.kv({
        id: "d2185f5f1e3d4fc29aeb47f4ba3373fa",
      }),
    },
  },
});
