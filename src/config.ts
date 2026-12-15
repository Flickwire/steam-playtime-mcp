/** Exported from here, not from index.ts: workerd treats every export of the entry module as an entrypoint. */
export const VERSION = "0.2.0";

/** Public origin of the connector. Cookies, OAuth issuer and Steam's OpenID realm all derive from it. */
export const PUBLIC_ORIGIN = "https://playlog.blueskye.co.uk";
export const AUTH_BASE_PATH = "/api/auth";
export const MCP_RESOURCE = `${PUBLIC_ORIGIN}/mcp`;

/** Scopes this server grants. No openid/profile/email: clients never receive identity claims. */
export const READ_SCOPE = "playlog:read";
/** Separate from READ_SCOPE, so connections approved before the wishlist tool existed don't gain it silently. */
export const WISHLIST_SCOPE = "playlog:wishlist";
export const MCP_SCOPES = ["offline_access", READ_SCOPE, WISHLIST_SCOPE] as const;

export const TOKEN_LIFETIMES = {
  /** JWT access tokens stay valid until expiry even after revocation, so keep this short. */
  accessTokenSeconds: 60 * 60,
  /** Rotating refresh tokens expire after 30 days without use. */
  refreshTokenIdleSeconds: 30 * 24 * 60 * 60,
  /** Hard cap on a grant: everyone re-confirms through Steam at least every 90 days. */
  grantMaxAgeSeconds: 90 * 24 * 60 * 60,
  authorizationCodeSeconds: 60,
  /** The browser session only exists to carry a user from Steam sign-in to consent. */
  browserSessionSeconds: 60 * 60,
  steamSignInStateSeconds: 10 * 60,
} as const;

/** Where users make their library and wishlist visible. */
export const STEAM_PRIVACY_URL = "https://steamcommunity.com/my/edit/settings";

/** Publisher contact for support, privacy and security reports. */
export const CONTACT_EMAIL = "playlog@blueskye.co.uk";
export const REPOSITORY_URL = "https://github.com/Flickwire/steam-playtime-mcp";

/** A user with no live grant and no live browser session is deleted this long after creation, at the earliest. */
export const ORPHAN_GRACE_SECONDS = 24 * 60 * 60;
