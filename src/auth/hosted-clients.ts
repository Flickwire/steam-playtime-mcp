import { PUBLIC_ORIGIN } from "../config.ts";

/**
 * Client metadata documents Playlog publishes for apps that can't register
 * themselves: they neither have a document of their own nor can use Playlog
 * without one, because dynamic client registration is off. The user pastes the
 * document's URL into the app's settings as its client ID.
 *
 * Redirects are loopback only, so a sign-in code can only go to the user's own computer.
 */

const GEMINI_CLI_PATH = "/clients/gemini-cli.json";
export const GEMINI_CLI_CLIENT_ID = `${PUBLIC_ORIGIN}${GEMINI_CLI_PATH}`;

const HOSTED_CLIENTS: ReadonlyMap<string, { client_name: string }> = new Map([
  [
    GEMINI_CLI_PATH,
    {
      client_id: GEMINI_CLI_CLIENT_ID,
      client_name: "Gemini CLI",
      client_uri: "https://geminicli.com",
      application_type: "native",
      // Gemini CLI picks a free port each time; the port is ignored for loopback redirects (RFC 8252).
      redirect_uris: ["http://localhost/oauth/callback", "http://127.0.0.1/oauth/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
  ],
]);

const find = (url: URL) =>
  url.origin === PUBLIC_ORIGIN && url.search === "" ? HOSTED_CLIENTS.get(url.pathname) : undefined;

/** The document at this URL, if Playlog publishes one there. */
export function hostedClientDocument(url: URL): Response | undefined {
  const document = find(url);
  return document && Response.json(document, { headers: { "cache-control": "public, max-age=3600" } });
}

/** The app a hosted document stands for, for the consent page. */
export const hostedClientName = (url: URL): string | undefined => find(url)?.client_name;
