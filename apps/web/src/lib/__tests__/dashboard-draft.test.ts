import { stubBrowserStorage } from "../../__tests__/browser-storage";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  DraftLineupSchema,
  draftConflict,
  publishedDraft,
} from "@rugbyteam-manager/schemas/dashboard-drafts";
import { dashboardEditor, reusableEditor } from "../dashboard-draft";
import { clubScope } from "../manager-data";

type Request = {
  field: string;
  managerProfileId: string;
  expectedDraft: string | null;
  nextDraft: string;
};
const save = vi.hoisted(() => vi.fn<(request: Request) => Promise<{ data: boolean }>>());
vi.mock("../load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({ mutations: { saveDashboardDraft: save } }),
}));
const local = new Map<string, string>();
const server = new Map<string, string>();
function write({ field, expectedDraft, nextDraft }: Request) {
  const raw = server.get(field) ?? null;
  if (expectedDraft !== raw && nextDraft !== raw) {
    throw new Error(draftConflict);
  }
  server.set(field, nextDraft);
  return { data: true };
}
const club = { id: "owner", createdAt: "2026-01-01T10:00:00.000Z" };
function team(id = "owner") {
  return dashboardEditor(
    { ...club, id },
    "teamName",
    "Old Team",
    "Old Team",
    server.get("teamName") ?? null,
  );
}
const players = Array.from({ length: 25 }, (_, i) => "player" + i);
function slots(bench = players) {
  return JSON.stringify({
    starters: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [i + 1, null])),
    replacementIds: bench,
  });
}
const partial = JSON.stringify({
  starters: { ...DraftLineupSchema.parse(JSON.parse(slots())).starters, 8: players[7] },
  replacementIds: players.filter((_, i) => i !== 7).reverse(),
});
function lineup(base = "0", saved = slots()) {
  return dashboardEditor(club, "lineup", saved, base, server.get("lineup") ?? null);
}
beforeEach(() => {
  stubBrowserStorage(local);
  local.clear();
  server.clear();
  save.mockReset().mockImplementation(async (args) => write(args));
});
afterEach(() => vi.unstubAllGlobals());

test("a fresh loader result cannot create a second writer during draft sync or publication", async () => {
  const editor = team();
  const entry = { editor, snapshot: Symbol() };
  const refreshed = Symbol();
  expect(reusableEditor(entry, entry.snapshot, false)).toBe(editor);
  editor.stage("Edited Team");
  const pending = editor.flush();
  const reopened = reusableEditor(entry, refreshed, false);
  expect(reopened).toBe(editor);
  await Promise.all([pending, reopened!.flush()]);
  expect(save).toHaveBeenCalledOnce();
  expect(reusableEditor(entry, refreshed, true)).toBe(editor);
  editor.setBlocked(true);
  expect(reusableEditor(entry, refreshed, false)).toBe(editor);
  editor.setBlocked(false);
  expect(reusableEditor(entry, refreshed, false)).toBeUndefined();
});

test("a draft that finishes after navigation only notifies the reopened panel", async () => {
  const editor = team();
  const old = vi.fn();
  const current = vi.fn();
  const leave = editor.subscribe(old);
  editor.stage("Edited Team");
  const flushing = editor.flush();
  leave();
  const close = editor.subscribe(current);
  await flushing;
  expect(old).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledOnce();
  expect(editor.pending()).toBe(false);
  expect(editor.changed()).toBe(true);
  const draft = editor.acknowledged()!;
  server.set("teamName", publishedDraft("teamName", draft));
  editor.finish({ draft, value: "Edited Team" });
  expect(current).toHaveBeenCalledTimes(2);
  expect(editor.changed()).toBe(false);
  close();
  editor.stage("Third Name");
  await editor.flush();
  expect(current).toHaveBeenCalledTimes(2);
});

