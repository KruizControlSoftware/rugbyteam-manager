import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { announceSessionChanges, watchManagerSession } from "../manager-session";
import { createDashboardResume } from "../dashboard-resume";

type Notify = (message: { payload: { event: string; data?: unknown } }) => void;
const auth = vi.hoisted(() => ({
  current: vi.fn<() => Promise<{ userId: string }>>(),
  listen: vi.fn<(name: string, notify: Notify) => () => void>(),
}));
vi.mock("aws-amplify/auth", () => ({ getCurrentUser: auth.current }));
vi.mock("aws-amplify/utils", () => ({ Hub: { listen: auth.listen } }));

const owner = { userId: "first" };
const replace = vi.fn();
const report = vi.fn();
const channels: Array<Channel> = [];
class Channel {
  constructor(readonly name: string) {
    channels.push(this);
  }
  postMessage = vi.fn();
  close = vi.fn();
  onmessage?: () => void;
}

const storage = { setItem: vi.fn(), removeItem: vi.fn() };
let page: EventTarget & { hidden: boolean };
let locked: boolean;
let watcher: ReturnType<typeof watchManagerSession> | undefined;
function start() {
  watcher = watchManagerSession(owner.userId, report);
  return watcher;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  auth.current.mockResolvedValue(owner);
  channels.length = 0;
  locked = false;
  page = Object.assign(new EventTarget(), {
    hidden: false,
    documentElement: {
      setAttribute: (name: string) => {
        if (name === "data-session-locked") {
          locked = true;
        }
      },
      removeAttribute: (name: string) => {
        if (name === "data-session-locked") {
          locked = false;
        }
      },
    },
  });
  vi.stubGlobal("document", page);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      setTimeout,
      clearTimeout,
      location: { replace },
      BroadcastChannel: Channel,
      localStorage: storage,
    }),
  );
});

afterEach(() => {
  watcher?.stop();
  watcher = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function openDashboard() {
  const session = start();
  await Promise.resolve();
  const resume = createDashboardResume<string>();
  const read = vi.fn(async () => "current");
  const apply = vi.fn();
  const failure = vi.fn();
  const stop = resume.watch({ read, apply, failure, session });
  return { session, resume, read, apply, failure, stop };
}

function returnToTab() {
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("pageshow"));
  window.dispatchEvent(new Event("focus"));
}

test.each([10, 515])(
  "a %i ms offline session check needs just one Retry and one fresh read",
  async (delay) => {
    const { session, resume, read, apply, failure, stop } = await openDashboard();
    auth.current.mockImplementation(
      () =>
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error("offline")), delay);
        }),
    );
    read.mockRejectedValue(new Error("offline"));
    returnToTab();
    await vi.advanceTimersByTimeAsync(800);
    expect(locked).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
    expect(report.mock.calls).toEqual([["ready"], ["connection"]]);
    resume.setBlocked(true);
    returnToTab();
    await vi.advanceTimersByTimeAsync(800);
    expect(auth.current).toHaveBeenCalledTimes(2);
    auth.current.mockResolvedValue(owner);
    read.mockResolvedValue("recovered");
    await session.retry();
    resume.setBlocked(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(locked).toBe(false);
    expect(read).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledExactlyOnceWith("recovered");
    expect(failure).not.toHaveBeenCalled();
    stop();
  },
);

test("a slow verification coalesces activations and holds scheduled reads through a save", async () => {
  const { resume, read, apply, failure, stop } = await openDashboard();
  let verify!: (user: typeof owner) => void;
  auth.current.mockReturnValueOnce(
    new Promise((resolve) => {
      verify = resolve;
    }),
  );
  const old = resume.beginRead();
  returnToTab();
  const fixtures = vi.fn();
  resume.requestFixtures(fixtures);
  resume.request();
  await vi.advanceTimersByTimeAsync(500);
  expect(auth.current).toHaveBeenCalledTimes(2);
  expect(locked).toBe(true);
  expect(old()).toBe(false);
  expect(resume.beginRead()()).toBe(false);
  expect(read).not.toHaveBeenCalled();
  const finish = resume.beginWrite();
  verify(owner);
  await vi.advanceTimersByTimeAsync(500);
  expect(read).not.toHaveBeenCalled();
  finish();
  await vi.advanceTimersByTimeAsync(500);
  expect(read).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledExactlyOnceWith("current");
  expect(failure).not.toHaveBeenCalled();
  expect(fixtures).not.toHaveBeenCalled();
  stop();
});

