import { describe, expect, it } from "vitest";
import { authLogLine, GLOBAL_SCOPE_ERROR } from "../../src/auth/logger.ts";

describe("auth logger", () => {
  it("drops the expected start-up seed failure", () => {
    const error = new Error(`${GLOBAL_SCOPE_ERROR}. Asynchronous I/O is not allowed.`);
    const line = authLogLine("error", "oauth-provider: could not seed `resources` at startup", [error]);
    expect(line).toBeUndefined();
  });

  it("keeps other errors as one JSON line", () => {
    const line = authLogLine("error", "oauth-provider: could not seed `resources` at startup", [
      new Error("D1_ERROR: no such table"),
    ]);
    expect(JSON.parse(line ?? "null")).toEqual({
      event: "better_auth",
      level: "error",
      message: "oauth-provider: could not seed `resources` at startup",
      details: ["Error: D1_ERROR: no such table"],
    });
  });

  it("never serialises object arguments, which may hold tokens", () => {
    const line = authLogLine("warn", "something odd", [{ refresh_token: "secret-value" }, 42]);
    expect(line).not.toContain("secret-value");
    expect(JSON.parse(line ?? "null")).toHaveProperty("details", ["[object]", "[number]"]);
  });
});