test("incomplete text and a partial lineup recover in another private session without publishing", async () => {
  const name = team();
  const side = lineup();
  name.stage("  ");
  side.stage(partial);
  expect(local.size).toBe(2);
  await Promise.all([name.flush(), side.flush()]);
  expect(local.size).toBe(0);
  stubBrowserStorage();
  expect(team().current()).toBe("  ");
  expect(lineup().current()).toBe(partial);
  expect(lineup().saved()).toBe(slots());
  expect(lineup().changed()).toBe(true);
  await lineup().flush();
  expect(save).toHaveBeenCalledTimes(2);
});

test("a draft interrupted before the first request survives a crash and is manager specific", async () => {
  team().stage("Restore Me");
  expect(team("second").current()).toBe("Old Team");
  const restored = team();
  expect(restored.current()).toBe("Restore Me");
  await restored.flush();
  expect(local.size).toBe(0);
  stubBrowserStorage();
  expect(team().current()).toBe("Restore Me");
});

test.each([true, false])(
  "restart during an in-flight write, server acknowledgement %s",
  async (committed) => {
    const editor = team();
    save.mockImplementationOnce(async (args) => {
      if (committed) {
        write(args);
      }
      editor.stage("Newest");
      throw new Error("offline");
    });
    editor.stage("First");
    await expect(editor.flush()).rejects.toThrow("offline");
    const reopened = team();
    expect(reopened.current()).toBe("Newest");
    await reopened.flush();
    expect(local.size).toBe(0);
    stubBrowserStorage();
    expect(team().current()).toBe("Newest");
  },
);

test("an older private session cannot resurrect a discarded lineup", async () => {
  const side = lineup();
  side.stage(partial);
  const before = new Map(local);
  await side.flush();
  stubBrowserStorage();
  const other = lineup();
  other.discard();
  await other.flush();
  stubBrowserStorage(before);
  const restored = lineup();
  expect(restored.current()).toBe(slots());
  expect(restored.pending()).toBe(false);
  await restored.flush();
  expect(save).toHaveBeenCalledTimes(2);
});

test("a lost response after publishing cannot restore a previous draft", async () => {
  const editor = team();
  editor.stage("Final Team");
  const offline = new Map(local);
  await editor.flush();
  const raw = editor.acknowledged();
  if (!raw) {
    throw new Error("Missing draft");
  }
  server.set("teamName", publishedDraft("teamName", raw));
  stubBrowserStorage(offline);
  const restored = dashboardEditor(
    club,
    "teamName",
    "Final Team",
    "Final Team",
    server.get("teamName") ?? null,
  );
  expect(restored.changed()).toBe(false);
  expect(restored.pending()).toBe(false);
});

test("outdated versions, retired players and duplicate IDs cannot fill lineup slots", async () => {
  const editor = lineup();
  editor.stage(partial);
  await editor.flush();
  expect(lineup("1").ignored()).toBe(true);
  expect(lineup("0", slots(players.slice(1))).ignored()).toBe(true);
  server.set(
    "lineup",
    JSON.stringify({ revision: "bad", base: "0", value: slots([players[1], players[1]]) }),
  );
  expect(lineup().current()).toBe(slots());
  expect(lineup().ignored()).toBe(true);
});

test("one tab cannot overwrite another draft or clear the other's local changes", async () => {
  const a = team(),
    b = team();
  a.stage("First");
  b.stage("Second");
  await a.flush();
  expect(local.size).toBe(1);
  await expect(b.flush()).rejects.toThrow(draftConflict);
  expect(team().current()).toBe("First");
  expect(() => b.receive("Old Team", "Old Team", a.acknowledged())).toThrow(draftConflict);
});

test("an untouched editor adopts a new server draft then its published value", async () => {
  const a = team(),
    b = team();
  a.stage("First");
  await a.flush();
  b.receive("Old Team", "Old Team", a.acknowledged());
  expect(b.current()).toBe("First");
  a.finish();
  b.receive("First", "First", a.acknowledged());
  expect(b.current()).toBe("First");
  expect(b.changed()).toBe(false);
});

test("blocked browser storage leaves the private server draft available", async () => {
  stubBrowserStorage(null);
  const editor = lineup();
  editor.stage(partial);
  expect(editor.atRisk()).toBe(true);
  await editor.flush();
  expect(editor.atRisk()).toBe(false);
  expect(lineup().current()).toBe(partial);
});

