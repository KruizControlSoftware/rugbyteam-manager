import { afterEach, expect, test, vi } from "vite-plus/test";
import { z } from "zod";
import { createDashboardResume } from "../dashboard-resume";
import { listManagerRows, readDailyCache } from "../manager-data";
import { classifyFailure } from "../recovery";
import { dashboardEditor } from "../dashboard-draft";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function simulateTab() {
  vi.useFakeTimers();
  const tab = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("window", tab);
  vi.stubGlobal("document", doc);
  const read = vi.fn(async () => "19:00");
  const apply = vi.fn<(data: string) => void>();
  const failure = vi.fn<(error: unknown, retry: () => Promise<void>) => void>();
  const resume = createDashboardResume<string>();
  const stop = resume.watch({ read, apply, failure });
  return {
    ...resume,
    read,
    apply,
    failure,
    stop,
    focus: () => tab.dispatchEvent(new Event("focus")),
    restore: () => tab.dispatchEvent(new Event("pageshow")),
    hide: () => tab.dispatchEvent(new Event("pagehide")),
    visible: (visible: boolean) => {
      doc.hidden = !visible;
      doc.dispatchEvent(new Event("visibilitychange"));
    },
    settle: () => vi.advanceTimersByTimeAsync(200),
  };
}

test("a private tab reads the latest saved value once per return without shared storage", async () => {
  const t = simulateTab();
  t.visible(false);
  t.focus();
  await t.settle();
  expect(t.read).not.toHaveBeenCalled();
  t.visible(true);
  t.focus();
  t.restore();
  await t.settle();
  expect(t.read).toHaveBeenCalledTimes(1);
  expect(t.apply).toHaveBeenCalledWith("19:00");
  t.read.mockResolvedValueOnce("18:00");
  t.focus();
  await t.settle();
  t.restore();
  await t.settle();
  expect(t.apply.mock.calls.flat()).toEqual(["19:00", "18:00", "19:00"]);
});

test("late Home replies cannot publish values or open recovery during a tab return", async () => {
  const t = simulateTab();
  const old = t.beginRead();
  expect(old()).toBe(true);
  t.visible(false);
  expect(old()).toBe(false);
  t.visible(true);
  t.focus();
  // The next dashboard read is still coalescing. A visibility check alone
  // would accept both a stale success and a stale failure at this point.
  expect(t.read).not.toHaveBeenCalled();
  expect(old()).toBe(false);
  await t.settle();
  expect(t.apply).toHaveBeenCalledTimes(1);
  expect(old()).toBe(false);
  expect(t.beginRead()()).toBe(true);
});

test("a new activation supersedes Home reads even without a hidden event", async () => {
  const t = simulateTab();
  const before = t.beginRead();
  t.focus();
  expect(before()).toBe(false);
  const during = t.beginRead();
  t.restore();
  expect(during()).toBe(false);
  await t.settle();
  expect(t.read).toHaveBeenCalledTimes(1);
  expect(t.failure).not.toHaveBeenCalled();
});

test("Leaderboard reads stop before a replacement snapshot can update the view", async () => {
  const t = simulateTab();
  let active = true;
  const results = t.beginRead(() => active);
  const poll = t.beginRead(() => active);
  t.hide();
  t.restore();
  expect(results()).toBe(false);
  expect(poll()).toBe(false);
  expect(t.read).not.toHaveBeenCalled();
  await t.settle();
  const ranking = t.beginRead(() => active);
  expect(ranking()).toBe(true);
  active = false;
  expect(ranking()).toBe(false);
});

test("explicit Retry survives a tab switch but cannot update a replaced query", async () => {
  const t = simulateTab();
  let active = true;
  t.setBlocked(true);
  const retry = t.beginRead(() => active, true);
  t.visible(false);
  t.visible(true);
  await t.settle();
  expect(t.read).not.toHaveBeenCalled();
  expect(retry()).toBe(true);
  active = false;
  expect(retry()).toBe(false);
});

test("a save by itself keeps valid Home reads, a deferred refresh supersedes them", async () => {
  const t = simulateTab();
  const before = t.beginRead();
  const finish = t.beginWrite();
  expect(before()).toBe(true);
  t.request();
  expect(before()).toBe(false);
  await t.settle();
  expect(t.read).not.toHaveBeenCalled();
  finish();
  await t.settle();
  expect(t.read).toHaveBeenCalledTimes(1);
  expect(t.beginRead()()).toBe(true);
});

