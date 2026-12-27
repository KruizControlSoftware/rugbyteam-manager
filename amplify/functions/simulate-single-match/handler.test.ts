import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import type { InvokeCommand } from "@aws-sdk/client-lambda";
import { generateBotRosterFromHumanBounds } from "@rugbyteam-manager/schemas";
import { z } from "zod";
import { handler } from "./handler";

const db = vi.hoisted(() => ({
  graphql: () => ({ subscribe: db.subscribe }),
  subscribe: vi.fn<(stream: CommandObserver) => { unsubscribe: () => void }>(),
  unsubscribe: vi.fn(),
  commands: vi.fn(),
  cancel: vi.fn(),
  match: vi.fn(),
  notify: vi.fn<(command: InvokeCommand) => Promise<{ StatusCode: number }>>(),
  invoke:
    vi.fn<(command: InvokeCommand) => Promise<{ StatusCode: number; FunctionError?: string }>>(),
  profile: vi.fn(),
  rank: vi.fn(),
  transaction: vi.fn<(request: TransactWriteItemsCommand) => Promise<void>>(),
  players: vi.fn(),
  bot: vi.fn(),
  session: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  history: vi.fn(),
  report: vi.fn(),
  complete: vi.fn(),
  publish: vi.fn(),
  readEvent: vi.fn(),
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/simulate-single-match", () => ({
  env: { DAILY_NEGLECT_DECAY_FUNCTION_NAME: "daily" },
}));
vi.mock("@aws-sdk/client-dynamodb", async (original) => ({
  TransactWriteItemsCommand: (
    await original<{ TransactWriteItemsCommand: typeof TransactWriteItemsCommand }>()
  ).TransactWriteItemsCommand,
  DynamoDBClient: class {
    send = db.transaction;
  },
}));
vi.mock("@aws-sdk/client-lambda", async (original) => ({
  InvokeCommand: (await original<{ InvokeCommand: typeof InvokeCommand }>()).InvokeCommand,
  LambdaClient: class {
    send = (command: InvokeCommand) =>
      command.input.InvocationType === "Event" ? db.notify(command) : db.invoke(command);
  },
}));
vi.mock("../shared/match-admission", () => ({ completeMatch: db.complete }));
vi.mock("../shared/match-history", () => ({ saveMatchHistory: db.history }));
vi.mock("aws-amplify/api", () => ({
  generateClient: () => ({ graphql: db.graphql }),
}));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    graphql: db.graphql,
    cancel: db.cancel,
    models: {
      Match: { get: db.match },
      ManagerProfile: { get: db.profile },
      GlobalRanking: { get: db.rank },
      Player: { listPlayersByManagerProfileId: db.players },
      MatchSession: { get: db.session, create: db.create, update: db.update },
      MatchCommand: { listMatchCommandsByMatchAndTime: db.commands },
      BotTeam: { get: db.bot },
      MatchLiveEvent: { create: db.publish, get: db.readEvent },
      MatchSimulation: { create: db.report },
    },
  }),
}));

const fixture = {
  id: "fixture",
  status: "live",
  competitionType: "friendly",
  homeTeamId: "home",
  awayTeamId: "away",
  initiatorTeamId: "home",
  matchDateGmt: "2026-12-27",
  matchTimeGmt: "16:00",
  liveStartedAtIso: "2026-12-27T16:00:00Z",
};
const event = { matchId: fixture.id };
const success = { StatusCode: 200 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Exercise all checkpoints without waiting four real minutes.
  vi.setSystemTime(new Date("2026-12-28T00:05:00Z"));
  db.subscribe.mockReturnValue({ unsubscribe: db.unsubscribe });
  db.commands.mockResolvedValue({ data: [] });
  db.match.mockResolvedValue({ data: fixture });
  vi.stubEnv("RESULT_STANDINGS_FUNCTION", "standings");
  vi.stubEnv("RESULT_CUP_FUNCTION", "cup");
  db.notify.mockResolvedValue({ StatusCode: 202 });
  db.invoke.mockResolvedValue(success);
  db.profile.mockImplementation(({ id }: { id: string }) => ({ data: { id, owner: id } }));
  db.players.mockResolvedValue({ data: [] });
  db.bot.mockResolvedValue({ data: { roster: generateBotRosterFromHumanBounds([], 1) } });
  db.session.mockResolvedValueOnce({ data: null }).mockResolvedValue({
    data: { challengeRankingSettledAtIso: "2026-12-27T16:04:00Z" },
  });
  db.create.mockImplementation((session: unknown) => ({ data: session }));
  db.publish.mockResolvedValue({ data: {} });
  db.update.mockImplementation(async (session) => ({ data: session }));
  db.report.mockResolvedValue({});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.resetAllMocks();
});

function command(id: string, enabled = true, elapsedMs = 1) {
  return {
    id,
    submittedAtIso: new Date(Date.parse(fixture.liveStartedAtIso) + elapsedMs).toISOString(),
    matchId: fixture.id,
    managerProfileId: "home",
    commandType: "strategy",
    payload: JSON.stringify({ switchId: "wideTempo", enabled }),
  };
}

interface CommandObserver {
  next: (message: {
    data?: { onCreateMatchCommand: ReturnType<typeof command> };
    errors?: Array<{ message: string }>;
  }) => void;
  error: (error: Error) => void;
  complete: () => void;
}

function startLiveMatch() {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(fixture.liveStartedAtIso));
  return handler(event).catch((error: unknown) => error);
}

interface ExpectedCheckpoint {
  appliedCommandIds?: Array<string>;
  teams?: Array<{
    teamId: string;
    managerStrategy?: Array<{ switchId: string; enabled: boolean }>;
  }>;
}

function expectSavedState(expected: ExpectedCheckpoint) {
  const snapshot: unknown = db.update.mock.calls.at(-1)?.[0];
  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    !("currentStateJson" in snapshot) ||
    typeof snapshot.currentStateJson !== "string"
  ) {
    throw new Error("Missing match checkpoint.");
  }
  expect(JSON.parse(snapshot.currentStateJson)).toMatchObject(expected);
}