const rivalLineup = slots([...players].reverse());
const assigned = JSON.stringify({
  starters: Object.fromEntries(players.slice(0, 15).map((id, i) => [i + 1, id])),
  replacementIds: players.slice(15),
});

test("a remote discard supersedes Auto-Assign feedback, but refreshing our own draft does not", async () => {
  const editor = lineup();
  editor.stage(assigned);
  await editor.flush();
  expect(editor.receive(slots(), "0", editor.acknowledged())).toBe(false);

  const other = lineup();
  other.discard();
  await other.flush();
  expect(editor.receive(slots(), "0", other.acknowledged())).toBe(true);
  expect(editor.current()).toBe(slots());
  expect(editor.changed()).toBe(false);
  expect(editor.receive(slots(), "0", other.acknowledged())).toBe(false);
  expect(save).toHaveBeenCalledTimes(2);
});

test("publication feedback survives its own refresh and expires on a remote bench edit", async () => {
  const editor = lineup();
  editor.stage(assigned);
  await editor.flush();
  editor.finish({ draft: editor.acknowledged(), value: assigned });
  const published = editor.acknowledged()!;
  server.set("lineup", published);
  expect(editor.receive(assigned, "1", published)).toBe(false);

  const other = lineup("1", assigned);
  const edited = DraftLineupSchema.parse(JSON.parse(assigned));
  edited.replacementIds.reverse();
  other.stage(JSON.stringify(edited));
  await other.flush();
  expect(editor.receive(assigned, "1", other.acknowledged())).toBe(true);
  expect(editor.current()).toBe(other.current());
  expect(editor.saved()).toBe(assigned);
  expect(editor.changed()).toBe(true);
});

test("another tab publishing the displayed draft supersedes its earlier feedback", async () => {
  const editor = lineup();
  editor.stage(assigned);
  await editor.flush();
  const other = lineup();
  other.finish({ draft: other.acknowledged(), value: assigned });
  expect(editor.receive(assigned, "1", other.acknowledged())).toBe(true);
  expect(editor.current()).toBe(assigned);
  expect(editor.changed()).toBe(false);
});

test.each([true, false])(
  "a late publication cannot consume another edit, synced %s",
  async (synced) => {
    const editor = lineup();
    editor.stage(partial);
    await editor.flush();
    const submitted = { draft: editor.acknowledged(), value: editor.current() };
    editor.stage(rivalLineup);
    if (synced) {
      await editor.flush();
    }
    expect(() => editor.acknowledged(submitted.value)).toThrow(draftConflict);
    expect(() => editor.finish(submitted)).toThrow(draftConflict);
    expect(editor.current()).toBe(rivalLineup);
    expect(editor.saved()).toBe(slots());
    expect(editor.pending()).toBe(!synced);
    expect(lineup().current()).toBe(rivalLineup);
  },
);

test("only the exact submitted lineup can be marked as published", async () => {
  const editor = lineup();
  editor.stage(partial);
  await editor.flush();
  const draft = editor.acknowledged();
  expect(editor.acknowledged(partial)).toBe(draft);
  expect(() => editor.finish({ draft: null, value: partial })).toThrow(draftConflict);
  expect(() => editor.finish({ draft, value: rivalLineup })).toThrow(draftConflict);
  editor.finish({ draft, value: partial });
  expect(editor.saved()).toBe(partial);
  expect(editor.changed()).toBe(false);
  expect(editor.acknowledged()).toBe(publishedDraft("lineup", draft!));
});

async function offlineConflict(field: "teamName" | "lineup") {
  const [open, mine, theirs] =
    field === "lineup"
      ? ([lineup, partial, rivalLineup] as const)
      : ([team, "Local Club", "Other Club"] as const);
  const first = open();
  first.stage(mine);
  save.mockRejectedValueOnce(new Error("offline"));
  await expect(first.flush()).rejects.toThrow("offline");
  stubBrowserStorage();
  const other = open();
  other.stage(theirs);
  await other.flush();
  stubBrowserStorage(local);
  await expect(first.flush()).rejects.toThrow(draftConflict);
  save.mockClear();
  const reopened = open();
  reopened.prune();
  return { open, mine, theirs, reopened };
}

