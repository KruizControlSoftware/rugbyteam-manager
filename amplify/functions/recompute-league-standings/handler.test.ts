import { createHash } from "node:crypto";
import { fixtureVersion } from "../shared/championship";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Row } from "../shared/onboarding-store";
import { expect, test, vi } from "vite-plus/test";
import { attributes } from "../shared/match-admission";
import { db } from "../shared/competition-test-setup";
import { handler } from "./handler";
vi.mock("$amplify/env/recompute-league-standings", () => ({ env: {} }));

const match = {
  id: "fixture-1",
  seasonMonth: "2027-02",
  competitionType: "league",
  matchDateGmt: "2027-02-19",
  division: 1,
  homeTeamId: "a",
  homeTeamName: "Team A",
  awayTeamId: "b",
  awayTeamName: "Team B",
  status: "completed",
  homeScore: 10,
  awayScore: 5,
};
const other = { ...match, id: "fixture-2", division: 2, homeTeamId: "c", awayTeamId: "d" };

function savedRow(item: TransactWriteItem) {
  const update = item.Update!;
  const row: Row = { ...update.Key };
  for (const [field, name] of Object.entries(update.ExpressionAttributeNames ?? {})) {
    if (field.startsWith("#c")) {
      row[name] = update.ExpressionAttributeValues![field.replace("#c", ":v")];
    }
  }
  return row;
}

test("paged fixtures publish one transaction per division with stable standings and no double count", async () => {
  db.matches
    .mockResolvedValueOnce({ data: [match], nextToken: "more" })
    .mockResolvedValueOnce({ data: [match, other] });
  expect(await handler()).toEqual({ seasonMonth: "2027-02", standingsSaved: 4 });
  const filter = { seasonMonth: "2027-02", competitionType: { eq: "league" } };
  expect(db.matches).toHaveBeenNthCalledWith(1, filter);
  expect(db.matches).toHaveBeenNthCalledWith(2, { ...filter, nextToken: "more" });
  expect(db.commit).toHaveBeenCalledTimes(2);
  for (const [i, [items]] of db.commit.mock.calls.entries()) {
    expect(items).toHaveLength(3);
    expect(items[2].Put?.TableName).toBe("MonthlyRolloverRun");
    expect(items[0].Update?.TableName).toBe("LeagueStanding");
    expect(items[0].Update?.ConditionExpression).toContain("standingsAsOf <= :day");
    expect(items[0].Update?.ConditionExpression).toContain("#played <= :played");
    expect(savedRow(items[0])).toMatchObject({
      teamId: { S: i === 0 ? "a" : "c" },
      division: { N: String(i + 1) },
      rank: { N: "1" },
      played: { N: "1" },
      tablePoints: { N: "4" },
      standingsAsOf: { S: "2027-02-22" },
      leagueStandingPartition: { S: "GLOBAL" },
    });
    expect(savedRow(items[1])).toMatchObject({
      rank: { N: "2" },
      lost: { N: "1" },
      bonusPoints: { N: "1" },
      tablePoints: { N: "1" },
    });
  }
});

test("one failed division cannot prevent a later division from publishing", async () => {
  db.matches.mockResolvedValue({ data: [match, other] });
  db.commit.mockRejectedValueOnce(new Error("conflict"));
  await expect(handler()).rejects.toThrow("1 competition group");
  expect(db.commit).toHaveBeenCalledTimes(2);
  expect(savedRow(db.commit.mock.calls[1][0][0]).division.N).toBe("2");
  expect((await handler()).standingsSaved).toBe(4);
});

test.each(["confirmed", "newer", "partial", "different"])(
  "verify all rows after a lost reply (%s)",
  async (mode) => {
    db.matches.mockResolvedValue({ data: [match] });
    db.commit.mockImplementationOnce(async (items) => {
      const rows = items.filter((item) => item.Update).map(savedRow);
      if (mode === "newer") {
        for (const row of rows) {
          row.standingsAsOf = { S: "2027-02-23" };
        }
      }
      if (mode === "partial") {
        rows.pop();
      }
      if (mode === "different") {
        rows[1].tablePoints = { N: "3" };
      }
      db.read.mockImplementation(async (_, id) => rows.find((row) => row.id.S === id));
      throw new Error("interrupted");
    });
    if (mode === "partial" || mode === "different") {
      await expect(handler()).rejects.toThrow("competition");
    } else {
      expect((await handler()).standingsSaved).toBe(2);
    }
    expect(db.commit).toHaveBeenCalledTimes(1);
  },
);

test.each([{ status: "live" }, { homeScore: null }, { awayScore: -1 }, { homeTeamId: "b" }])(
  "do not publish incomplete results %j",
  async (fields) => {
    db.matches.mockResolvedValue({ data: [{ ...match, ...fields }] });
    await expect(handler()).rejects.toThrow("competition");
    expect(db.commit).not.toHaveBeenCalled();
  },
);
test("never publish a partial page or two different versions of the same fixture", async () => {
  for (const last of [
    { errors: [{ message: "failed" }], data: [] },
    { data: [{ ...match, homeScore: 0 }] },
  ]) {
    db.matches
      .mockResolvedValueOnce({ data: [match], nextToken: "more" })
      .mockResolvedValueOnce(last);
    await expect(handler()).rejects.toThrow();
    expect(db.commit).not.toHaveBeenCalled();
  }
});
test("a previous month's retry cannot recreate expired standings", async () => {
  await expect(handler({ scheduledTime: "2027-01-30T00:00:00Z" })).rejects.toThrow("outside");
  expect(db.matches).not.toHaveBeenCalled();
});
test("Sunday standings run after a Saturday championship round only", async () => {
  db.matches.mockResolvedValue({ data: [] });
  for (const date of [
    "2027-02-07",
    "2027-02-14",
    "2027-02-21",
    "2027-01-03",
    "2027-01-10",
    "2026-12-06",
  ]) {
    const scheduledTime = date + "T00:00:00Z";
    vi.setSystemTime(new Date(scheduledTime));
    await handler({ scheduledTime });
  }
  expect(db.matches.mock.calls.map(([args]) => String(args.seasonMonth))).toEqual([
    "2027-02",
    "2027-02",
    "2027-01",
  ]);
});