test("a healthy command stream still wakes the engine immediately and reconciles only at ticks", async () => {
  const result = startLiveMatch();
  await vi.advanceTimersByTimeAsync(1000);
  const [stream] = db.subscribe.mock.calls[0];
  stream.next({ data: { onCreateMatchCommand: command("first") } });
  await vi.advanceTimersByTimeAsync(0);
  expectSavedState({ appliedCommandIds: ["first"] });
  expect(db.commands).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(239_000);
  await expect(result).resolves.toMatchObject({ status: "completed" });
  expect(db.commands).toHaveBeenCalledTimes(5);
  expect(db.unsubscribe).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test.each(["error", "complete", "graphql"] as const)(
  "command stream %s wakes a running match, replays saved pages once and keeps the original deadlines",
  async (failure) => {
    const result = startLiveMatch();
    await vi.advanceTimersByTimeAsync(12_000);
    const [stream] = db.subscribe.mock.calls[0];
    stream.next({ data: { onCreateMatchCommand: command("first") } });
    await vi.advanceTimersByTimeAsync(0);
    db.commands
      .mockResolvedValueOnce({ data: [command("first")], nextToken: "page2" })
      .mockResolvedValueOnce({ data: [command("second", false, 2)] });
    if (failure === "graphql") {
      stream.next({ errors: [{ message: "disconnected" }] });
    } else if (failure === "complete") {
      stream.complete();
    } else {
      stream.error(new Error("disconnected"));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(db.unsubscribe).toHaveBeenCalledTimes(1);
    expect(db.commands).toHaveBeenLastCalledWith(
      expect.objectContaining({ matchId: fixture.id, nextToken: "page2" }),
    );
    expectSavedState({ appliedCommandIds: ["first", "second"] });
    expectSavedState({
      teams: [
        { teamId: "home", managerStrategy: [{ switchId: "wideTempo", enabled: false }] },
        { teamId: "away" },
      ],
    });
    db.commands.mockResolvedValue({
      data: [command("first"), command("second", false, 2), command("third", true, 3)],
    });
    stream.next({ data: { onCreateMatchCommand: command("stale") } });
    await vi.advanceTimersByTimeAsync(4999);
    expect(db.commands).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expectSavedState({ appliedCommandIds: ["first", "second", "third"] });
    await vi.advanceTimersByTimeAsync(42_999);
    expect(db.publish).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(db.publish).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(179_999);
    expect(db.complete).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: "completed" });
    expect(db.complete).toHaveBeenCalledTimes(1);
    expect(db.unsubscribe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a missed earlier On cannot undo a later Off when the index catches up, even after restart", async () => {
  const older = command("older", true, 100);
  const recent = command("recent", false, 200);
  const result = startLiveMatch();
  await vi.advanceTimersByTimeAsync(500);
  const [stream] = db.subscribe.mock.calls[0];
  stream.next({ data: { onCreateMatchCommand: recent } });
  await vi.advanceTimersByTimeAsync(0);
  expectSavedState({ appliedCommandIds: ["recent"] });
  const checkpoint = db.update.mock.calls.at(-1)?.[0].currentStateJson;
  db.commands.mockResolvedValue({ data: [older, recent] });
  await vi.advanceTimersByTimeAsync(59_500);
  const expected = {
    appliedCommandIds: ["recent", "older"],
    teams: [
      { teamId: "home", managerStrategy: [{ switchId: "wideTempo", enabled: false }] },
      { teamId: "away" },
    ],
  };
  expectSavedState(expected);
  await vi.advanceTimersByTimeAsync(180_000);
  await expect(result).resolves.toMatchObject({ status: "completed" });
  db.session
    .mockReset()
    .mockResolvedValue({ data: { ...db.create.mock.calls[0][0], currentStateJson: checkpoint } });
  const restarted = startLiveMatch();
  await vi.advanceTimersByTimeAsync(240_000);
  await expect(restarted).resolves.toMatchObject({ status: "completed" });
  expectSavedState(expected);
});

test("reordered pushes preserve the latest value independently per switch and per manager", async () => {
  const result = startLiveMatch();
  await vi.advanceTimersByTimeAsync(500);
  const [stream] = db.subscribe.mock.calls[0];
  for (const row of [
    command("last", false, 202),
    command("late", true, 201),
    { ...command("other-team", true, 100), managerProfileId: "away" },
    {
      ...command("other-switch", true, 80),
      payload: JSON.stringify({ switchId: "pickAndGo", enabled: false }),
    },
    {
      ...command("unknown", true, 300),
      payload: JSON.stringify({ switchId: "not-a-switch", enabled: true }),
    },
    { ...command("invalid"), submittedAtIso: "bad" },
    command("last", false, 202),
  ]) {
    stream.next({ data: { onCreateMatchCommand: row } });
    await vi.advanceTimersByTimeAsync(0);
  }
  expectSavedState({
    appliedCommandIds: ["last", "late", "other-team", "other-switch", "unknown"],
    teams: [
      {
        teamId: "home",
        managerStrategy: [
          { switchId: "wideTempo", enabled: false },
          { switchId: "pickAndGo", enabled: false },
        ],
      },
      { teamId: "away", managerStrategy: [{ switchId: "wideTempo", enabled: true }] },
    ],
  });
  await vi.advanceTimersByTimeAsync(239_500);
  await expect(result).resolves.toMatchObject({ status: "completed" });
});

test("a recovered batch is ordered by server time across pages and not by page order", async () => {
  db.commands
    .mockResolvedValueOnce({ data: [command("last", false, 20)], nextToken: "more" })
    .mockResolvedValueOnce({ data: [command("first", true, 10)] });
  await handler(event);
  expectSavedState({
    appliedCommandIds: ["first", "last"],
    teams: [
      { teamId: "home", managerStrategy: [{ switchId: "wideTempo", enabled: false }] },
      { teamId: "away" },
    ],
  });
});

test("failed subscription setup and temporary command read errors cannot stop a live match", async () => {
  db.subscribe.mockImplementationOnce(() => {
    throw new Error("offline");
  });
  db.commands
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ errors: [{ message: "unavailable" }] })
    .mockResolvedValue({ data: [command("saved")] });
  const result = startLiveMatch();
  await vi.advanceTimersByTimeAsync(10_000);
  expectSavedState({ appliedCommandIds: ["saved"] });
  await vi.advanceTimersByTimeAsync(230_000);
  await expect(result).resolves.toMatchObject({ status: "completed" });
  expect(vi.getTimerCount()).toBe(0);
});

