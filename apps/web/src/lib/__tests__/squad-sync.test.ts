import { expect, test, vi } from "vite-plus/test";
import { createSquadDraftWriter } from "../squad-draft";
import { squadRecovery } from "../squad-sync";

const save = vi.hoisted(() => vi.fn());
vi.mock("../load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({ mutations: { saveOnboardingProgress: save } }),
}));

test.each(["draft", "save", "generate", "lock"] as const)(
  "connection recovery remembers the interrupted %s operation",
  (operation) => {
    const error = new Error("Unable to save", { cause: { errors: [{ message: "Load failed" }] } });
    expect(squadRecovery(error, operation)).toEqual({ sync: "connection", operation });
    expect(squadRecovery(new TypeError("Failed to fetch"), operation)).toEqual({
      sync: "connection",
      operation,
    });
  },
);

test("a draft retry that encounters a new revision requires reload without overwriting it", async () => {
  const writer = createSquadDraftWriter("club", "test", "original");
  writer.stage("changed");
  save.mockRejectedValueOnce(new Error("network offline")).mockResolvedValueOnce({
    errors: [{ errorType: "ConditionalCheckFailed", message: "Reload" }],
  });
  const attempt = () => writer.flush().catch((error: unknown) => squadRecovery(error, "draft"));
  await expect(attempt()).resolves.toEqual({ sync: "connection", operation: "draft" });
  await expect(attempt()).resolves.toEqual({ sync: "conflict" });
  expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
  expect(writer.acknowledged()).toBe("original");
});

test("retrying an interrupted cancellation resends the clear without saving the player", async () => {
  const writer = createSquadDraftWriter("club", "test", "edit");
  writer.stage(null);
  save.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ data: true });
  const recovery = await writer.flush().catch((error: unknown) => squadRecovery(error, "draft"));
  expect(recovery).toEqual({ sync: "connection", operation: "draft" });
  await writer.flush();
  expect(save).toHaveBeenLastCalledWith({
    managerProfileId: "club",
    action: "squad",
    expectedDraft: "edit",
    nextDraft: "null",
  });
  expect(writer.acknowledged()).toBeNull();
});

test("squad conflicts and unverified updates require reload, while validation stays editable", () => {
  for (const message of [
    "The squad has changed. Reload this window.",
    "This squad is no longer editable.",
  ]) {
    expect(squadRecovery(new Error(message), "save")).toEqual({ sync: "conflict" });
  }
  expect(squadRecovery(new Error("Unable to verify the squad."), "generate")).toEqual({
    sync: "reload",
  });
  expect(squadRecovery(new Error("Invalid player attributes."), "save")).toBeUndefined();
});

test("saving or generating requires an acknowledged squad draft", async () => {
  const writer = createSquadDraftWriter("club", "test", null);
  await expect(writer.flushRequiredDraft()).rejects.toThrow("Your draft is not saved yet.");
  writer.stage("new draft");
  save.mockResolvedValueOnce({ data: true });
  await expect(writer.flushRequiredDraft()).resolves.toBe("new draft");
});
