import { describe, expect, it } from "vitest";
import { storeView } from "../../src/mcp/store.ts";
import type { GameRow, OwnedLibrary } from "../../src/steam/owned.ts";
import { trimStoreDetails } from "../../src/steam/store.ts";

const library = (games: GameRow[]): OwnedLibrary => ({ v: 1, fetchedAt: 0, games });
const answer = (type: number) =>
  trimStoreDetails(
    { response: { store_items: [{ appid: 7, success: 1, visible: true, type, name: "X" }] } },
    [7],
  );
const GAME = 0;
const DLC = 4;

describe("ownership in store details", () => {
  it("says a game is not owned when the library doesn't have it", () => {
    expect(storeView(answer(GAME), "GB", {}, library([])).apps[0]).toMatchObject({ owned: false });
  });

  it("doesn't guess about DLC, which Steam leaves out of the library", () => {
    const [dlc] = storeView(answer(DLC), "GB", {}, library([])).apps;
    expect(dlc).toMatchObject({ type: "dlc" });
    expect(dlc).not.toHaveProperty("owned");
  });

  it("still reports a delisted game the user owns", () => {
    const missing = trimStoreDetails({ response: { store_items: [] } }, [7]);
    const owned = library([[7, "Gone from sale", 600, 0, 0]]);
    expect(storeView(missing, "GB", {}, owned).apps[0]).toEqual({
      appid: 7,
      error: "not_found",
      owned: true,
      hours_total: 10,
      last_played: null,
    });
  });
});