test("a superseded dashboard failure cannot queue a Retry behind session recovery", async () => {
  const { session, read, apply, failure, stop } = await openDashboard();
  let reject!: (error: Error) => void;
  read.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  returnToTab();
  await vi.advanceTimersByTimeAsync(200);
  expect(read).toHaveBeenCalledOnce();
  auth.current.mockRejectedValueOnce(new Error("offline"));
  channels[0].onmessage!();
  reject(new Error("offline"));
  await vi.advanceTimersByTimeAsync(500);
  expect(locked).toBe(true);
  expect(failure).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
  await session.retry();
  await vi.advanceTimersByTimeAsync(500);
  expect(read).toHaveBeenCalledTimes(2);
  expect(apply).toHaveBeenCalledExactlyOnceWith("current");
  stop();
});

test("switching windows during a slow check rechecks the owner before any dashboard read", async () => {
  const { read, stop } = await openDashboard();
  let verify!: (user: typeof owner) => void;
  auth.current.mockReturnValueOnce(
    new Promise((resolve) => {
      verify = resolve;
    }),
  );
  returnToTab();
  window.dispatchEvent(new Event("blur"));
  auth.current.mockResolvedValueOnce({ userId: "second" });
  window.dispatchEvent(new Event("focus"));
  verify(owner);
  await vi.advanceTimersByTimeAsync(800);
  expect(report.mock.calls).toEqual([["ready"], ["ended"]]);
  expect(locked).toBe(true);
  expect(read).not.toHaveBeenCalled();
  expect(replace).toHaveBeenCalledExactlyOnceWith("/auth");
  stop();
});

test("a failed retry, an owner change or unmount cannot release a deferred dashboard read", async () => {
  const { session, read, stop } = await openDashboard();
  auth.current.mockRejectedValue(new Error("offline"));
  returnToTab();
  await vi.advanceTimersByTimeAsync(500);
  await session.retry();
  await vi.advanceTimersByTimeAsync(500);
  expect(report.mock.calls).toEqual([["ready"], ["connection"], ["connection"]]);
  expect(read).not.toHaveBeenCalled();
  auth.current.mockResolvedValue({ userId: "second" });
  await session.retry();
  await vi.advanceTimersByTimeAsync(500);
  expect(report).toHaveBeenLastCalledWith("ended");
  expect(locked).toBe(true);
  expect(read).not.toHaveBeenCalled();
  stop();
});

