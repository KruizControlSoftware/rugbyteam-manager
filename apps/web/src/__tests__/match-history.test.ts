import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { MATCH_HISTORY_PAGE_SIZE } from "@rugbyteam-manager/schemas";
import { createDashboardResume } from "@/lib/dashboard-resume";
import { loadMatchHistory, retainedMatches } from "@/lib/match-history";

const query = vi.hoisted(() => vi.fn());
vi.mock("@/lib/load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({ queries: { getManagerMatchHistory: query } }),
}));

const today = Array.from({ length: MATCH_HISTORY_PAGE_SIZE + 1 }, (_, i) => ({
  id: "club::" + i,
  seasonMonth: "2026-12",
  competitionType: "friendly",
  matchDateGmt: "2026-12-01",
  matchTimeGmt: "18:00",
  isHome: true,
  teamName: "Home",
  opponentTeamName: "Visitors",
  teamScore: 0,
  opponentScore: 0,
  opponentIsBot: false,
}));
const older = { ...today[0], id: "club::old", seasonMonth: "2026-11", matchDateGmt: "2026-11-30" };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-26T14:00:00Z"));
  query.mockReset().mockResolvedValueOnce({ data: JSON.stringify(today) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("cached or delayed results leave Results on the UTC month boundary", async () => {
  const october = { ...older, id: "october", matchDateGmt: "2026-10-31", seasonMonth: "2026-10" };
  const september = {
    ...older,
    id: "september",
    matchDateGmt: "2026-09-30",
    seasonMonth: "2026-09",
  };
  query.mockResolvedValueOnce({ data: [older, october, september] });
  const cached = await loadMatchHistory("club", () => true);
  expect(cached).toEqual([...today, older, october]);
  expect(retainedMatches(cached, new Date("2027-01-01T00:00:00Z"))).toEqual([...today, older]);
  expect(retainedMatches(cached, new Date("2027-03-01T00:00:00Z"))).toEqual([]);
});

test("loads the previous season for search after a page with same-day ties", async () => {
  query.mockResolvedValueOnce({ data: [older, older] });
  const results = await loadMatchHistory("club", () => true);
  expect(query).toHaveBeenLastCalledWith({ managerProfileId: "club", beforeDate: "2026-12-01" });
  expect(results).toEqual([...today, older]);
});

test("a failed older page rejects the whole read and preserves the service error", async () => {
  const errors = [{ message: "offline" }];
  query.mockResolvedValueOnce({ data: [older], errors });
  await expect(loadMatchHistory("club", () => true)).rejects.toMatchObject({ cause: { errors } });
});

test("rejects malformed or repeated pages instead of publishing incomplete history", async () => {
  query.mockResolvedValueOnce({ data: today });
  await expect(loadMatchHistory("club", () => true)).rejects.toThrow("Please reload");
  expect(query).toHaveBeenCalledTimes(2);
  query.mockResolvedValueOnce({ data: [{ id: "incomplete" }] });
  await expect(loadMatchHistory("club", () => true)).rejects.toThrow("Please reload");
});

test("a new dashboard visit stops old history pagination before the revision renders", async () => {
  vi.stubGlobal("document", { hidden: false });
  const resume = createDashboardResume();
  const relevant = resume.beginRead();
  query.mockReset().mockImplementationOnce(async () => {
    resume.request();
    return { data: today };
  });
  await loadMatchHistory("club", relevant, "2027-01-01");
  expect(query).toHaveBeenCalledTimes(1);
  expect(relevant()).toBe(false);
});

test("stops requesting pages when the view changes", async () => {
  let active = true;
  query.mockReset().mockImplementationOnce(async () => {
    active = false;
    return { data: today };
  });
  await loadMatchHistory("club", () => active);
  expect(query).toHaveBeenCalledTimes(1);
});
