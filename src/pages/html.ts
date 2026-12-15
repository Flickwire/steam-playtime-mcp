import { PUBLIC_ORIGIN } from "../config.ts";

/** Minimal server-rendered pages: no scripts, strict CSP, never cached, no referrer. Styles come from /style.css. */

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);

/**
 * form-action must allow https: because the consent answer redirects to the client.
 * Chrome applies it to redirects too, so a client on the user's own computer needs
 * its loopback origin added.
 */
const contentSecurityPolicy = (formTarget?: string): string =>
  `default-src 'none'; style-src 'self'; form-action 'self' https:${formTarget ? ` ${formTarget}` : ""}; frame-ancestors 'none'; base-uri 'none'`;

const SECURITY_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // same-origin, not no-referrer: under no-referrer browsers send "Origin: null" on
  // form posts, which breaks the same-origin checks on /consent and /forget/start.
  // Other sites (Steam, Claude, clients) still get no referrer.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
};

/** `formTarget` is one more origin the page's form may lead to, beyond this site and https. */
export function page(title: string, body: string, status = 200, formTarget?: string): Response {
  const html = `<!doctype html>
<html lang="en-GB">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Playlog for Steam</title><link rel="stylesheet" href="/style.css"><link rel="icon" href="/icon.svg" type="image/svg+xml"></head>
<body><nav><a href="/">Playlog for Steam</a><a href="/docs">Docs</a><a href="/privacy">Privacy</a></nav>
${body}
<footer>Playlog for Steam is not affiliated with Valve. Steam and the Steam logo are trademarks and/or registered trademarks of Valve Corporation in the U.S. and/or other countries.</footer>
</body></html>`;
  return new Response(html, {
    status,
    headers: { ...SECURITY_HEADERS, "content-security-policy": contentSecurityPolicy(formTarget) },
  });
}

/**
 * True when a form post comes from one of our own pages. Origin is checked
 * first; a browser that sends "Origin: null" or none is accepted only if its
 * Fetch Metadata says same-origin, which another site cannot forge.
 */
export function isSameOriginPost(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === PUBLIC_ORIGIN) return true;
  return (origin === null || origin === "null") && request.headers.get("sec-fetch-site") === "same-origin";
}
