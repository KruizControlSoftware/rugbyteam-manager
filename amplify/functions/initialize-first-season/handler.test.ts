import { afterEach, expect, test, vi } from "vite-plus/test";
import { botClubName, generateLeagueDoubleRoundRobin } from "@rugbyteam-manager/schemas";
import { handler } from "./handler";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Row } from "../shared/onboarding-store";
import {
  initialPlayerBalance,
  TeamSkillKeySchema,
  VirtualPlayerSchema,
} from "@rugbyteam-manager/schemas";
import { matchIndexDivision } from "../shared/match-index";
import { generateInitialPlayers } from "../create-player/generate";
import { attributes } from "../shared/match-admission";
import { prepareSquad } from "./admission";

const snapshot = vi.hoisted(() => vi.fn<() => Promise<Array<Row>>>());
vi.mock("../shared/read-together", () => ({ readTogether: snapshot }));
const store = vi.hoisted(() => ({
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  read: vi.fn<(model: string, id: string) => Promise<Row | undefined>>(),
  scan: vi.fn(),
}));
vi.mock(import("../shared/onboarding-store"), async (importOriginal) => ({
  ...(await importOriginal()),
  ...store,
  table: (model: string) => model,
}));
const client = vi.hoisted(() => ({ models: {} }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({ generateClient: () => client }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/initialize-first-season", () => ({ env: {} }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const initialOrder = Array.from({ length: 25 }, (_, i) => "test" + i);
function lineupDraft(ids: Array<string | null>) {
  return JSON.stringify({
    base: "0",
    revision: "lineup-1",
    value: JSON.stringify({
      starters: Object.fromEntries(ids.slice(0, 15).map((id, i) => [i + 1, id])),
      replacementIds: ids.slice(15),
    }),
  });
}
const event = {
  arguments: {
    managerProfileId: "club",
    submittedRevision: "saved",
    expectedLineupDraft: lineupDraft(initialOrder),
  },
  identity: { sub: "club" },
};

function setup() {
  vi.stubEnv("ONBOARDING_ProfileDeletionRun", "ProfileDeletionRun");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
  const seasonMonth = "2026-12";
  const profile = {
    id: "club",
    owner: "club",
    teamName: "Local XV",
    preferredMatchTimeGmt: "18:00",
  };
  const skills = Object.fromEntries(TeamSkillKeySchema.options.map((k) => [k, 45]));
  const stored: Row = {
    id: { S: "club" },
    owner: { S: "club" },
    teamName: { S: profile.teamName },
    preferredMatchTimeGmt: { S: profile.preferredMatchTimeGmt },
    isPlayersLocked: { BOOL: true },
    lineupEditDraft: { S: event.arguments.expectedLineupDraft },
    isSquadInitialized: { BOOL: false },
    ...Object.fromEntries(TeamSkillKeySchema.options.map((k) => [k, { N: "45" }])),
    onboardingPlayerDraft: {
      S: JSON.stringify({ kind: "chemistry", skills, submitted: true, revision: "saved" }),
    },
  };
  const roster = Array.from({ length: 35 }, (_, i) => ({
    ...VirtualPlayerSchema.parse({
      id: "test" + i,
      name: "Player " + i,
      status: i < 25 ? "active" : "youth",
      age: 18,
      positionGroup: "Front Row",
    }),
    owner: "club",
    managerProfileId: "club",
    updatedAt: "2026-12-22T00:00:00Z",
    lastTrainedAttributes: i < 10 ? "{}" : null,
    lastTrainedSynergies: i < 10 ? "{}" : null,
  }));
  for (const p of roster) {
    p.availableTrainingPoints = p.lastTrainedAttributes ? 0 : initialPlayerBalance(p);
  }
  snapshot.mockReset().mockImplementation(async () =>
    roster.map((p) => ({
      id: { S: p.id },
      owner: { S: p.owner },
      managerProfileId: { S: p.managerProfileId },
      status: { S: p.status },
      updatedAt: { S: p.updatedAt },
    })),
  );
  store.read.mockReset().mockImplementation(async (model) => {
    if (model === "ManagerProfile") {
      return structuredClone(stored);
    }
    if (model === "GlobalRanking") {
      return { teamId: { S: "club" }, ranking: { N: "1" } };
    }
  });
  store.commit.mockReset().mockImplementation(async (items) => {
    const activation = items.find((i) => i.Update?.TableName === "ManagerProfile")?.Update;
    if (activation?.UpdateExpression?.includes("isSquadInitialized")) {
      stored.isSquadInitialized = { BOOL: true };
      stored.onboardingPlayerDraft = { S: "null" };
    } else if (activation) {
      stored.setupMonth = { S: seasonMonth };
      stored.setupLevel = activation.ExpressionAttributeValues![":level"];
    }
  });
  store.scan.mockReset().mockReturnValue([]);
  const bots = Array.from({ length: 10 }, (_, i) => ({
    id: "old-" + i,
    name: "Division 1 XV #" + (i + 1),
    seasonMonth,
    division: 1,
  }));
  const league = generateLeagueDoubleRoundRobin({
    seasonMonth,
    division: 1,
    teams: [
      {
        id: profile.id,
        name: profile.teamName,
        isBot: false,
        preferredTimeGmt: profile.preferredMatchTimeGmt,
      },
      ...bots.map(({ id, name }) => ({ id, name, isBot: true })),
    ],
  })
    .filter((m) => m.matchDateGmt >= "2026-12-23")
    .map((m, i) => ({ ...m, id: "legacy-" + i }));
  const matches = [...league];
  const models = {
    ManagerProfile: {
      get: async () => ({ data: profile }),
      list: async () => ({ data: [profile] }),
      update: vi.fn(async (input) => ({ data: Object.assign(profile, input) })),
    },
    GlobalRanking: { get: async () => ({ data: { id: "club", ranking: 1 } }), create: vi.fn() },
    Player: { listPlayersByManagerProfileId: async () => ({ data: roster }) },
    BotTeam: {
      listBotsBySeasonAndDivision: async () => ({ data: [...bots].reverse() }),
      create: vi.fn(async (input) => {
        bots.push(input);
        return { data: input };
      }),
      delete: vi.fn(),
    },
    Match: {
      listMatchesBySeasonAndCompetition: async ({ nextToken }: { nextToken?: string }) =>
        nextToken ? { data: matches.slice(1) } : { data: matches.slice(0, 1), nextToken: "page2" },
      create: vi.fn(async (input) => {
        if (!Number.isInteger(input.division)) {
          throw new Error("Missing division");
        }
        matches.push(input);
        return { data: input };
      }),
      update: vi.fn(),
    },
  };
  client.models = models;
  return { models, league, matches, bots, stored, roster };
}

test("resumes a league-only registration without replacing bots, fixtures, results or ranking", async () => {
  const { models, matches, league } = setup();
  Object.assign(matches[0], { status: "completed", homeScore: 5, awayScore: 10 });
  const before = structuredClone(league);
  store.commit.mockRejectedValueOnce(new Error("profile interrupted"));
  await expect(handler(event)).rejects.toThrow("Reload and retry");
  await expect(handler(event)).resolves.toBe(true);
  await expect(handler(event)).resolves.toBe(true);
  expect(matches.slice(0, league.length)).toEqual(before);
  expect(models.Match.create).toHaveBeenCalledTimes(1);
  expect(matches.at(-1)).toMatchObject({
    competitionType: "cup",
    division: 0,
    cupLevel: 1,
    cupRound: 4,
    homeTeamId: "club",
    matchDateGmt: "2026-12-26",
  });
  expect(store.commit).toHaveBeenCalledTimes(2);
  const final = store.commit.mock.calls[1][0];
  expect(final.filter((t) => t.Update?.TableName === "Player")).toHaveLength(35);
  expect(final.at(-1)?.Update?.ConditionExpression).toContain("lineupEditDraft = :lineup");
  expect(final.at(-1)?.Update?.ExpressionAttributeValues).toMatchObject({
    ":lineup": { S: event.arguments.expectedLineupDraft },
    ":first": { N: "1" },
    ":marker": { S: '{"revision":"lineup-1"}' },
  });
  expect(final.at(-1)?.Update?.ExpressionAttributeNames).toMatchObject({ "#division": "division" });
  expect(final.at(-1)?.Update?.UpdateExpression).toContain("#division = :level");
  expect(final.at(-1)?.Update?.ExpressionAttributeValues).toMatchObject({
    ":month": { S: "2026-12" },
    ":level": { N: "1" },
  });
  expect(models.BotTeam.create).not.toHaveBeenCalled();
  expect(models.BotTeam.delete).not.toHaveBeenCalled();
  expect(models.Match.update).not.toHaveBeenCalled();
  expect(models.GlobalRanking.create).not.toHaveBeenCalled();
});

test("a new division can resume after its first cup write fails", async () => {
  const { models, matches, bots } = setup();
  matches.length = bots.length = 0;
  const create = models.Match.create.getMockImplementation()!;
  models.Match.create.mockImplementation(async (input) => {
    if (input.competitionType === "cup") {
      throw new Error("interrupted");
    }
    return create(input);
  });
  await expect(handler(event)).rejects.toThrow("interrupted");
  const count = matches.length;
  expect(count).toBeGreaterThan(0);
  models.Match.create.mockImplementation(create);
  await expect(handler(event)).resolves.toBe(true);
  expect(bots).toHaveLength(10);
  expect(matches).toHaveLength(count + 1);
  expect(matches.at(-1)?.competitionType).toBe("cup");
});

test("a conflicting fixture stops recovery before another match is created", async () => {
  const { models, matches } = setup();
  matches[0].awayTeamId = "unexpected-team";
  await expect(handler(event)).rejects.toThrow("existing fixtures do not match");
  expect(models.Match.create).not.toHaveBeenCalled();
  expect(store.commit).not.toHaveBeenCalled();
});

test("ambiguous division membership stops recovery before writes", async () => {
  const { models, bots } = setup();
  bots.pop();
  await expect(handler(event)).rejects.toThrow("safely resume");
  expect(models.Match.create).not.toHaveBeenCalled();
  expect(models.BotTeam.delete).not.toHaveBeenCalled();
  expect(store.commit).not.toHaveBeenCalled();
});

test("every competition supplies a concrete index level, and leagues require a division", () => {
  for (const competitionType of ["cup", "friendly", "challenge"]) {
    expect(matchIndexDivision({ competitionType, division: null })).toBe(0);
  }
  expect(matchIndexDivision({ competitionType: "league", division: 3 })).toBe(3);
  expect(() => matchIndexDivision({ competitionType: "league" })).toThrow();
});

test.each(["manual", "Generate All"])(
  "%s initializes all 35 players with 34 teammate scores at 50",
  (mode) => {
    const { stored, roster } = setup();
    const generated = mode === "Generate All" ? generateInitialPlayers() : [];
    const players = roster.map((player, index) => {
      const input = generated[index] ?? player;
      return {
        ...player,
        ...input,
        availableTrainingPoints: initialPlayerBalance(input),
        lastTrainedAttributes: null,
        lastTrainedSynergies: null,
      };
    });
    const now = new Date().toISOString();
    stored.lineupEditDraft = { S: lineupDraft(players.slice(0, 25).map((p) => p.id)) };
    const writes = prepareSquad(stored, "saved", players, now);
    expect(writes).toHaveLength(35);
    for (const [index, { Update }] of writes.entries()) {
      expect(Update?.Key?.id.S).toBe(players[index].id);
      const fields = Object.fromEntries(
        Object.entries(Update!.ExpressionAttributeNames!).map(([alias, name]) => [
          name,
          Update!.ExpressionAttributeValues![alias.replace("#c", ":v")],
        ]),
      );
      const teammates = players.filter((p) => p.id !== players[index].id);
      expect(fields.lineupSlot?.N).toBe(index < 25 ? String(index + 1) : undefined);
      expect(fields.playerSynergies.M).toEqual(
        Object.fromEntries(teammates.map(({ id }) => [id, { N: "50" }])),
      );
      expect(fields.lastTrainedSynergies.M).toEqual(
        Object.fromEntries(teammates.map(({ id }) => [id, { S: now }])),
      );
    }
  },
);

test("an entire previously initialized roster is verified without rewriting training data", async () => {
  const { roster } = setup();
  for (const p of roster) {
    Object.assign(p, {
      lastTrainedAttributes: "{}",
      lastTrainedSynergies: "{}",
      availableTrainingPoints: 0,
    });
  }
  await handler(event);
  const items = store.commit.mock.calls[0][0];
  expect(items.filter((item) => item.ConditionCheck?.TableName === "Player")).toHaveLength(10);
  const writes = items.filter((item) => item.Update?.TableName === "Player");
  expect(writes).toHaveLength(25);
  for (const { Update } of writes) {
    expect(Object.values(Update!.ExpressionAttributeNames!).sort()).toEqual([
      "lineupSlot",
      "owner",
      "status",
      "updatedAt",
    ]);
  }
});

test("incomplete or foreign rosters and stale submissions are rejected before creating fixtures", async () => {
  const { roster, models } = setup();
  await expect(
    handler({ ...event, arguments: { ...event.arguments, submittedRevision: "stale" } }),
  ).rejects.toThrow("Team Skills");
  roster[34].owner = "other";
  await expect(handler(event)).rejects.toThrow("locked squad");
  roster.pop();
  await expect(handler(event)).rejects.toThrow("locked squad");
  expect(store.commit).not.toHaveBeenCalled();
  expect(models.Match.create).not.toHaveBeenCalled();
});

test("a lost activation reply is verified by reading the committed profile", async () => {
  const { stored } = setup();
  store.commit.mockImplementationOnce(async () => {
    stored.isSquadInitialized = { BOOL: true };
    stored.onboardingPlayerDraft = { S: "null" };
    throw new Error("response lost");
  });
  await expect(handler(event)).resolves.toBe(true);
  await expect(handler(event)).resolves.toBe(true);
  expect(store.commit).toHaveBeenCalledTimes(1);
});

test("another admission skips a legacy division with no active club", async () => {
  const { matches, models } = setup();
  matches.length = 0;
  await handler(event);
  const reservation = store.commit.mock.calls[0][0];
  expect(reservation.at(-1)?.Update?.ExpressionAttributeValues?.[":level"]).toEqual({ N: "2" });
  expect(models.BotTeam.create).toHaveBeenCalledTimes(10);
  expect(models.BotTeam.delete).not.toHaveBeenCalled();
  expect(store.commit.mock.calls.some(([items]) => items.some((item) => item.Delete))).toBe(false);
});

test("a reserved division resumes even when interrupted before saving the first bot", async () => {
  const { bots, matches, models } = setup();
  bots.length = matches.length = 0;
  models.BotTeam.create.mockRejectedValueOnce(new Error("network"));
  await expect(handler(event)).rejects.toThrow("network");
  await expect(handler(event)).resolves.toBe(true);
  expect(bots).toHaveLength(10);
  expect(store.commit.mock.calls).toHaveLength(2);
});

test("a bot handover, rank, roster and activation are submitted as a single transaction", async () => {
  const { matches, models, bots } = setup();
  bots.length = 1;
  matches.length = 0;
  models.ManagerProfile.list = async () => ({
    data: [
      {
        id: "first",
        owner: "first",
        teamName: "First",
        preferredMatchTimeGmt: "18:00",
        isSquadInitialized: true,
        division: 1,
      },
    ],
  });

  // Read the submitted profile first and model a new ranking with an existing counter.
  const original = store.read.getMockImplementation()!;
  store.read.mockReset().mockImplementation(async (model, id) => {
    if (model === "Allocation") {
      return { allocated: { N: "4" } };
    }
    if (model === "ManagerProfile") {
      return original(model, id);
    }
  });
  store.scan.mockReturnValue([
    {
      id: { S: "match" },
      status: { S: "scheduled" },
      updatedAt: { S: "old" },
      homeTeamId: { S: "old-0" },
      awayTeamId: { S: "first" },
      matchDateGmt: { S: "2026-12-24" },
    },
  ]);
  await handler(event);
  expect(store.commit).toHaveBeenCalledTimes(1);
  const items = store.commit.mock.calls[0][0];
  expect(
    items.find((i) => i.Put?.TableName === "Allocation")?.Put?.ExpressionAttributeValues?.[
      ":previous"
    ],
  ).toEqual({ N: "4" });
  expect(items.find((i) => i.Put?.TableName === "GlobalRanking")?.Put?.Item?.ranking).toEqual({
    N: "5",
  });
  expect(items.find((i) => i.Update?.TableName === "Match")?.Update?.ConditionExpression).toContain(
    "updatedAt = :version",
  );
  expect(items.filter((i) => i.Delete?.TableName === "BotTeam")).toHaveLength(1);
  expect(items.at(-1)?.Update?.TableName).toBe("ManagerProfile");
});

test("an interrupted division keeps ten distinct club names and the original draw on retry", async () => {
  const { bots, matches, models } = setup();
  bots.length = matches.length = 0;
  models.Match.create.mockRejectedValueOnce(new Error("network"));
  await expect(handler(event)).rejects.toThrow("network");
  const names = bots.map((bot) => bot.name);
  expect(names).toEqual(
    Array.from({ length: 10 }, (_, i) => botClubName("2026-12", "league", 1, i + 1)),
  );
  expect(new Set(names).size).toBe(10);
  await expect(handler(event)).resolves.toBe(true);
  expect(models.BotTeam.create).toHaveBeenCalledTimes(10);
  expect(bots.map((bot) => bot.name)).toEqual(names);
  for (const match of matches) {
    if (match.homeIsBot) {
      expect(names).toContain(match.homeTeamName);
    }
    if (match.awayIsBot) {
      expect(names).toContain(match.awayTeamName);
    }
  }
});

function vacancy(seasonMonth = "2026-12") {
  const { models, matches, bots, stored } = setup();
  vi.setSystemTime(new Date(seasonMonth + "-23T12:00:00Z"));
  const example = matches[0];
  const active = {
    id: "first",
    owner: "first",
    teamName: "First",
    preferredMatchTimeGmt: "18:00",
    isSquadInitialized: true,
    division: 1,
  };
  models.ManagerProfile.list = async () => ({ data: [active] });
  bots.length = matches.length = 0;
  function bot(id: string, division = 1) {
    bots.push({ id, division, name: "Robot " + id, seasonMonth });
  }
  function fixture(id: string, homeTeamId: string, competitionType: "league" | "cup") {
    return {
      ...example,
      id,
      homeTeamId,
      homeIsBot: true,
      awayTeamId: active.id,
      awayIsBot: false,
      seasonMonth,
      matchDateGmt: seasonMonth + "-24",
      competitionType,
      division: competitionType === "league" ? 1 : 0,
      cupLevel: competitionType === "cup" ? 1 : undefined,
    };
  }
  store.scan.mockImplementation((_model, _fields, filter) =>
    matches
      .filter((match) => [match.homeTeamId, match.awayTeamId].includes(filter.values[":bot"].S))
      .map((match) => ({
        id: { S: match.id },
        homeTeamId: { S: match.homeTeamId },
        awayTeamId: { S: match.awayTeamId },
        homeIsBot: { BOOL: match.homeIsBot },
        awayIsBot: { BOOL: match.awayIsBot },
        seasonMonth: { S: match.seasonMonth },
        competitionType: { S: match.competitionType },
        division: { N: String(match.division) },
        matchDateGmt: { S: match.matchDateGmt },
        updatedAt: { S: "original" },
        status: { S: match.status },
      })),
  );
  return { active, bot, fixture, models, matches, stored };
}

function replacedBot() {
  const writes = store.commit.mock.calls[0][0];
  return writes.flatMap(({ Delete }) =>
    Delete?.TableName === "BotTeam" ? [Delete.Key?.id.S] : [],
  );
}

// The standings draw puts C ahead of D in December and D ahead in January.
// The fake index returns candidates in reverse insertion order.
test.each([
  ["2026-12", "c", "d", "c"],
  ["2026-12", "d", "c", "c"],
  ["2027-01", "c", "d", "d"],
  ["2027-01", "d", "c", "d"],
])(
  "a scoreless tie in %s replaces the same bot regardless of index order (%s, %s)",
  async (month, first, second, expected) => {
    const { bot, fixture, matches } = vacancy(month);
    bot(first);
    bot(second);
    matches.push(
      fixture("next-" + first, first, "league"),
      fixture("next-" + second, second, "league"),
    );
    await handler(event);
    expect(replacedBot()).toEqual([expected]);
    const writes = store.commit.mock.calls[0][0];
    expect(
      writes.flatMap(({ Update }) => (Update?.TableName === "Match" ? [Update.Key?.id.S] : [])),
    ).toEqual(["next-" + expected]);
  },
);

test("registration counts wins before the seasonal draw, including away results", async () => {
  const { bot, fixture, matches } = vacancy();
  bot("a");
  bot("b");
  // Four table points, zero difference and fifteen points scored each.
  // B wins the seasonal draw but has two draws against A's win and loss.
  function completed(id: string, team: string, homeScore: number, awayScore: number, away = false) {
    return {
      ...fixture(id, away ? "first" : team, "league"),
      awayTeamId: away ? team : "first",
      homeIsBot: !away,
      awayIsBot: away,
      status: "completed" as const,
      homeScore,
      awayScore,
    };
  }
  matches.push(
    completed("lost", "a", 0, 15),
    completed("draw1", "b", 5, 5),
    completed("won", "a", 0, 15, true),
    completed("draw2", "b", 10, 10, true),
    fixture("scheduled", "b", "league"),
  );
  await handler(event);
  expect(replacedBot()).toEqual(["a"]);
  expect(store.commit.mock.calls[0][0].some(({ Update }) => Update?.TableName === "Match")).toBe(
    false,
  );
});

test.each([true, false])(
  "a repeated result across registration pages must agree and count once (identical %s)",
  async (identical) => {
    const { bot, fixture, matches } = vacancy();
    bot("a");
    bot("b");
    const win = {
      ...fixture("won", "a", "league"),
      status: "completed" as const,
      homeScore: 10,
      awayScore: 5,
    };
    // Both clubs have one 10–5 win, so B wins December's draw.
    matches.push(
      win,
      { ...win, homeScore: identical ? 10 : 15 },
      { ...win, id: "second", homeTeamId: "b" },
    );
    if (!identical) {
      await expect(handler(event)).rejects.toThrow("changed");
      expect(store.commit).not.toHaveBeenCalled();
      return;
    }
    await handler(event);
    expect(replacedBot()).toEqual(["b"]);
  },
);

test("an incomplete result cannot decide which bot is removed", async () => {
  const { bot, fixture, matches } = vacancy();
  bot("b");
  bot("a");
  matches.push({
    ...fixture("unsettled", "a", "league"),
    status: "completed",
    homeScore: null,
    awayScore: 5,
  });
  await expect(handler(event)).rejects.toThrow("incomplete");
  expect(store.commit).not.toHaveBeenCalled();
});

const cupOnly = "2026-12-cup-1-bot-16";
test.each([cupOnly, "legacy-entrant"])(
  "a Cup-only team %s cannot outrank a Championship bot with a loss",
  async (extra) => {
    const { bot, fixture, matches, models } = vacancy();
    bot("old-1");
    bot(extra);
    matches.push(
      fixture("extra-cup", extra, "cup"),
      { ...fixture("played", "old-1", "league"), status: "completed", homeScore: 0, awayScore: 15 },
      fixture("next-league", "old-1", "league"),
      fixture("next-cup", "old-1", "cup"),
    );
    await expect(handler(event)).resolves.toBe(true);
    const items = store.commit.mock.calls[0][0];
    expect(items.flatMap(({ Delete }) => (Delete ? [Delete.Key?.id.S] : []))).toEqual(["old-1"]);
    expect(
      items.flatMap(({ Update }) => (Update?.TableName === "Match" ? [Update.Key?.id.S] : [])),
    ).toEqual(["next-league", "next-cup"]);
    expect(models.BotTeam.create).not.toHaveBeenCalled();
    expect(store.scan).toHaveBeenCalledTimes(1);
  },
);
test("the last division with only Cup fillers cannot block a real vacancy higher up", async () => {
  const { bot, fixture, matches, models, active } = vacancy();
  models.ManagerProfile.list = async () => ({
    data: [active, { ...active, id: "second", division: 2 }],
  });
  bot("2026-12-L1-bot-1");
  bot(cupOnly, 2);
  matches.push(fixture("next", "2026-12-L1-bot-1", "league"));
  await handler(event);
  const items = store.commit.mock.calls[0][0];
  expect(items.find((i) => i.Delete)?.Delete?.Key?.id.S).toBe("2026-12-L1-bot-1");
  expect(items.at(-1)?.Update?.ExpressionAttributeValues?.[":level"].N).toBe("1");
});
test("only Cup fillers remain, so reserve a new division and resume it without taking the Cup slot", async () => {
  const { bot, fixture, matches, models, stored } = vacancy();
  bot(cupOnly);
  matches.push(fixture("extra-cup", cupOnly, "cup"));
  models.Match.create.mockRejectedValueOnce(new Error("network"));
  await expect(handler(event)).rejects.toThrow("network");
  expect(stored.setupLevel.N).toBe("2");
  await expect(handler(event)).resolves.toBe(true);
  expect(models.BotTeam.create).toHaveBeenCalledTimes(10);
  expect(store.scan).not.toHaveBeenCalled();
  expect(store.commit.mock.calls.flatMap(([items]) => items.filter((item) => item.Delete))).toEqual(
    [],
  );
  expect(matches[0].homeTeamId).toBe(cupOnly);
});

test.each(["cup", "other division"] as const)(
  "a stale Championship index cannot transfer a bot found only in the %s",
  async (source) => {
    const { bot, fixture, matches, stored, models } = vacancy();
    bot("legacy");
    matches.push(fixture("stale", "legacy", "league"));
    store.scan.mockReturnValue([
      {
        id: { S: "actual" },
        homeTeamId: { S: "first" },
        awayTeamId: { S: "legacy" },
        awayIsBot: { BOOL: true },
        competitionType: { S: source === "cup" ? "cup" : "league" },
        division: { N: source === "cup" ? "0" : "2" },
        status: { S: "completed" },
      },
    ]);
    await expect(handler(event)).rejects.toThrow("Please retry setup");
    expect(store.commit).not.toHaveBeenCalled();
    expect(models.Match.create).not.toHaveBeenCalled();
    expect(stored.isSquadInitialized.BOOL).toBe(false);
  },
);
test("completed Championship games still prove a bot's place without moving past results", async () => {
  const { bot, fixture, matches } = vacancy();
  bot("old-2");
  matches.push(
    {
      ...fixture("final-league", "first", "league"),
      awayTeamId: "old-2",
      homeIsBot: false,
      awayIsBot: true,
      status: "completed",
      homeScore: 15,
      awayScore: 5,
    },
    fixture("cup", "old-2", "cup"),
  );
  await handler(event);
  const items = store.commit.mock.calls[0][0];
  expect(items.find((i) => i.Delete)?.Delete?.Key?.id.S).toBe("old-2");
  expect(
    items.flatMap(({ Update }) => (Update?.TableName === "Match" ? [Update.Key?.id.S] : [])),
  ).toEqual(["cup"]);
});

test("a Cup filler without a fixture cannot create a division or block recovery of an interrupted draw", async () => {
  const { bots, stored, models } = setup();
  bots.push({ id: cupOnly, name: "Cup extra", division: 1, seasonMonth: "2026-12" });
  await expect(handler(event)).resolves.toBe(true);
  expect(stored.isSquadInitialized.BOOL).toBe(true);
  expect(models.BotTeam.create).not.toHaveBeenCalled();
  expect(store.commit.mock.calls).toHaveLength(1);
  expect(store.commit.mock.calls[0][0].some((item) => item.Delete)).toBe(false);
});

test.each([undefined, { sub: "other" }])(
  "a manager cannot claim a vacancy for another profile",
  async (identity) => {
    vacancy();
    await expect(handler({ ...event, identity })).rejects.toThrow("Not authorized");
    expect(store.scan).not.toHaveBeenCalled();
    expect(store.commit).not.toHaveBeenCalled();
  },
);

function qualifyingBot(round = 3, home = true) {
  const { bot, fixture, matches, stored } = vacancy();
  bot("qualifier");
  const league = fixture("league", "qualifier", "league");
  const cup = {
    ...fixture("decider", "qualifier", "cup"),
    cupLevel: 7,
    cupRound: round,
    status: "completed",
    updatedAt: "original",
    homeScore: home ? 10 : 0,
    awayScore: home ? 5 : 10,
    homeTeamId: home ? "qualifier" : "first",
    awayTeamId: home ? "first" : "qualifier",
    homeIsBot: home,
    awayIsBot: !home,
  };
  matches.push(league);
  const rows = [
    attributes({ ...league, homeScore: undefined, awayScore: undefined, updatedAt: "original" }),
    attributes(cup),
  ];
  store.scan.mockReturnValue(rows);
  return { rows, cup, stored };
}

test.each([
  [1, true, 4],
  [2, false, 2],
  [3, true, 1],
] as const)(
  "a qualifying bot transfers its undrawn Cup place atomically after round %i",
  async (round, home, slots) => {
    const { rows, cup } = qualifyingBot(round, home);
    const original = structuredClone(rows);
    await handler(event);
    const items = store.commit.mock.calls[0][0];
    const handover = items.find((i) => i.Put?.TableName === "MonthlyRolloverRun")?.Put;
    expect(handover?.Item).toMatchObject({
      id: { S: "cup-handover:2026-12:decider" },
      sourceBotId: { S: "qualifier" },
      successorId: { S: "club" },
      sourceVersion: { S: "original" },
      cupRound: { N: String(round) },
      cupLevel: { N: "7" },
      expiresAt: { N: String(Date.UTC(2027, 0, 8) / 1000) },
    });
    expect(handover?.ConditionExpression).toBe("attribute_not_exists(id)");
    const checks = items.flatMap((i) =>
      i.ConditionCheck?.TableName === "Match" ? [i.ConditionCheck] : [],
    );
    expect(checks.find((c) => c.Key?.id.S === cup.id)?.ConditionExpression).toContain(
      "updatedAt = :version",
    );
    expect(
      checks
        .filter((c) => c.ConditionExpression === "attribute_not_exists(id)")
        .map((c) => c.Key?.id.S),
    ).toEqual(
      Array.from({ length: slots }, (_, i) => "2026-12-cup-7-round-" + (round + 1) + "-" + i),
    );
    expect(items.some((i) => i.Update?.Key?.id.S === cup.id)).toBe(false);
    expect(items.some((i) => i.Delete?.Key?.id.S === "qualifier")).toBe(true);
    expect(items.at(-1)?.Update?.TableName).toBe("ManagerProfile");
    expect(rows).toEqual(original);
  },
);
test.each(["lost", "final", "already drawn"])("no outstanding Cup place after %s", async (mode) => {
  const { rows, cup } = qualifyingBot(mode === "final" ? 4 : 3);
  if (mode === "lost") {
    rows[1].awayScore = { N: "15" };
  }
  if (mode === "already drawn") {
    rows.unshift(attributes({ ...cup, id: "final", cupRound: 4, status: "scheduled" }));
  }
  rows.push(attributes({ ...cup, id: "earlier", cupRound: 2 }));
  await handler(event);
  const items = store.commit.mock.calls[0][0];
  expect(items.some((i) => i.Put?.TableName === "MonthlyRolloverRun")).toBe(false);
  expect(items.some((i) => i.Update?.Key?.id.S === "final")).toBe(mode === "already drawn");
});
test.each(["missing score", "tied", "ambiguous", "live"])(
  "refuse an unsafe Cup handover (%s)",
  async (mode) => {
    const { rows, cup, stored } = qualifyingBot();
    if (mode === "tied") {
      rows[1].awayScore = rows[1].homeScore;
    }
    if (mode === "missing score") {
      delete rows[1].awayScore;
    }
    if (mode === "ambiguous") {
      rows.push(attributes({ ...cup, id: "duplicate" }));
    }
    if (mode === "live") {
      rows[1].status = { S: "live" };
    }
    await expect(handler(event)).rejects.toThrow();
    expect(store.commit).not.toHaveBeenCalled();
    expect(stored.isSquadInitialized.BOOL).toBe(false);
  },
);

test("when the draw commits first, re-read and transfer the scheduled game exactly once", async () => {
  const { rows, cup, stored } = qualifyingBot();
  const id = "2026-12-cup-7-round-4-0";
  store.commit.mockImplementationOnce(async (items) => {
    expect(
      items.some(
        (i) =>
          i.ConditionCheck?.Key?.id.S === id &&
          i.ConditionCheck.ConditionExpression === "attribute_not_exists(id)",
      ),
    ).toBe(true);
    rows.push(
      attributes({
        ...cup,
        id,
        cupRound: 4,
        status: "scheduled",
        homeScore: undefined,
        awayScore: undefined,
      }),
    );
    throw Object.assign(new Error("Draw took place"), { name: "TransactionCanceledException" });
  });
  await expect(handler(event)).resolves.toBe(true);
  expect(store.commit).toHaveBeenCalledTimes(2);
  const retry = store.commit.mock.calls[1][0];
  expect(retry.filter((i) => i.Update?.Key?.id.S === id)).toHaveLength(1);
  expect(retry.some((i) => i.Put?.TableName === "MonthlyRolloverRun")).toBe(false);
  expect(retry.some((i) => i.Update?.Key?.id.S === cup.id)).toBe(false);
  expect(stored.isSquadInitialized.BOOL).toBe(true);
});

test.each(["final", "scheduled next round"])(
  "a level Cup result blocks transfer even with a %s",
  async (mode) => {
    const { rows, cup } = qualifyingBot(mode === "final" ? 4 : 3);
    rows[1].homeScore = rows[1].awayScore;
    if (mode === "scheduled next round") {
      rows.push(
        attributes({
          ...cup,
          id: "final",
          cupRound: 4,
          status: "scheduled",
          homeScore: undefined,
          awayScore: undefined,
        }),
      );
    }
    await expect(handler(event)).rejects.toThrow("deciding score");
    expect(store.commit).not.toHaveBeenCalled();
  },
);

test.each(["unknown", "test25", "test1", null])(
  "refuses a bad initial starter %s before touching the season",
  async (bad) => {
    const { stored, models } = setup();
    const expectedLineupDraft = lineupDraft([bad, ...initialOrder.slice(1)]);
    stored.lineupEditDraft = { S: expectedLineupDraft };
    await expect(
      handler({ ...event, arguments: { ...event.arguments, expectedLineupDraft } }),
    ).rejects.toThrow();
    expect(models.Match.create).not.toHaveBeenCalled();
    expect(store.commit).not.toHaveBeenCalled();
  },
);

test("a stale finish cannot publish another tab's replacement lineup", async () => {
  const { stored } = setup();
  stored.lineupEditDraft = { S: lineupDraft([...initialOrder].reverse()) };
  await expect(handler(event)).rejects.toThrow("updated elsewhere");
  expect(store.commit).not.toHaveBeenCalled();
});

test.each(["club", "club::manager"])(
  "first-season entry with %s uses each stored owner for initialized and new players and retries once",
  async (owner) => {
    const { stored, roster } = setup();
    stored.owner = { S: owner };
    const rows = roster.map((p, i) => ({
      id: { S: p.id },
      managerProfileId: stored.id,
      owner: { S: i % 2 ? "club::name" : "club" },
      status: { S: p.status },
      updatedAt: { S: p.updatedAt },
    }));
    for (const p of roster) {
      p.owner = "projected-name";
    }
    Object.assign(roster[33], {
      lastTrainedAttributes: "{}",
      lastTrainedSynergies: "{}",
      availableTrainingPoints: 0,
    });
    snapshot.mockResolvedValue(rows);
    expect(await handler(event)).toBe(true);
    expect(await handler(event)).toBe(true);
    expect(store.commit).toHaveBeenCalledTimes(1);
    const items = store.commit.mock.calls[0][0];
    const checks = items
      .map((item) => item.Update ?? item.ConditionCheck)
      .filter((check) => check?.TableName === "Player");
    expect(checks).toHaveLength(35);
    expect(items.filter((item) => item.ConditionCheck?.TableName === "Player")).toHaveLength(1);
    for (const [i, check] of checks.entries()) {
      expect(check?.ExpressionAttributeValues).toMatchObject({
        ":owner": rows[i].owner,
        ":club": stored.id,
        ":version": rows[i].updatedAt,
        ":status": rows[i].status,
      });
    }
    expect(items.at(-1)?.Update?.ExpressionAttributeValues?.[":owner"]).toEqual(stored.owner);
  },
);

test.each(["owner", "managerProfileId", "id", "status", "updatedAt"])(
  "a stale or foreign stored player %s prevents even reserving a division",
  async (field) => {
    const { models } = setup();
    const rows = await snapshot();
    rows[0][field] = { S: "other" };
    snapshot.mockResolvedValueOnce(rows);
    await expect(handler(event)).rejects.toThrow("locked squad");
    expect(store.commit).not.toHaveBeenCalled();
    expect(models.Match.create).not.toHaveBeenCalled();
    expect(models.BotTeam.create).not.toHaveBeenCalled();
  },
);

test("a failed activation cannot be confirmed against a different manager", async () => {
  const { stored } = setup();
  store.commit.mockImplementationOnce(async () => {
    stored.owner = { S: "other::club" };
    stored.isSquadInitialized = { BOOL: true };
    throw new Error("response lost");
  });
  await expect(handler(event)).rejects.toThrow("Reload and retry");
  await expect(handler(event)).rejects.toThrow("Not authorized");
});

test.each(["club::", "club::user::extra", "someone::club"])(
  "first-season entry checks stored owner %s before even acknowledging a retry",
  async (owner) => {
    const { stored } = setup();
    stored.owner = { S: owner };
    stored.isSquadInitialized = { BOOL: true };
    await expect(handler(event)).rejects.toThrow("Not authorized");
    expect(snapshot).not.toHaveBeenCalled();
    expect(store.commit).not.toHaveBeenCalled();
  },
);
