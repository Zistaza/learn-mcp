import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { resolveCliVar } from "./src/db/client.ts";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-06",
    compatibilityDate: "2026-12-16",
    entrypoint,
    env: {
      AUTH_DB: bindings.d1({
        name: "learn-mcp-step-06-auth",
        id: "e8b78d0e-3ef1-4acb-8c19-24da7875ebe5",
      }),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-06.zistaza.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
      // Hyperdrive for production Neon connection pooling
      HYPERDRIVE: bindings.hyperdrive({
        id: "fb2a16eca13648bc88231a877b7be052",
        dev: {
          connectionString: resolveCliVar("TEST_DATABASE_URL") ?? resolveCliVar("DATABASE_URL") ?? "",
        },
      }),
    },
  },
});