test("returning mid-save requests one fresh read on completion without another focus", async () => {
  const t = simulateTab();
  const finish = t.beginWrite();
  t.focus();
  t.restore();
  await t.settle();
  expect(t.read).not.toHaveBeenCalled();
  finish();
  await t.settle();
  expect(t.apply.mock.calls).toEqual([["19:00"]]);
});

test("a save during a slow read requests fresh data without waiting for the old response", async () => {
  const t = simulateTab();
  let release!: (value: string) => void;
  t.read.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        release = resolve;
      }),
  );
  t.focus();
  await t.settle();
  const finish = t.beginWrite();
  await t.settle();
  finish();
  await t.settle();
  const appliedBeforeReply = t.apply.mock.calls.slice();
  release("18:00");
  await t.settle();
  expect(appliedBeforeReply).toEqual([["19:00"]]);
  expect(t.apply.mock.calls).toEqual([["19:00"]]);
});

test("in-flight responses cannot overwrite a later save or newer return", async () => {
  const t = simulateTab();
  let resolve!: (value: string) => void;
  t.read.mockImplementationOnce(
    () =>
      new Promise<string>((done) => {
        resolve = done;
      }),
  );
  t.focus();
  await t.settle();
  const finish = t.beginWrite();
  t.focus();
  await t.settle();
  expect(t.read).toHaveBeenCalledTimes(1);
  finish();
  t.focus();
  await t.settle();
  resolve("18:00");
  await t.settle();
  expect(t.apply.mock.calls).toEqual([["19:00"]]);
});

test("a completed intervening write invalidates an older read failure", async () => {
  const t = simulateTab();
  t.read.mockImplementationOnce(async () => {
    t.beginWrite()();
    throw new Error("offline");
  });
  t.focus();
  await t.settle();
  await t.settle();
  expect(t.failure).not.toHaveBeenCalled();
  expect(t.apply.mock.calls).toEqual([["19:00"]]);
});