test("a detached dashboard never reads after a pending session check succeeds", async () => {
  const { read, stop } = await openDashboard();
  returnToTab();
  stop();
  await vi.advanceTimersByTimeAsync(500);
  expect(locked).toBe(false);
  expect(read).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test("the first render and a restored page stay covered until the owner is verified", async () => {
  start();
  expect(locked).toBe(true);
  expect(report).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(locked).toBe(false);
  expect(report).toHaveBeenLastCalledWith("ready");
  window.dispatchEvent(new Event("pagehide"));
  expect(locked).toBe(true);
  window.dispatchEvent(new Event("pageshow"));
  expect(locked).toBe(true);
  await Promise.resolve();
  expect(locked).toBe(false);
  expect(replace).not.toHaveBeenCalled();
});

test("a missed signal is caught when the tab becomes visible under another identity", async () => {
  start();
  await Promise.resolve();
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  expect(locked).toBe(true);
  auth.current.mockResolvedValue({ userId: "second" });
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  expect(locked).toBe(true);
  expect(report).toHaveBeenLastCalledWith("ended");
  expect(replace).toHaveBeenCalledWith("/auth");
  window.dispatchEvent(new Event("focus"));
  expect(replace).toHaveBeenCalledTimes(1);
});

test("a background tab cannot reveal a cached owner on a late reply or a same-owner signal", async () => {
  start();
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  channels[0].onmessage!();
  await Promise.resolve();
  expect(locked).toBe(true);
  expect(report).not.toHaveBeenCalled();
  page.hidden = false;
  window.dispatchEvent(new Event("focus"));
  await Promise.resolve();
  expect(report.mock.calls).toEqual([["ready"]]);
  expect(locked).toBe(false);
});

test("sign-out covers a visible tab immediately and an older successful read cannot reopen it", async () => {
  start();
  await Promise.resolve();
  let resolve!: (value: typeof owner) => void;
  const slow = new Promise<typeof owner>((done) => {
    resolve = done;
  });
  auth.current.mockReturnValueOnce(slow);
  window.dispatchEvent(new Event("focus"));
  auth.current.mockRejectedValueOnce(
    Object.assign(new Error(), { name: "UserUnAuthenticatedException" }),
  );
  channels[0].onmessage!();
  expect(locked).toBe(true);
  await Promise.resolve();
  resolve(owner);
  await slow;
  expect(locked).toBe(true);
  expect(report.mock.calls).toEqual([["ready"], ["ended"]]);
  expect(replace).toHaveBeenCalledWith("/auth");
});

test("a connection failure stays covered, waits for Retry and resumes the same manager", async () => {
  const active = start();
  await Promise.resolve();
  auth.current.mockRejectedValueOnce(new Error("Network error"));
  window.dispatchEvent(new Event("focus"));
  await Promise.resolve();
  expect(locked).toBe(true);
  expect(report).toHaveBeenLastCalledWith("connection");
  window.dispatchEvent(new Event("focus"));
  expect(auth.current).toHaveBeenCalledTimes(2);
  await active.retry();
  expect(locked).toBe(false);
  expect(report).toHaveBeenLastCalledWith("ready");
  expect(replace).not.toHaveBeenCalled();
});

test("unknown errors fail closed and a changed owner is never shown on recovery", async () => {
  auth.current.mockRejectedValueOnce(new Error("Session unavailable"));
  start();
  await Promise.resolve();
  expect(locked).toBe(true);
  expect(report).toHaveBeenCalledWith("reload");
  auth.current.mockResolvedValue({ userId: "second" });
  channels[0].onmessage!();
  await Promise.resolve();
  expect(locked).toBe(true);
  expect(report.mock.calls).toEqual([["reload"], ["ended"]]);
});

test("Retry rechecks identity before it restores any interrupted view", async () => {
  const active = start();
  await Promise.resolve();
  auth.current.mockRejectedValueOnce(new Error("offline"));
  window.dispatchEvent(new Event("focus"));
  await Promise.resolve();
  auth.current.mockResolvedValue({ userId: "second" });
  await active.retry();
  expect(report.mock.calls).toEqual([["ready"], ["connection"], ["ended"]]);
  expect(locked).toBe(true);
  expect(replace).toHaveBeenCalledExactlyOnceWith("/auth");
});

test("unmount releases the listeners and ignores results that belong to an old route", async () => {
  auth.current.mockResolvedValue({ userId: "second" });
  start().stop();
  watcher = undefined;
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("pagehide"));
  page.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  expect(channels[0].close).toHaveBeenCalledOnce();
  expect(auth.current).toHaveBeenCalledOnce();
  expect(report).not.toHaveBeenCalled();
  expect(locked).toBe(false);
  expect(replace).not.toHaveBeenCalled();
});

test("only sign-in and sign-out announce an identity-free check", () => {
  const stop = vi.fn();
  auth.listen.mockReturnValue(stop);
  const unsubscribe = announceSessionChanges();
  const notify = auth.listen.mock.calls[0][1];
  for (const event of ["signedIn", "tokenRefresh", "signedOut"]) {
    notify({ payload: { event, data: owner } });
  }
  expect(channels).toHaveLength(2);
  for (const channel of channels) {
    expect(channel.postMessage.mock.calls).toEqual([["check"]]);
    expect(channel.close).toHaveBeenCalledOnce();
  }
  unsubscribe();
  expect(stop).toHaveBeenCalledOnce();
});

test("storage fallback ignores unrelated keys and reacts to a sign-out or cleared storage", async () => {
  Object.assign(window, { BroadcastChannel: undefined });
  announceSessionChanges();
  auth.listen.mock.calls[0][1]({ payload: { event: "signedOut" } });
  expect(storage.setItem).toHaveBeenCalledWith("rugby:session-change", "check");
  expect(storage.removeItem).toHaveBeenCalledWith("rugby:session-change");
  start();
  await Promise.resolve();
  for (const key of ["theme", "rugby:session-change", null]) {
    window.dispatchEvent(Object.assign(new Event("storage"), { key, newValue: "check" }));
    expect(locked).toBe(key !== "theme");
    await Promise.resolve();
  }
  expect(auth.current).toHaveBeenCalledTimes(3);
});
