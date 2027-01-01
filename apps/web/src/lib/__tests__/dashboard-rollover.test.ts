import { afterEach, expect, test, vi } from "vite-plus/test";
import { createDashboardResume } from "../dashboard-resume";
import { createDashboardRollover, trainingWeekStatus } from "../dashboard-rollover";
import type { DashboardSnapshot } from "../dashboard-rollover";
import { seasonWeek } from "../local-time";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function dashboard(
  day = "2026-12-27",
  time = "23:59:59",
  overrides: Partial<DashboardSnapshot["profile"]> = {},
) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(day + "T" + time + "Z"));
  const tab = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("window", tab);
  vi.stubGlobal("document", doc);
  const profile: DashboardSnapshot["profile"] = {
    createdAt: "2026-11-15T12:00:00Z",
    currentWeek: 7,
    lastProcessedGmtDate: day,
    lastMonthlyRolloverMonth: day.slice(0, 7),
    ...overrides,
  };
  const snapshot = () => ({
    loadedAt: Date.now(),
    currentWeek: profile.currentWeek ?? 1,
    profile: { ...profile },
  });
  const initial = snapshot();
  const resume = createDashboardResume<DashboardSnapshot | null>();
  const clock = createDashboardRollover(initial, resume.request);
  const stopClock = clock.watch();
  const load = vi.fn(snapshot);
  const read = vi.fn(async () => (clock.ready(profile, Date.now()) ? load() : null));
  const show = vi.fn<(value: DashboardSnapshot) => void>();
  const failure = vi.fn<(error: unknown, retry: () => Promise<void>) => void>();
  const listen = () =>
    resume.watch({
      read,
      apply(data) {
        clock.checked(data);
        if (data) {
          show(data);
        }
      },
      failure,
    });
  let stop = listen();
  return {
    ...resume,
    initial,
    profile,
    read,
    load,
    show,
    failure,
    tick: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    focus: () => tab.dispatchEvent(new Event("focus")),
    visible(visible: boolean) {
      doc.hidden = !visible;
      doc.dispatchEvent(new Event("visibilitychange"));
    },
    replaceLoader() {
      stop();
      stop = listen();
    },
    close() {
      stop();
      stopClock();
    },
  };
}

test("a visible dashboard catches up at GMT midnight and checks the later standings once", async () => {
  const d = dashboard("2026-12-29");
  await d.tick(999);
  expect(d.read).not.toHaveBeenCalled();
  await d.tick(201);
  expect(d.show).toHaveBeenCalledTimes(1);
  await d.tick(120_000);
  expect(d.show).toHaveBeenCalledTimes(2);
  await d.tick(22 * 3_600_000);
  expect(d.read).toHaveBeenCalledTimes(2);
  d.profile.lastProcessedGmtDate = "2026-12-30";
  await d.tick(2 * 3_600_000 - 120_000);
  expect(d.show).toHaveBeenCalledTimes(3);
});

test("only profile progress is checked until yesterday's delayed settlement is saved", async () => {
  const d = dashboard("2026-12-29");
  d.profile.lastProcessedGmtDate = "2026-12-28";
  await d.tick(16_200);
  expect(d.read).toHaveBeenCalledTimes(3);
  expect(d.load).not.toHaveBeenCalled();
  d.profile.lastProcessedGmtDate = "2026-12-29";
  await d.tick(15_000);
  expect(d.show).toHaveBeenCalledTimes(1);
});

test("a new tab opened during monthly rollover rechecks fixtures after delayed completion", async () => {
  const d = dashboard("2027-01-01", "00:03:00", {
    lastProcessedGmtDate: "2026-12-31",
    lastMonthlyRolloverMonth: "2026-12",
  });
  await d.tick(61_000);
  expect(d.read).toHaveBeenCalledTimes(1);
  expect(d.load).not.toHaveBeenCalled();
  d.profile.lastMonthlyRolloverMonth = "2027-01";
  await d.tick(240_000);
  expect(d.show).toHaveBeenCalledTimes(1);
  await d.tick(60_000);
  expect(d.show).toHaveBeenCalledTimes(2);
  await d.tick(3_600_000);
  expect(d.read).toHaveBeenCalledTimes(3);
});

