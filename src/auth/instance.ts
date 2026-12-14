import { env } from "cloudflare:workers";
import { createAuth } from "./auth.ts";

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
export const auth = createAuth({ secret: env.BETTER_AUTH_SECRET, database: env.DB });
