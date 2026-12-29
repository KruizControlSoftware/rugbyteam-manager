import { expect, test, vi } from "vite-plus/test";
import { createLineupPublication, lineupToPublish } from "../lineup-publication";
import { viewRecovery } from "../recovery";
import type { Retry } from "../recovery";

function publishedSide(size = 25) {
  const ids = Array.from({ length: size }, (_, i) => `player-${i + 1}`);
  const players = new Map(ids.map((id, i) => [id, { lineupSlot: i + 1 }]));
  const lineup = {
    starters: Object.fromEntries(ids.slice(0, 15).map((id, i) => [i + 1, id])),
    replacementIds: ids.slice(15),
  };
  return { players, lineup };
}

test.each([15, 20, 25])("a complete, unchanged side of %i does not need publishing", (size) => {
  const { players, lineup } = publishedSide(size);
  expect(lineupToPublish(lineup, new Map([...players].reverse()))).toBeNull();
  const firstPublication = new Map([...players.keys()].map((id) => [id, { lineupSlot: null }]));
  expect(lineupToPublish(lineup, firstPublication)).toHaveLength(size);
});

test("sorting a legacy bench does not enable publication, changing a starter does", () => {
  const { players, lineup } = publishedSide();
  const bench = lineup.replacementIds;
  [bench[0], bench[1]] = [bench[1], bench[0]];
  expect(lineupToPublish(lineup, players)).toBeNull();
  const { starters } = lineup;
  [starters[1], starters[15]] = [starters[15], starters[1]];
  expect(lineupToPublish(lineup, players)?.[0]).toEqual({
    playerId: "player-15",
    lineupSlot: 1,
    previousSlot: 15,
  });
  [starters[1], starters[15]] = [starters[15], starters[1]];
  expect(lineupToPublish(lineup, players)).toBeNull();
});

test("a missing published bench slot is a change even if the displayed order matches", () => {
  const { players, lineup } = publishedSide(20);
  players.set("player-20", { lineupSlot: 21 });
  expect(lineupToPublish(lineup, players)?.at(-1)).toEqual({
    playerId: "player-20",
    lineupSlot: 20,
    previousSlot: 21,
  });
});

test.each([1, 3, 15])("moving starter %i to the bench must disable publication", (slot) => {
  const { players, lineup } = publishedSide();
  expect(
    lineupToPublish(
      {
        starters: { ...lineup.starters, [slot]: null },
        replacementIds: [...lineup.replacementIds, lineup.starters[slot]],
      },
      players,
    ),
  ).toBeNull();
});