test("losing both command channels throughout a match preserves scoring and finalizes once", async () => {
  db.subscribe.mockImplementationOnce((stream) => {
    stream.complete();
    return { unsubscribe: db.unsubscribe };
  });
  db.commands.mockRejectedValue(new Error("command service offline"));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const result = startLiveMatch();
    await vi.advanceTimersByTimeAsync(240_000);
    await expect(result).resolves.toMatchObject({ status: "completed" });
    expect(db.commands).toHaveBeenCalledTimes(49);
    expect(db.publish).toHaveBeenCalledTimes(5);
    expect(db.report).toHaveBeenCalledTimes(1);
    expect(db.complete).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(2);
    expect(db.unsubscribe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    log.mockRestore();
  }
});

test("a legacy checkpoint can recover its last switch version before catching up older instructions", async () => {
  db.session.mockReset().mockResolvedValue({
    data: {
      id: fixture.id,
      status: "live",
      startedAtIso: fixture.liveStartedAtIso,
      tryWinnersJson: JSON.stringify(["home", "away", "home"]),
      currentStateJson: JSON.stringify({
        matchId: fixture.id,
        appliedCommandIds: ["later"],
        teams: [
          { teamId: "home", managerStrategy: [{ switchId: "wideTempo", enabled: false }] },
          { teamId: "away", managerStrategy: [] },
        ],
      }),
    },
  });
  db.commands.mockResolvedValue({
    data: [command("earlier", true, 10), command("later", false, 20)],
  });
  await handler(event);
  expectSavedState({
    appliedCommandIds: ["later", "earlier"],
    teams: [
      { teamId: "home", managerStrategy: [{ switchId: "wideTempo", enabled: false }] },
      { teamId: "away" },
    ],
  });
});

test("a resumed match ignores applied commands and commands belonging to other fixtures", async () => {
  db.session.mockReset().mockResolvedValue({
    data: {
      id: fixture.id,
      status: "live",
      startedAtIso: fixture.liveStartedAtIso,
      tryWinnersJson: JSON.stringify(["home", "away", "home"]),
      currentStateJson: JSON.stringify({
        matchId: fixture.id,
        appliedCommandIds: ["previous"],
        teams: [
          { teamId: "home", managerStrategy: [{ switchId: "wideTempo", enabled: false }] },
          { teamId: "away", managerStrategy: [] },
        ],
      }),
    },
  });
  db.subscribe.mockImplementationOnce(() => {
    throw new Error("offline");
  });
  db.commands.mockResolvedValue({
    data: [
      command("previous"),
      { ...command("other"), matchId: "unrelated" },
      { ...command("new"), managerProfileId: "away" },
    ],
  });
  const result = startLiveMatch();
  await vi.advanceTimersByTimeAsync(0);
  expectSavedState({
    appliedCommandIds: ["previous", "new"],
    teams: [
      { teamId: "home", managerStrategy: [{ switchId: "wideTempo", enabled: false }] },
      { teamId: "away", managerStrategy: [{ switchId: "wideTempo", enabled: true }] },
    ],
  });
  await vi.advanceTimersByTimeAsync(240_000);
  await expect(result).resolves.toMatchObject({ status: "completed" });
  expect(db.create).not.toHaveBeenCalled();
  expect(db.complete).toHaveBeenCalledTimes(1);
});

test("a synchronous stream error and broken unsubscribe do not mask an authoritative checkpoint failure", async () => {
  db.subscribe.mockImplementationOnce((stream) => {
    stream.error(new Error("failed on subscribe"));
    return { unsubscribe: db.unsubscribe };
  });
  db.unsubscribe.mockImplementationOnce(() => {
    throw new Error("failed on close");
  });
  db.commands.mockResolvedValue({ data: [command("saved")] });
  db.update
    .mockResolvedValueOnce({ data: {} })
    .mockResolvedValueOnce({ errors: [{ message: "checkpoint failed" }] });
  await expect(handler(event)).rejects.toThrow("checkpoint failed");
  expect(db.unsubscribe).toHaveBeenCalledTimes(1);
  expect(db.complete).not.toHaveBeenCalled();
});

test("an unresponsive command read is cancelled and later commands still reach the match", async () => {
  const stalled = new Promise<never>(() => {});
  db.commands.mockReturnValueOnce(stalled).mockResolvedValue({ data: [command("saved")] });
  const result = startLiveMatch();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(db.cancel).toHaveBeenCalledWith(stalled, expect.any(String));
  expectSavedState({ appliedCommandIds: ["saved"] });
  await vi.advanceTimersByTimeAsync(230_000);
  await expect(result).resolves.toMatchObject({ status: "completed" });
  expect(vi.getTimerCount()).toBe(0);
});

