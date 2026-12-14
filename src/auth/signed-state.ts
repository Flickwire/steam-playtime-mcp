/**
 * A short-lived, HMAC-signed value for a cookie: `<nonce>.<issued ms>.<signature>`.
 * Binds a round trip through Steam to the browser that started it, with no
 * storage. The key is derived from the auth secret and a purpose label, so a
 * value signed for one purpose is useless for another.
 */

const encoder = new TextEncoder();

const base64url = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

async function key(secret: string, purpose: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(`${purpose}\u0000${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signState(
  secret: string,
  purpose: string,
  nonce: string,
  issuedAt: number,
): Promise<string> {
  const payload = `${nonce}.${issuedAt}`;
  const signature = await crypto.subtle.sign("HMAC", await key(secret, purpose), encoder.encode(payload));
  return `${payload}.${base64url(signature)}`;
}

/** Returns the nonce if the value is authentic and younger than `maxAgeMs`, otherwise null. */
export async function verifyState(
  secret: string,
  purpose: string,
  value: string,
  maxAgeMs: number,
  now: number,
): Promise<string | null> {
  const [nonce, issued, signature] = value.split(".");
  if (!nonce || !issued || !signature || !/^\d+$/.test(issued)) return null;
  const age = now - Number(issued);
  if (age < 0 || age > maxAgeMs) return null;
  const expected = await signState(secret, purpose, nonce, Number(issued));
  // Compare as HMACs of both sides, so the comparison time does not depend on where they differ.
  const [a, b] = await Promise.all(
    [expected, value].map(async (text) => crypto.subtle.digest("SHA-256", encoder.encode(text))),
  );
  if (!a || !b) return null;
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  return diff === 0 ? nonce : null;
}

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator > 0 && part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return null;
}
