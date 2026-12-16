import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-05",
    compatibilityDate: "2026-12-15",
    entrypoint,
    env: {
      AUTH_DB: bindings.d1({
        name: "learn-mcp-step-05-auth",
        id: "29d8fa95-9f5f-438b-ba4e-fe5f96eb9daf",
      }),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-05.zistaza.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
      DATABASE_URL: bindings.secret(),
    },
  },
});
