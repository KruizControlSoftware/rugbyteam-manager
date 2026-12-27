import { afterEach, expect, test, vi } from "vite-plus/test";
import { z } from "zod";
import { watchDashboardResume } from "../dashboard-resume";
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
  const state = { version: 0, saving: false, pending: false };
  const stop = watchDashboardResume(
    read,
    apply,
    failure,
    () => (state.saving ? null : state.version),
    () => state.pending,
  );
  return {
    read,
    apply,
    failure,
    state,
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
  t.state.saving = true;
  t.focus();
  await t.settle();
  expect(t.read).toHaveBeenCalledTimes(1);
  t.state.saving = false;
  t.state.version = 1;
  t.focus();
  await t.settle();
  resolve("18:00");
  await t.settle();
  expect(t.apply.mock.calls).toEqual([["19:00"]]);
});

test("a completed intervening write invalidates an older read failure", async () => {
  const t = simulateTab();
  t.read.mockImplementationOnce(async () => {
    t.state.version = 2;
    throw new Error("offline");
  });
  t.focus();
  await t.settle();
  expect(t.failure).not.toHaveBeenCalled();
});

test("failed reads use an explicit retry and focus leaves recovery intact", async () => {
  const t = simulateTab();
  t.read.mockRejectedValueOnce(new Error("network offline"));
  t.focus();
  await t.settle();
  expect(t.failure).toHaveBeenCalledTimes(1);
  t.state.pending = true;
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
  vi.stubGlobal("localStorage", undefined);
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
  vi.stubGlobal("localStorage", {
    length: 1,
    key: () => "ranking:yesterday",
    getItem: () => '["old"]',
    removeItem,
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