test("fully robot-controlled fixtures need neither a command subscription nor command reads", async () => {
  db.match.mockResolvedValue({
    data: { ...fixture, competitionType: "league", homeIsBot: true, awayIsBot: true },
  });
  db.profile.mockResolvedValue({ data: null });
  const result = startLiveMatch();
  await vi.advanceTimersByTimeAsync(239_999);
  expect(db.complete).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toMatchObject({ status: "completed" });
  expect(db.subscribe).not.toHaveBeenCalled();
  expect(db.commands).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

const savedPlayers = z.object({
  teams: z.array(
    z.object({
      teamId: z.string(),
      players: z.array(
        z.object({
          playerId: z.string(),
          name: z.string(),
          lineupSlot: z.number().nullable(),
          position: z.object({ x: z.number(), y: z.number(), onField: z.boolean() }),
          attributes: z.object({ strength: z.number().optional(), morale: z.number().optional() }),
        }),
      ),
    }),
  ),
  appliedCommandIds: z.array(z.string()),
});

function readPlayers(raw: unknown) {
  return savedPlayers.parse(typeof raw === "string" ? JSON.parse(raw) : raw);
}

function botFixture(both = true) {
  db.match.mockResolvedValue({
    data: {
      ...fixture,
      competitionType: both ? "league" : "cup",
      homeIsBot: true,
      awayIsBot: both,
    },
  });
  db.profile.mockImplementation(({ id }: { id: string }) => ({
    data: !both && id === "away" ? { id, owner: id } : null,
  }));
}

test("generated robot teams field two mirrored starting XVs with distinct bench places and player identities", async () => {
  botFixture();
  const generated = generateBotRosterFromHumanBounds([], 1);
  db.bot
    .mockResolvedValueOnce({ data: { roster: JSON.stringify([...generated].reverse()) } })
    .mockResolvedValueOnce({ data: { roster: generated } });
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  const [session] = db.create.mock.calls[0];
  const initial = readPlayers(session.initialStateJson);
  expect(readPlayers(session.currentStateJson)).toEqual(initial);
  expect(readPlayers(db.update.mock.calls.at(-1)?.[0].currentStateJson)).toEqual(initial);
  const [home, away] = initial.teams;
  for (const side of [home, away]) {
    expect(side.players).toHaveLength(25);
    expect(side.players.filter((p) => p.position.onField)).toHaveLength(15);
    expect(new Set(side.players.map((p) => p.position.x + "," + p.position.y)).size).toBe(25);
    for (const entry of generated) {
      expect(side.players.find((p) => p.lineupSlot === entry.slot)).toMatchObject({
        playerId: expect.stringMatching(/\S/),
        name: entry.name,
        attributes: { strength: 45, morale: 75 },
        position: { onField: entry.slot <= 15 },
      });
    }
  }
  const all = [...home.players, ...away.players];
  expect(new Set(all.map((p) => p.playerId)).size).toBe(50);
  expect(new Set(all.map((p) => p.position.x + "," + p.position.y)).size).toBe(50);
  for (const player of home.players) {
    expect(away.players.find((p) => p.lineupSlot === player.lineupSlot)?.position).toEqual({
      ...player.position,
      x: 100 - player.position.x,
    });
  }
  expect(db.players).not.toHaveBeenCalled();
});

function humanRoster(team: string) {
  return Array.from({ length: 35 }, (_, index) => ({
    id: team + "-" + (index + 1),
    name: "Human " + (index + 1),
    status: index < 25 ? "active" : "youth",
    templateApplied: true,
    templatePosition: (index % 15) + 1,
    createdAt: "2026-12-01T10:00:00Z",
    lineupSlot: null,
  }));
}

const substitution = (ms: number, outPlayerId: string, inPlayerId: string) => ({
  ...command("swap-" + ms, true, ms),
  commandType: "replacement",
  payload: JSON.stringify({ outPlayerId, inPlayerId }),
});

test("a late substitution restores the correct order for two dependent player swaps", async () => {
  db.players.mockImplementation(({ managerProfileId }: { managerProfileId: string }) => ({
    data: humanRoster(managerProfileId),
  }));
  const result = startLiveMatch();
  await vi.advanceTimersByTimeAsync(500);
  const [stream] = db.subscribe.mock.calls[0];
  for (const row of [
    substitution(300, "home-16", "home-17"),
    substitution(200, "home-1", "home-16"),
    substitution(100, "home-2", "home-18"),
  ]) {
    stream.next({ data: { onCreateMatchCommand: row } });
    await vi.advanceTimersByTimeAsync(0);
  }
  await vi.advanceTimersByTimeAsync(239_500);
  await expect(result).resolves.toMatchObject({ status: "completed" });
  const [team] = readPlayers(db.update.mock.calls.at(-1)?.[0].currentStateJson).teams;
  expect(team.players.find((p) => p.lineupSlot === 1)?.playerId).toBe("home-17");
  expect(team.players.find((p) => p.lineupSlot === 2)?.playerId).toBe("home-18");
  expect(team.players.filter((p) => p.position.onField)).toHaveLength(15);
});

test("a temporary lineup and a complete manager selection meet on the pitch without publishing any slots", async () => {
  const home = humanRoster("home").reverse();
  const away = humanRoster("away").map((player, index) => ({
    ...player,
    // This manager deliberately put the first fifteen in reverse order.
    lineupSlot: index < 15 ? 15 - index : index < 25 ? index + 1 : null,
  }));
  db.players.mockImplementation(
    ({ managerProfileId, nextToken }: { managerProfileId: string; nextToken?: string }) => {
      if (managerProfileId === "away") {
        return { data: away };
      }
      return nextToken ? { data: home.slice(20) } : { data: home.slice(0, 20), nextToken: "more" };
    },
  );
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  const [session] = db.create.mock.calls[0];
  const initial = readPlayers(session.initialStateJson);
  const [hosts, visitors] = initial.teams;
  expect(hosts.players.map((p) => p.playerId)).toEqual(
    Array.from({ length: 25 }, (_, i) => "home-" + (i + 1)),
  );
  expect(visitors.players.map((p) => p.playerId)).toEqual(
    away
      .slice(0, 15)
      .reverse()
      .concat(away.slice(15, 25))
      .map((p) => p.id),
  );
  for (const team of initial.teams) {
    expect(team.players.map((p) => p.lineupSlot)).toEqual(
      Array.from({ length: 25 }, (_, i) => i + 1),
    );
    expect(team.players.filter((p) => p.position.onField)).toHaveLength(15);
  }
  const both = [...hosts.players, ...visitors.players];
  expect(new Set(both.map((p) => p.position.x + "," + p.position.y)).size).toBe(50);
  expect(home.every((p) => p.lineupSlot === null)).toBe(true);
  expect(readPlayers(db.update.mock.calls.at(-1)?.[0].currentStateJson)).toEqual(initial);
  db.players.mockClear().mockRejectedValue(new Error("Cannot reselect after kick-off"));
  db.session.mockReset().mockResolvedValue({ data: session });
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expect(db.players).not.toHaveBeenCalled();
  expect(db.create).toHaveBeenCalledTimes(1);
  expect(readPlayers(db.update.mock.calls.at(-1)?.[0].currentStateJson)).toEqual(initial);
});

test("a short-handed side plays its Cup match with vacant positions and no youth replacements", async () => {
  botFixture(false);
  const roster = humanRoster("away");
  db.players.mockResolvedValue({ data: [...roster.slice(1, 15), ...roster.slice(25)] });
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  const [, away] = readPlayers(db.create.mock.calls[0][0].initialStateJson).teams;
  expect(away.players.map((p) => p.lineupSlot)).toEqual(
    Array.from({ length: 14 }, (_, i) => i + 2),
  );
  expect(away.players.every((p) => p.position.onField)).toBe(true);
});

test("a failed roster page cannot create a partial temporary lineup", async () => {
  botFixture(false);
  db.players
    .mockResolvedValueOnce({ data: humanRoster("away").slice(0, 12), nextToken: "more" })
    .mockResolvedValueOnce({ errors: [{ message: "Roster unavailable" }] });
  await expect(handler(event)).rejects.toThrow("Roster unavailable");
  expect(db.create).not.toHaveBeenCalled();
  expect(db.complete).not.toHaveBeenCalled();
});

test("a bot keeps its original identities across fixtures and array order, without changing human slots", async () => {
  botFixture(false);
  const roster = generateBotRosterFromHumanBounds([], 4);
  db.bot
    .mockResolvedValueOnce({ data: { roster } })
    .mockResolvedValueOnce({ data: { roster: JSON.stringify([...roster].reverse()) } });
  db.players.mockResolvedValue({
    data: [{ id: "human", name: "Human", status: "active", lineupSlot: 2, slot: 5 }],
  });
  await handler(event);
  db.session.mockReset().mockResolvedValueOnce({ data: null });
  const next = { matchId: "another-fixture" };
  db.match.mockResolvedValue({
    data: { ...fixture, id: next.matchId, competitionType: "cup", homeIsBot: true },
  });
  await handler(next);
  const [[first], [second]] = db.create.mock.calls;
  const [original, humans] = readPlayers(first.initialStateJson).teams;
  const [reordered] = readPlayers(second.initialStateJson).teams;
  expect(humans.players).toMatchObject([
    { playerId: "human", lineupSlot: 2, position: { onField: true } },
  ]);
  for (const p of original.players) {
    expect(p.playerId).not.toBe("");
    expect(reordered.players.find((other) => other.lineupSlot === p.lineupSlot)).toEqual(p);
  }
});

test("a bot roster with explicit player IDs and lineup slots preserves them", async () => {
  botFixture(false);
  const roster = generateBotRosterFromHumanBounds([], 4).map(({ slot, ...entry }) => ({
    ...entry,
    id: "retained-" + slot,
    lineupSlot: slot,
  }));
  db.bot.mockResolvedValue({ data: { roster } });
  await handler(event);
  const [team] = readPlayers(db.create.mock.calls[0][0].initialStateJson).teams;
  expect(team.players.map((player) => player.playerId)).toEqual(roster.map((entry) => entry.id));
  expect(team.players.filter((player) => player.position.onField)).toHaveLength(15);
});

test("a bot roster with duplicate identities cannot overwrite the match state", async () => {
  botFixture(false);
  db.bot.mockResolvedValue({
    data: {
      roster: generateBotRosterFromHumanBounds([], 4).map((entry) => ({
        ...entry,
        id: "duplicate",
      })),
    },
  });
  await expect(handler(event)).rejects.toThrow("Duplicate bot roster identity");
  expect(db.create).not.toHaveBeenCalled();
  expect(db.report).not.toHaveBeenCalled();
});

test("a human club temporarily managed by a robot keeps its own players", async () => {
  db.match.mockResolvedValue({ data: { ...fixture, competitionType: "league", homeIsBot: true } });
  db.profile.mockImplementation(({ id }: { id: string }) => ({
    data: { id, owner: id, deletionDate: id === "home" ? "2027-02-01" : null },
  }));
  db.players.mockResolvedValueOnce({
    data: [{ id: "existing", name: "Existing", status: "active", lineupSlot: 16 }],
  });
  await handler(event);
  expect(db.bot).not.toHaveBeenCalled();
  expect(readPlayers(db.create.mock.calls[0][0].initialStateJson).teams[0].players).toMatchObject([
    { playerId: "existing", lineupSlot: 1, position: { onField: true } },
  ]);
});

test.each(["missing", "repeated", "out-of-range", "fractional"] as const)(
  "the worker refuses to start with a bot slot that is %s",
  async (problem) => {
    botFixture();
    const roster = generateBotRosterFromHumanBounds([], 1);
    if (problem === "missing") {
      roster.pop();
    } else {
      roster[0].slot = problem === "repeated" ? 2 : problem === "fractional" ? 1.5 : 26;
    }
    db.bot.mockResolvedValue({ data: { roster } });
    await expect(handler(event)).rejects.toThrow(/bot roster/i);
    expect(db.create).not.toHaveBeenCalled();
    expect(db.complete).not.toHaveBeenCalled();
  },
);

test("resuming an older bot match repairs only the empty identities and slots and preserves live progress", async () => {
  botFixture(false);
  const started = {
    id: fixture.id,
    status: "live",
    startedAtIso: fixture.liveStartedAtIso,
    tryWinnersJson: JSON.stringify(["home", "away", "home"]),
    homeTries: 1,
    awayTries: 0,
    eventSequence: 1,
  };
  const away = {
    teamId: "away",
    isBot: false,
    players: [],
    managerStrategy: [{ switchId: "wideTempo", enabled: true }],
  };
  const legacy = {
    matchId: fixture.id,
    appliedCommandIds: ["kept"],
    teams: [
      {
        teamId: "home",
        isBot: true,
        players: Array.from({ length: 25 }, () => ({ playerId: "", lineupSlot: null })),
      },
      away,
    ],
  };
  db.session
    .mockReset()
    .mockResolvedValue({ data: { ...started, currentStateJson: JSON.stringify(legacy) } });
  await expect(handler(event)).resolves.toMatchObject({
    status: "completed",
    homeScore: 10,
    awayScore: 5,
  });
  const restored = db.update.mock.calls.at(-1)?.[0].currentStateJson;
  const state = readPlayers(restored);
  expect(state.teams[0].players.filter((p) => p.position.onField)).toHaveLength(15);
  expect(state.appliedCommandIds).toEqual(["kept"]);
  expect(JSON.parse(restored).teams[1]).toEqual(away);
  expect(db.create).not.toHaveBeenCalled();
  expect(db.publish.mock.calls.some(([update]) => update.sequence === 1)).toBe(false);
  expect(db.bot).toHaveBeenCalledTimes(1);
});

test("resuming a valid match keeps the checkpoint even if a bot roster is unavailable", async () => {
  botFixture();
  await handler(event);
  const [session] = db.create.mock.calls[0];
  const saved = JSON.parse(session.currentStateJson);
  saved.teams[0].players[0].position.x = 18;
  db.bot.mockClear().mockRejectedValue(new Error("should not re-read rosters"));
  db.session
    .mockReset()
    .mockResolvedValue({ data: { ...session, currentStateJson: JSON.stringify(saved) } });
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expect(db.bot).not.toHaveBeenCalled();
  expect(JSON.parse(db.update.mock.calls.at(-1)?.[0].currentStateJson)).toEqual(saved);
});

function settlements() {
  return db.invoke.mock.calls.map(([command]) => {
    expect(command.input.FunctionName).toBe("daily");
    expect(command.input.InvocationType).toBe("RequestResponse");
    const payload = command.input.Payload;
    if (!ArrayBuffer.isView(payload)) {
      throw new Error("Expected an encoded settlement request.");
    }
    return JSON.parse(new TextDecoder().decode(payload)) as unknown;
  });
}

test.each([
  ["friendly", "16:00"],
  ["challenge", "23:59"],
])(
  "%s at %s waits for both settlements before reading either team",
  async (competitionType, time) => {
    db.match.mockResolvedValue({
      data: {
        ...fixture,
        competitionType,
        matchTimeGmt: time,
        liveStartedAtIso: fixture.matchDateGmt + "T" + time + ":10Z",
      },
    });
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    db.invoke.mockResolvedValueOnce(success).mockImplementationOnce(async () => {
      await pending;
      return success;
    });
    const running = handler(event);
    await vi.waitFor(() => expect(db.invoke).toHaveBeenCalledTimes(2));
    expect(db.profile).not.toHaveBeenCalled();
    expect(db.players).not.toHaveBeenCalled();
    expect(db.create).not.toHaveBeenCalled();
    release();
    await expect(running).resolves.toMatchObject({ status: "completed" });
    expect(settlements()).toEqual([
      { ...event, managerProfileId: "home", trigger: "pre-match" },
      { ...event, managerProfileId: "away", trigger: "pre-match" },
    ]);
    expect(db.complete).toHaveBeenCalledTimes(1);
  },
);

test("a failed participant leaves the match resumable without publishing a kick-off", async () => {
  db.invoke
    .mockResolvedValueOnce(success)
    .mockResolvedValueOnce({ ...success, FunctionError: "Unhandled" });
  await expect(handler(event)).rejects.toThrow("pre-match");
  expect(db.players).not.toHaveBeenCalled();
  expect(db.create).not.toHaveBeenCalled();
  expect(db.publish).not.toHaveBeenCalled();
  expect(db.complete).not.toHaveBeenCalled();
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expect(settlements().slice(2)).toEqual(settlements().slice(0, 2));
  expect(db.create).toHaveBeenCalledTimes(1);
  expect(db.complete).toHaveBeenCalledTimes(1);
});

test("a robot-controlled opponent is excluded from daily processing", async () => {
  db.match.mockResolvedValue({ data: { ...fixture, awayIsBot: true } });
  await handler(event);
  expect(settlements()).toEqual([{ ...event, managerProfileId: "home", trigger: "pre-match" }]);
});

test("a 15:59 start still settles after full time even when resumed later", async () => {
  vi.setSystemTime(new Date("2026-12-27T16:05:00Z"));
  db.match.mockResolvedValue({
    data: { ...fixture, matchTimeGmt: "15:59", liveStartedAtIso: "2026-12-27T15:59:59Z" },
  });
  await handler(event);
  expect(db.complete).toHaveBeenCalledBefore(db.invoke);
  expect(settlements()).toEqual([
    { ...event, managerProfileId: "home", trigger: "post-match" },
    { ...event, managerProfileId: "away", trigger: "post-match" },
  ]);
});

test.each(["league", "cup"])("%s still uses dispatcher settlement", async (competitionType) => {
  db.match.mockResolvedValue({ data: { ...fixture, competitionType } });
  await handler(event);
  expect(db.invoke).not.toHaveBeenCalled();
});

test("a finished friendly does not repeat pre-match processing", async () => {
  db.match.mockResolvedValue({ data: { ...fixture, status: "completed" } });
  db.session.mockReset().mockResolvedValue({ data: { status: "completed" } });
  await handler(event);
  expect(db.invoke).not.toHaveBeenCalled();
});

const finished = {
  ...fixture,
  status: "completed",
  matchTimeGmt: "15:59",
  liveStartedAtIso: "2026-12-27T15:59:00Z",
  updatedAt: "2026-12-27T16:03:00Z",
  homeScore: 5,
  awayScore: 10,
  seasonMonth: "2026-12",
  expiresAt: 1_800_000_000,
};
const postMatch = [
  { ...event, managerProfileId: "home", trigger: "post-match" },
  { ...event, managerProfileId: "away", trigger: "post-match" },
];

function expectNoSimulation() {
  for (const operation of [db.players, db.create, db.report, db.history, db.complete]) {
    expect(operation).not.toHaveBeenCalled();
  }
}

test.each(["league", "cup", "friendly", "challenge"])(
  "a completed early %s resumes daily work without replaying a finished session",
  async (competitionType) => {
    db.match.mockResolvedValue({ data: { ...finished, competitionType } });
    db.session.mockReset().mockResolvedValue({ data: { status: "completed" } });
    await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
    expect(settlements()).toEqual(postMatch);
    expectNoSimulation();
    expect(db.profile).not.toHaveBeenCalled();
    expect(db.publish).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  },
);

test("one settlement failure still lets the other club finish and a retry skips match effects", async () => {
  db.match.mockResolvedValueOnce({ data: { ...finished, status: "live" } });
  db.invoke.mockResolvedValueOnce({ ...success, FunctionError: "Unhandled" });
  await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
  expect(db.complete).toHaveBeenCalledBefore(db.invoke);
  expect(settlements()).toEqual(postMatch);
  db.match.mockResolvedValue({ data: finished });
  db.session.mockResolvedValue({ data: { status: "completed" } });
  await handler(event);
  expect(settlements()).toEqual([...postMatch, ...postMatch]);
  expect(db.complete).toHaveBeenCalledTimes(1);
  expect(db.history).toHaveBeenCalledTimes(2);
  expect(db.report).toHaveBeenCalledTimes(1);
  expect(db.publish).toHaveBeenCalledTimes(5);
});

test("recovery closes an interrupted session from the saved result, even if the event exists", async () => {
  db.match.mockResolvedValue({ data: finished });
  db.session.mockReset().mockResolvedValue({ data: { status: "live" } });
  db.publish.mockResolvedValue({ errors: [{ message: "duplicate" }] });
  db.readEvent.mockResolvedValue({ data: { matchId: fixture.id, sequence: 4 } });
  await handler(event);
  expect(settlements()).toEqual(postMatch);
  expectNoSimulation();
  expect(db.publish).toHaveBeenCalledTimes(1);
  expect(db.publish).toHaveBeenCalledWith(
    expect.objectContaining({ eventType: "completed", sequence: 4, owners: ["home", "away"] }),
  );
  const published: { payload: string; id: string } = db.publish.mock.calls[0][0];
  expect(JSON.parse(published.payload)).toMatchObject({
    homeScore: 5,
    awayScore: 10,
    completedAtIso: finished.updatedAt,
  });
  expect(db.readEvent).toHaveBeenCalledWith({ id: published.id });
  expect(db.update).toHaveBeenCalledWith({
    id: finished.id,
    status: "completed",
    completedAtIso: finished.updatedAt,
    eventSequence: 4,
    engineLeaseUntilEpochSeconds: 0,
    expiresAt: finished.expiresAt,
  });
});

test("an unavailable session cannot prevent either settlement or silently report success", async () => {
  db.match.mockResolvedValue({ data: finished });
  db.session.mockReset().mockRejectedValue(new Error("unavailable"));
  await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
  expect(settlements()).toEqual(postMatch);
  expectNoSimulation();
});

test("a missing session is not recreated, and a bot opponent is never settled", async () => {
  db.match.mockResolvedValue({ data: { ...finished, homeIsBot: true } });
  await handler(event);
  expect(settlements()).toEqual([postMatch[1]]);
  expectNoSimulation();
  expect(db.update).not.toHaveBeenCalled();
  expect(db.publish).not.toHaveBeenCalled();
});

test("a stale live read at full time requests another read before settling", async () => {
  db.match.mockResolvedValueOnce({ data: { ...finished, status: "live" } });
  db.session.mockReset().mockResolvedValue({ data: { status: "completed" } });
  await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
  expect(db.invoke).not.toHaveBeenCalled();
  db.match.mockResolvedValue({ data: finished });
  await handler(event);
  expect(settlements()).toEqual(postMatch);
  expect(db.complete).not.toHaveBeenCalled();
});

test.each([
  ["league", "16:00"],
  ["cup", "19:00"],
  ["friendly", "16:01"],
  ["challenge", "23:59"],
])(
  "a completed late %s repairs only the terminal event and session",
  async (competitionType, matchTimeGmt) => {
    db.match.mockResolvedValue({ data: { ...finished, competitionType, matchTimeGmt } });
    db.session.mockReset().mockResolvedValue({ data: { status: "live", eventSequence: 3 } });
    await handler(event);
    expectNoSimulation();
    expect(settlements()).toEqual([]);
    expect(db.publish).toHaveBeenCalledTimes(1);
    expect(db.publish).toHaveBeenCalledWith(
      expect.objectContaining({ sequence: 4, eventType: "completed" }),
    );
    expect(JSON.parse(db.publish.mock.calls[0][0].payload)).toMatchObject({
      homeScore: 5,
      awayScore: 10,
    });
    expect(db.update).toHaveBeenCalledTimes(1);
    expect(db.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "completed",
        eventSequence: 4,
        engineLeaseUntilEpochSeconds: 0,
      }),
    );
  },
);