for (const field of ["teamName", "lineup"] as const) {
  test(
    field + " keeps both versions through reloads until the current version is chosen",
    async () => {
      const { open, mine, theirs, reopened } = await offlineConflict(field);
      expect(reopened.current()).toBe(theirs);
      expect(reopened.review()).toEqual({ current: theirs, offline: mine, compatible: true });
      expect(reopened.pending()).toBe(false);
      reopened.discard();
      await reopened.flush();
      expect(local.size).toBe(1);
      const again = open();
      again.prune();
      expect(again.review()).toEqual(reopened.review());
      again.resolve("current");
      await again.flush();
      expect(local.size).toBe(0);
      expect(open().current()).toBe(theirs);
      expect(open().review()).toBeUndefined();
      expect(save).not.toHaveBeenCalled();
    },
  );

  test(
    field + " restores offline edits against the reviewed version, even after a second outage",
    async () => {
      const { open, mine, reopened } = await offlineConflict(field);
      const expectedDraft = server.get(field);
      const original = reopened.saved();
      reopened.resolve("offline");
      expect(reopened.current()).toBe(mine);
      expect(reopened.pending()).toBe(true);
      expect(reopened.review()).toBeUndefined();
      save.mockRejectedValueOnce(new Error("offline"));
      await expect(reopened.flush()).rejects.toThrow("offline");
      const again = open();
      expect(again.current()).toBe(mine);
      expect(again.review()).toBeUndefined();
      await again.flush();
      expect(save.mock.calls[0][0].expectedDraft).toBe(expectedDraft);
      expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
      expect(local.size).toBe(0);
      stubBrowserStorage();
      expect(open().current()).toBe(mine);
      expect(open().saved()).toBe(original);
    },
  );
}

test("a further edit during review cannot be overwritten by restoring the offline version", async () => {
  const { mine, reopened } = await offlineConflict("teamName");
  stubBrowserStorage();
  const newer = team();
  newer.stage("Even newer");
  await newer.flush();
  stubBrowserStorage(local);
  reopened.resolve("offline");
  await expect(reopened.flush()).rejects.toThrow(draftConflict);
  const again = team();
  again.prune();
  expect(again.review()).toMatchObject({ current: "Even newer", offline: mine });
  expect(local.size).toBe(1);
});

test("a refresh during review updates the comparison, then clears a matching copy", async () => {
  const { mine, reopened } = await offlineConflict("teamName");
  const old = reopened.review();
  stubBrowserStorage();
  const other = team();
  other.stage("Third");
  await other.flush();
  stubBrowserStorage(local);
  reopened.receive("Old Team", "Old Team", other.acknowledged());
  expect(reopened.review()).not.toBe(old);
  expect(reopened.review()).toMatchObject({ current: "Third", offline: mine });
  reopened.receive(mine, mine, null);
  expect(reopened.review()).toBeUndefined();
  expect(local.size).toBe(0);
});

test("a newly published value becomes the base for an explicitly restored profile draft", async () => {
  const { mine, theirs } = await offlineConflict("teamName");
  const marker = publishedDraft("teamName", server.get("teamName") ?? "");
  server.set("teamName", marker);
  const editor = dashboardEditor(club, "teamName", theirs, theirs, marker);
  expect(editor.review()).toMatchObject({ current: theirs, offline: mine });
  editor.resolve("offline");
  await editor.flush();
  expect(JSON.parse(save.mock.calls[0][0].nextDraft)).toMatchObject({ base: theirs, value: mine });
  expect(editor.saved()).toBe(theirs);
});

