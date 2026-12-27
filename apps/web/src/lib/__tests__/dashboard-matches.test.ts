import { afterEach, expect, test, vi } from "vite-plus/test";
import { CONNECTION_STATE_CHANGE, ConnectionState } from "aws-amplify/api";
import { createDashboardResume } from "../dashboard-resume";
import { watchDashboardMatches } from "../dashboard-matches";

type Observer = {
  next: (event: { eventType: string; matchId: unknown }) => void;
  error: (error: Error) => void;
  complete: () => void;
};
type HubMessage = { payload: { event: string; data?: { connectionState: ConnectionState } } };
const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  listen: vi.fn<(channel: string, next: (message: HubMessage) => void) => () => void>(),
}));
vi.mock("../load-amplify-data-client", () => ({ loadAmplifyDataClient: mocks.load }));
vi.mock("aws-amplify/utils", () => ({ Hub: { listen: mocks.listen } }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function dashboard() {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const tab = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const network = { onLine: true };
  vi.stubGlobal("window", tab);
  vi.stubGlobal("navigator", network);
  vi.stubGlobal("document", doc);
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((_observer: Observer) => ({ unsubscribe }));
  const client = { models: { MatchLiveEvent: { onCreate: () => ({ subscribe }) } } };
  mocks.load.mockResolvedValue(client);
  const unlisten = vi.fn();
  mocks.listen.mockReturnValue(unlisten);
  const resume = createDashboardResume<string>();
  const read = vi.fn(async () => "saved");
  const apply = vi.fn();
  const failure = vi.fn<(error: Error, retry: () => void) => void>();
  const stop = resume.watch({ read, apply, failure: vi.fn() });
  const change = vi.fn(resume.request);
  const close = watchDashboardMatches(change, failure);
  return {
    ...resume,
    network,
    read,
    apply,
    failure,
    change,
    subscribe,
    unsubscribe,
    unlisten,
    events: (index = 0) => subscribe.mock.calls[index][0],
    signal(state: ConnectionState) {
      mocks.listen.mock.calls[0][1]({
        payload: { event: CONNECTION_STATE_CHANGE, data: { connectionState: state } },
      });
    },
    online: () => tab.dispatchEvent(new Event("online")),
    visible(value: boolean) {
      doc.hidden = !value;
      doc.dispatchEvent(new Event("visibilitychange"));
    },
    async tick(ms = 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await vi.dynamicImportSettled();
    },
    close() {
      close();
      stop();
    },
  };
}

test("initial connection, a normal disconnect pending and unrelated Hub messages are quiet", async () => {
  const d = dashboard();
  await d.tick();
  expect(mocks.listen).toHaveBeenCalledWith("api", expect.any(Function));
  const emit = mocks.listen.mock.calls[0][1];
  emit({ payload: { event: "other", data: { connectionState: ConnectionState.Disconnected } } });
  emit({ payload: { event: CONNECTION_STATE_CHANGE } });
  d.signal(ConnectionState.Connecting);
  d.signal(ConnectionState.Connected);
  d.signal(ConnectionState.ConnectedPendingDisconnect);
  d.signal(ConnectionState.Connected);
  await d.tick(5000);
  expect(d.read).not.toHaveBeenCalled();
  expect(d.subscribe).toHaveBeenCalledTimes(1);
  d.close();
});

test("a missed kickoff and a later missed finish are recovered without focus or new events", async () => {
  const d = dashboard();
  await d.tick();
  d.signal(ConnectionState.Connected);
  d.signal(ConnectionState.ConnectedPendingNetwork);
  d.signal(ConnectionState.ConnectionDisrupted);
  d.signal(ConnectionState.Connecting);
  d.read.mockResolvedValueOnce("new live fixture");
  d.online();
  d.signal(ConnectionState.Connected);
  d.signal(ConnectionState.Connected);
  await d.tick(200);
  expect(d.apply.mock.calls).toEqual([["new live fixture"]]);
  d.signal(ConnectionState.ConnectedPendingKeepAlive);
  d.read.mockResolvedValueOnce("final score");
  d.signal(ConnectionState.Connected);
  await d.tick(200);
  expect(d.apply.mock.calls).toEqual([["new live fixture"], ["final score"]]);
  expect(d.subscribe).toHaveBeenCalledTimes(1);
  d.close();
});

test("a transport that goes straight back to connecting still triggers catch-up", async () => {
  const d = dashboard();
  await d.tick();
  d.signal(ConnectionState.Connected);
  d.signal(ConnectionState.Connecting);
  d.signal(ConnectionState.Connected);
  await d.tick(200);
  expect(d.read).toHaveBeenCalledTimes(1);
  d.close();
});

test("a later finish supersedes a slow catch-up for a missed kickoff", async () => {
  const d = dashboard();
  await d.tick();
  d.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        setTimeout(() => resolve("stale live fixture"), 600);
      }),
  );
  d.online();
  await d.tick(200);
  d.read.mockResolvedValueOnce("final score");
  d.events().next({ eventType: "completed", matchId: "fixture" });
  await d.tick(1000);
  expect(d.read).toHaveBeenCalledTimes(2);
  expect(d.apply.mock.calls).toEqual([["final score"]]);
  d.close();
});

