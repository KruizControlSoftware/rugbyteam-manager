import { expect, test, vi } from "vite-plus/test";
import { createDashboardSave } from "../dashboard-save";
import { viewRecovery } from "../recovery";
import type { Retry } from "../recovery";

function dashboard() {
  const pending = vi.fn();
  const end = vi.fn();
  const recover = vi.fn((error: unknown, retry?: Retry) => Boolean(viewRecovery(error, retry)));
  const preview = vi.fn();
  const confirmation = vi.fn();
  const controller = createDashboardSave<{ id: string }>(
    () => end,
    recover,
    pending,
    preview,
    confirmation,
  );
  const leave = controller.mount();
  const write = vi.fn(async () => {});
  const refresh = vi.fn(async () => {});
  const job = { key: "details", policy: "retry" as const, write, refresh, failure: vi.fn() };
  function dialog() {
    const [error, retry] = recover.mock.calls.at(-1)!;
    return viewRecovery(error, retry);
  }
  return { ...controller, pending, preview, confirmation, leave, end, job, dialog, recover };
}

test("reopening a panel cannot replace a pending write or the original retry", async () => {
  const t = dashboard();
  const other = dashboard();
  t.job.write.mockRejectedValueOnce(new Error("network interrupted"));
  const first = t.run(t.job);
  expect(t.busy("details")).toBe(true);
  expect(t.busy("avatar")).toBe(false);
  await t.run({ ...other.job, key: "delete", policy: "reload" });
  await first;
  expect(t.dialog()?.sync).toBe("connection");
  await t.run(other.job);
  expect(other.job.write).not.toHaveBeenCalled();
  const retry = t.dialog()!.retry!;
  await Promise.all([retry(), retry()]);
  await retry();
  expect(t.job.write).toHaveBeenCalledTimes(2);
  expect(t.job.refresh).toHaveBeenCalledOnce();
  expect(t.pending.mock.calls).toEqual([["details"], [null]]);
  expect(t.end).toHaveBeenCalledTimes(2);
  expect(t.busy()).toBe(false);
});

test("an uncertain one-time action requires reload and stays locked", async () => {
  const t = dashboard();
  t.job.write.mockRejectedValueOnce(new Error("offline"));
  await t.run({ ...t.job, key: "delete", policy: "reload" });
  expect(t.dialog()).toEqual({ sync: "reload" });
  await t.run({ ...t.job, key: "undo" });
  expect(t.busy("delete")).toBe(true);
  expect(t.job.write).toHaveBeenCalledOnce();
  expect(t.job.refresh).not.toHaveBeenCalled();
  expect(t.job.failure).not.toHaveBeenCalled();
});

test("a confirmed action followed by a failed read allows only the read to repeat", async () => {
  const t = dashboard();
  t.job.refresh.mockRejectedValueOnce(new Error("offline"));
  await t.run({ ...t.job, key: "undo", policy: "reload" });
  expect(t.dialog()?.sync).toBe("connection");
  await t.dialog()!.retry!();
  expect(t.job.write).toHaveBeenCalledOnce();
  expect(t.job.refresh).toHaveBeenCalledTimes(2);
  expect(t.busy()).toBe(false);
});

test("a concurrent change on retry requires reload, independently of other save groups", async () => {
  const t = dashboard();
  const other = dashboard();
  t.job.write
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(
      new Error("Save failed", { cause: { errors: [{ errorType: "ConditionalCheckFailed" }] } }),
    );
  await t.run(t.job);
  await other.run(other.job);
  await t.dialog()!.retry!();
  expect(t.dialog()).toEqual({ sync: "conflict" });
  expect(t.job.refresh).not.toHaveBeenCalled();
  expect(t.busy()).toBe(true);
  expect(other.busy()).toBe(false);
});

