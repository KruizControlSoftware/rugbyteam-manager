import { afterEach, expect, test, vi } from "vite-plus/test";
import { trackViewer } from "../viewer-attendance";
import type { ViewerSignal } from "../viewer-attendance";

afterEach(() => {
  vi.useRealTimers();
});

test("renew only an open window, close on pagehide, return with a fresh visit and stop at full time", async () => {
  vi.useFakeTimers();
  const events = new EventTarget();
  const signals: Array<ViewerSignal> = [];
  let finished = false;
  const stop = trackViewer(
    events,
    async (signal) => {
      signals.push(signal);
    },
    vi.fn(),
    () => finished,
  );
  events.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(15_000);
  events.dispatchEvent(new Event("pagehide"));
  await vi.advanceTimersByTimeAsync(45_000);
  expect(signals.map((s) => s.payload)).toEqual([
    { open: true, sequence: 1 },
    { open: true, sequence: 2 },
    { open: false, sequence: 3 },
  ]);
  events.dispatchEvent(new Event("pageshow"));
  expect(signals[3].commandId).not.toBe(signals[0].commandId);
  expect(signals[3].payload).toEqual({ open: true, sequence: 1 });
  events.dispatchEvent(new Event("online"));
  expect(signals[4].payload).toEqual({ open: true, sequence: 2 });
  finished = true;
  await vi.advanceTimersByTimeAsync(30_000);
  stop();
  expect(signals).toHaveLength(5);
  expect(vi.getTimerCount()).toBe(0);
});

test("reopening a viewer is independent of the closed one and reports only current connection issues", async () => {
  vi.useFakeTimers();
  const events = new EventTarget();
  const report = vi.fn();
  const send = vi.fn<(signal: ViewerSignal) => Promise<void>>().mockResolvedValue(undefined);
  send.mockRejectedValueOnce(new Error("offline"));
  const close = trackViewer(events, send, report, () => false);
  await vi.advanceTimersByTimeAsync(1);
  expect(report).toHaveBeenLastCalledWith(true);
  events.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(1);
  expect(report).toHaveBeenLastCalledWith(false);
  close();
  const secondClose = trackViewer(events, send, report, () => false);
  events.dispatchEvent(new Event("online"));
  secondClose();
  await vi.advanceTimersByTimeAsync(60_000);
  const signals = send.mock.calls.map(([signal]) => signal);
  expect(signals.map((s) => s.payload.open)).toEqual([true, true, false, true, true, false]);
  expect(signals[2].commandId).not.toBe(signals[3].commandId);
  expect(report).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