test("a club without a prior settlement can refresh on return after onboarding", async () => {
  const d = dashboard("2026-12-29", "00:00:30", { lastProcessedGmtDate: null });
  d.focus();
  await d.tick(200);
  expect(d.show).toHaveBeenCalledTimes(1);
  await d.tick(90_000);
  expect(d.show).toHaveBeenCalledTimes(2);
});

const monday = "2026-12-28";
const previousWeek = {
  lastProcessedGmtDate: "2026-12-27",
  lastTrainingWeekStart: "2026-12-21",
};

test.each([
  { opened: "00:01:00", delay: 180_000, preference: false },
  { opened: "00:03:00", delay: 60_000, preference: false },
  { opened: "00:01:00", delay: 180_000, preference: true },
  { opened: "00:01:00", delay: 30_000, preference: false },
])(
  "a new Monday tab catches up without focus at $opened, delay $delay, kick-off change $preference",
  async ({ opened, delay, preference }) => {
    const d = dashboard(monday, opened, {
      ...previousWeek,
      preferredMatchTimeEffectiveDateGmt: preference ? monday : null,
    });
    if (preference) {
      await d.tick(10_000);
      d.profile.preferredMatchTimeEffectiveDateGmt = null;
    }
    await d.tick(delay - (preference ? 10_000 : 0));
    expect(d.load).not.toHaveBeenCalled();
    d.profile.currentWeek = 8;
    d.profile.lastTrainingWeekStart = monday;
    await d.tick(35 * 60_000);
    expect(d.show.mock.calls.map(([state]) => state.currentWeek)).toEqual([8, 8]);
    expect(seasonWeek(new Date(d.show.mock.calls[0][0].loadedAt))).toBe(5);
    d.close();
  },
);

test.each(["2026-12-27", null])(
  "a first weekly rollover waits for confirmation with previous settlement %s",
  async (lastProcessedGmtDate) => {
    const d = dashboard(monday, "00:03:00", {
      lastProcessedGmtDate,
      lastTrainingWeekStart: null,
      currentWeek: 1,
    });
    await d.tick(61_000);
    expect(d.read).toHaveBeenCalledTimes(1);
    expect(d.load).not.toHaveBeenCalled();
    d.profile.currentWeek = 2;
    d.profile.lastTrainingWeekStart = monday;
    await d.tick(240_000);
    expect(d.show.mock.lastCall?.[0].currentWeek).toBe(2);
    d.close();
  },
);

test.each([
  { lastTrainingWeekStart: monday },
  { createdAt: monday + "T00:01:00Z", lastTrainingWeekStart: null, lastProcessedGmtDate: null },
  { deletionDate: "2027-03-01" },
])("a Monday tab skips unnecessary checks for %j", async (progress) => {
  const d = dashboard(monday, "00:03:00", { ...previousWeek, ...progress });
  expect(trainingWeekStatus(d.profile, Date.now())).toBe("ready");
  await d.tick(2 * 3_600_000);
  expect(d.read).not.toHaveBeenCalled();
  d.close();
});

test("a delayed Monday job stops automatic checks without presenting last week's planner", async () => {
  const d = dashboard(monday, "01:59:50", previousWeek);
  expect(trainingWeekStatus(d.profile, Date.now())).toBe("pending");
  await d.tick(11_000);
  expect(trainingWeekStatus(d.profile, Date.now())).toBe("delayed");
  await d.tick(3_600_000);
  expect(d.read).toHaveBeenCalledTimes(1);
  d.profile.lastTrainingWeekStart = monday;
  d.profile.currentWeek = 8;
  d.focus();
  await d.tick(200);
  expect(d.show.mock.lastCall?.[0].currentWeek).toBe(8);
  expect(trainingWeekStatus(d.profile, Date.now())).toBe("ready");
  d.close();
});

