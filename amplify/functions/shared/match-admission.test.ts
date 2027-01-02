import type { readTogether } from "./read-together";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { SFNClient } from "@aws-sdk/client-sfn";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Row } from "./onboarding-store";
import { handler as friendly } from "../claim-friendly-match/handler";
import { handler as challenge } from "../claim-daily-challenge/handler";
import { opponentReference } from "./opponent-reference";
import { admitFixture, completeMatch } from "./match-admission";
import { startMatchWorkflow } from "./start-ad-hoc-match";

const mocks = vi.hoisted(() => ({
  together: vi.fn<typeof readTogether>(),
  read: vi.fn<(model: string, id: string) => Promise<Row | undefined>>(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  start: vi.fn<(request: { name: string; input: string }) => Promise<void>>(),
  profile: vi.fn(),
  fixtures: vi.fn(),
  rank: vi.fn(),
  positions: vi.fn(),
}));
vi.mock(import("./read-together"), () => ({ readTogether: mocks.together }));
vi.mock(import("./onboarding-store"), async (original) => ({
  ...(await original()),
  commit: mocks.commit,
  read: mocks.read,
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/claim-friendly-match", () => ({
  env: { MATCH_SIMULATOR_STATE_MACHINE_ARN: "test" },
}));
vi.mock("$amplify/env/claim-daily-challenge", () => ({
  env: { MATCH_SIMULATOR_STATE_MACHINE_ARN: "test" },
}));
vi.mock("@aws-sdk/client-sfn", () => ({
  SFNClient: class {
    send = mocks.start;
  },
  StartExecutionCommand: class {
    name: string;
    input: string;
    constructor(req: { name: string; input: string }) {
      this.name = req.name;
      this.input = req.input;
    }
  },
}));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      ManagerProfile: { get: mocks.profile },
      GlobalRanking: {
        get: mocks.rank,
        listGlobalRankingsByGlobalRankingPartition: mocks.positions,
      },
      Match: {
        listMatchesByHomeTeamAndDate: mocks.fixtures,
        listMatchesByAwayTeamAndDate: mocks.fixtures,
        listMatchesByStatusAndDate: mocks.fixtures,
      },
      Player: { listPlayersByManagerProfileId: async () => ({ data: [] }) },
    },
  }),
}));
const date = "2026-12-27";
const start = new Date(date + "T14:59:55.000Z");
const fixture = {
  id: "cup",
  homeTeamId: "visitors",
  awayTeamId: "host",
  matchDateGmt: date,
  matchTimeGmt: "15:00",
};
const result = {
  homeScore: 10,
  awayScore: 5,
  homeIsBot: false,
  awayIsBot: false,
  expiresAt: 1_900_000_000,
};
const ids = [fixture.homeTeamId, fixture.awayTeamId];
const conditional = () =>
  Object.assign(new Error("conflict"), { name: "TransactionCanceledException" });
