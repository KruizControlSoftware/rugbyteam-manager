import { beforeEach, expect, test, vi } from "vite-plus/test";
import { handler } from "./handler";

const api = vi.hoisted(() => ({ read: vi.fn(), home: vi.fn(), away: vi.fn() }));
vi.mock("../shared/onboarding-store", () => ({ read: api.read }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/get-today-match-state", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      Match: { listMatchesByHomeTeamAndDate: api.home, listMatchesByAwayTeamAndDate: api.away },
    },
  }),
}));
const gmtDate = "2027-01-02";
const today = (sub = "club") =>
  handler({ identity: { sub }, arguments: { managerProfileId: "club", gmtDate } });
beforeEach(() => {
  vi.resetAllMocks();
  api.home.mockResolvedValue({ data: [{ status: "live", id: "match" }] });
  api.away.mockResolvedValue({ data: [] });
});
test.each(["club", "club::name"])(
  "verify %s before returning only the requested day's statuses",
  async (owner) => {
    api.read.mockResolvedValue({ id: { S: "club" }, owner: { S: owner } });
    await expect(today()).resolves.toEqual([{ status: "live" }]);
    expect(api.read).toHaveBeenCalledWith("ManagerProfile", "club", ["id", "owner"]);
    expect(api.home).toHaveBeenCalledWith({ homeTeamId: "club", matchDateGmt: { eq: gmtDate } });
    expect(api.away).toHaveBeenCalledWith({ awayTeamId: "club", matchDateGmt: { eq: gmtDate } });
  },
);
test("never query fixtures if the caller or stored ownership fails verification", async () => {
  for (const sub of ["name", "club::name", "other", ""]) {
    await expect(today(sub)).rejects.toThrow();
  }
  expect(api.read).not.toHaveBeenCalled();
  for (const record of [
    undefined,
    { id: { S: "other" }, owner: { S: "club" } },
    { id: { S: "club" }, owner: { S: "club::" } },
    { id: { S: "club" }, owner: { S: "other::club" } },
  ]) {
    api.read.mockResolvedValueOnce(record);
    await expect(today()).rejects.toThrow("Not authorized");
  }
  expect(api.home).not.toHaveBeenCalled();
  expect(api.away).not.toHaveBeenCalled();
});