const signal = { result: { id: match.id, day: match.matchDateGmt } };
test("publish just the affected division while another same-day match is live, then prepare totals once", async () => {
  const live = { ...other, division: 1, status: "live" };
  let checkpoint: Row | undefined;
  let second = live;
  db.read.mockImplementation(async (model, id) =>
    model === "Match" ? attributes(id === match.id ? match : second) : checkpoint,
  );
  db.division.mockResolvedValue({ data: [{ ...match, status: "live", homeScore: null }, live] });
  db.commit.mockImplementation(async (items) => {
    checkpoint = items.at(-1)?.Put?.Item;
  });
  expect((await handler(signal)).standingsSaved).toBe(4);
  expect(db.division).toHaveBeenCalledWith({
    seasonMonth: "2027-02",
    divisionCompetitionType: { eq: { division: 1, competitionType: "league" } },
  });
  expect(db.matches).not.toHaveBeenCalled();
  expect(checkpoint?.totals).toBeUndefined();
  expect(savedRow(db.commit.mock.calls[0][0][0]).played.N).toBe("1");
  expect(savedRow(db.commit.mock.calls[0][0][2]).played.N).toBe("0");
  second = { ...live, status: "completed" };
  expect((await handler({ result: { ...signal.result, id: second.id } })).standingsSaved).toBe(4);
  expect(checkpoint?.totals?.S).toContain('"played":1');
  expect((await handler(signal)).standingsSaved).toBe(0);
  db.matches.mockResolvedValue({ data: [match, second] });
  expect((await handler()).standingsSaved).toBe(0);
  expect(db.commit).toHaveBeenCalledTimes(2);
  expect(db.commit.mock.calls[1][0].at(-1)?.Put?.ConditionExpression).toContain(
    "inputVersion = :prior",
  );
});
test("a concurrent writer or a temporarily missing index entry forces a fresh read", async () => {
  db.read.mockImplementation(async (model) => (model === "Match" ? attributes(match) : undefined));
  db.division.mockResolvedValueOnce({ data: [] }).mockResolvedValue({ data: [match] });
  db.commit.mockRejectedValueOnce(new Error("concurrent update"));
  expect((await handler(signal)).standingsSaved).toBe(2);
  expect(db.division).toHaveBeenCalledTimes(3);
  expect(db.commit).toHaveBeenCalledTimes(2);
});
test("ignore a closed-season notification and reject a non-championship source", async () => {
  await handler({ result: { id: "old", day: "2027-01-30" } });
  expect(db.read).not.toHaveBeenCalled();
  db.read.mockResolvedValue(attributes({ ...match, competitionType: "friendly" }));
  await expect(handler(signal)).rejects.toThrow("verify");
  expect(db.commit).not.toHaveBeenCalled();
});

test("reversing the fixture pages cannot change tied clubs between full time and midnight", async () => {
  const second = { ...other, division: 1, homeTeamName: "Team C", awayTeamName: "Team D" };
  db.read.mockImplementation(async (model) => (model === "Match" ? attributes(match) : undefined));
  db.division.mockResolvedValue({ data: [match, second] });
  db.matches
    .mockResolvedValueOnce({ data: [second], nextToken: "page" })
    .mockResolvedValueOnce({ data: [match] });
  await handler(signal);
  await handler();
  const published = db.commit.mock.calls.map(([items]) =>
    items
      .filter((item) => item.Update)
      .map((item) => {
        const row = savedRow(item);
        return [row.teamId.S, row.rank.N, row.tablePoints.N];
      }),
  );
  expect(published).toHaveLength(2);
  expect(published[0]).toEqual([
    ["a", "1", "4"],
    ["c", "2", "4"],
    ["d", "3", "1"],
    ["b", "4", "1"],
  ]);
  expect(published[1]).toEqual(published[0]);
});

test("an unchanged fixture set is republished once when the tie-break rule changes", async () => {
  const draw = {
    ...match,
    competitionType: "league" as const,
    status: "completed" as const,
    homeScore: 5,
  };
  const oldVersion = createHash("sha256").update(fixtureVersion(draw)).digest("hex");
  let checkpoint: Row | undefined = {
    inputVersion: { S: oldVersion },
    standingsAsOf: { S: match.matchDateGmt },
  };
  db.read.mockImplementation(async () => checkpoint);
  db.matches.mockResolvedValue({ data: [draw] });
  db.commit.mockImplementation(async (items) => {
    checkpoint = items.at(-1)?.Put?.Item;
  });
  expect((await handler()).standingsSaved).toBe(2);
  const items = db.commit.mock.calls[0][0];
  expect(items.at(-1)?.Put?.ExpressionAttributeValues?.[":prior"].S).toBe(oldVersion);
  expect(savedRow(items[0]).teamId.S).toBe("b");
  expect((await handler()).standingsSaved).toBe(0);
  expect(db.commit).toHaveBeenCalledTimes(1);
});