test.each(["confirmation", "notification", "checkpoint", "missing status"])(
  "a late %s failure uses the existing recovery retry and never replays the game",
  async (failure) => {
    db.match.mockResolvedValue({
      data: { ...fixture, competitionType: "cup", matchTimeGmt: "19:00" },
    });
    if (failure === "confirmation") {
      db.complete.mockRejectedValueOnce(new Error("lost acknowledgement"));
    } else if (failure === "notification") {
      db.publish.mockImplementation(async ({ eventType }) =>
        eventType === "completed" ? { errors: [{ message: "publish interrupted" }] } : { data: {} },
      );
      db.readEvent.mockResolvedValue({ data: null });
    } else {
      db.update.mockImplementation(async ({ status }) =>
        status === "completed" && failure === "checkpoint"
          ? { errors: [{ message: "checkpoint interrupted" }] }
          : { data: {} },
      );
    }
    await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
    expect(db.complete).toHaveBeenCalledTimes(1);
    const score = db.complete.mock.calls[0][2];
    db.match.mockResolvedValue({
      data: { ...finished, ...score, competitionType: "cup", matchTimeGmt: "19:00" },
    });
    db.session
      .mockReset()
      .mockResolvedValueOnce({ data: { status: "live" } })
      .mockResolvedValue({ data: { status: "completed" } });
    db.publish.mockResolvedValue({ data: {} });
    db.update.mockImplementation(async (session) => ({ data: session }));
    await handler(event);
    await handler(event);
    expect(db.report).toHaveBeenCalledTimes(1);
    expect(db.history).toHaveBeenCalledTimes(2);
    expect(db.complete).toHaveBeenCalledTimes(1);
    expect(db.invoke).not.toHaveBeenCalled();
    expect(db.update).toHaveBeenLastCalledWith(expect.objectContaining({ status: "completed" }));
  },
);

