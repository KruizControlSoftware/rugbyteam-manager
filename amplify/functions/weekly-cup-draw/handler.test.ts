import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { expect, test, vi } from "vite-plus/test";
import { db } from "../shared/competition-test-setup";
import { attributes } from "../shared/match-admission";
import { handler } from "./handler";
vi.mock("$amplify/env/weekly-cup-draw", () => ({ env: {} }));

function games(round = 3, day = "2027-02-20") {
  return Array.from({ length: 16 / 2 ** round }, (_, i) => ({
    id: "game-" + i,
    seasonMonth: day.slice(0, 7),
    competitionType: "cup",
    cupLevel: 1,
    cupRound: round,
    matchDateGmt: day,
    status: "completed",
    updatedAt: day + "T20:04:00Z",
    homeScore: 5,
    awayScore: 0,
    homeIsBot: true,
    homeTeamId: "winner-" + i,
    homeTeamName: "Team " + i,
    awayTeamId: "other-" + i,
    awayTeamName: "Other " + i,
    awayIsBot: true,
  }));
}
function puts(items: Array<TransactWriteItem>) {
  return items.flatMap((item) => (item.Put?.Item ? [item.Put.Item] : []));
}

test.each([
  ["2027-01-03", 1, "2027-01-09"],
  ["2027-02-07", 1, "2027-02-14"],
  ["2027-02-14", 2, "2027-02-20"],
  ["2027-02-20", 3, "2027-02-27"],
])("all winners of %s advance together on the correct cup date", async (day, round, expected) => {
  vi.setSystemTime(new Date(day + "T23:59:00Z"));
  const fixtures = games(round, day);
  db.matches.mockResolvedValue({ data: [...fixtures].reverse() });
  expect((await handler()).roundsCreated).toBe(fixtures.length / 2);
  expect(db.commit).toHaveBeenCalledTimes(1);
  const items = db.commit.mock.calls[0][0];
  expect(items.filter((i) => i.ConditionCheck?.TableName === "Match")).toHaveLength(
    fixtures.length,
  );
  const claims = items.filter((i) => i.ConditionCheck?.TableName === "MonthlyRolloverRun");
  expect(claims).toHaveLength(fixtures.length);
  expect(
    claims.every((i) => i.ConditionCheck?.ConditionExpression === "attribute_not_exists(id)"),
  ).toBe(true);
  const saved = puts(items);
  expect(saved).toHaveLength(fixtures.length / 2);
  expect(saved[0]).toMatchObject({
    id: { S: day.slice(0, 7) + "-cup-1-round-" + (round + 1) + "-0" },
    homeTeamId: { S: "winner-0" },
    awayTeamId: { S: "winner-1" },
    matchDateGmt: { S: expected },
    status: { S: "scheduled" },
    cupRound: { N: String(round + 1) },
    division: { N: "0" },
    "division#competitionType": { S: "0#cup" },
    matchPartition: { S: "GLOBAL" },
    __typename: { S: "Match" },
  });
  expect(saved[0].homeScore).toBeUndefined();
});
const profile = {
  id: "winner-1",
  preferredMatchTimeGmt: "18:00",
  updatedAt: "2027-02-21T23:50:00Z",
};
test.each([
  { data: profile, errors: [{ message: "failed" }] },
  { data: null },
  { data: { ...profile, preferredMatchTimeGmt: "18:15" } },
  { data: { ...profile, id: "wrong" } },
])(
  "a failed participant lookup cannot create a default-time match, a retry uses the visitor preference (%#)",
  async (response) => {
    const data = games();
    data[1].homeIsBot = false;
    db.matches.mockResolvedValue({ data });
    db.profile.mockResolvedValueOnce(response).mockResolvedValueOnce({ data: profile });
    await expect(handler()).rejects.toThrow("competition");
    expect(db.commit).not.toHaveBeenCalled();
    await handler();
    const items = db.commit.mock.calls[0][0];
    expect(
      items.some(
        (i) =>
          i.ConditionCheck?.TableName === "ManagerProfile" &&
          i.ConditionCheck.Key?.id.S === profile.id,
      ),
    ).toBe(true);
    expect(puts(items)[0].matchTimeGmt.S).toBe("18:00");
  },
);

test.each(["missing fixture", "missing score", "live", "duplicate team"])(
  "a prior round cannot advance with %s",
  async (mode) => {
    const data = games();
    if (mode === "missing fixture") {
      data.pop();
    }
    if (mode === "missing score") {
      data[0].homeScore = Number.NaN;
    }
    if (mode === "live") {
      data[1].status = "live";
    }
    if (mode === "duplicate team") {
      data[1].awayTeamId = data[0].homeTeamId;
    }
    db.matches.mockResolvedValue({ data });
    await expect(handler()).rejects.toThrow("competition");
    expect(db.commit).not.toHaveBeenCalled();
  },
);