test("reordered replacements alone require no choice and do not overwrite the current draft", async () => {
  lineup().stage(partial);
  const assigned = DraftLineupSchema.parse(JSON.parse(partial));
  assigned.replacementIds.reverse();
  const current = JSON.stringify(assigned);
  server.set("lineup", JSON.stringify({ revision: "later", base: "0", value: current }));
  const editor = lineup();
  editor.prune();
  expect(editor.review()).toBeUndefined();
  expect(editor.current()).toBe(current);
  expect(local.size).toBe(0);
  await editor.flush();
  expect(save).not.toHaveBeenCalled();
});

test("an offline lineup with retired players is reviewable but cannot be restored", async () => {
  await offlineConflict("lineup");
  const smaller = slots(players.slice(1));
  const editor = lineup("1", smaller);
  editor.prune();
  expect(editor.review()).toEqual({ current: smaller, offline: partial, compatible: false });
  editor.resolve("offline");
  await editor.flush();
  expect(editor.current()).toBe(smaller);
  expect(local.size).toBe(1);
  editor.resolve("current");
  expect(local.size).toBe(0);
  expect(save).not.toHaveBeenCalled();
});

test("an older review cannot delete or replace another tab's newer local copy", async () => {
  const other = team();
  const { reopened } = await offlineConflict("teamName");
  other.stage("Keep this");
  const stored = new Map(local);
  expect(() => reopened.resolve("current")).toThrow(draftConflict);
  expect(() => reopened.resolve("offline")).toThrow(draftConflict);
  expect(local).toEqual(stored);
  expect(save).not.toHaveBeenCalled();
});

test("an interrupted discard never removes a newer server draft", async () => {
  const first = team();
  first.stage("Before");
  await first.flush();
  first.discard();
  stubBrowserStorage();
  const second = team();
  second.stage("After");
  await second.flush();
  stubBrowserStorage(local);
  const again = team();
  again.prune();
  await again.flush();
  expect(again.current()).toBe("After");
  expect(again.review()).toBeUndefined();
  expect(local.size).toBe(0);
  expect(save).toHaveBeenCalledTimes(2);
});

test("tabs sharing browser storage keep separate interrupted edits across a reload", async () => {
  const firstTab = new Map<string, string>();
  const secondTab = new Map<string, string>();
  stubBrowserStorage(local, firstTab);
  const first = team();
  stubBrowserStorage(local, secondTab);
  const second = team();
  stubBrowserStorage(local, firstTab);
  first.stage("First club");
  stubBrowserStorage(local, secondTab);
  second.stage("Second club");
  save.mockRejectedValueOnce(new Error("offline"));
  await expect(second.flush()).rejects.toThrow("offline");
  stubBrowserStorage(local, firstTab);
  await first.flush();
  expect(firstTab.size).toBe(0);
  expect(local.size).toBe(1);
  stubBrowserStorage(local, secondTab);
  const recovered = team();
  recovered.prune();
  expect(recovered.review()).toMatchObject({ current: "First club", offline: "Second club" });
  recovered.resolve("offline");
  await recovered.flush();
  expect(secondTab.size).toBe(0);
  expect(local.size).toBe(0);
  expect(team().current()).toBe("Second club");
});

for (const field of ["teamName", "lineup"] as const) {
  const open = field === "lineup" ? lineup : team;
  const edits = field === "lineup" ? [partial, assigned] : ["First edit", "Second edit"];
  test.each([0, 1])(
    field + " preserves the other tab's failed edit after tab %i retries and both tabs close",
    async (winner) => {
      const tabs = [new Map<string, string>(), new Map<string, string>()];
      const editors = tabs.map((tab) => {
        stubBrowserStorage(local, tab);
        return open();
      });
      for (const [index, editor] of editors.entries()) {
        stubBrowserStorage(local, tabs[index]);
        editor.stage(edits[index]);
        save.mockRejectedValueOnce(new Error("offline"));
        await expect(editor.flush()).rejects.toThrow("offline");
        editor.setBlocked(true);
      }
      expect(local.size).toBe(2);
      stubBrowserStorage(local, tabs[winner]);
      editors[winner].setBlocked(false);
      await editors[winner].flush();
      expect(save.mock.calls[2]).toEqual(save.mock.calls[winner]);
      expect(local.size).toBe(1);
      stubBrowserStorage(local, new Map());
      const fresh = open();
      fresh.prune();
      expect(fresh.review()).toEqual({
        current: edits[winner],
        offline: edits[1 - winner],
        compatible: true,
      });
      await fresh.flush();
      expect(save).toHaveBeenCalledTimes(3);
      fresh.resolve("offline");
      await fresh.flush();
      expect(open().current()).toBe(edits[1 - winner]);
      expect(local.size).toBe(0);
      stubBrowserStorage(local, tabs[1 - winner]);
      expect(open().review()).toBeUndefined();
    },
  );
}