test.each([null, { status: "completed" }])(
  "a late retry leaves an absent or closed session alone %j",
  async (data) => {
    db.match.mockResolvedValue({ data: { ...finished, matchTimeGmt: "16:00" } });
    db.session.mockReset().mockResolvedValue({ data });
    await handler(event);
    expectNoSimulation();
    expect(db.publish).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.invoke).not.toHaveBeenCalled();
  },
);

test("a failed fixture lookup on recovery keeps the retry signal", async () => {
  db.match
    .mockRejectedValueOnce(new Error("lost connection"))
    .mockResolvedValueOnce({ errors: [{ message: "offline" }] });
  for (let i = 0; i < 2; i++) {
    await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
  }
  expectNoSimulation();
});

test("a month-end full-time repair cannot enter simulation on a stale live read", async () => {
  db.match.mockResolvedValue({ data: { ...fixture, status: "live" } });
  await expect(handler({ ...event, finalizeOnly: true })).rejects.toMatchObject({
    name: "PostMatchRecoveryError",
  });
  expectNoSimulation();
  expect(db.invoke).not.toHaveBeenCalled();
  expect(db.publish).not.toHaveBeenCalled();
});

test.each([
  ["league", 0, "standings"],
  ["cup", 3, "cup"],
  ["cup", 4, null],
  ["friendly", 0, null],
  ["challenge", 0, null],
])(
  "send a result signal only for applicable %s round %i",
  async (competitionType, cupRound, target) => {
    db.match.mockResolvedValue({ data: { ...finished, competitionType, cupRound } });
    db.session.mockReset().mockResolvedValue({ data: { status: "completed" } });
    await handler(event);
    if (!target) {
      expect(db.notify).not.toHaveBeenCalled();
      return;
    }
    const request = db.notify.mock.calls[0][0].input;
    expect(request.FunctionName).toBe(target);
    if (!ArrayBuffer.isView(request.Payload)) {
      throw new Error("Missing event payload.");
    }
    expect(JSON.parse(new TextDecoder().decode(request.Payload))).toEqual({
      result: { id: finished.id, day: finished.matchDateGmt },
    });
    expect(db.complete).not.toHaveBeenCalled();
  },
);
test("a failed standings signal cannot undo a result or suppress settlement", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    db.match.mockResolvedValue({ data: { ...finished, competitionType: "league" } });
    db.session.mockReset().mockResolvedValue({ data: { status: "completed" } });
    db.notify.mockRejectedValueOnce(new Error("unavailable"));
    await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Scheduled reconciliation"));
    expect(settlements()).toEqual(postMatch);
  } finally {
    log.mockRestore();
  }
});