test.each([0, 10])(
  "a level Cup match at %i each needs a deciding score before either side advances",
  async (score) => {
    const data = games();
    data[0].homeScore = score;
    data[0].awayScore = score;
    db.matches.mockResolvedValue({ data });
    await expect(handler()).rejects.toThrow("competition");
    expect(db.commit).not.toHaveBeenCalled();
    data[0].awayScore += 5;
    await handler();
    expect(puts(db.commit.mock.calls[0][0])[0].homeTeamId.S).toBe(data[0].awayTeamId);
  },
);

test("a concurrent activation invalidates a stale draw and the retry advances the successor once", async () => {
  const { marker } = inheritPlace();
  let active = false;
  db.read.mockImplementation(async (model, id) =>
    active && model === "MonthlyRolloverRun" && id === marker.id.S ? marker : undefined,
  );
  db.commit.mockImplementationOnce(async (items) => {
    expect(puts(items)[0].awayTeamId).toEqual(marker.sourceBotId);
    expect(
      items.some(
        (i) =>
          i.ConditionCheck?.Key?.id.S === marker.id.S &&
          i.ConditionCheck?.ConditionExpression === "attribute_not_exists(id)",
      ),
    ).toBe(true);
    active = true;
    throw Object.assign(new Error("Club activated"), { name: "TransactionCanceledException" });
  });
  expect((await handler()).roundsCreated).toBe(1);
  expect(db.commit).toHaveBeenCalledTimes(2);
  const [fixture] = puts(db.commit.mock.calls[1][0]);
  expect(fixture.awayTeamId).toEqual(marker.successorId);
  db.read.mockImplementation(async (model, id) =>
    model === "Match" && id === fixture.id.S ? fixture : id === marker.id.S ? marker : undefined,
  );
  expect((await handler()).roundsCreated).toBe(0);
  expect(db.commit).toHaveBeenCalledTimes(2);
});

test("repeated contention stops after one fresh attempt", async () => {
  inheritPlace();
  db.commit.mockRejectedValue(
    Object.assign(new Error("Changed"), { name: "TransactionCanceledException" }),
  );
  await expect(handler()).rejects.toThrow("competition");
  expect(db.commit).toHaveBeenCalledTimes(2);
});

test("a saved bracket must honor an earlier handover, including a club now under bot control", async () => {
  const { marker, source } = inheritPlace();
  const final = {
    ...games(4, "2027-02-27")[0],
    id: "2027-02-cup-1-round-4-0",
    status: "scheduled",
    awayTeamId: marker.successorId.S,
    awayIsBot: true,
  };
  db.matches.mockResolvedValueOnce({ data: [games()[0], source, final] }).mockResolvedValueOnce({
    data: [games()[0], source, { ...final, awayTeamId: source.awayTeamId }],
  });
  expect((await handler()).roundsCreated).toBe(0);
  await expect(handler()).rejects.toThrow("competition");
  expect(db.commit).not.toHaveBeenCalled();
});
test("a future fixture is not overdue, an old event cannot start a new draw", async () => {
  db.matches.mockResolvedValue({
    data: games(3, "2027-02-23").map((m) => ({ ...m, status: "scheduled" })),
  });
  expect((await handler()).roundsCreated).toBe(0);
  await expect(handler({ scheduledTime: "2027-01-25T00:00:00Z" })).rejects.toThrow("outside");
  expect(db.commit).not.toHaveBeenCalled();
});

test.each([true, false])(
  "a lost response requires proof of the complete matching round (%s)",
  async (correct) => {
    db.matches.mockResolvedValue({ data: games() });
    db.commit.mockImplementationOnce(async (items) => {
      const row = puts(items)[0];
      db.read.mockImplementation(async (model) =>
        model === "Match"
          ? correct
            ? row
            : { ...row, homeTeamId: { S: "different" } }
          : undefined,
      );
      throw new Error("interrupted");
    });
    if (correct) {
      await handler();
      expect((await handler()).roundsCreated).toBe(0);
    } else {
      await expect(handler()).rejects.toThrow("competition");
    }
    expect(db.commit).toHaveBeenCalledTimes(1);
  },
);

test("a partial legacy draw creates only missing fixtures and guards previously saved opponents", async () => {
  db.matches.mockResolvedValue({ data: games(2, "2027-02-14") });
  await handler();
  const [first, second] = puts(db.commit.mock.calls[0][0]);
  db.read.mockImplementation(async (model, id) =>
    model === "Match" && id === first.id.S ? first : undefined,
  );
  expect((await handler()).roundsCreated).toBe(1);
  const items = db.commit.mock.calls[1][0];
  expect(puts(items).map((m) => m.id.S)).toEqual([second.id.S]);
  expect(items.some((m) => m.ConditionCheck?.Key?.id.S === first.id.S)).toBe(true);
});

