import { beforeEach, expect, test, vi } from "vite-plus/test";
import { handler } from "./handler";

const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      GlobalRanking: { listGlobalRankingsByGlobalRankingPartition: api.list },
      ManagerProfile: { get: api.get },
    },
  }),
}));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/get-ordered-global-ranking", () => ({ env: {} }));
const identity = { sub: "test" };
const rankings = Array.from({ length: 50 }, (_, i) => ({
  teamId: "team-" + i,
  ranking: i + 1,
  delta: i - 20,
}));
beforeEach(() => {
  vi.resetAllMocks();
  api.list.mockImplementation(async ({ nextToken }) =>
    nextToken ? { data: rankings.slice(17) } : { data: rankings.slice(0, 17), nextToken: "more" },
  );
  api.get.mockImplementation(async ({ id }) => ({
    data: { teamName: "Club " + id, owner: "private" },
  }));
});

test.each([
  [0, false, false, 4, 25],
  [1, false, false, 26, 25],
  [2, false, false, 48, 6],
  [99, false, false, 48, 6],
  [0, false, true, 50, 25],
  [1, true, true, 28, 25],
] as const)(
  "page %i by delta %s descending %s only reads displayed team names",
  async (page, byDelta, descending, first, count) => {
    const result = await handler({ identity, arguments: { page, byDelta, descending } });
    if (Array.isArray(result)) {
      throw new Error("Expected page");
    }
    expect(result.pageCount).toBe(3);
    expect(result.rows.map((row) => row.ranking).slice(0, 4)).toEqual([1, 2, 3, first]);
    expect(result.rows).toHaveLength(count);
    expect(api.get).toHaveBeenCalledTimes(count);
    expect(api.get).toHaveBeenCalledWith({ id: "team-0" }, { selectionSet: ["teamName"] });
    expect(Object.keys(result.rows[0]).sort()).toEqual(["delta", "ranking", "teamName"]);
  },
);
test("the full name-search snapshot and older clients retain all ranked teams", async () => {
  const rows = await handler({ identity, arguments: {} });
  expect(rows).toHaveLength(50);
  expect(api.list).toHaveBeenCalledTimes(2);
});
test("invalid pages and missing identities cannot start the ranking read", async () => {
  await expect(handler({ arguments: { page: 0 } })).rejects.toThrow("Unauthorized");
  await expect(handler({ identity, arguments: { page: -1 } })).rejects.toThrow(
    "Invalid ranking page",
  );
  expect(api.list).not.toHaveBeenCalled();
});
test("a failed name read never returns a partial page", async () => {
  api.get.mockResolvedValueOnce({ errors: [{ message: "offline" }] });
  await expect(handler({ identity, arguments: { page: 0 } })).rejects.toThrow("offline");
});
