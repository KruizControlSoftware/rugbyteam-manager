import { clubScope } from "../manager-data";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { calculateTeamSkillsPointsSpent } from "@rugbyteam-manager/schemas";
import {
  canSpendTeamPoints,
  createChemistryDraft,
  INITIAL_TEAM_SKILLS,
  chemistryDraftFailure,
} from "../chemistry-draft";

const save = vi.hoisted(() => vi.fn());
vi.mock("../load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({ mutations: { saveOnboardingProgress: save } }),
}));

const allocation = {
  scrumCohesion: 45,
  lineoutSynchronisation: 41,
  halfbackLink: 41,
  defensiveLineChemistry: 41,
  setPieceRoutines: 41,
  phasePlayStructure: 41,
};
const club = { id: "club", createdAt: "2026-01-01T10:00:00.000Z" };
const key = clubScope(club) + "chemistry";
let stored: string;
const local = new Map<string, string>();

function open(pool = 1000) {
  return createChemistryDraft(club, stored, pool);
}

beforeEach(() => {
  local.clear();
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => local.get(name) ?? null,
    setItem: (name: string, value: string) => local.set(name, value),
    removeItem: (name: string) => local.delete(name),
  });
  stored = "null";
  save.mockReset().mockImplementation(({ managerProfileId, expectedDraft, nextDraft, action }) => {
    expect(managerProfileId).toBe("club");
    expect(["chemistry", "submit"]).toContain(action);
    if (expectedDraft !== stored) {
      return { errors: [{ message: "ConditionalCheckFailed" }] };
    }
    stored = nextDraft;
    return { data: true };
  });
});

afterEach(() => vi.unstubAllGlobals());

test("the lock warning requires an affordable upgrade below the skill cap", () => {
  expect(canSpendTeamPoints(allocation, 0)).toBe(false);
  expect(canSpendTeamPoints(allocation, 15)).toBe(false);
  expect(canSpendTeamPoints(allocation, 39)).toBe(false);
  expect(canSpendTeamPoints(allocation, 40)).toBe(true);

  const cappedLineout = { ...allocation, lineoutSynchronisation: 100 };
  expect(canSpendTeamPoints(cappedLineout, 55)).toBe(false);
  expect(canSpendTeamPoints(cappedLineout, 60)).toBe(true);
  expect(
    canSpendTeamPoints(
      {
        scrumCohesion: 100,
        lineoutSynchronisation: 100,
        halfbackLink: 100,
        defensiveLineChemistry: 100,
        setPieceRoutines: 100,
        phasePlayStructure: 100,
      },
      400,
    ),
  ).toBe(false);
});

test("all six starting levels are free, even without any pooled points", () => {
  const draft = open(0);
  expect(Object.values(draft.skills)).toEqual([40, 40, 40, 40, 40, 40]);
  expect(calculateTeamSkillsPointsSpent(draft.skills)).toBe(0);
  expect(draft.invalid).toBe(false);
});

test("an older line-out draft preserves level 100 and only pays for 60 levels", async () => {
  const legacy = {
    scrumCohesion: 0,
    lineoutSynchronisation: 100,
    halfbackLink: 0,
    defensiveLineChemistry: 0,
    setPieceRoutines: 0,
    phasePlayStructure: 0,
  };
  stored = JSON.stringify({ kind: "chemistry", revision: "old", skills: legacy });
  const draft = open(4000);
  expect(draft.skills).toEqual({ ...INITIAL_TEAM_SKILLS, lineoutSynchronisation: 100 });
  expect(calculateTeamSkillsPointsSpent(draft.skills)).toBe(2400);
  await draft.flush();
  expect(save).not.toHaveBeenCalled();
  draft.stage(INITIAL_TEAM_SKILLS);
  await draft.flush();
  expect(open(0).skills).toEqual(INITIAL_TEAM_SKILLS);
  expect(calculateTeamSkillsPointsSpent(open(0).skills)).toBe(0);
});

test("old local edits get the free levels without changing a submitted allocation", () => {
  const old = { ...allocation, scrumCohesion: 0, lineoutSynchronisation: 39 };
  local.set(key, JSON.stringify(old));
  expect(open().skills).toEqual({ ...old, scrumCohesion: 40, lineoutSynchronisation: 40 });
  stored = JSON.stringify({ kind: "chemistry", revision: "old", skills: old, submitted: true });
  expect(open().skills).toEqual(old);
});

test("an untouched form is read-only on the server and a private browser restores all six skills", async () => {
  local.set(key, JSON.stringify(INITIAL_TEAM_SKILLS));
  const first = open();
  expect(first.restoreLocal).toBe(false);
  await first.flush();
  expect(save).not.toHaveBeenCalled();
  first.stage(allocation);
  await first.flush();
  expect(save.mock.calls[0][0].action).toBe("chemistry");
  expect(local.has(key)).toBe(false);
  vi.stubGlobal("localStorage", undefined);
  const second = open();
  expect(second.skills).toEqual(allocation);
  expect(calculateTeamSkillsPointsSpent(second.skills)).toBe(640);
  second.stage(INITIAL_TEAM_SKILLS);
  await second.flush();
  expect(open().skills).toEqual(INITIAL_TEAM_SKILLS);
});