test("a tab duplicated before sync cannot supersede the original tab's edit by typing", async () => {
  const session = new Map<string, string>();
  stubBrowserStorage(local, session);
  const original = team();
  original.stage("Original");
  stubBrowserStorage(local, new Map(session));
  const duplicate = team();
  duplicate.stage("New");
  duplicate.stage("New name");
  expect(local.size).toBe(2);
  await duplicate.flush();
  stubBrowserStorage(local, new Map());
  expect(team().review()).toMatchObject({ current: "New name", offline: "Original" });
});

test("a tab opened just before a failure cannot send the draft once Retry is pending", async () => {
  const original = team();
  original.stage("Original");
  const duplicate = team();
  save.mockRejectedValueOnce(new Error("offline"));
  await expect(original.flush()).rejects.toThrow("offline");
  original.setBlocked(true);
  await expect(duplicate.flush()).rejects.toThrow(draftConflict);
  expect(save).toHaveBeenCalledOnce();
  expect(team().review()?.offline).toBe("Original");
});

test("after both tabs close, each competing copy requires a separate choice before sync", async () => {
  const first = team();
  const second = team();
  first.stage("First");
  first.stage("Revised first");
  second.stage("Second");
  expect(local.size).toBe(2);
  stubBrowserStorage(local, new Map());
  const fresh = team();
  fresh.prune();
  const one = fresh.review()!;
  expect(one.current).toBe("Old Team");
  fresh.resolve("offline");
  const two = fresh.review()!;
  expect(two.current).toBe(one.offline);
  expect([one.offline, two.offline].sort()).toEqual(["Revised first", "Second"]);
  await fresh.flush();
  expect(save).not.toHaveBeenCalled();
  fresh.resolve("current");
  await fresh.flush();
  expect(save).toHaveBeenCalledOnce();
  expect(team().current()).toBe(one.offline);
  expect(local.size).toBe(0);
});

test("a fresh tab cannot silently retry a failed edit or revive a copy discarded elsewhere", async () => {
  const session = new Map<string, string>();
  stubBrowserStorage(local, session);
  const first = team();
  first.stage("Awaiting Retry");
  save.mockRejectedValueOnce(new Error("offline"));
  await expect(first.flush()).rejects.toThrow("offline");
  first.setBlocked(true);
  stubBrowserStorage(local, new Map(session));
  const duplicate = team();
  duplicate.prune();
  expect(duplicate.review()).toMatchObject({ current: "Old Team", offline: "Awaiting Retry" });
  await duplicate.flush();
  duplicate.resolve("current");
  expect(local.size).toBe(0);
  stubBrowserStorage(local, session);
  first.setBlocked(false);
  await expect(first.flush()).rejects.toThrow(draftConflict);
  first.setBlocked(true);
  expect(team().review()).toBeUndefined();
  expect(team().current()).toBe("Old Team");
  expect(save).toHaveBeenCalledOnce();
});

test("closing midway through review keeps both drafts until a final choice", async () => {
  const first = team();
  const second = team();
  first.stage("First");
  second.stage("Second");
  const fresh = team();
  fresh.resolve("offline");
  expect(local.size).toBe(2);
  stubBrowserStorage(local, new Map());
  const again = team();
  const one = again.review()!;
  again.resolve("current");
  const two = again.review()!;
  expect([one.offline, two.offline].sort()).toEqual(["First", "Second"]);
  again.resolve("offline");
  await again.flush();
  expect(team().current()).toBe(two.offline);
  expect(save).toHaveBeenCalledOnce();
  expect(local.size).toBe(0);
});

