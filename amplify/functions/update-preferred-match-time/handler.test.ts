import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { generateClient } from "aws-amplify/data";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Schema } from "../../data/resource";
import { applyDuePreferredMatchTime } from "../shared/apply-due-preferred-match-time";
import { readKickoff } from "../shared/kickoff-preference";
import type { Row } from "../shared/onboarding-store";
import { key, valueOf } from "../shared/onboarding-store";
import { handler } from "./handler";

const db = vi.hoisted(() => ({
  read: vi.fn<() => Promise<Row | undefined>>(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  home: vi.fn(),
  away: vi.fn(),
}));
vi.mock(import("../shared/onboarding-store"), async (original) => ({
  ...(await original()),
  read: db.read,
  commit: db.commit,
}));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      Match: {
        listMatchesByHomeTeamAndDate: db.home,
        listMatchesByAwayTeamAndDate: db.away,
      },
    },
  }),
}));
const client = generateClient<Schema>();
const monday = "2026-12-28";
const nextMonday = "2027-01-04";
const choice = {
  managerProfileId: "club",
  preferredMatchTimeGmt: "18:00",
  expectedRevision: 0,
  expectedEffectiveDateGmt: monday,
};
const save = (args: Partial<typeof choice> = {}, sub = "club") =>
  handler({
    identity: { sub },
    arguments: { ...choice, ...args },
  });
const fixture = {
  id: "home",
  status: "scheduled",
  competitionType: "league",
  homeTeamId: "club",
  awayTeamId: "visitor",
  homeIsBot: false,
  awayIsBot: false,
  matchDateGmt: monday,
  matchTimeGmt: "19:00",
  updatedAt: "2026-12-26T14:00:00Z",
};

let profile: Row;
function stage(revision = 1, time = "18:00", date = monday) {
  profile.pendingPreferredMatchTimeGmt = valueOf(time);
  profile.preferredMatchTimeEffectiveDateGmt = valueOf(date);
  profile.kickoffRevision = valueOf(revision);
}
async function rollover() {
  const snapshot = await readKickoff("club");
  if (!snapshot) {
    throw new Error("Missing manager");
  }
  return applyDuePreferredMatchTime(client, snapshot, monday, monday);
}
const cancelled = () =>
  Object.assign(new Error("conflict"), { name: "TransactionCanceledException" });
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-26T23:59:58Z"));
  for (const name of ["ManagerProfile", "ProfileDeletionRun", "Match"]) {
    vi.stubEnv("ONBOARDING_" + name, name);
  }
  profile = {
    ...key("club"),
    owner: valueOf("club::name"),
    isSquadInitialized: valueOf(true),
    preferredMatchTimeGmt: valueOf("19:00"),
  };
  db.read.mockImplementation(async () => ({ ...profile }));
  db.home.mockResolvedValue({ data: [fixture] });
  db.away.mockResolvedValue({ data: [] });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("a legacy manager stages a change at revision zero without changing a fixture", async () => {
  await expect(save()).resolves.toBe("18:00");
  const items = db.commit.mock.calls[0][0];
  expect(items).toHaveLength(2);
  expect(items[0].ConditionCheck?.TableName).toBe("ProfileDeletionRun");
  const update = items[1].Update;
  expect(update?.TableName).toBe("ManagerProfile");
  expect(update?.ConditionExpression).toContain("attribute_not_exists(kickoffRevision)");
  expect(update?.ConditionExpression).toContain("#owner = :owner");
  expect(update?.ConditionExpression).toContain("attribute_not_exists(deletionDate)");
  expect(Object.values(update?.ExpressionAttributeNames ?? {})).not.toContain(
    "preferredMatchTimeGmt",
  );
  expect(Object.values(update?.ExpressionAttributeValues ?? {})).toEqual(
    expect.arrayContaining([valueOf(monday), valueOf(1), valueOf("18:00")]),
  );
});

