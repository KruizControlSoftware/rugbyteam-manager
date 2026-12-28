import { beforeEach, expect, test, vi } from "vite-plus/test";
import { readPreview } from "../components/MatchOpponentFlow";

const query = vi.hoisted(() => vi.fn());
vi.mock("@/lib/load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({ queries: { getFriendlyMatchOptions: query } }),
}));

const team = { ranking: 2, opponentRef: "chosen", teamName: "Visitors" };
const limit = { kind: "limit", matchesRemaining: 0 };
const friendly = () => readPreview("club", "friendly", team);

beforeEach(() => {
  query.mockReset();
});

test("a Friendly limit closes the preview for either Amplify JSON representation", async () => {
  query
    .mockResolvedValueOnce({ data: limit })
    .mockResolvedValueOnce({ data: JSON.stringify(limit) });
  await expect(friendly()).resolves.toBeNull();
  await expect(friendly()).resolves.toBeNull();
});

test("a Friendly limit never closes a Challenge or accepts an inconsistent balance", async () => {
  query.mockResolvedValueOnce({ data: limit });
  await expect(readPreview("club", "challenge", team)).rejects.toThrow("Please reload");
  for (const data of [{ kind: "limit" }, { ...limit, matchesRemaining: 1 }, { kind: "unknown" }]) {
    query.mockResolvedValueOnce({ data });
    await expect(friendly()).rejects.toThrow("Please reload");
  }
});

test("service errors take priority over partial results regardless of wording", async () => {
  for (const message of [
    "You have played all five friendly matches available this week.",
    "Network error",
    "Your weekly Friendly match records are inconsistent. Please contact support.",
  ]) {
    const errors = [{ message }];
    query.mockResolvedValueOnce({ data: limit, errors });
    await expect(friendly()).rejects.toMatchObject({ message, cause: { errors } });
  }
});

test.each(["friendly", "challenge"] as const)(
  "%s previews still verify the selected club",
  async (mode) => {
    const data = { ...team, kind: "preview", division: 1, lineup: [] };
    query
      .mockResolvedValueOnce({ data })
      .mockResolvedValueOnce({ data: { ...data, opponentRef: "other" } });
    await expect(readPreview("club", mode, team)).resolves.toEqual(data);
    await expect(readPreview("club", mode, team)).rejects.toThrow("team ranking changed");
  },
);
