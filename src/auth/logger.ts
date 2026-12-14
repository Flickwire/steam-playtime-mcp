import type { BetterAuthOptions } from "better-auth";

type AuthLogger = NonNullable<BetterAuthOptions["logger"]>;
type Level = Parameters<NonNullable<AuthLogger["log"]>>[0];

/** workerd's message when start-up code tries I/O, timers or randomness. */
export const GLOBAL_SCOPE_ERROR = "Disallowed operation called within global scope";

const MAX_TEXT = 500;

/**
 * Only an error's name and message are logged. Better Auth's other log
 * arguments can be request or token objects, so they are never serialised.
 */
function describe(arg: unknown): string {
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`.slice(0, MAX_TEXT);
  if (typeof arg === "string") return arg.slice(0, MAX_TEXT);
  return `[${typeof arg}]`;
}

export function authLogLine(level: Level, message: string, args: readonly unknown[]): string | undefined {
  const details = args.map(describe);
  // The auth instance is built while the isolate starts (src/auth/instance.ts).
  // Better Auth's resource seed is not allowed to touch D1 then, so it fails,
  // logs, and retries on first use. That failure is expected; anything else is not.
  if (details.some((detail) => detail.includes(GLOBAL_SCOPE_ERROR))) return undefined;
  return JSON.stringify({ event: "better_auth", level, message: message.slice(0, MAX_TEXT), details });
}

export const authLogger = {
  level: "warn",
  log(level, message, ...args: unknown[]) {
    const line = authLogLine(level, message, args);
    if (line === undefined) return;
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.info(line);
  },
} satisfies AuthLogger;
