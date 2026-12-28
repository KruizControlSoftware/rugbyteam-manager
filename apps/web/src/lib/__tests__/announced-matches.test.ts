import { afterEach, expect, test, vi } from "vite-plus/test";
import { createAnnouncedMatches } from "../announced-matches";
import { createDashboardResume } from "../dashboard-resume";

const live = {
  id: "incoming",
  homeTeamId: "opponent",
  awayTeamId: "club",
  status: "live",
  homeScore: null,
  awayScore: null,
} as const;
const finished = { ...live, status: "completed", homeScore: 0, awayScore: 15 } as const;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function dashboard() {
  vi.useFakeTimers();
  const tab = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const network = { onLine: true };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", tab);
  vi.stubGlobal("navigator", network);
  const resume = createDashboardResume<string>();
  const read = vi.fn(async () => "full");
  const apply = vi.fn();
  const stop = resume.watch({ read, apply, failure: vi.fn() });
  const refresh = vi.fn();
  const matches = createAnnouncedMatches("club", resume.requestFixtures, refresh);
  return {
    ...matches,
    ...resume,
    network,
    read,
    apply,
    refresh,
    tick: (ms = 60_000) => vi.advanceTimersByTimeAsync(ms),
    visible(visible: boolean) {
      doc.hidden = !visible;
      doc.dispatchEvent(new Event("visibilitychange"));
    },
    close() {
      matches.clear();
      stop();
    },
  };
}

test("no fixture polling without an announcement or after immediate confirmation", async () => {
  const d = dashboard();
  d.observed([]);
  await d.tick();
  d.announce(live.id, "started");
  d.observed([live]);
  d.observed([]);
  await d.tick();
  expect(d.refresh).not.toHaveBeenCalled();
  expect(d.read).not.toHaveBeenCalled();
});

test("pending rollover can check announced fixtures without reloading the squad", async () => {
  const d = dashboard();
  d.schedulePending();
  await d.tick();
  expect(d.refresh).not.toHaveBeenCalled();
  d.announce(live.id, "started");
  d.schedulePending();
  await d.tick();
  expect(d.refresh).toHaveBeenCalledTimes(1);
  expect(d.read).not.toHaveBeenCalled();
  d.observed([live]);
  d.schedulePending();
  await d.tick();
  expect(d.refresh).toHaveBeenCalledTimes(1);
});

test("a missing incoming fixture needs the correct club, match and status", async () => {
  const d = dashboard();
  d.announce(live.id, "started");
  d.observed([
    { ...live, id: "other" },
    { ...live, awayTeamId: "another" },
  ]);
  await d.tick(399);
  expect(d.refresh).not.toHaveBeenCalled();
  await d.tick(201);
  expect(d.refresh).toHaveBeenCalledTimes(1);
  d.observed([{ ...live, status: "scheduled" }]);
  await d.tick(1200);
  expect(d.refresh).toHaveBeenCalledTimes(2);
  d.observed([live]);
  await d.tick();
  expect(d.refresh).toHaveBeenCalledTimes(2);
  expect(d.read).not.toHaveBeenCalled();
});

test("full time supersedes kick-off and requires both scores, including zero", async () => {
  const d = dashboard();
  expect(d.announce(live.id, "started")).toBe(true);
  d.observed([]);
  expect(d.announce(live.id, "completed")).toBe(true);
  expect(d.announce(live.id, "completed")).toBe(false);
  expect(d.announce(live.id, "started")).toBe(false);
  d.observed([live]);
  expect(d.checking()).toBe(true);
  expect(d.behind()).toBe(false);
  await d.tick();
  d.observed([{ ...finished, homeScore: null }]);
  await d.tick();
  d.observed([finished]);
  expect(d.checking()).toBe(false);
  expect(d.behind()).toBe(false);
  await d.tick();
  expect(d.refresh).toHaveBeenCalledTimes(2);
});

test("a start that only becomes visible after full time needs no more reads", async () => {
  const d = dashboard();
  d.announce(live.id, "started");
  d.observed([]);
  await d.tick(450);
  d.observed([finished]);
  await d.tick();
  expect(d.refresh).not.toHaveBeenCalled();
});

test("successive matches share reads and a new start cannot hide an older finish", async () => {
  const d = dashboard();
  const home = { ...live, id: "second", homeTeamId: "club", awayTeamId: "visitor" };
  d.announce(live.id, "completed");
  d.announce(home.id, "started");
  d.observed([]);
  d.observed([]);
  await d.tick();
  expect(d.refresh).toHaveBeenCalledTimes(1);
  d.observed([home]);
  await d.tick();
  expect(d.refresh).toHaveBeenCalledTimes(2);
  d.observed([finished, home]);
  await d.tick();
  expect(d.refresh).toHaveBeenCalledTimes(2);
});

test("repeated identical pushes cannot extend the four-read limit", async () => {
  const d = dashboard();
  d.announce(live.id, "started");
  for (let attempt = 0; attempt < 7; attempt++) {
    expect(d.announce(live.id, "started")).toBe(false);
    d.observed([]);
    await d.tick(6000);
  }
  expect(d.refresh).toHaveBeenCalledTimes(4);
  expect(d.checking()).toBe(false);
  expect(d.behind()).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  d.announce(live.id, "completed");
  d.observed([live]);
  await d.tick();
  expect(d.refresh).toHaveBeenCalledTimes(5);
});

test("a pending save and blocking recovery dialog defer one follow-up", async () => {
  const d = dashboard();
  const end = d.beginWrite();
  d.announce(live.id, "started");
  d.observed([]);
  await d.tick(800);
  d.setBlocked(true);
  end();
  await d.tick(1000);
  expect(d.refresh).not.toHaveBeenCalled();
  d.setBlocked(false);
  await d.tick(200);
  expect(d.refresh).toHaveBeenCalledTimes(1);
  expect(d.read).not.toHaveBeenCalled();
});

test("a full dashboard request takes priority over a queued fixture read", async () => {
  const d = dashboard();
  d.announce(live.id, "started");
  d.observed([]);
  await d.tick(430);
  d.request();
  await d.tick();
  expect(d.refresh).not.toHaveBeenCalled();
  expect(d.apply).toHaveBeenCalledExactlyOnceWith("full");
});

test("a follow-up never supersedes a full dashboard read in flight", async () => {
  const d = dashboard();
  d.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        setTimeout(() => resolve("saved"), 1000);
      }),
  );
  d.announce(live.id, "started");
  d.observed([]);
  d.request();
  await d.tick(1300);
  expect(d.refresh).not.toHaveBeenCalled();
  expect(d.apply).toHaveBeenCalledExactlyOnceWith("saved");
});

test("hidden and offline tabs wait for the existing return or reconnect checks", async () => {
  const d = dashboard();
  d.announce(live.id, "started");
  d.observed([]);
  d.visible(false);
  await d.tick();
  expect(d.refresh).not.toHaveBeenCalled();
  d.visible(true);
  await d.tick(200);
  expect(d.read).toHaveBeenCalledTimes(1);
  d.network.onLine = false;
  d.observed([]);
  await d.tick();
  expect(d.refresh).not.toHaveBeenCalled();
  d.network.onLine = true;
  d.observed([]);
  await d.tick();
  expect(d.refresh).toHaveBeenCalledTimes(1);
});

test.each([200, 450])("leaving the club after %i ms cancels outstanding reads", async (at) => {
  const d = dashboard();
  d.announce(live.id, "started");
  d.observed([]);
  await d.tick(at);
  d.close();
  await d.tick();
  expect(d.refresh).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
