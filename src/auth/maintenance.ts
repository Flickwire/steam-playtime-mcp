import { TOKEN_LIFETIMES } from "../config.ts";

/**
 * Daily housekeeping for the authorization server's tables.
 *
 * - Enforces the 90-day cap on a grant. Better Auth expires refresh tokens 30
 *   days after last use but has no absolute limit; `authTime` survives rotation,
 *   so it marks when the user last signed in through Steam.
 * - Deletes expired browser sessions and verification rows, so D1 holds no more
 *   than it needs.
 *
 * Better Auth stores dates in D1 as ISO-8601 text, which compares correctly as text.
 */
export async function pruneAuthData(
  db: D1Database,
  now: Date = new Date(),
): Promise<{ grantsRevoked: number; sessionsDeleted: number; verificationsDeleted: number }> {
  const nowIso = now.toISOString();
  const grantCutoff = new Date(now.getTime() - TOKEN_LIFETIMES.grantMaxAgeSeconds * 1000).toISOString();

  const [grants, sessions, verifications] = await db.batch([
    db
      .prepare(
        `UPDATE "oauthRefreshToken" SET "revoked" = ?1
         WHERE "revoked" IS NULL AND COALESCE("authTime", "createdAt") < ?2`,
      )
      .bind(nowIso, grantCutoff),
    db.prepare(`DELETE FROM "session" WHERE "expiresAt" < ?1`).bind(nowIso),
    db.prepare(`DELETE FROM "verification" WHERE "expiresAt" < ?1`).bind(nowIso),
  ]);

  return {
    grantsRevoked: grants?.meta.changes ?? 0,
    sessionsDeleted: sessions?.meta.changes ?? 0,
    verificationsDeleted: verifications?.meta.changes ?? 0,
  };
}
