import { afterEach, expect, test, vi } from "vite-plus/test";
import { z } from "zod";
import { listManagerRows, readManagerCache, writeManagerCache } from "../manager-data";
afterEach(() => vi.unstubAllGlobals());

const deny = () => {
  throw new Error("blocked");
};
test("a denied storage read or write leaves the dashboard usable", () => {
  vi.stubGlobal("localStorage", { getItem: deny, setItem: deny, removeItem: deny });
  expect(readManagerCache("team", z.array(z.string()))).toBeUndefined();
  expect(() => writeManagerCache("team", ["fresh"])).not.toThrow();
});
test.each(["{", '{"matches":true}'])("evicts unusable season data %s", (raw) => {
  const removeItem = vi.fn();
  vi.stubGlobal("localStorage", { getItem: () => raw, removeItem });
  expect(readManagerCache("season", z.object({ matches: z.array(z.string()) }))).toBeUndefined();
  expect(removeItem).toHaveBeenCalledWith("season");
});
test("dashboard paging discards foreign rows and fails on partial or looping responses", async () => {
  const own = { managerProfileId: "club" };
  const first = { data: [own, { managerProfileId: "other" }], nextToken: "next" };
  await expect(
    listManagerRows("club", "squad", async (token) => (token ? { data: [own] } : first)),
  ).resolves.toEqual([own, own]);
  await expect(listManagerRows("club", "squad", async () => first)).rejects.toThrow(
    "load your squad",
  );
  await expect(
    listManagerRows("club", "squad", async (token) => (token ? { data: [], errors: [{}] } : first)),
  ).rejects.toThrow("load your squad");
});