test("refreshing after another tab succeeds leaves the other candidate reviewable", async () => {
  const first = team();
  const second = team();
  first.stage("First");
  second.stage("Second");
  const fresh = team();
  fresh.resolve("offline");
  await first.flush();
  fresh.receive("Old Team", "Old Team", first.acknowledged());
  expect(fresh.review()).toEqual({ current: "First", offline: "Second", compatible: true });
  fresh.resolve("current");
  expect(local.size).toBe(0);
  expect(team().current()).toBe("First");
  expect(save).toHaveBeenCalledOnce();
});

test("an acknowledged edit with a lost reply is pruned without clearing a competing version", async () => {
  const first = team();
  const second = team();
  first.stage("First");
  second.stage("Second");
  save.mockImplementationOnce(async (input) => {
    write(input);
    throw new Error("offline");
  });
  await expect(first.flush()).rejects.toThrow("offline");
  first.setBlocked(true);
  const fresh = team();
  fresh.prune();
  expect(local.size).toBe(1);
  expect(fresh.review()).toMatchObject({ current: "First", offline: "Second" });
  fresh.resolve("offline");
  await fresh.flush();
  expect(team().current()).toBe("Second");
  expect(local.size).toBe(0);
});

function legacyDraft(value: string) {
  return JSON.stringify({
    previous: null,
    sending: null,
    next: JSON.stringify({ revision: value, base: "Old Team", value }),
  });
}

test("previous single-slot drafts in both stores survive the upgrade and tab closure", () => {
  const key = clubScope(club) + "dashboard:teamName";
  local.set(key, legacyDraft("shared"));
  stubBrowserStorage(local, new Map([[key, legacyDraft("session")]]));
  const upgraded = team();
  expect(upgraded.review()?.offline).toBe("session");
  upgraded.prune();
  expect(local.size).toBe(2);
  stubBrowserStorage(local, new Map());
  const recovered = team();
  const one = recovered.review()!;
  recovered.resolve("current");
  expect([one.offline, recovered.review()!.offline].sort()).toEqual(["session", "shared"]);
  recovered.resolve("current");
  expect(local.size).toBe(0);
  expect(save).not.toHaveBeenCalled();
});

test("tab storage can recover a conflict when shared storage is unavailable", async () => {
  const session = new Map<string, string>();
  stubBrowserStorage(null, session);
  const editor = team();
  editor.stage("Local draft");
  expect(editor.atRisk()).toBe(true);
  server.set("teamName", JSON.stringify({ revision: "later", base: "Old Team", value: "New" }));
  const reopened = team();
  expect(reopened.review()?.offline).toBe("Local draft");
  reopened.resolve("current");
  expect(session.size).toBe(0);
  expect(save).not.toHaveBeenCalled();
});

test.each(["Old Team", "Different Team"])(
  "a replacement club named %s never offers or uploads a pending name or lineup",
  async (name) => {
    const session = new Map<string, string>();
    stubBrowserStorage(local, session);
    team().stage("Obsolete");
    lineup().stage(partial);
    expect(local.size).toBe(2);
    expect(session.size).toBe(2);
    for (const replacement of [
      { ...club, createdAt: "2026-02-01T10:00:00.000Z" },
      { ...club, id: "new-owner" },
    ]) {
      const next = dashboardEditor(replacement, "teamName", name, name, null);
      const side = dashboardEditor(replacement, "lineup", slots(), "0", null);
      expect(next.current()).toBe(name);
      expect(side.current()).toBe(slots());
      for (const editor of [next, side]) {
        expect(editor.pending()).toBe(false);
        expect(editor.review()).toBeFalsy();
        await editor.flush();
      }
    }
    expect(save).not.toHaveBeenCalled();
    expect(lineup().current()).toBe(partial);
    await team().flush();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ managerProfileId: club.id, expectedCreatedAt: club.createdAt }),
    );
  },
);
