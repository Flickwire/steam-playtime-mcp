import { ORPHAN_GRACE_SECONDS, TOKEN_LIFETIMES } from "../config.ts";
import { STEAM_PROVIDER_ID } from "./steam-plugin.ts";

/**
 * Daily housekeeping for the authorization server's tables.
 *
 * - Enforces the 90-day cap on a grant. Better Auth expires refresh tokens 30
 *   days after last use but has no absolute limit; `authTime` survives rotation,
 *   so it marks when the user last signed in through Steam.
 * - Deletes users who no longer have a live grant or browser session: the
 *   connection was revoked (disconnecting in Claude) or expired. That deletes
 *   the SteamID with them, as the privacy policy says.
 * - Deletes expired tokens, sessions and verification rows, so D1 holds no
 *   more than it needs. Revoked refresh tokens stay until they expire, so
 *   reuse of a rotated token is still detected.
 *
 * Better Auth stores dates in D1 as ISO-8601 text, which compares correctly as text.
 */
export async function pruneAuthData(
  db: D1Database,
  now: Date = new Date(),
): Promise<{ grantsRevoked: number; usersDeleted: number; tokensDeleted: number; sessionsDeleted: number }> {
  const nowIso = now.toISOString();
  const grantCutoff = new Date(now.getTime() - TOKEN_LIFETIMES.grantMaxAgeSeconds * 1000).toISOString();
  const orphanCutoff = new Date(now.getTime() - ORPHAN_GRACE_SECONDS * 1000).toISOString();

  const results = await db.batch([
    db
      .prepare(
        `UPDATE "oauthRefreshToken" SET "revoked" = ?1
         WHERE "revoked" IS NULL AND COALESCE("authTime", "createdAt") < ?2`,
      )
      .bind(nowIso, grantCutoff),
    // Dependants first, so nothing relies on cascading deletes.
    ...userDependants(
      `SELECT "id" FROM "user" u WHERE "createdAt" < ?2
         AND NOT EXISTS (SELECT 1 FROM "oauthRefreshToken" r
                         WHERE r."userId" = u."id" AND r."revoked" IS NULL AND r."expiresAt" > ?1)
         AND NOT EXISTS (SELECT 1 FROM "session" s WHERE s."userId" = u."id" AND s."expiresAt" > ?1)`,
    ).map((sql) => db.prepare(sql).bind(nowIso, orphanCutoff)),
    db.prepare(`DELETE FROM "oauthRefreshToken" WHERE "expiresAt" < ?1`).bind(nowIso),
    db.prepare(`DELETE FROM "oauthAccessToken" WHERE "expiresAt" < ?1`).bind(nowIso),
    db.prepare(`DELETE FROM "session" WHERE "expiresAt" < ?1`).bind(nowIso),
    db.prepare(`DELETE FROM "verification" WHERE "expiresAt" < ?1`).bind(nowIso),
  ]);

  const changes = (index: number): number => results[index]?.meta.changes ?? 0;
  // 0: grant cap; 1–6: orphaned users and their rows (6 is the user delete); 7–10: expired rows.
  return {
    grantsRevoked: changes(0),
    usersDeleted: changes(6),
    tokensDeleted: changes(7) + changes(8),
    sessionsDeleted: changes(4) + changes(9),
  };
}

/**
 * Statements deleting every row tied to the users that `selectUserIds` returns,
 * user row last. The fourth statement is the user delete.
 */
function userDependants(selectUserIds: string): string[] {
  return [
    `DELETE FROM "oauthAccessToken" WHERE "userId" IN (${selectUserIds})`,
    `DELETE FROM "oauthRefreshToken" WHERE "userId" IN (${selectUserIds})`,
    `DELETE FROM "oauthConsent" WHERE "userId" IN (${selectUserIds})`,
    `DELETE FROM "session" WHERE "userId" IN (${selectUserIds})`,
    `DELETE FROM "account" WHERE "userId" IN (${selectUserIds})`,
    `DELETE FROM "user" WHERE "id" IN (${selectUserIds})`,
  ];
}

/**
 * Deletes everything held for one SteamID: grants, tokens, consents, sessions,
 * the account link and the user. Returns whether there was anything to delete.
 */
export async function deleteSteamUser(db: D1Database, steamId: string): Promise<boolean> {
  const select = `SELECT "userId" FROM "account" WHERE "providerId" = '${STEAM_PROVIDER_ID}' AND "accountId" = ?1`;
  // The user's ID is captured first: once the account row is gone, the subquery finds nothing.
  const account = await db.prepare(select).bind(steamId).first<{ userId: string }>();
  if (!account) return false;
  await db.batch(userDependants(`SELECT ?1`).map((sql) => db.prepare(sql).bind(account.userId)));
  return true;
}