test("a valid bot handover is preserved, an unexpected final cannot be silently accepted", async () => {
  const final = {
    ...games(4, "2027-02-27")[0],
    id: "2027-02-cup-1-round-4-0",
    awayTeamId: "winner-1",
    homeTeamId: "new-human",
    homeIsBot: false,
    status: "scheduled",
  };
  db.matches
    .mockResolvedValueOnce({ data: [...games(), final] })
    .mockResolvedValueOnce({ data: [...games(), { ...final, awayTeamId: "wrong-bot" }] });
  expect((await handler()).roundsCreated).toBe(0);
  await expect(handler()).rejects.toThrow("competition");
  expect(db.commit).not.toHaveBeenCalled();
});

test("advance after the final Cup result, including stale live index entries, without waiting for Monday", async () => {
  const data = games();
  const result = { id: data[0].id, day: data[0].matchDateGmt };
  vi.setSystemTime(new Date(result.day + "T20:04:00Z"));
  db.pending.mockResolvedValue({ data: [data[1]] });
  db.read.mockResolvedValue({
    status: { S: "live" },
    matchDateGmt: { S: result.day },
    competitionType: { S: "cup" },
  });
  expect((await handler({ result })).roundsCreated).toBe(0);
  expect(db.matches).not.toHaveBeenCalled();
  db.read.mockImplementation(async (_model, id) =>
    id === data[1].id ? { status: { S: "completed" } } : undefined,
  );
  db.matches.mockResolvedValue({ data });
  expect((await handler({ result })).roundsCreated).toBe(1);
  expect(db.commit).toHaveBeenCalledTimes(1);
});
test("never advance on a missing or incomplete Cup trigger", async () => {
  const data = games();
  db.matches.mockResolvedValue({ data });
  await expect(handler({ result: { id: "missing", day: data[0].matchDateGmt } })).rejects.toThrow(
    "triggering",
  );
  data[0].status = "live";
  await expect(handler({ result: { id: data[0].id, day: data[0].matchDateGmt } })).rejects.toThrow(
    "incomplete",
  );
  expect(db.commit).not.toHaveBeenCalled();
});

function inheritPlace() {
  const data = games();
  data[1].awayScore = 10;
  const source = data[1];
  const marker = attributes({
    id: "cup-handover:2027-02:" + source.id,
    month: source.seasonMonth,
    phase: "cup-handover",
    cupLevel: 1,
    cupRound: 3,
    sourceMatchId: source.id,
    sourceBotId: source.awayTeamId,
    sourceVersion: source.updatedAt,
    successorId: "club",
  });
  const successor = { ...profile, id: "club", teamName: "New club", isSquadInitialized: true };
  db.matches.mockResolvedValue({ data });
  db.profile.mockResolvedValue({ data: successor });
  db.read.mockImplementation(async (model, id) =>
    model === "MonthlyRolloverRun" && id === marker.id.S ? marker : undefined,
  );
  return { marker, source, successor };
}
test("a replacement advances in the correct slot using the new club's name and time", async () => {
  const { marker, source } = inheritPlace();
  const original = structuredClone(source);
  expect((await handler()).roundsCreated).toBe(1);
  const items = db.commit.mock.calls[0][0];
  expect(puts(items)).toHaveLength(1);
  expect(puts(items)[0]).toMatchObject({
    homeTeamId: { S: "winner-0" },
    awayTeamId: { S: "club" },
    awayTeamName: { S: "New club" },
    awayIsBot: { BOOL: false },
    matchTimeGmt: { S: "18:00" },
  });
  const check = items.find((i) => i.ConditionCheck?.Key?.id.S === marker.id.S)?.ConditionCheck;
  expect(check?.ConditionExpression).toContain("successorId");
  expect(
    items.some(
      (i) =>
        i.ConditionCheck?.TableName === "ManagerProfile" && i.ConditionCheck.Key?.id.S === "club",
    ),
  ).toBe(true);
  expect(source).toEqual(original);
});
test.each(["loser", "stale", "wrong tier", "inactive", "missing", "duplicate"])(
  "reject an invalid handover (%s)",
  async (mode) => {
    const { marker, source, successor } = inheritPlace();
    if (mode === "loser") {
      marker.sourceBotId = { S: source.homeTeamId };
    }
    if (mode === "stale") {
      marker.sourceVersion = { S: "older" };
    }
    if (mode === "wrong tier") {
      marker.cupLevel = { N: "3" };
    }
    if (mode === "inactive") {
      successor.isSquadInitialized = false;
    }
    if (mode === "missing") {
      db.profile.mockResolvedValue({ data: null });
    }
    if (mode === "duplicate") {
      marker.successorId = { S: "winner-0" };
    }
    await expect(handler()).rejects.toThrow("competition");
    expect(db.commit).not.toHaveBeenCalled();
  },
);
