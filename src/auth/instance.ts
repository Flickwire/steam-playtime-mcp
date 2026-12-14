import { env, waitUntil } from "cloudflare:workers";
import { Telemetry } from "../monitoring/telemetry.ts";
import { createAuth } from "./auth.ts";

/** Records how a Steam sign-in ended: a metric for every attempt, an error-log row for failures. */
function observeSignIn(outcome: string): void {
  const telemetry = new Telemetry({
    requestId: crypto.randomUUID(),
    grant: null,
    metrics: env.METRICS,
    db: env.DB,
    waitUntil,
  });
  if (outcome === "ok") telemetry.signIn("ok");
  else
    telemetry.failure({
      kind: "sign_in",
      name: "steam_openid",
      code: outcome,
      status: null,
      message: `steam sign-in ${outcome}`,
    });
}

/**
 * One auth instance per isolate, built while the isolate starts so that the
 * set-up cost counts against the 1 s start-up limit, not a request's CPU budget.
 * Better Auth starts building its context (plugins, schema, endpoints) on
 * construction; compiling the router still happens on the first request.
 *
 * Start-up code may not do I/O, so nothing here touches D1: the resource seed
 * fails quietly (see logger.ts) and Better Auth repeats it on first use.
 * The `env` passed to handlers is a different object, so the instance is
 * module-level rather than cached per `env`.
 */
export const auth = createAuth({ secret: env.BETTER_AUTH_SECRET, database: env.DB, observeSignIn });
