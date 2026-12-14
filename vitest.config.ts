import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Placeholder secrets for tests only. Real values come from `wrangler secret put`.
const TEST_SECRETS = {
  STEAM_API_KEY: "test-steam-key",
  BETTER_AUTH_SECRET: "test-secret-not-for-production",
};
// The plugin checks `secrets.required` against environment variables before tests start.
Object.assign(process.env, { ...TEST_SECRETS, ...process.env });

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: TEST_SECRETS },
    }),
  ],
});