test("an entire match can pass offline while a save and a dialog defer the catch-up", async () => {
  const d = dashboard();
  await d.tick();
  const release = d.beginWrite();
  d.online();
  await d.tick(500);
  d.setBlocked(true);
  release();
  await d.tick(500);
  expect(d.read).not.toHaveBeenCalled();
  d.setBlocked(false);
  await d.tick(200);
  expect(d.read).toHaveBeenCalledTimes(1);
  d.close();
});

test("a hidden dashboard reads once when shown and ignores further signals after unmount", async () => {
  const d = dashboard();
  await d.tick();
  d.visible(false);
  d.signal(ConnectionState.Disconnected);
  d.signal(ConnectionState.Connected);
  await d.tick(200);
  expect(d.read).not.toHaveBeenCalled();
  d.visible(true);
  await d.tick(200);
  expect(d.read).toHaveBeenCalledTimes(1);
  d.close();
  d.online();
  d.events().next({ eventType: "started", matchId: "late" });
  d.signal(ConnectionState.Disconnected);
  d.signal(ConnectionState.Connected);
  expect(d.change).toHaveBeenCalledTimes(1);
  expect(d.unlisten).toHaveBeenCalledTimes(1);
  expect(d.unsubscribe).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("only identifiable starts and finishes request a dashboard refresh", async () => {
  const d = dashboard();
  await d.tick();
  const send = d.events().next;
  send({ eventType: "try", matchId: "game" });
  send({ eventType: "started", matchId: 42 });
  send({ eventType: "completed", matchId: "" });
  send({ eventType: "started", matchId: "game" });
  send({ eventType: "completed", matchId: "game" });
  await d.tick(200);
  expect(d.change.mock.calls).toEqual([
    [{ eventType: "started", matchId: "game" }],
    [{ eventType: "completed", matchId: "game" }],
  ]);
  expect(d.read).toHaveBeenCalledTimes(1);
  d.close();
});

test("a dead subscription is replaced once, ignoring its late events and completion", async () => {
  const d = dashboard();
  await d.tick();
  const old = d.events();
  old.error(new Error("network"));
  old.complete();
  await d.tick(1000);
  await d.tick(200);
  expect(d.subscribe).toHaveBeenCalledTimes(2);
  expect(d.read).toHaveBeenCalledTimes(1);
  old.next({ eventType: "completed", matchId: "old" });
  d.events(1).next({ eventType: "started", matchId: "live" });
  expect(d.change.mock.calls).toEqual([[], [{ eventType: "started", matchId: "live" }]]);
  d.close();
  expect(d.unsubscribe).toHaveBeenCalledTimes(2);
  expect(mocks.listen).toHaveBeenCalledTimes(1);
});

test("replacement pauses offline or hidden, and the next retry timer is cleared on logout", async () => {
  const d = dashboard();
  await d.tick();
  d.network.onLine = false;
  d.events().complete();
  await d.tick(5000);
  d.visible(false);
  d.network.onLine = true;
  d.online();
  await d.tick(5000);
  expect(d.subscribe).toHaveBeenCalledTimes(1);
  d.visible(true);
  await d.tick();
  expect(d.subscribe).toHaveBeenCalledTimes(2);
  d.events(1).complete();
  d.close();
  await d.tick(60_000);
  expect(d.subscribe).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

test("persistent setup failures stop after three retries and wait for an explicit Retry", async () => {
  const d = dashboard();
  await d.tick();
  const error = new Error("network");
  mocks.load.mockRejectedValue(error);
  d.events().error(error);
  for (const ms of [1000, 4000, 15_000]) {
    await d.tick(ms);
  }
  expect(d.failure).toHaveBeenCalledTimes(1);
  const [issue, retry] = d.failure.mock.calls[0];
  expect(issue.cause).toBe(error);
  d.online();
  await d.tick(120_000);
  expect(mocks.load).toHaveBeenCalledTimes(4);
  mocks.load.mockResolvedValue({
    models: { MatchLiveEvent: { onCreate: () => ({ subscribe: d.subscribe }) } },
  });
  retry();
  await d.tick();
  await d.tick(200);
  expect(d.subscribe).toHaveBeenCalledTimes(2);
  expect(d.read).toHaveBeenCalledTimes(1);
  d.close();
});

test("closing before the data client loads cannot install a listener for a previous club", async () => {
  const d = dashboard();
  d.close();
  await d.tick();
  expect(d.subscribe).not.toHaveBeenCalled();
  expect(mocks.listen).not.toHaveBeenCalled();
});

test("a listener ending inside subscribe is released before its replacement", async () => {
  const d = dashboard();
  d.subscribe.mockImplementationOnce((observer) => {
    observer.complete();
    return { unsubscribe: d.unsubscribe };
  });
  await d.tick();
  expect(d.unsubscribe).toHaveBeenCalledTimes(1);
  await d.tick(1000);
  await d.tick(200);
  expect(d.subscribe).toHaveBeenCalledTimes(2);
  expect(d.read).toHaveBeenCalledTimes(1);
  d.close();
  expect(d.unsubscribe).toHaveBeenCalledTimes(2);
});