test("a server reset beats old local allocations, stale edits and stale confirmation", async () => {
  const first = open();
  first.stage(allocation);
  await first.flush();
  const second = open();
  second.stage(INITIAL_TEAM_SKILLS);
  await second.flush();
  local.set(key, JSON.stringify(allocation));
  expect(open().skills).toEqual(INITIAL_TEAM_SKILLS);
  await expect(first.submit(allocation)).rejects.toThrow();
  first.stage(allocation);
  await expect(first.flush()).rejects.toSatisfy(
    (error: unknown) => chemistryDraftFailure(error) === "conflict",
  );
  expect(open().skills).toEqual(INITIAL_TEAM_SKILLS);
});

test("distinguishes a rejected stale write from a lost connection", async () => {
  const draft = open();
  draft.stage(allocation);
  save.mockRejectedValueOnce({
    errors: [{ errorType: "DynamoDB:ConditionalCheckFailedException" }],
  });
  await expect(draft.flush()).rejects.toSatisfy(
    (error: unknown) => chemistryDraftFailure(error) === "conflict",
  );
  expect(chemistryDraftFailure(new Error("The conditional request failed"))).toBe("conflict");
  expect(chemistryDraftFailure({ errors: [{ message: "Unauthorized" }] })).toBe("failed");
});

test.each(["offline", "Load failed", "Failed to fetch", "Network Error", "Request timed out"])(
  "offers Retry for connection errors including %s",
  (message) => {
    expect(chemistryDraftFailure(new TypeError(message))).toBe("connection");
    const wrapped = new Error("Save failed", { cause: { errors: [{ message }] } });
    expect(chemistryDraftFailure(wrapped)).toBe("connection");
  },
);

test("a retry after going offline can discover another device's newer draft", async () => {
  const first = open();
  first.stage(allocation);
  save.mockRejectedValueOnce(new Error("Load failed"));
  await expect(first.flush()).rejects.toSatisfy(
    (error: unknown) => chemistryDraftFailure(error) === "connection",
  );
  const second = open();
  second.stage(INITIAL_TEAM_SKILLS);
  await second.flush();
  await expect(first.flush()).rejects.toSatisfy(
    (error: unknown) => chemistryDraftFailure(error) === "conflict",
  );
  expect(open().skills).toEqual(INITIAL_TEAM_SKILLS);
});

test("migrates only this manager's affordable legacy allocation", async () => {
  local.set(key, JSON.stringify(allocation));
  expect(createChemistryDraft({ ...club, id: "other" }, null, 1000).skills).toEqual(
    INITIAL_TEAM_SKILLS,
  );
  expect(open(639).restoreLocal).toBe(false);
  const draft = open();
  expect(draft.restoreLocal).toBe(true);
  draft.stage(draft.skills);
  await draft.flush();
  expect(open(639).invalid).toBe(true);
  expect(open(640).skills).toEqual(allocation);
});

test.each(["broken", '{"count":35}', '{"kind":"chemistry","skills":{}}'])(
  "protects an unexpected stored draft %s",
  async (raw) => {
    const draft = createChemistryDraft(club, raw, 1000);
    expect(draft.invalid).toBe(true);
    draft.stage(INITIAL_TEAM_SKILLS);
    await draft.flush();
    await expect(draft.submit(INITIAL_TEAM_SKILLS)).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
  },
);

test("keeps a pending edit through a network failure and retries against the acknowledged revision", async () => {
  const draft = open();
  draft.stage(allocation);
  save.mockRejectedValueOnce(new Error("offline"));
  await expect(draft.flush()).rejects.toThrow("offline");
  expect(open().skills).toEqual(allocation);
  await draft.flush();
  expect(local.has(key)).toBe(false);
  expect(open().skills).toEqual(allocation);
});

test("a submitted allocation can resume after the player pool was already cleared", async () => {
  const first = open();
  first.stage(allocation);
  await first.submit(allocation);
  const retry = open(0);
  expect(retry.invalid).toBe(false);
  expect(retry.submitted).toBe(true);
  expect(retry.skills).toEqual(allocation);
  const frozen = stored;
  const before = save.mock.calls.length;
  expect(await retry.submit(retry.skills)).toBe(JSON.parse(frozen).revision);
  expect(save).toHaveBeenCalledTimes(before);
  expect(stored).toBe(frozen);
});

test("submission flushes pending edits once and never clears the server draft from the browser", async () => {
  const draft = open();
  draft.stage(allocation);
  const revision = await draft.submit(allocation);
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1][0].action).toBe("submit");
  expect(JSON.parse(save.mock.calls[1][0].nextDraft)).toMatchObject({
    submitted: true,
    skills: allocation,
  });
  const submitted = open();
  submitted.stage(INITIAL_TEAM_SKILLS);
  await submitted.flush();
  expect(open().skills).toEqual(allocation);
  expect(await submitted.submit(allocation)).toBe(revision);
  draft.clearLocalAfterActivation();
  expect(JSON.parse(stored).revision).toBe(revision);
  expect(local.has(key)).toBe(false);
  expect(save).toHaveBeenCalledTimes(2);
});

test("a fresh team never resumes a previous club's pending skills", () => {
  local.set(key, JSON.stringify(allocation));
  expect(open().skills).toEqual(allocation);
  const replacement = { ...club, createdAt: "2026-02-01T10:00:00.000Z" };
  expect(createChemistryDraft(replacement, null, 1000).skills).toEqual(INITIAL_TEAM_SKILLS);
});