test.each(["club", "club::name"])(
  "the save condition preserves the exact stored owner %s",
  async (owner) => {
    profile.owner = valueOf(owner);
    await save();
    expect(db.commit.mock.calls[0][0][1].Update?.ExpressionAttributeValues?.[":owner"]).toEqual(
      valueOf(owner),
    );
  },
);
test("invalid owners cannot stage or acknowledge a preference", async () => {
  for (const owner of ["name", "other::club", "club::", "club::name::extra"]) {
    profile.owner = valueOf(owner);
    await expect(save()).rejects.toThrow("unavailable");
  }
  expect(db.commit).not.toHaveBeenCalled();
  profile.owner = valueOf("club");
  db.commit.mockImplementationOnce(async () => {
    stage();
    profile.owner = valueOf("other");
    throw new Error("lost reply");
  });
  await expect(save()).rejects.toThrow("updated elsewhere");
});
test("a slow Saturday request cannot silently slip into the Sunday window", async () => {
  vi.setSystemTime(new Date("2026-12-27T00:00:00Z"));
  await expect(save()).rejects.toThrow("reload");
  await expect(save({ expectedEffectiveDateGmt: nextMonday })).resolves.toBe("18:00");
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test("competing saves starting on the same revision cannot overwrite the winner", async () => {
  db.commit.mockImplementationOnce(async () => stage()).mockRejectedValueOnce(cancelled());
  const attempts = await Promise.allSettled([save(), save({ preferredMatchTimeGmt: "17:00" })]);
  expect(attempts[0]).toMatchObject({ status: "fulfilled", value: "18:00" });
  expect(attempts[1]).toMatchObject({
    status: "rejected",
    reason: expect.objectContaining({ message: expect.stringContaining("updated elsewhere") }),
  });
  expect(db.commit).toHaveBeenCalledTimes(2);
  expect(profile.pendingPreferredMatchTimeGmt).toEqual(valueOf("18:00"));
});

test("a lost acknowledgement and its retry only count once even across midnight", async () => {
  db.commit.mockImplementationOnce(async () => {
    stage();
    throw new Error("lost response");
  });
  await expect(save()).resolves.toBe("18:00");
  vi.setSystemTime(new Date("2026-12-27T00:00:01Z"));
  await expect(save()).resolves.toBe("18:00");
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test("a failed request retried after another edit or change back cannot undo the later choice", async () => {
  db.commit.mockRejectedValueOnce(new Error("network"));
  await expect(save()).rejects.toThrow("network");
  stage(1, "16:00");
  await expect(save()).rejects.toThrow("reload");
  stage(3);
  await expect(save()).rejects.toThrow("reload");
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test("only an active owner can submit a whole-hour choice", async () => {
  await expect(save({}, "name")).rejects.toThrow();
  expect(db.read).not.toHaveBeenCalled();
  await expect(save({ preferredMatchTimeGmt: "17:30" })).rejects.toThrow();
  await expect(save({ expectedRevision: -1 })).rejects.toThrow();
  profile.deletionDate = valueOf("2027-02-01");
  await expect(save()).rejects.toThrow();
  expect(db.commit).not.toHaveBeenCalled();
});

test("a pending Monday cannot be replaced before rollover or replayed after it", async () => {
  stage();
  vi.setSystemTime(new Date(monday + "T00:00:00Z"));
  const edit = {
    expectedRevision: 1,
    expectedEffectiveDateGmt: nextMonday,
    preferredMatchTimeGmt: "20:00",
  };
  await expect(save(edit)).rejects.toThrow("reload");
  profile.kickoffRevision = valueOf(2);
  profile.pendingPreferredMatchTimeGmt = valueOf(null);
  profile.preferredMatchTimeEffectiveDateGmt = valueOf(null);
  profile.preferredMatchTimeGmt = valueOf("18:00");
  await expect(save(edit)).rejects.toThrow("reload");
  await expect(save({ ...edit, expectedRevision: 2 })).resolves.toBe("20:00");
  expect(db.commit).toHaveBeenCalledTimes(1);
});

test("rollover submits one transaction for the manager and all eligible fixtures across pages", async () => {
  stage();
  db.home.mockResolvedValueOnce({ data: [], nextToken: "page2" }).mockResolvedValueOnce({
    data: [
      fixture,
      fixture,
      { ...fixture, id: "old", matchDateGmt: "2026-12-27" },
      { ...fixture, id: "live", status: "live" },
      { ...fixture, id: "done", status: "completed" },
      { ...fixture, id: "ad-hoc", competitionType: "friendly" },
    ],
  });
  const away = { ...fixture, homeTeamId: "host", awayTeamId: "club", competitionType: "cup" };
  db.away.mockResolvedValue({
    data: [
      { ...away, id: "human" },
      { ...away, id: "bot", homeIsBot: true },
    ],
  });
  await rollover();
  expect(db.home).toHaveBeenLastCalledWith(expect.objectContaining({ nextToken: "page2" }));
  expect(db.commit).toHaveBeenCalledTimes(1);
  const items = db.commit.mock.calls[0][0];
  expect(items[1].Update?.ConditionExpression).toContain("kickoffRevision = :revision");
  expect(items[1].Update?.ConditionExpression).toContain("pendingPreferredMatchTimeGmt = :pending");
  const matches = items.slice(2);
  expect(matches.map((item) => item.Update?.Key?.id.S)).toEqual(["home", "bot"]);
  for (const item of matches) {
    expect(item.Update?.ConditionExpression).toContain("#status = :scheduled");
    expect(item.Update?.ConditionExpression).toContain("homeIsBot = :bot");
    expect(item.Update?.ConditionExpression).toContain("updatedAt = :version");
  }
});

test("an incomplete fixture query cannot clear a pending preference", async () => {
  stage();
  db.away.mockResolvedValue({ data: [], errors: [{ message: "offline" }] });
  await expect(rollover()).rejects.toThrow("offline");
  expect(db.commit).not.toHaveBeenCalled();
});

test("a fixture conflict fails the whole attempt and keeps the pending time for retry", async () => {
  stage();
  db.commit.mockRejectedValueOnce(cancelled());
  await expect(rollover()).rejects.toThrow("conflict");
  expect(profile.pendingPreferredMatchTimeGmt).toEqual(valueOf("18:00"));
  db.home.mockResolvedValue({ data: [{ ...fixture, status: "live" }] });
  await rollover();
  expect(db.commit.mock.calls[1][0]).toHaveLength(2);
});

test("an older job never writes back the previous time over a newer week", async () => {
  stage();
  db.commit.mockImplementationOnce(async () => {
    stage(3, "16:00", nextMonday);
    throw cancelled();
  });
  await rollover();
  await rollover();
  expect(db.commit).toHaveBeenCalledTimes(1);
  expect(db.home).toHaveBeenCalledTimes(1);
});
