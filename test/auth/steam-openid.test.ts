import { describe, expect, it } from "vitest";
import {
  STEAM_OPENID_ENDPOINT,
  SteamSignInError,
  steamLoginUrl,
  verifySteamAssertion,
} from "../../src/auth/steam-openid.ts";

const RETURN_TO = "https://playlog.blueskye.co.uk/api/auth/sign-in/steam/callback?state=abc123";
const STEAM_ID = "76561197960287930";
const VALID = "ns:http://specs.openid.net/auth/2.0\nis_valid:true\n";

/** A well-formed assertion as Steam returns it; tests break one thing at a time. */
function assertion(overrides: Record<string, string | null> = {}): URLSearchParams {
  const params = new URLSearchParams({
    "openid.ns": "http://specs.openid.net/auth/2.0",
    "openid.mode": "id_res",
    "openid.op_endpoint": STEAM_OPENID_ENDPOINT,
    "openid.claimed_id": `https://steamcommunity.com/openid/id/${STEAM_ID}`,
    "openid.identity": `https://steamcommunity.com/openid/id/${STEAM_ID}`,
    "openid.return_to": RETURN_TO,
    "openid.response_nonce": "2026-12-14T17:00:00Zabcdef",
    "openid.assoc_handle": "1234567890",
    "openid.signed": "signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle",
    "openid.sig": "c2lnbmF0dXJl",
  });
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) params.delete(key);
    else params.set(key, value);
  }
  return params;
}

function steam(reply: string | (() => Response)) {
  const requests: { body: string; headers: Headers }[] = [];
  const fetcher = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      body: typeof init?.body === "string" ? init.body : "",
      headers: new Headers(init?.headers),
    });
    return typeof reply === "string" ? new Response(reply) : reply();
  }) as typeof fetch;
  return { fetcher, requests };
}

async function expectSignInError(promise: Promise<unknown>, code: SteamSignInError["code"]): Promise<void> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(SteamSignInError);
  expect(error).toHaveProperty("code", code);
}

describe("steamLoginUrl", () => {
  it("asks Steam to pick the identity and return to our callback", () => {
    const url = new URL(steamLoginUrl(RETURN_TO, "https://playlog.blueskye.co.uk"));
    expect(`${url.origin}${url.pathname}`).toBe(STEAM_OPENID_ENDPOINT);
    expect(url.searchParams.get("openid.mode")).toBe("checkid_setup");
    expect(url.searchParams.get("openid.return_to")).toBe(RETURN_TO);
    expect(url.searchParams.get("openid.realm")).toBe("https://playlog.blueskye.co.uk");
    expect(url.searchParams.get("openid.claimed_id")).toBe(
      "http://specs.openid.net/auth/2.0/identifier_select",
    );
  });
});

describe("verifySteamAssertion", () => {
  it("returns the SteamID once Steam confirms the assertion", async () => {
    const { fetcher, requests } = steam(VALID);
    await expect(verifySteamAssertion(assertion(), RETURN_TO, fetcher)).resolves.toBe(STEAM_ID);

    const [request] = requests;
    expect(request?.headers.get("content-type")).toBe("application/x-www-form-urlencoded;charset=UTF-8");
    const sent = new URLSearchParams(request?.body);
    expect(sent.get("openid.mode")).toBe("check_authentication");
    expect(sent.get("openid.sig")).toBe("c2lnbmF0dXJl");
  });

  it("forwards only openid.* parameters to Steam", async () => {
    const { fetcher, requests } = steam(VALID);
    const params = assertion();
    params.set("state", "abc123");
    await verifySteamAssertion(params, RETURN_TO, fetcher);
    expect(new URLSearchParams(requests[0]?.body).has("state")).toBe(false);
  });

  it("reports a cancelled sign-in without calling Steam", async () => {
    const { fetcher, requests } = steam(VALID);
    await expectSignInError(
      verifySteamAssertion(new URLSearchParams({ "openid.mode": "cancel" }), RETURN_TO, fetcher),
      "cancelled",
    );
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["another OpenID provider", { "openid.op_endpoint": "https://evil.example/openid/login" }],
    ["a different return_to", { "openid.return_to": `${RETURN_TO}x` }],
    ["a return_to for another sign-in", { "openid.return_to": RETURN_TO.replace("abc123", "zzz") }],
    ["a non-Steam claimed_id", { "openid.claimed_id": "https://evil.example/openid/id/76561197960287930" }],
    ["a short SteamID", { "openid.claimed_id": "https://steamcommunity.com/openid/id/7656119796028793" }],
    ["an http claimed_id", { "openid.claimed_id": `http://steamcommunity.com/openid/id/${STEAM_ID}` }],
    [
      "identity differing from claimed_id",
      { "openid.identity": "https://steamcommunity.com/openid/id/76561197960287931" },
    ],
    ["an unsigned return_to", { "openid.signed": "signed,op_endpoint,claimed_id,identity,response_nonce" }],
    ["a wrong namespace", { "openid.ns": "http://openid.net/signon/1.1" }],
    ["a missing mode", { "openid.mode": null }],
  ])("rejects %s before calling Steam", async (_label, overrides) => {
    const { fetcher, requests } = steam(VALID);
    await expectSignInError(
      verifySteamAssertion(assertion(overrides), RETURN_TO, fetcher),
      "invalid_assertion",
    );
    expect(requests).toHaveLength(0);
  });

  it("rejects an assertion Steam does not confirm", async () => {
    const { fetcher } = steam("ns:http://specs.openid.net/auth/2.0\nis_valid:false\n");
    await expectSignInError(verifySteamAssertion(assertion(), RETURN_TO, fetcher), "verification_failed");
  });

  it("rejects a confirmation without the OpenID namespace", async () => {
    const { fetcher } = steam("is_valid:true\n");
    await expectSignInError(verifySteamAssertion(assertion(), RETURN_TO, fetcher), "verification_failed");
  });

  it("reports Steam errors and redirects as unavailable", async () => {
    await expectSignInError(
      verifySteamAssertion(
        assertion(),
        RETURN_TO,
        steam(() => new Response(null, { status: 302, headers: { location: "/" } })).fetcher,
      ),
      "steam_unavailable",
    );
    await expectSignInError(
      verifySteamAssertion(assertion(), RETURN_TO, steam(() => new Response("", { status: 503 })).fetcher),
      "steam_unavailable",
    );
  });
});
