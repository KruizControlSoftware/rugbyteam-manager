import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  createDraftWriter,
  createSquadDraftWriter,
  lockSquad,
  squadDraftSource,
  writeSquadDraft,
} from "../squad-draft";
const save = vi.hoisted(() => vi.fn());
vi.mock("../load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({ mutations: { saveOnboardingProgress: save } }),
}));

beforeEach(() => {
  save.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const key = "rugby:squad:club";
function useTab(storage: Map<string, string>) {
  vi.stubGlobal("localStorage", {
    getItem: (id: string) => storage.get(id) ?? null,
    setItem: (id: string, value: string) => storage.set(id, value),
    removeItem: (id: string) => storage.delete(id),
  });
}

test("refresh in a second private tab never republishes a cancelled edit", async () => {
  const first = new Map<string, string>();
  const second = new Map<string, string>();
  const edit = JSON.stringify({ count: 35, editingId: "29", stats: { strength: 71 } });
  let server = "null";
  save.mockImplementation(({ expectedDraft, nextDraft }) => {
    expect(expectedDraft).toBe(server);
    server = nextDraft;
    return { data: true };
  });
  useTab(first);
  const original = createSquadDraftWriter("club", key, server);
  original.stage(edit);
  await original.flush();
  expect(first.has(key)).toBe(false);
  useTab(second);
  second.set(key, edit); // Private storage left by the old editor.
  const other = createSquadDraftWriter("club", key, server);
  other.stage(squadDraftSource(key, server));
  await other.flush();
  expect(save).toHaveBeenCalledTimes(1);
  useTab(first);
  original.stage(null);
  await original.flush();
  useTab(second);
  await other.flush(); // pagehide
  const reopened = createSquadDraftWriter("club", key, server);
  reopened.stage(squadDraftSource(key, server));
  await reopened.flush();
  expect(server).toBe("null");
  expect(save).toHaveBeenCalledTimes(2);
});

test("interrupted edits resume only against the same server revision", async () => {
  const storage = new Map<string, string>();
  useTab(storage);
  const writer = createSquadDraftWriter("club", key, "open");
  writer.stage("changed");
  save.mockRejectedValueOnce(new Error("offline"));
  await expect(writer.flush()).rejects.toThrow("offline");
  expect(squadDraftSource(key, "open")).toBe("changed");
  expect(squadDraftSource(key, "another")).toBe("another");
  expect(squadDraftSource(key, "null")).toBeNull();
  expect(squadDraftSource(key, null)).toBeNull();
  const reloaded = createSquadDraftWriter("club", key, "open");
  reloaded.stage(squadDraftSource(key, "open"));
  save.mockResolvedValueOnce({ data: true });
  await reloaded.flush();
  expect(storage.has(key)).toBe(false);
});

test("cancelling during a write clears the acknowledged edit without losing the cancellation on reload", async () => {
  const storage = new Map<string, string>();
  useTab(storage);
  const writer = createSquadDraftWriter("club", key, "open");
  save.mockResolvedValue({ data: true });
  writer.stage("changed");
  const pending = writer.flush();
  // Allow the write to begin before staging the cancellation.
  await Promise.resolve();
  writer.stage(null);
  expect(squadDraftSource(key, "open")).toBeNull();
  expect(squadDraftSource(key, "changed")).toBeNull();
  expect(squadDraftSource(key, "another")).toBe("another");
  await pending;
  expect(save.mock.calls).toEqual([
    [expect.objectContaining({ expectedDraft: "open", nextDraft: "changed" })],
    [expect.objectContaining({ expectedDraft: "changed", nextDraft: "null" })],
  ]);
  expect(storage.has(key)).toBe(false);
});

test("finishing player 35 clears the draft through a conditional save, then allows a new edit", async () => {
  let stored = JSON.stringify({ count: 34, name: "Final player" });
  save.mockImplementation(({ expectedDraft, nextDraft, action }) => {
    expect(action).toBe("squad");
    expect(expectedDraft).toBe(stored);
    stored = nextDraft;
    return { data: true };
  });
  const writer = createDraftWriter("club", stored);
  writer.stage(null);
  await writer.flush();
  expect(stored).toBe("null");

  const reloaded = createDraftWriter("club", stored);
  reloaded.stage(null);
  await reloaded.flush();
  expect(save).toHaveBeenCalledTimes(1);
  const edit = JSON.stringify({ count: 35, editingId: "player" });
  reloaded.stage(edit);
  await reloaded.flush();
  expect(stored).toBe(edit);
  reloaded.stage(null);
  await reloaded.flush();
  expect(stored).toBe("null");
});

test("coalesces edits and compares writes against the last successful draft", async () => {
  const write = vi.fn().mockResolvedValue(undefined);
  const writer = createDraftWriter("club", null, write);
  writer.stage("first");
  const pending = writer.flush();
  writer.stage("second");
  writer.stage("last");
  await pending;
  expect(write.mock.calls).toEqual([
    ["club", null, "first"],
    ["club", "first", "last"],
  ]);
  await writer.flush();
  expect(write).toHaveBeenCalledTimes(2);
});

test("a failed final draft cleanup leaves the acknowledged draft available for a retry", async () => {
  save
    .mockResolvedValueOnce({ errors: [{ message: "ConditionalCheckFailed" }] })
    .mockResolvedValueOnce({ data: true });
  const writer = createDraftWriter("club", "original");
  writer.stage(null);
  await expect(writer.flush()).rejects.toThrow();
  await writer.flush();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  expect(save.mock.calls[1][0].expectedDraft).toBe("original");
});

test("locking never removes draft data and rejects concurrent changes", async () => {
  save
    .mockResolvedValueOnce({ errors: [{ message: "ConditionalCheckFailed" }] })
    .mockResolvedValueOnce({ data: true });
  await expect(lockSquad("club")).rejects.toThrow("Could not lock the squad");
  expect(save.mock.calls[0][0]).toEqual({
    managerProfileId: "club",
    action: "lock",
    expectedDraft: "null",
    nextDraft: "null",
  });
  await expect(lockSquad("club")).resolves.toBeUndefined();
});

test("a stale write on a changed or locked squad cannot silently replace the server draft", async () => {
  save.mockResolvedValueOnce({ errors: [{ message: "ConditionalCheckFailed" }] });
  await expect(writeSquadDraft("club", "original", "edited")).rejects.toThrow();
  expect(save).toHaveBeenCalledWith({
    managerProfileId: "club",
    action: "squad",
    expectedDraft: "original",
    nextDraft: "edited",
  });
});
