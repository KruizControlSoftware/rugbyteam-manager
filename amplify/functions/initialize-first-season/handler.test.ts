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
import { prepareSquad } from "./admission";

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

const event = {
  arguments: { managerProfileId: "club", submittedRevision: "saved" },
  identity: { sub: "owner" },
};

function setup() {
  vi.stubEnv("ONBOARDING_ProfileDeletionRun", "ProfileDeletionRun");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
  const seasonMonth = "2026-12";
  const profile = {
    id: "club",
    owner: "owner",
    teamName: "Local XV",
    preferredMatchTimeGmt: "18:00",
  };
  const skills = Object.fromEntries(TeamSkillKeySchema.options.map((k) => [k, 45]));
  const stored: Row = {
    id: { S: "club" },
    owner: { S: "owner" },
    teamName: { S: profile.teamName },
    preferredMatchTimeGmt: { S: profile.preferredMatchTimeGmt },
    isPlayersLocked: { BOOL: true },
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
    owner: "owner",
    managerProfileId: "club",
    updatedAt: "2026-12-22T00:00:00Z",
    lastTrainedAttributes: i < 10 ? "{}" : null,
    lastTrainedSynergies: i < 10 ? "{}" : null,
  }));
  for (const p of roster) {
    p.availableTrainingPoints = p.lastTrainedAttributes ? 0 : initialPlayerBalance(p);
  }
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
  expect(final.filter((t) => t.ConditionCheck?.TableName === "Player")).toHaveLength(10);
  expect(final.filter((t) => t.Update?.TableName === "Player")).toHaveLength(25);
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
  expect(items.filter((item) => item.ConditionCheck?.TableName === "Player")).toHaveLength(35);
  expect(items.some((item) => item.Update?.TableName === "Player")).toBe(false);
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
  const { matches, models } = setup();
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
