import { beforeEach, expect, test, vi } from "vite-plus/test";
import { createDraftWriter, lockSquad, writeSquadDraft } from "../squad-draft";
const save = vi.hoisted(() => vi.fn());
vi.mock("../load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({ mutations: { saveOnboardingProgress: save } }),
}));

beforeEach(() => {
  save.mockReset();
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
