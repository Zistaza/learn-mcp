import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

// Runs tests inside the real Workers runtime, using our wrangler.jsonc.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // This package's bundled runtime is older than Wrangler's, so tests
      // use an earlier compatibility date than production does.
      miniflare: { compatibilityDate: "2026-08-22" },
    }),
  ],
});