test("overlapping saves and repeated activation coalesce after the final save", async () => {
  const t = simulateTab();
  t.focus();
  const first = t.beginWrite();
  const second = t.beginWrite();
  t.restore();
  await t.settle();
  first();
  first();
  t.focus();
  await t.settle();
  expect(t.read).not.toHaveBeenCalled();
  second();
  const third = t.beginWrite();
  await t.settle();
  expect(t.read).not.toHaveBeenCalled();
  third();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(t.apply.mock.calls).toEqual([["19:00"]]);
  expect(t.read).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("ordinary saves, screen changes and settling a dialog do not initiate reads", async () => {
  const t = simulateTab();
  const finish = t.beginWrite();
  t.setBlocked(true);
  finish();
  t.focus();
  t.setBlocked(false);
  await t.settle();
  expect(t.read).not.toHaveBeenCalled();
  t.focus();
  await t.settle();
  t.beginWrite()();
  await t.settle();
  expect(t.read).toHaveBeenCalledTimes(1);
});

test("the return survives replacement of the router baseline during a save", async () => {
  const t = simulateTab();
  const finish = t.beginWrite();
  t.focus();
  await t.settle();
  t.stop();
  const latest = vi.fn(async () => "20:00");
  const stop = t.watch({ read: latest, apply: t.apply, failure: t.failure });
  finish();
  await t.settle();
  expect(t.read).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(1);
  expect(t.apply.mock.calls).toEqual([["20:00"]]);
  stop();
});

test.each(["hide", "leave", "stop"] as const)(
  "a pending return is cancelled on %s",
  async (action) => {
    const t = simulateTab();
    const finish = t.beginWrite();
    t.focus();
    await t.settle();
    if (action === "hide") {
      t.visible(false);
    } else if (action === "leave") {
      t.hide();
    } else {
      t.stop();
    }
    finish();
    await t.settle();
    expect(t.read).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    t.visible(true);
    t.restore();
    await t.settle();
    expect(t.read).toHaveBeenCalledTimes(action === "stop" ? 0 : 1);
  },
);

test("a deferred read respects recovery and waits for explicit Retry on a connection failure", async () => {
  const t = simulateTab();
  const finish = t.beginWrite();
  t.focus();
  t.setBlocked(true);
  finish();
  await t.settle();
  expect(t.read).not.toHaveBeenCalled();
  t.read.mockRejectedValueOnce(new Error("offline"));
  t.setBlocked(false);
  await t.settle();
  expect(t.failure).toHaveBeenCalledTimes(1);
  t.setBlocked(true);
  t.restore();
  await t.settle();
  expect(t.read).toHaveBeenCalledTimes(1);
  await t.failure.mock.calls[0][1]();
  t.setBlocked(false);
  await t.settle();
  expect(t.read).toHaveBeenCalledTimes(2);
  expect(t.apply.mock.calls).toEqual([["19:00"]]);
});

test("recovery opening during a read defers its replacement until the dialog closes", async () => {
  const t = simulateTab();
  t.read.mockImplementationOnce(async () => {
    t.setBlocked(true);
    return "stale";
  });
  t.focus();
  await t.settle();
  t.restore();
  await t.settle();
  expect(t.apply).not.toHaveBeenCalled();
  expect(t.read).toHaveBeenCalledTimes(1);
  t.setBlocked(false);
  await t.settle();
  expect(t.apply.mock.calls).toEqual([["19:00"]]);
});

test("a detached dashboard ignores a late read and an old recovery callback", async () => {
  const t = simulateTab();
  t.read.mockRejectedValueOnce(new Error("offline"));
  t.focus();
  await t.settle();
  const retry = t.failure.mock.calls[0][1];
  t.read.mockImplementationOnce(async () => {
    t.stop();
    return "stale";
  });
  await retry();
  await retry();
  await t.settle();
  expect(t.apply).not.toHaveBeenCalled();
  expect(t.read).toHaveBeenCalledTimes(2);
  expect(t.failure).toHaveBeenCalledTimes(1);
});

test("a save during the explicit retry still requires the latest snapshot", async () => {
  const t = simulateTab();
  t.read.mockRejectedValueOnce(new Error("offline"));
  t.focus();
  await t.settle();
  t.setBlocked(true);
  t.read.mockImplementationOnce(async () => {
    t.beginWrite()();
    return "stale";
  });
  await t.failure.mock.calls[0][1]();
  expect(t.apply).not.toHaveBeenCalled();
  t.setBlocked(false);
  await t.settle();
  expect(t.read).toHaveBeenCalledTimes(3);
  expect(t.apply.mock.calls).toEqual([["19:00"]]);
});

test("a late failure after a successful replacement read never opens recovery", async () => {
  const t = simulateTab();
  let reject!: (error: Error) => void;
  t.read.mockImplementationOnce(
    () =>
      new Promise<string>((_, fail) => {
        reject = fail;
      }),
  );
  t.focus();
  await t.settle();
  t.beginWrite()();
  await t.settle();
  reject(new Error("connection lost"));
  await t.settle();
  expect(t.apply.mock.calls).toEqual([["19:00"]]);
  expect(t.failure).not.toHaveBeenCalled();
});

test("failed reads use an explicit retry and focus leaves recovery intact", async () => {
  const t = simulateTab();
  t.read.mockRejectedValueOnce(new Error("network offline"));
  t.focus();
  await t.settle();
  expect(t.failure).toHaveBeenCalledTimes(1);
  t.setBlocked(true);
  t.focus();
  await t.settle();
  expect(t.read).toHaveBeenCalledTimes(1);
  await t.failure.mock.calls[0][1]();
  expect(t.apply).toHaveBeenCalledWith("19:00");
});

test("page departure and unmount cancel delayed checks and remove listeners", async () => {
  const t = simulateTab();
  t.focus();
  t.hide();
  await t.settle();
  t.restore();
  t.stop();
  t.focus();
  t.visible(true);
  await t.settle();
  expect(t.read).not.toHaveBeenCalled();
});

test("clean edits adopt remote changes, local edits survive unrelated changes and conflicts block", () => {
  vi.stubGlobal("window", {});
  const editor = dashboardEditor(
    { id: "manager", createdAt: "2026-01-01T10:00:00.000Z" },
    "teamName",
    "base",
    "base",
    null,
  );
  editor.receive("new", "new", null);
  expect(editor.current()).toBe("new");
  editor.stage("mine");
  editor.receive("new", "new", null);
  expect(editor.current()).toBe("mine");
  expect(() => editor.receive("other", "other", null)).toThrow(/reload/i);
  expect(editor.current()).toBe("mine");
});

test("returning bypasses the same day's cached ranking and prunes old keys", () => {
  const removeItem = vi.fn();
  vi.stubGlobal("window", {
    localStorage: {
      length: 1,
      key: () => "ranking:yesterday",
      getItem: () => '["old"]',
      removeItem,
    },
  });
  expect(readDailyCache("ranking:", "ranking:today", z.array(z.string()), true)).toBeUndefined();
  expect(removeItem).toHaveBeenCalledWith("ranking:yesterday");
});

test("a partial dashboard read retains its connection failure for Retry", async () => {
  const failure = await listManagerRows("mine", "squad", async () => ({
    data: [],
    errors: [{ message: "Network error" }],
  })).catch(classifyFailure);
  expect(failure).toBe("connection");
});
