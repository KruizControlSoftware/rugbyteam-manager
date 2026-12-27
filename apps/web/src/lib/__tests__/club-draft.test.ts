import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ClubDraftSchema } from "@rugbyteam-manager/schemas";
import { createClubDraft, fetchClubDraft } from "../club-draft";
import { draftFailure } from "../onboarding-draft";

const api = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }));
vi.mock("../load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({
    queries: { getClubDraft: api.get },
    mutations: { saveClubDraft: api.save },
  }),
}));
const key = "rugby:club:owner";
const local = new Map<string, string>();
const values = {
  alias: "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234",
  teamName: "  ABC  ",
  nationality: "NZ",
  preferredLanguage: "nl",
  kickoff: "17:00",
  jerseyColor: "#FF0000",
  shortsColor: "#000080",
} as const;
let server: string | null;
beforeEach(() => {
  local.clear();
  server = null;
  vi.stubGlobal("localStorage", {
    getItem: (id: string) => local.get(id) ?? null,
    setItem: (id: string, value: string) => local.set(id, value),
    removeItem: (id: string) => local.delete(id),
  });
  api.get.mockReset().mockImplementation(() => ({ data: server ?? "null" }));
  api.save.mockReset().mockImplementation(({ managerProfileId, expectedDraft, nextDraft }) => {
    expect(managerProfileId).toBe("owner");
    if (expectedDraft !== (server ?? "null")) {
      return { errors: [{ message: "ConditionalCheckFailed" }] };
    }
    ClubDraftSchema.parse(JSON.parse(nextDraft));
    server = nextDraft;
    return { data: true };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function open() {
  return createClubDraft("owner", await fetchClubDraft("owner"));
}
test("a legacy blank private window cannot overwrite the original draft in either load order", async () => {
  const blank = createClubDraft("owner", null).values;
  local.set(key, JSON.stringify(blank));
  const second = await open();
  expect(second.stage(blank)).toBe(false);
  await second.flush();
  expect(api.save).not.toHaveBeenCalled();
  local.set(key, JSON.stringify(values));
  const first = await open();
  expect(first.resume).toBe(true);
  await first.flush();
  expect(local.has(key)).toBe(false);
  local.set(key, JSON.stringify(blank));
  const restored = await open();
  expect(restored.values).toEqual(values);
  expect(restored.resume).toBe(false);
  await restored.flush();
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(api.get).toHaveBeenCalledWith({ managerProfileId: "owner" });
});
test("stale edits are blocked and reload prefers newer server values", async () => {
  const first = await open();
  const second = await open();
  first.stage(values);
  await first.flush();
  second.stage({ ...values, alias: "stale" });
  const error: unknown = await second.flush().catch((error_: unknown) => error_);
  expect(draftFailure(error)).toBe("conflict");
  expect((await open()).values).toEqual(values);
});
test("a failed load cannot be mistaken for an empty server draft", async () => {
  for (const data of [null, "malformed", "{}"]) {
    api.get.mockResolvedValueOnce({ data });
    await expect(open()).rejects.toThrow();
  }
  api.get.mockResolvedValueOnce({ data: "null", errors: [{ message: "Failed to fetch" }] });
  await expect(open()).rejects.toThrow();
  expect(api.save).not.toHaveBeenCalled();
});
test("local incomplete edits survive disconnection, reload and retry", async () => {
  const first = await open();
  const edited = { ...values, teamName: "A" };
  first.stage(edited);
  api.save.mockRejectedValueOnce(new Error("network offline"));
  await expect(first.flush()).rejects.toThrow();
  const recovered = await open();
  expect(recovered.values).toEqual(edited);
  await recovered.flush();
  local.clear();
  expect((await open()).values).toEqual(edited);
});
test("new edits survive a crash after a previous write committed without a reply", async () => {
  const first = await open();
  first.stage(values);
  api.save.mockImplementationOnce(({ nextDraft }) => {
    server = nextDraft;
    first.stage({ ...values, teamName: "Latest" });
    throw new Error("load failed");
  });
  await expect(first.flush()).rejects.toThrow();
  const recovered = await open();
  expect(recovered.values.teamName).toBe("Latest");
  await recovered.flush();
  expect((await open()).values.teamName).toBe("Latest");
});
test("submission flushes the latest edit and completion stops all draft writes", async () => {
  const first = await open();
  first.stage({ ...values, alias: "before" });
  expect(await first.beforeRegistration(values)).toBe(server);
  expect((await open()).values).toEqual(values);
  first.finish();
  expect(first.stage({ ...values, alias: "late" })).toBe(false);
  await first.flush();
  expect(local.size).toBe(0);
  expect(api.save).toHaveBeenCalledTimes(1);
});

test("an abandoned offline edit is discarded after 30 days without republishing it", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T01:00:00Z"));
  const first = await open();
  first.stage(values);
  vi.setSystemTime(new Date("2026-12-31T00:59:59Z"));
  expect((await open()).values).toEqual(values);
  vi.setSystemTime(new Date("2026-12-31T01:00:00Z"));
  await expect(first.flush()).rejects.toThrow("ConditionalCheckFailed");
  const empty = await open();
  expect(empty.resume).toBe(false);
  expect(empty.values.alias).toBe("");
  expect(local.has(key)).toBe(false);
  expect(api.save).not.toHaveBeenCalled();
  empty.stage(values);
  await empty.flush();
  expect((await open()).values).toEqual(values);
});

test("only a confirmed retirement discards a pending club setup", async () => {
  local.set(key, JSON.stringify(values));
  api.get.mockRejectedValueOnce(new Error("offline"));
  await expect(fetchClubDraft("owner")).rejects.toThrow("offline");
  expect(local.has(key)).toBe(true);
  api.get.mockResolvedValueOnce({ data: "retired" });
  await expect(fetchClubDraft("owner")).resolves.toBe("retired");
  expect(local.has(key)).toBe(false);
  expect(api.save).not.toHaveBeenCalled();
});