test("yesterday's ready planner cannot become the new week without rollover", () => {
  const profile = { createdAt: "2026-12-01", ...previousWeek };
  expect(trainingWeekStatus(profile, Date.parse("2026-12-27T23:59:59Z"))).toBe("ready");
  expect(trainingWeekStatus(profile, Date.parse("2026-12-28T00:00:00Z"))).toBe("pending");
  const tuesday = Date.parse("2026-12-29T00:00:00Z");
  expect(trainingWeekStatus(profile, tuesday)).toBe("delayed");
  expect(trainingWeekStatus({ ...profile, lastTrainingWeekStart: monday }, tuesday)).toBe("ready");
  const firstWeek = { createdAt: "2026-12-25" };
  expect(trainingWeekStatus(firstWeek, tuesday)).toBe("ready");
  expect(trainingWeekStatus(firstWeek, tuesday, [{ updatedAt: "2026-12-26T14:00:00Z" }])).toBe(
    "delayed",
  );
});

test("a completed training date is sufficient even when a recovered job kept the week number", async () => {
  const d = dashboard(monday, "00:03:00", previousWeek);
  d.profile.lastTrainingWeekStart = monday;
  await d.tick(61_000);
  expect(d.show.mock.lastCall?.[0].currentWeek).toBe(7);
  d.close();
});

test("a Monday month change waits for training even after the monthly marker is current", async () => {
  const d = dashboard("2027-02-01", "00:03:00", {
    lastProcessedGmtDate: "2027-01-31",
    lastTrainingWeekStart: "2027-01-25",
    lastMonthlyRolloverMonth: "2027-02",
  });
  await d.tick(61_000);
  expect(d.load).not.toHaveBeenCalled();
  d.profile.lastTrainingWeekStart = "2027-02-01";
  d.profile.currentWeek = 8;
  await d.tick(240_000);
  expect(d.show.mock.lastCall?.[0].currentWeek).toBe(8);
  d.close();
});

test("a pre-midnight refresh cannot overwrite the result of the rollover read", async () => {
  const d = dashboard();
  d.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        setTimeout(() => resolve(d.initial), 1200);
      }),
  );
  d.focus();
  await d.tick(200);
  expect(d.read).toHaveBeenCalledTimes(1);
  d.profile.currentWeek = 8;
  d.profile.lastTrainingWeekStart = monday;
  await d.tick(1000);
  expect(d.show).toHaveBeenCalledWith(expect.objectContaining({ currentWeek: 8 }));
  await d.tick(300);
  expect(d.show).toHaveBeenCalledTimes(1);
  await d.tick(120_000);
  expect(d.show).toHaveBeenCalledTimes(2);
});

test("Monday waits for the scheduled kick-off change and the new stored training week", async () => {
  const d = dashboard();
  d.profile.preferredMatchTimeEffectiveDateGmt = "2026-12-28";
  await d.tick(1200);
  d.profile.preferredMatchTimeEffectiveDateGmt = null;
  await d.tick(5000);
  expect(d.show).not.toHaveBeenCalled();
  d.replaceLoader();
  d.profile.currentWeek = 8;
  d.profile.lastTrainingWeekStart = monday;
  await d.tick(10_000);
  expect(d.show).toHaveBeenCalledTimes(1);
  expect(seasonWeek(new Date(d.initial.loadedAt))).toBe(4);
  expect(seasonWeek(new Date(d.show.mock.calls[0][0].loadedAt))).toBe(5);
  await d.tick(105_000);
  expect(d.show).toHaveBeenCalledTimes(2);
});

