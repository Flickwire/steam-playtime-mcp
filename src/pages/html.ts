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

const SECURITY_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  // form-action must allow https: because the consent answer redirects to the client.
  "content-security-policy":
    "default-src 'none'; style-src 'self'; form-action 'self' https:; frame-ancestors 'none'; base-uri 'none'",
};

export function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html>
<html lang="en-GB">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Playlog for Steam</title><link rel="stylesheet" href="/style.css"></head>
<body><nav><a href="/">Playlog for Steam</a><a href="/docs">Docs</a><a href="/privacy">Privacy</a></nav>
${body}
<footer>Playlog for Steam is not affiliated with Valve. Steam and the Steam logo are trademarks and/or registered trademarks of Valve Corporation in the U.S. and/or other countries.</footer>
</body></html>`;
  return new Response(html, { status, headers: SECURITY_HEADERS });
}
