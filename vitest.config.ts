import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Placeholder secrets for tests only. Real values come from `wrangler secret put`.
const TEST_SECRETS = {
  STEAM_API_KEY: "test-steam-key",
  BETTER_AUTH_SECRET: "test-secret-not-for-production-0123456789",
};
// The plugin checks `secrets.required` against environment variables before tests start.
Object.assign(process.env, { ...TEST_SECRETS, ...process.env });

const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { ...TEST_SECRETS, TEST_MIGRATIONS: migrations } },
    }),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
    // Reuse workers across files: about 6x faster. Files then share D1 and the
    // cache, so tests assert on their own rows, never on table-wide counts.
    isolate: false,
  },
});