function challengeGame(homeRank: number, awayRank: number, homeWin: boolean) {
  vi.stubEnv("GLOBAL_RANKING_TABLE_NAME", "rankings");
  vi.stubEnv("MATCH_SESSION_TABLE_NAME", "sessions");
  db.match.mockResolvedValue({ data: { ...fixture, competitionType: "challenge" } });
  db.session.mockReset().mockResolvedValue({
    data: {
      id: fixture.id,
      status: "live",
      startedAtIso: fixture.liveStartedAtIso,
      tryWinnersJson: JSON.stringify(["home", "away", homeWin ? "home" : "away"]),
    },
  });
  db.rank.mockImplementation(async ({ id }: { id: string }) => ({
    data: { id, teamId: id, ranking: id === "home" ? homeRank : awayRank },
  }));
}
test("a winning challenger moves up and both deltas and the settlement marker commit together", async () => {
  challengeGame(8, 3, true);
  await expect(handler(event)).resolves.toMatchObject({
    status: "completed",
    homeScore: 10,
    awayScore: 5,
  });
  expect(db.transaction).toHaveBeenCalledTimes(1);
  const writes = db.transaction.mock.calls[0][0].input.TransactItems ?? [];
  expect(writes).toHaveLength(3);
  expect(
    writes
      .slice(0, 2)
      .map(({ Update: write }) => [
        write?.Key?.id.S,
        write?.ExpressionAttributeValues?.[":oldRank"].N,
        write?.ExpressionAttributeValues?.[":newRank"].N,
        write?.ExpressionAttributeValues?.[":delta"].N,
      ]),
  ).toEqual([
    ["home", "8", "3", "5"],
    ["away", "3", "8", "-5"],
  ]);
  expect(writes[2].Update?.ConditionExpression).toContain("attribute_not_exists(#settledAt)");
});
test.each([
  [3, 8, true],
  [8, 3, false],
] as const)(
  "a reversed legacy claim or a loss leaves ranks alone (%i vs %i, win %s)",
  async (home, away, won) => {
    challengeGame(home, away, won);
    await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
    expect(db.transaction.mock.calls[0][0].input.TransactItems).toMatchObject([
      { Update: { TableName: "sessions" } },
    ]);
  },
);
test("a lost swap acknowledgement uses the settlement marker and never reverses the win", async () => {
  challengeGame(2, 1, true);
  db.transaction.mockImplementationOnce(async () => {
    db.session.mockResolvedValue({
      data: { challengeRankingSettledAtIso: "2026-12-27T16:04:00Z" },
    });
    throw new Error("lost reply");
  });
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expect(db.transaction).toHaveBeenCalledTimes(1);
});