type Mode = "challenge" | "friendly";
function play(
  mode: Mode,
  managerProfileId = "one",
  expectedOpponentRef: string | null = opponentReference(managerProfileId, "visitors"),
) {
  const args = {
    managerProfileId,
    action: "claim",
    expectedOpponentRef,
    expectedTeamName: "visitors",
    ranking: 3,
  };
  const identity = {
    sub: managerProfileId,
    username: "test",
    claims: {},
    issuer: "test",
    sourceIp: [],
    defaultAuthStrategy: "ALLOW" as const,
    groups: null,
  };
  if (mode === "friendly") {
    return friendly({ identity, arguments: { ...args, slot: 1 } });
  }
  return challenge({ identity, arguments: args });
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  for (const model of ["Match", "ManagerProfile", "GlobalRanking", "ProfileDeletionRun"]) {
    vi.stubEnv("ONBOARDING_" + model, model);
  }
  mocks.together.mockImplementation(async (items) =>
    items.map(({ id }) => ({ id: { S: id }, owner: { S: id + "::username" } })),
  );
  mocks.fixtures.mockResolvedValue({ data: [] });
  mocks.rank.mockResolvedValue({ data: { ranking: 4 } });
  mocks.positions.mockResolvedValue({ data: [{ teamId: "visitors", ranking: 3 }] });
  mocks.profile.mockImplementation(async ({ id }: { id: string }) => ({
    data: { id, teamName: id, owner: id, isSquadInitialized: true },
  }));
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("full-time recovery uses a separate, repeatable execution and cannot request replay", async () => {
  const sfn = new SFNClient({});
  await startMatchWorkflow(sfn, "workflow", fixture.id, start);
  await startMatchWorkflow(sfn, "workflow", fixture.id, start, "finalize");
  await startMatchWorkflow(sfn, "workflow", fixture.id, start, "finalize");
  const [[original], [repair], [retry]] = mocks.start.mock.calls;
  expect(repair.name).not.toBe(original.name);
  expect(repair.name.length).toBeLessThanOrEqual(80);
  expect(retry).toEqual(repair);
  expect(JSON.parse(repair.input)).toEqual({
    matches: [{ matchId: fixture.id, finalizeOnly: true }],
  });
});

test.each([
  ["friendly", "friendly", "two"],
  ["friendly", "challenge", "two"],
  ["challenge", "challenge", "two"],
  ["friendly", "challenge", "one"],
] as const)(
  "racing %s and %s claims with second requester %s have one winner",
  async (first, second, requester) => {
    // Both selectors see an empty index. Apply only the first conditional transaction.
    let held: string | undefined;
    mocks.read.mockImplementation(async (model, id): Promise<Row | undefined> => {
      if (!held) {
        return;
      }
      if (model === "ManagerProfile" && id === "visitors") {
        return { activeMatchId: { S: held } };
      }
      if (model === "Match" && id === held) {
        return { status: { S: "live" } };
      }
    });
    mocks.commit.mockImplementation(async (items) => {
      const teams = items.filter((i) => i.Update?.TableName === "ManagerProfile");
      expect(teams).toHaveLength(2);
      expect(teams[1].Update?.Key?.id).toEqual({ S: "visitors" });
      for (const team of teams) {
        expect(team.Update?.ConditionExpression).toContain("attribute_not_exists(activeMatchId)");
        expect(Object.values(team.Update?.ExpressionAttributeNames ?? {})).toContain(
          "activeMatchId",
        );
      }
      expect(Object.values(teams[0].Update?.ExpressionAttributeNames ?? {})).toContain(
        items[0].Put?.Item?.competitionType.S === "friendly"
          ? "friendlyMatchClaimsJson"
          : "dailyChallengeStatus",
      );
      expect(
        items.filter((i) => i.ConditionCheck?.TableName === "ProfileDeletionRun"),
      ).toHaveLength(2);
      expect(items.filter((i) => i.ConditionCheck?.TableName === "GlobalRanking")).toHaveLength(2);
      expect(items[0].Put?.ConditionExpression).toBe("attribute_not_exists(id)");
      if (held) {
        throw conditional();
      }
      held = items[0].Put?.Item?.id.S;
    });
    const responses = await Promise.allSettled([play(first), play(second, requester)]);
    expect(responses.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(responses.find((r) => r.status === "rejected")?.reason).toMatchObject({
      message: "this player is currently already playing another match.",
    });
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.commit).toHaveBeenCalledTimes(2);
  },
);

test.each(["friendly", "challenge"] as const)(
  "%s reports the precise kick-off persisted when admitting the match",
  async (mode) => {
    const liveStartedAtIso = date + "T15:36:47.321Z";
    vi.setSystemTime(new Date(liveStartedAtIso));
    const reply = await play(mode);
    expect(mocks.commit.mock.calls[0][0][0].Put?.Item).toMatchObject({
      matchDateGmt: { S: date },
      matchTimeGmt: { S: "15:36" },
      liveStartedAtIso: { S: liveStartedAtIso },
    });
    expect(reply).toMatchObject({ alreadyClaimed: false, liveStartedAtIso });
  },
);

test("a lost workflow request resumes the original match across the hour without another slot", async () => {
  let game: Row | undefined;
  mocks.commit.mockImplementation(async (items) => {
    game = items[0].Put?.Item;
  });
  mocks.start.mockRejectedValueOnce(new Error("offline"));
  await expect(play("friendly")).rejects.toThrow("offline");
  const record = game;
  mocks.read.mockImplementation(async (model) =>
    model === "Match"
      ? record
      : {
          friendlyMatchGmtWeek: { S: "2026-12-21" },
          friendlyMatchClaimsJson: {
            S: JSON.stringify([
              {
                slot: 1,
                opponentTeamId: "visitors",
                teamName: "visitors",
                ranking: 3,
                division: 1,
                botControlled: false,
                seed: 42,
                status: "claimed",
              },
            ]),
          },
        },
  );
  vi.setSystemTime(new Date(date + "T15:00:02Z"));
  await expect(play("friendly")).resolves.toMatchObject({
    alreadyClaimed: true,
    seed: 42,
    liveStartedAtIso: start.toISOString(),
  });
  expect(mocks.start.mock.calls[0]).toEqual(mocks.start.mock.calls[1]);
  expect(mocks.commit).toHaveBeenCalledTimes(1);
});

test("a lost challenge write response returns the committed seed and a completed retry cannot launch a worker", async () => {
  let game: Row | undefined;
  mocks.commit.mockImplementation(async (items) => {
    game = items[0].Put?.Item;
    throw new Error("offline");
  });
  mocks.read.mockImplementation(async (model) =>
    model === "Match"
      ? game
      : {
          dailyChallengeGmtDate: { S: date },
          dailyChallengeOpponentTeamId: { S: "visitors" },
          dailyChallengeOpponentName: { S: "visitors" },
          dailyChallengeOpponentRanking: { N: "3" },
          dailyChallengeOpponentDivision: { N: "1" },
          dailyChallengeSeed: { N: "97" },
          dailyChallengeStatus: { S: game?.status.S === "completed" ? "played" : "claimed" },
        },
  );
  await expect(play("challenge")).resolves.toMatchObject({
    alreadyClaimed: true,
    seed: 97,
    liveStartedAtIso: start.toISOString(),
  });
  if (!game) {
    throw new Error("Missing match.");
  }
  game.status = { S: "completed" };
  await expect(play("challenge")).resolves.toMatchObject({ status: "played" });
  expect(mocks.commit).toHaveBeenCalledTimes(1);
  expect(mocks.start).toHaveBeenCalledTimes(1);
});

test("a scheduled kickoff cannot replace an unrelated live game", async () => {
  mocks.commit.mockRejectedValue(conditional());
  mocks.read.mockImplementation(async (model): Promise<Row> =>
    model === "ManagerProfile" ? { activeMatchId: { S: "friendly" } } : { status: { S: "live" } },
  );
  await expect(admitFixture(fixture, ids, start)).resolves.toBe(false);
  expect(mocks.commit).toHaveBeenCalledTimes(1);
  expect(mocks.commit.mock.calls[0][0][0].Update?.ConditionExpression).toContain(
    "matchTimeGmt = :kickoff",
  );
});

test("a stale dispatch cannot start a game during a due weekly kickoff change", async () => {
  mocks.commit.mockRejectedValue(conditional());
  mocks.read.mockResolvedValue({
    preferredMatchTimeEffectiveDateGmt: { S: start.toISOString().slice(0, 10) },
  });
  await expect(admitFixture(fixture, ids, start)).resolves.toBe(false);
  expect(mocks.commit).toHaveBeenCalledTimes(1);
  for (const change of mocks.commit.mock.calls[0][0].filter(
    (item) => item.Update?.TableName === "ManagerProfile",
  )) {
    expect(change.Update?.ConditionExpression).toContain(
      "preferredMatchTimeEffectiveDateGmt > :today",
    );
  }
});

test("orphaned reservations are replaced only if the previous match is still gone or finished", async () => {
  mocks.commit.mockRejectedValueOnce(conditional());
  mocks.read.mockImplementation(async (model) =>
    model === "ManagerProfile" ? { activeMatchId: { S: "old" } } : undefined,
  );
  await expect(admitFixture(fixture, ids, start)).resolves.toBe(true);
  const retry = mocks.commit.mock.calls[1][0];
  expect(retry.filter((i) => i.ConditionCheck?.TableName === "Match")).toHaveLength(1);
  expect(retry.at(-1)?.ConditionCheck?.ConditionExpression).toContain(
    "attribute_not_exists(id) OR #status = :done",
  );
  expect(retry[2].Update?.ConditionExpression).toContain("activeMatchId = :previous");
});

test("a repeated full-time response verifies the exact result and cannot clear another reservation", async () => {
  mocks.commit.mockRejectedValue(conditional());
  const saved = {
    status: { S: "completed" },
    homeTeamId: { S: "visitors" },
    awayTeamId: { S: "host" },
    homeScore: { N: "10" },
    awayScore: { N: "5" },
  };
  mocks.read.mockResolvedValue(saved);
  await completeMatch(fixture, ids, result);
  const items = mocks.commit.mock.calls[0][0];
  expect(items).toHaveLength(3);
  expect(items[0].Update?.ConditionExpression).toContain("#status = :live");
  for (const item of items.slice(1)) {
    expect(item.Update?.ConditionExpression).toContain("activeMatchId = :match");
    expect(item.Update?.UpdateExpression).toBe("REMOVE activeMatchId");
  }
  await expect(completeMatch(fixture, ids, { ...result, homeScore: 15 })).rejects.toThrow(
    "conflict",
  );
});

test("a preference due next month cannot prevent the old month's admission transaction", async () => {
  const later = new Date("2027-01-01T00:00:00Z");
  const oldFixture = { ...fixture, matchDateGmt: "2026-12-31" };
  await expect(admitFixture(oldFixture, ids, later)).resolves.toBe(true);
  for (const item of mocks.commit.mock.calls[0][0].filter(
    (row) => row.Update?.TableName === "ManagerProfile",
  )) {
    expect(item.Update?.ExpressionAttributeValues?.[":today"].S).toBe("2026-12-31");
  }
});

test.each([1, 2, 3])("rank %i cannot challenge rank 3", async (ranking) => {
  mocks.rank.mockResolvedValue({ data: { ranking } });
  await expect(play("challenge")).rejects.toThrow("higher-ranked");
  expect(mocks.commit).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});
test.each(["friendly", "challenge"] as const)(
  "a different club with the previewed name and rank cannot spend a %s slot",
  async (mode) => {
    mocks.positions.mockResolvedValue({ data: [{ teamId: "replacement", ranking: 3 }] });
    mocks.profile.mockImplementation(async ({ id }: { id: string }) => ({
      data: {
        id,
        owner: id,
        teamName: id === "replacement" ? "visitors" : id,
        isSquadInitialized: true,
      },
    }));
    await expect(play(mode)).rejects.toThrow("ranking changed");
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  },
);

test.each(["friendly", "challenge"] as const)(
  "%s requires the selecting manager's reference before a new claim",
  async (mode) => {
    for (const reference of [null, "", opponentReference("two", "visitors")]) {
      await expect(play(mode, "one", reference)).rejects.toThrow("ranking changed");
    }
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
    await expect(play(mode)).resolves.toMatchObject({
      kind: "claim",
      opponentRef: opponentReference("one", "visitors"),
      opponentTeamId: "visitors",
    });
    expect(mocks.commit).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledTimes(1);
  },
);

test.each(["friendly", "challenge"] as const)(
  "%s retries cannot resume a different same-named opponent already claimed in another tab",
  async (mode) => {
    const saved = {
      id: "one",
      owner: "one",
      isSquadInitialized: true,
      dailyChallengeGmtDate: date,
      dailyChallengeOpponentTeamId: "replacement",
      dailyChallengeOpponentName: "visitors",
      dailyChallengeOpponentRanking: 3,
      dailyChallengeOpponentDivision: 1,
      dailyChallengeSeed: 42,
      dailyChallengeStatus: "claimed",
      friendlyMatchGmtWeek: "2026-12-21",
      friendlyMatchClaimsJson: JSON.stringify([
        {
          slot: 1,
          opponentTeamId: "replacement",
          teamName: "visitors",
          ranking: 3,
          division: 1,
          botControlled: false,
          seed: 42,
          status: "claimed",
        },
      ]),
    };
    mocks.profile.mockResolvedValue({ data: saved });
    await expect(play(mode)).rejects.toThrow("ranking changed");
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    mocks.read.mockResolvedValue({
      homeTeamId: { S: "one" },
      awayTeamId: { S: "replacement" },
      initiatorTeamId: { S: "one" },
      status: { S: "live" },
      competitionType: { S: mode },
      liveStartedAtIso: { S: start.toISOString() },
    });
    vi.setSystemTime(new Date(date + "T15:01:07Z"));
    await expect(play(mode, "one", opponentReference("one", "replacement"))).resolves.toMatchObject(
      {
        alreadyClaimed: true,
        liveStartedAtIso: start.toISOString(),
        opponentRef: opponentReference("one", "replacement"),
        seed: 42,
      },
    );
    expect(mocks.positions).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(mocks.start).toHaveBeenCalledTimes(1);
  },
);

test("reject a sixth opponent even when a client sends the claim directly", async () => {
  mocks.rank.mockResolvedValue({ data: { ranking: 9 } });
  mocks.positions.mockResolvedValue({
    data: [8, 7, 6, 5, 4, 3].map((ranking) => ({
      teamId: ranking === 3 ? "visitors" : "team-" + ranking,
      ranking,
    })),
  });
  await expect(play("challenge")).rejects.toThrow("ranking changed");
  expect(mocks.commit).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});
test("a stale preview cannot spend a slot against a replacement at the same rank", async () => {
  mocks.positions.mockResolvedValue({ data: [{ teamId: "new", ranking: 3 }] });
  await expect(play("challenge")).rejects.toThrow("ranking changed");
  expect(mocks.commit).not.toHaveBeenCalled();
});
test("admission checks the challenger and selected higher position in the same transaction", async () => {
  mocks.rank.mockResolvedValue({ data: { ranking: 8 } });
  mocks.positions.mockResolvedValue({
    data: [7, 6, 5, 4, 3].map((ranking) => ({
      teamId: ranking === 3 ? "visitors" : "team-" + ranking,
      ranking,
    })),
  });
  await expect(play("challenge")).resolves.toMatchObject({ ranking: 3, alreadyClaimed: false });
  expect(mocks.commit).toHaveBeenCalledTimes(1);
  const guards = mocks.commit.mock.calls[0][0].flatMap((item) =>
    item.ConditionCheck?.TableName === "GlobalRanking" ? [item.ConditionCheck] : [],
  );
  expect(
    guards.map((item) => [item.Key?.id.S, item.ExpressionAttributeValues?.[":ranking"].N]),
  ).toEqual([
    ["one", "8"],
    ["visitors", "3"],
  ]);
});
test("changed ranks at admission cannot launch a worker or fall back to another club", async () => {
  mocks.commit.mockRejectedValue(conditional());
  await expect(play("challenge")).rejects.toThrow("reload");
  expect(mocks.start).not.toHaveBeenCalled();
});

test.each(["friendly", "challenge"] as const)(
  "%s guards the reservation with the stored combined owner when the API returns only a username",
  async (mode) => {
    mocks.profile.mockImplementation(async ({ id }: { id: string }) => ({
      data: { id, teamName: id, owner: "username", isSquadInitialized: true },
    }));
    await play(mode);
    const own = mocks.commit.mock.calls[0][0].find(
      (item) => item.Update?.Key?.id.S === "one",
    )?.Update;
    expect(own?.ConditionExpression).toContain("#owner = :owner");
    expect(own?.ExpressionAttributeValues?.[":owner"]).toEqual({ S: "one::username" });
    expect(mocks.start).toHaveBeenCalledOnce();
  },
);

test.each(["friendly", "challenge"] as const)(
  "%s rejects a foreign stored owner before reserving either team",
  async (mode) => {
    mocks.together.mockResolvedValueOnce([{ id: { S: "one" }, owner: { S: "other::one" } }]);
    await expect(play(mode)).rejects.toThrow("verify");
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  },
);
