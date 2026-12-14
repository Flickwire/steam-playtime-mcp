import { CONTACT_EMAIL, PUBLIC_ORIGIN, REPOSITORY_URL } from "../config.ts";

const EXPIRES_IN_MS = 180 * 86_400_000;

/** RFC 9116 security.txt. Generated so its Expires field never goes stale. */
export function securityTxt(now: Date): Response {
  const expires = new Date(now.getTime() + EXPIRES_IN_MS);
  expires.setUTCHours(0, 0, 0, 0);
  const body = [
    `Contact: ${REPOSITORY_URL}/security/advisories/new`,
    `Contact: mailto:${CONTACT_EMAIL}`,
    `Expires: ${expires.toISOString()}`,
    "Preferred-Languages: en",
    `Canonical: ${PUBLIC_ORIGIN}/.well-known/security.txt`,
    `Policy: ${REPOSITORY_URL}/blob/main/SECURITY.md`,
    "",
  ].join("\n");
  return new Response(body, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=86400" },
  });
}