test("the new season supersedes the last settlement and starts at week one on a Friday", async () => {
  const d = dashboard("2026-12-31");
  d.profile.lastProcessedGmtDate = "2026-12-30";
  await d.tick(6200);
  expect(d.show).not.toHaveBeenCalled();
  d.profile.lastMonthlyRolloverMonth = "2027-01";
  await d.tick(10_000);
  expect(d.show).toHaveBeenCalledTimes(1);
  expect(seasonWeek(new Date(d.show.mock.calls[0][0].loadedAt))).toBe(1);
  expect(d.show.mock.calls[0][0].currentWeek).toBe(7);
});

test("a Monday season start waits for both rollovers, including after a long delay", async () => {
  const d = dashboard("2027-01-31");
  await d.tick(481_200);
  d.profile.lastMonthlyRolloverMonth = "2027-02";
  await d.tick(420_000);
  expect(d.load).not.toHaveBeenCalled();
  d.profile.currentWeek = 8;
  d.profile.lastTrainingWeekStart = "2027-02-01";
  await d.tick(900_000);
  expect(d.show).toHaveBeenCalledTimes(1);
  await d.tick(61_000);
  expect(d.show).toHaveBeenCalledTimes(2);
});

test("overlapping saves and a recovery dialog defer midnight without dropping it", async () => {
  const d = dashboard();
  const a = d.beginWrite();
  const b = d.beginWrite();
  await d.tick(6500);
  d.profile.currentWeek = 8;
  d.profile.lastTrainingWeekStart = monday;
  a();
  d.focus();
  await d.tick(600);
  d.setBlocked(true);
  b();
  await d.tick(500);
  expect(d.read).not.toHaveBeenCalled();
  d.setBlocked(false);
  await d.tick(200);
  expect(d.show).toHaveBeenCalledTimes(1);
});

test("hidden tabs skip missed checks and read once on return", async () => {
  const d = dashboard("2026-12-31");
  d.visible(false);
  await d.tick(6 * 3_600_000);
  expect(d.read).not.toHaveBeenCalled();
  d.profile.lastMonthlyRolloverMonth = "2027-01";
  d.visible(true);
  d.focus();
  await d.tick(180_000);
  expect(d.show).toHaveBeenCalledTimes(1);
});

test("an interrupted midnight read waits for explicit Retry and then re-arms", async () => {
  const d = dashboard("2026-12-29");
  d.read.mockRejectedValueOnce(new Error("offline"));
  await d.tick(1200);
  expect(d.failure).toHaveBeenCalledTimes(1);
  d.setBlocked(true);
  d.focus();
  await d.tick(15_000);
  expect(d.read).toHaveBeenCalledTimes(1);
  await d.failure.mock.calls[0][1]();
  d.setBlocked(false);
  expect(d.show).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(1);
});

test("a stalled weekly job has bounded checks and ordinary refresh remains available", async () => {
  const d = dashboard();
  await d.tick(3 * 3_600_000);
  expect(d.read.mock.calls.length).toBeLessThanOrEqual(12);
  expect(d.show).toHaveBeenCalledTimes(1);
  d.profile.currentWeek = 8;
  d.profile.lastTrainingWeekStart = monday;
  d.focus();
  await d.tick(200);
  expect(d.show).toHaveBeenCalledTimes(2);
});

test("closing the dashboard clears the midnight clock and any deferred refresh", async () => {
  const d = dashboard();
  await d.tick(1200);
  d.close();
  expect(vi.getTimerCount()).toBe(0);
  await d.tick(86_400_000);
  expect(d.read).toHaveBeenCalledTimes(1);
});

test("midnight refresh waits for player losses after an early training settlement", async () => {
  const d = dashboard("2026-12-29", "23:59:59", { lastDecayCheckedGmtDate: "2026-12-28" });
  await d.tick(16_200);
  expect(d.load).not.toHaveBeenCalled();
  d.profile.lastDecayCheckedGmtDate = "2026-12-29";
  await d.tick(15_000);
  expect(d.show).toHaveBeenCalledTimes(1);
});