test("leaving the club prevents delayed writes, refreshes and retries", async () => {
  const t = dashboard();
  const pending = t.run({
    ...t.job,
    async write(active) {
      await Promise.resolve();
      if (active()) {
        await t.job.write();
      }
    },
  });
  t.leave();
  await pending;
  await t.run(t.job);
  expect(t.job.write).not.toHaveBeenCalled();
  expect(t.job.refresh).not.toHaveBeenCalled();
  expect(t.end).toHaveBeenCalledOnce();
  const next = dashboard();
  next.job.write.mockRejectedValueOnce(new Error("offline"));
  await next.run(next.job);
  next.leave();
  await next.dialog()!.retry!();
  expect(next.job.write).toHaveBeenCalledOnce();
});

test("ordinary input errors stay in the form and release its controls", async () => {
  const t = dashboard();
  const error = new Error("Alias is already taken");
  t.job.write.mockRejectedValueOnce(error);
  await t.run(t.job);
  expect(t.job.failure).toHaveBeenCalledExactlyOnceWith(error);
  expect(t.busy()).toBe(false);
  expect(t.dialog()).toBeUndefined();
});

test("previews appear synchronously and roll back before the user chooses Retry", async () => {
  const t = dashboard();
  const preview = { id: "drill" };
  t.job.write.mockRejectedValueOnce(new Error("offline"));
  const job = { ...t.job, preview };
  const first = t.run(job);
  expect(t.preview).toHaveBeenLastCalledWith(preview);
  await t.run({ ...job, preview: { id: "other" } });
  await first;
  expect(t.preview.mock.calls).toEqual([[preview], [undefined]]);
  expect(t.busy()).toBe(true);
  const retry = t.dialog()!.retry!();
  expect(t.preview).toHaveBeenLastCalledWith(preview);
  await retry;
  expect(t.preview.mock.calls).toEqual([[preview], [undefined], [preview], [undefined]]);
  expect(t.busy()).toBe(false);
});

test("rejection clears the preview and leaves the original failure handler in charge", async () => {
  const t = dashboard();
  const error = new Error("Cannot add this player");
  t.job.write.mockRejectedValueOnce(error);
  await t.run({ ...t.job, preview: { id: "player" } });
  expect(t.preview).toHaveBeenLastCalledWith(undefined);
  expect(t.job.failure).toHaveBeenCalledWith(error);
  expect(t.job.refresh).not.toHaveBeenCalled();
});

test("the pending view spans the refresh and a failed refresh can only retry the read", async () => {
  const t = dashboard();
  const preview = { id: "booking" };
  t.job.refresh.mockImplementationOnce(async () => {
    expect(t.preview).toHaveBeenLastCalledWith(preview);
    throw new Error("offline");
  });
  await t.run({ ...t.job, preview });
  expect(t.preview).toHaveBeenLastCalledWith(undefined);
  await t.dialog()!.retry!();
  expect(t.job.write).toHaveBeenCalledOnce();
  expect(t.job.refresh).toHaveBeenCalledTimes(2);
  expect(t.preview).toHaveBeenLastCalledWith(undefined);
});

test("server confirmation appears for each write but clears before recovery and refresh", async () => {
  const t = dashboard();
  t.job.write.mockRejectedValueOnce(new Error("network interrupted"));
  t.job.refresh.mockRejectedValueOnce(new Error("network interrupted"));
  const request = t.run({ ...t.job, confirmation: "Saving profile" });
  expect(t.confirmation).toHaveBeenLastCalledWith("Saving profile");
  await request;
  expect(t.confirmation).toHaveBeenLastCalledWith(undefined);
  expect(t.busy()).toBe(true);
  const retry = t.dialog()!.retry!();
  expect(t.confirmation).toHaveBeenLastCalledWith("Saving profile");
  await retry;
  expect(t.confirmation).toHaveBeenLastCalledWith(undefined);
  await t.dialog()!.retry!();
  expect(t.confirmation).toHaveBeenCalledTimes(4);
  expect(t.job.write).toHaveBeenCalledTimes(2);
  expect(t.job.refresh).toHaveBeenCalledTimes(2);
  expect(t.busy()).toBe(false);
});
