import { page } from "./html.ts";

const MESSAGES: Record<string, string> = {
  cancelled: "You cancelled signing in at Steam. Nothing was shared.",
  expired: "The sign-in took too long or was started in another browser. Please try again.",
  steam_unavailable: "Steam didn't respond. Please try again in a few minutes.",
  verification_failed: "Steam couldn't confirm the sign-in. Please try again.",
  invalid_assertion: "Steam's answer didn't check out, so you weren't signed in. Please try again.",
  invalid_request: "The sign-in link wasn't valid. Please start again from the app you want to connect.",
  server_error: "Something went wrong on our side. Please try again.",
};

export function renderSignInFailed(request: Request): Response {
  const reason = new URL(request.url).searchParams.get("reason") ?? "";
  const message = MESSAGES[reason] ?? MESSAGES.server_error ?? "";
  return page("Sign-in failed", `<h1>Sign-in didn't complete</h1><p>${message}</p>`, 400);
}