test("recovery never publishes full time or advances a tied Cup game", async () => {
  db.match.mockResolvedValue({
    data: { ...finished, competitionType: "cup", cupRound: 3, homeScore: 10, awayScore: 10 },
  });
  db.session.mockReset().mockResolvedValue({ data: { status: "live", eventSequence: 3 } });
  await expect(handler(event)).rejects.toThrow("deciding score");
  expectNoSimulation();
  expect(db.notify).not.toHaveBeenCalled();
  expect(db.publish).not.toHaveBeenCalled();
  expect(db.update).not.toHaveBeenCalled();
  expect(db.invoke).not.toHaveBeenCalled();
});

test("inconsistent try counts cannot commit a tied Cup score or publish a full-time report", async () => {
  db.match.mockResolvedValue({ data: { ...fixture, competitionType: "cup", cupRound: 4 } });
  db.session.mockReset().mockResolvedValue({
    data: {
      id: fixture.id,
      status: "live",
      startedAtIso: fixture.liveStartedAtIso,
      homeTries: 2,
      awayTries: 2,
      eventSequence: 3,
      tryWinnersJson: JSON.stringify(["home", "away", "home"]),
    },
  });
  await expect(handler(event)).rejects.toThrow("deciding score");
  expect(db.complete).not.toHaveBeenCalled();
  expect(db.history).not.toHaveBeenCalled();
  expect(db.report).not.toHaveBeenCalled();
  expect(db.publish.mock.calls.some(([event]) => event.eventType === "completed")).toBe(false);
});
