/**
 * "Sign in through Steam": Steam's OpenID 2.0 provider. The only thing a
 * successful sign-in proves is the user's 64-bit SteamID.
 *
 * Verification is deliberately strict. Each check below closes a known way of
 * forging a Steam login (see the security section of the design spec).
 */

export const STEAM_OPENID_ENDPOINT = "https://steamcommunity.com/openid/login";
const OPENID_NS = "http://specs.openid.net/auth/2.0";
const IDENTIFIER_SELECT = "http://specs.openid.net/auth/2.0/identifier_select";
const CLAIMED_ID = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/;
// Fields Steam must have signed for the assertion to bind the identity to our return_to.
const REQUIRED_SIGNED = ["claimed_id", "identity", "return_to", "response_nonce", "op_endpoint"];
const VERIFY_TIMEOUT_MS = 8_000;

export type SteamSignInErrorCode =
  | "cancelled"
  | "invalid_assertion"
  | "verification_failed"
  | "steam_unavailable";

export class SteamSignInError extends Error {
  readonly code: SteamSignInErrorCode;

  constructor(code: SteamSignInErrorCode, detail: string) {
    super(detail);
    this.name = "SteamSignInError";
    this.code = code;
  }
}

/** The URL that sends the user to Steam's sign-in page. */
export function steamLoginUrl(returnTo: string, realm: string): string {
  const url = new URL(STEAM_OPENID_ENDPOINT);
  url.search = new URLSearchParams({
    "openid.ns": OPENID_NS,
    "openid.mode": "checkid_setup",
    "openid.return_to": returnTo,
    "openid.realm": realm,
    "openid.identity": IDENTIFIER_SELECT,
    "openid.claimed_id": IDENTIFIER_SELECT,
  }).toString();
  return url.toString();
}

/**
 * Checks Steam's redirect back to us and confirms it with Steam directly.
 * Returns the SteamID64 on success.
 *
 * @param params The query string Steam redirected the browser back with.
 * @param expectedReturnTo The exact return_to we sent, including its state parameter.
 */
export async function verifySteamAssertion(
  params: URLSearchParams,
  expectedReturnTo: string,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<string> {
  const mode = params.get("openid.mode");
  if (mode === "cancel") throw new SteamSignInError("cancelled", "user cancelled at Steam");
  if (mode !== "id_res") throw new SteamSignInError("invalid_assertion", "unexpected openid.mode");
  if (params.get("openid.ns") !== OPENID_NS)
    throw new SteamSignInError("invalid_assertion", "wrong openid.ns");
  if (params.get("openid.op_endpoint") !== STEAM_OPENID_ENDPOINT) {
    throw new SteamSignInError("invalid_assertion", "assertion is not from Steam");
  }
  if (params.get("openid.return_to") !== expectedReturnTo) {
    throw new SteamSignInError("invalid_assertion", "return_to does not match this sign-in");
  }

  const claimedId = params.get("openid.claimed_id") ?? "";
  const steamId = CLAIMED_ID.exec(claimedId)?.[1];
  if (!steamId) throw new SteamSignInError("invalid_assertion", "claimed_id is not a Steam identity");
  if (params.get("openid.identity") !== claimedId) {
    throw new SteamSignInError("invalid_assertion", "identity does not match claimed_id");
  }

  const signed = new Set((params.get("openid.signed") ?? "").split(","));
  if (!REQUIRED_SIGNED.every((field) => signed.has(field))) {
    throw new SteamSignInError("invalid_assertion", "required fields are not signed");
  }

  // Ask Steam to confirm the signature. Steam answers in key:value form.
  const body = new URLSearchParams();
  for (const [key, value] of params) {
    if (key.startsWith("openid.")) body.set(key, value);
  }
  body.set("openid.mode", "check_authentication");

  let text: string;
  try {
    const response = await fetcher(STEAM_OPENID_ENDPOINT, {
      method: "POST",
      // Set explicitly: Workers' fetch sends a URLSearchParams body as text/plain,
      // which makes Steam redirect and the verification fail with a 403.
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8", accept: "text/plain" },
      body: body.toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    text = await response.text();
  } catch (error) {
    throw new SteamSignInError(
      "steam_unavailable",
      `check_authentication failed: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }

  const fields = new Map(
    text
      .split("\n")
      .map((line) => line.split(":"))
      .filter((pair): pair is [string, string] => pair.length >= 2)
      .map(([key, ...rest]) => [key.trim(), rest.join(":").trim()] as const),
  );
  if (fields.get("ns") !== OPENID_NS || fields.get("is_valid") !== "true") {
    throw new SteamSignInError("verification_failed", "Steam did not confirm the assertion");
  }
  return steamId;
}