test("incomplete or stale drafts cannot be published", () => {
  const { players, lineup } = publishedSide();
  const { starters, replacementIds } = lineup;
  expect(
    lineupToPublish({ starters: { ...starters, 2: null }, replacementIds }, players),
  ).toBeNull();
  expect(
    lineupToPublish({ starters, replacementIds: replacementIds.slice(1) }, players),
  ).toBeNull();
  replacementIds[0] = "unknown";
  expect(lineupToPublish(lineup, players)).toBeNull();
  replacementIds[0] = replacementIds[1];
  expect(lineupToPublish(lineup, players)).toBeNull();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function dashboard() {
  const end = vi.fn();
  const begin = vi.fn(() => end);
  const saving = vi.fn();
  const recover = vi.fn((error: unknown, retry?: Retry) => Boolean(viewRecovery(error, retry)));
  const publication = createLineupPublication(begin, recover, saving);
  const leave = publication.mount();
  const job = {
    flush: vi.fn<() => Promise<string | null>>().mockResolvedValue("submitted"),
    submit: vi.fn<(draft: string | null) => Promise<void>>().mockResolvedValue(undefined),
    finish: vi.fn(),
    refresh: vi.fn(async () => {}),
    failure: vi.fn(),
  };
  function dialog() {
    const [error, retry] = recover.mock.calls.at(-1)!;
    return viewRecovery(error, retry);
  }
  return { ...publication, leave, job, begin, end, saving, recover, dialog };
}

test("the dashboard holds one save across lineup panel changes until the readback finishes", async () => {
  const t = dashboard();
  const response = deferred();
  const readback = deferred();
  t.job.submit.mockReturnValueOnce(response.promise);
  t.job.refresh.mockReturnValueOnce(readback.promise);
  const save = t.publish(t.job);
  await Promise.resolve();
  expect(t.busy()).toBe(true);
  expect(t.job.submit).toHaveBeenCalledExactlyOnceWith("submitted");
  const reopened = dashboard().job;
  await t.publish(reopened);
  response.resolve();
  await Promise.resolve();
  expect(t.job.finish).toHaveBeenCalledExactlyOnceWith("submitted");
  expect(t.busy()).toBe(true);
  await t.publish(reopened);
  expect(reopened.flush).not.toHaveBeenCalled();
  readback.resolve();
  await save;
  expect(t.saving.mock.calls).toEqual([[true], [false]]);
  expect(t.end).toHaveBeenCalledOnce();
  await t.publish(reopened);
  expect(reopened.submit).toHaveBeenCalledOnce();
});

test.each(["submitted", null])(
  "lost reply retains the exact draft version %j for Retry",
  async (version) => {
    const t = dashboard();
    t.job.flush.mockResolvedValueOnce(version).mockResolvedValue("later draft");
    t.job.submit.mockRejectedValueOnce(new Error("network interrupted"));
    await t.publish(t.job);
    expect(t.dialog()?.sync).toBe("connection");
    expect(t.busy()).toBe(true);
    expect(t.job.finish).not.toHaveBeenCalled();
    expect(t.end).toHaveBeenCalledOnce();
    await t.publish(t.job);
    expect(t.job.submit).toHaveBeenCalledOnce();
    const retry = t.dialog()!.retry!;
    await Promise.all([retry(), retry()]);
    await retry();
    expect(t.job.submit.mock.calls).toEqual([[version], [version]]);
    expect(t.job.flush).toHaveBeenCalledOnce();
    expect(t.job.finish).toHaveBeenCalledExactlyOnceWith(version);
    expect(t.job.refresh).toHaveBeenCalledOnce();
    expect(t.begin).toHaveBeenCalledTimes(2);
    expect(t.end).toHaveBeenCalledTimes(2);
    expect(t.busy()).toBe(false);
  },
);

test("draft failure waits for explicit Retry before submitting the lineup", async () => {
  const t = dashboard();
  t.job.flush.mockRejectedValueOnce(new Error("offline"));
  await t.publish(t.job);
  expect(t.job.submit).not.toHaveBeenCalled();
  expect(t.busy()).toBe(true);
  await t.dialog()!.retry!();
  expect(t.job.flush).toHaveBeenCalledTimes(2);
  expect(t.job.submit).toHaveBeenCalledExactlyOnceWith("submitted");
  expect(t.job.finish).toHaveBeenCalledOnce();
});

test("a repeated connection failure followed by a stale revision switches Retry to Reload", async () => {
  const t = dashboard();
  t.job.submit
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("Failed to fetch"))
    .mockRejectedValueOnce(new Error("Lineup updated elsewhere. Please reload."));
  await t.publish(t.job);
  await t.dialog()!.retry!();
  expect(t.dialog()?.sync).toBe("connection");
  await t.dialog()!.retry!();
  expect(t.dialog()).toEqual({ sync: "conflict" });
  expect(t.job.flush).toHaveBeenCalledOnce();
  expect(t.job.finish).not.toHaveBeenCalled();
  expect(t.job.refresh).not.toHaveBeenCalled();
  expect(t.busy()).toBe(true);
});

test("a failed refresh after publication retries the read alone", async () => {
  const t = dashboard();
  t.job.refresh.mockRejectedValueOnce(new Error("offline"));
  await t.publish(t.job);
  await t.dialog()!.retry!();
  expect(t.job.refresh).toHaveBeenCalledTimes(2);
  expect(t.job.submit).toHaveBeenCalledOnce();
  expect(t.job.finish).toHaveBeenCalledOnce();
  expect(t.busy()).toBe(false);
});

test("leaving the club during draft sync cannot start a publication for a different session", async () => {
  const t = dashboard();
  const save = t.publish(t.job);
  t.leave();
  await save;
  expect(t.job.submit).not.toHaveBeenCalled();
  expect(t.end).toHaveBeenCalledOnce();
  expect(t.recover).not.toHaveBeenCalled();
});

test("leaving the club releases retry callbacks and ignores a late acknowledgement", async () => {
  const t = dashboard();
  t.job.submit.mockRejectedValueOnce(new Error("offline"));
  await t.publish(t.job);
  const retry = t.dialog()!.retry!;
  const pending = retry();
  t.leave();
  await pending;
  await retry();
  expect(t.job.submit).toHaveBeenCalledTimes(2);
  expect(t.job.finish).not.toHaveBeenCalled();
  expect(t.job.refresh).not.toHaveBeenCalled();
  expect(t.end).toHaveBeenCalledTimes(2);
});
