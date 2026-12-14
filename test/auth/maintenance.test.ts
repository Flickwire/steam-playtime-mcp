import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pruneAuthData } from "../../src/auth/maintenance.ts";
import { STEAM_ID, fakeOAuthPeers, issueTokens } from "../support/oauth.ts";

beforeEach(() => {
  fakeOAuthPeers();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// Files share D1, so these tests look at the test user's own rows, never table-wide counts.
const testUserExists = async (): Promise<boolean> =>
  (await env.DB.prepare(`SELECT 1 FROM "account" WHERE "accountId" = ?1`).bind(STEAM_ID).first()) !== null;

const inTwoDays = (): Date => new Date(Date.now() + 2 * 86_400_000);

// Every test signs in as the same SteamID, so the user can hold grants from earlier tests too.
const revokeAll = async (): Promise<void> => {
  await env.DB.prepare(`UPDATE "oauthRefreshToken" SET "revoked" = ?1`).bind(new Date().toISOString()).run();
};

describe("pruneAuthData", () => {
  it("keeps a user whose grant is still live", async () => {
    await issueTokens();
    await pruneAuthData(env.DB, inTwoDays());
    expect(await testUserExists()).toBe(true);
  });

  it("deletes a user, with every linked row, once their grant is revoked", async () => {
    await issueTokens();
    await revokeAll();

    const result = await pruneAuthData(env.DB, inTwoDays());
    expect(result.usersDeleted).toBeGreaterThanOrEqual(1);
    expect(await testUserExists()).toBe(false);

    const leftovers = await env.DB.batch(
      ["account", "session", "oauthRefreshToken", "oauthAccessToken", "oauthConsent"].map((table) =>
        env.DB.prepare(
          `SELECT COUNT(*) AS n FROM "${table}" WHERE "userId" NOT IN (SELECT "id" FROM "user")`,
        ),
      ),
    );
    for (const rows of leftovers) expect(rows.results[0]).toEqual({ n: 0 });
  });

  it("gives a brand-new user a day before treating them as orphaned", async () => {
    await issueTokens();
    await revokeAll();
    await pruneAuthData(env.DB, new Date(Date.now() + 2 * 60 * 60 * 1000));
    expect(await testUserExists()).toBe(true);
  });
});
