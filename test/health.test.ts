import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import * as entry from "../src/index.ts";

describe("entry module", () => {
  it("exports only the default handler, because workerd treats every export as an entrypoint", () => {
    expect(Object.keys(entry)).toEqual(["default"]);
  });
});

describe("routing skeleton", () => {
  it("reports health with the current version", async () => {
    const response = await exports.default.fetch("https://playlog.blueskye.co.uk/health");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok", version: "0.1.0" });
  });

  it("marks the MCP endpoint as not yet implemented", async () => {
    const response = await exports.default.fetch("https://playlog.blueskye.co.uk/mcp", { method: "POST" });
    expect(response.status).toBe(501);
  });

  it("returns 404 for unknown paths", async () => {
    const response = await exports.default.fetch("https://playlog.blueskye.co.uk/nope");
    expect(response.status).toBe(404);
  });

  it("serves the static landing page", async () => {
    const response = await exports.default.fetch("https://playlog.blueskye.co.uk/");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Playlog for Steam");
  });
});
