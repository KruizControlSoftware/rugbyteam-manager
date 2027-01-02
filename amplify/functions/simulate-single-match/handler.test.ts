import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type {
  BatchGetItemCommand,
  GetItemCommand,
  TransactGetItemsCommand,
  TransactWriteItemsCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import type { InvokeCommand } from "@aws-sdk/client-lambda";
import {
  calculatePlayerQuality,
  generateBotRosterFromHumanBounds,
  PRIORITY_ATTRIBUTE_KEYS,
  VirtualPlayerSchema,
} from "@rugbyteam-manager/schemas";
import { z } from "zod";
import { handler } from "./handler";
import { handler as submit } from "../submit-match-command/handler";
import {
  ENGINE_LEASE_SECONDS,
  LEASE_RETRY,
  MATCH_BUSY_ERROR,
  MATCH_WORKER_RETRY_ERROR,
} from "../shared/match-recovery";
import { attributes } from "../shared/match-admission";

type ProgressRequest = {
  query: string;
  variables: {
    input: { id: string };
    condition: { status: { eq: string }; engineLeaseToken: { eq: string } };
  };
};

const db = vi.hoisted(() => ({
  configure: vi.fn(async () => ({})),
  graphql: (request: ProgressRequest) =>
    request.query.includes("subscription") ? { subscribe: db.subscribe } : db.progress(request),
  subscribe: vi.fn<(stream: CommandObserver) => { unsubscribe: () => void }>(),
  unsubscribe: vi.fn(),
  commands: vi.fn(),
  signal: vi.fn(),
  claim: vi.fn<(request: Pick<UpdateItemCommand, "input">) => Promise<object>>(),
  progress: vi.fn<(request: ProgressRequest) => Promise<object>>(),
  close: vi.fn<(request: Pick<UpdateItemCommand, "input">) => Promise<object>>(),
  batch: vi.fn<(request: Pick<BatchGetItemCommand, "input">) => Promise<object>>(),
  previous: vi.fn<(request: Pick<GetItemCommand, "input">) => Promise<object>>(),
  cancel: vi.fn(),
  match: vi.fn(),
  notify: vi.fn<(command: InvokeCommand) => Promise<{ StatusCode: number }>>(),
  invoke:
    vi.fn<(command: InvokeCommand) => Promise<{ StatusCode: number; FunctionError?: string }>>(),
  profile: vi.fn(),
  rank: vi.fn(),
  transaction: vi.fn<(request: Pick<TransactWriteItemsCommand, "input">) => Promise<void>>(),
  owners: vi.fn<(keys: Array<string>) => Promise<object>>(),
  lineup: vi.fn<(keys: Array<string>) => Promise<object>>(),
  players: vi.fn(),
  bot: vi.fn(),
  session: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  history: vi.fn(),
  report: vi.fn(),
  readReport: vi.fn(),
  complete: vi.fn(),
  publish: vi.fn(),
  readEvent: vi.fn(),
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: db.configure,
}));
vi.mock("$amplify/env/simulate-single-match", () => ({
  env: { DAILY_NEGLECT_DECAY_FUNCTION_NAME: "daily" },
}));
vi.mock("$amplify/env/submit-match-command", () => ({ env: {} }));
function isLineupRead(
  input: TransactGetItemsCommand["input"] | TransactWriteItemsCommand["input"],
): input is TransactGetItemsCommand["input"] {
  const first = input.TransactItems?.[0];
  return !!first && "Get" in first;
}

vi.mock("@aws-sdk/client-dynamodb", async (original) => {
  const sdk = await original<object>();
  return {
    ...sdk,
    DynamoDBClient: class {
      send(
        request:
          | TransactGetItemsCommand
          | TransactWriteItemsCommand
          | UpdateItemCommand
          | BatchGetItemCommand
          | GetItemCommand,
      ) {
        if ("UpdateExpression" in request.input) {
          if (request.input.UpdateExpression?.startsWith("SET engineLeaseToken")) {
            return db.claim({ input: request.input });
          }
          return db.close({ input: request.input });
        }
        if ("RequestItems" in request.input) {
          return db.batch({ input: request.input });
        }
        if ("TransactItems" in request.input) {
          if (isLineupRead(request.input)) {
            const items = request.input.TransactItems ?? [];
            const ids = items.map((item) => item.Get?.Key?.id.S ?? "");
            return !Object.values(items[0]?.Get?.ExpressionAttributeNames ?? {}).includes(
              "isSquadInitialized",
            )
              ? db.owners(ids)
              : db.lineup(ids);
          }
          return db.transaction({ input: request.input });
        }
        if ("Key" in request.input) {
          return db.previous({ input: request.input });
        }
        throw new Error("Unrecognized database operation.");
      }
    },
  };
});
vi.mock("@aws-sdk/client-lambda", async (original) => ({
  InvokeCommand: (await original<{ InvokeCommand: typeof InvokeCommand }>()).InvokeCommand,
  LambdaClient: class {
    send = (command: InvokeCommand) =>
      command.input.InvocationType === "Event" ? db.notify(command) : db.invoke(command);
  },
}));
vi.mock("../shared/match-admission", async (original) => ({
  ...(await original<object>()),
  completeMatch: db.complete,
}));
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
      MatchCommand: { listMatchCommandsByMatchAndTime: db.commands, update: db.signal },
      BotTeam: { get: db.bot },
      MatchLiveEvent: { create: db.publish, get: db.readEvent },
      MatchSimulation: { create: db.report, get: db.readReport },
    },
  }),
}));

const fixture = {
  id: "fixture",
  status: "live",
  competitionType: "friendly",
  homeTeamId: "home",
  homeTeamName: "Home",
  awayTeamId: "away",
  awayTeamName: "Away",
  initiatorTeamId: "home",
  matchDateGmt: "2026-12-27",
  matchTimeGmt: "16:00",
  liveStartedAtIso: "2026-12-27T16:00:00Z",
};
const event = { matchId: fixture.id };
const liveSession = {
  id: fixture.id,
  matchId: fixture.id,
  updatedAt: fixture.liveStartedAtIso,
  status: "live",
  startedAtIso: fixture.liveStartedAtIso,
};
const success = { StatusCode: 200 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Exercise all checkpoints without waiting four real minutes.
  vi.setSystemTime(new Date("2026-12-28T00:05:00Z"));
  db.subscribe.mockReturnValue({ unsubscribe: db.unsubscribe });
  db.commands.mockResolvedValue({ data: [] });
  db.batch.mockResolvedValue({ Responses: { instructions: [] } });
  db.match.mockResolvedValue({ data: fixture });
  vi.stubEnv("MATCH_SESSION_TABLE_NAME", "sessions");
  vi.stubEnv("ONBOARDING_MatchSession", "sessions");
  vi.stubEnv("ONBOARDING_Match", "matches");
  vi.stubEnv("ONBOARDING_MatchCommand", "instructions");
  db.claim.mockResolvedValue({});
  db.progress.mockImplementation(async ({ query, variables }) => {
    if (!query.includes("SaveMatchProgress")) {
      return {};
    }
    const result = await db.update(variables.input);
    return {
      data: { updateMatchSession: result.data ? { id: variables.input.id } : null },
      errors: result.errors,
    };
  });
  db.close.mockResolvedValue({ Attributes: { commandsClosed: { BOOL: true } } });
  db.previous.mockResolvedValue({});
  db.signal.mockResolvedValue({ data: {} });
  vi.stubEnv("RESULT_STANDINGS_FUNCTION", "standings");
  vi.stubEnv("RESULT_CUP_FUNCTION", "cup");
  db.notify.mockResolvedValue({ StatusCode: 202 });
  db.invoke.mockResolvedValue(success);
  db.profile.mockImplementation(({ id }: { id: string }) => ({ data: clubProfile(id) }));
  db.players.mockResolvedValue({ data: [] });
  vi.stubEnv("ONBOARDING_Player", "players");
  vi.stubEnv("ONBOARDING_ManagerProfile", "profiles");
  db.owners.mockImplementation(async (ids) => ownerRead(ids));
  db.lineup.mockImplementation(async (keys) => lineupRead(keys));
  db.bot.mockImplementation(async ({ id }: { id: string }) => ({
    data: { id, roster: generateBotRosterFromHumanBounds([], 1) },
  }));
  db.session.mockResolvedValueOnce({ data: null }).mockResolvedValue({
    data: { challengeRankingSettledAtIso: "2026-12-27T16:04:00Z" },
  });
  db.create.mockImplementation((session: TestSession) => ({
    data: { ...session, updatedAt: fixture.liveStartedAtIso },
  }));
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
    data?: { onUpdateMatchCommand: ReturnType<typeof command> };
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

function conditionalFailure() {
  return Object.assign(new Error("Session changed"), { name: "ConditionalCheckFailedException" });
}

type TestSession = {
  status?: string;
  updatedAt?: string;
  engineLeaseToken?: string;
  engineLeaseUntilEpochSeconds?: number;
  commandsClosed?: boolean;
  eventSequence?: number;
  currentStateJson?: string;
};

// Model the durable fixture, session and conditional writes across invocations.
// A stateless "claim succeeded" mock would hide an abandoned lock.
function persistedMatch() {
  const match = { ...fixture, competitionType: "league" };
  const saved: TestSession = {};
  const events = new Map<string, { id: string; matchId: string; sequence: number }>();
  const reports = new Map<string, { id: string }>();
  const histories = new Set<string>();
  db.match.mockImplementation(async () => ({ data: { ...match } }));
  db.session
    .mockReset()
    .mockImplementation(async () => ({ data: saved.status ? { ...saved } : null }));
  function createSession(row: TestSession) {
    // Amplify's create resolver conditions its write on an absent session key.
    if (saved.status) {
      return { data: null, errors: [{ message: "Session already exists" }] };
    }
    Object.assign(saved, row, { updatedAt: new Date().toISOString() });
    return { data: { ...saved } };
  }
  db.create.mockImplementation(async (row: TestSession) => createSession(row));
  db.claim.mockImplementation(async ({ input }) => {
    const values = input.ExpressionAttributeValues;
    expect(input.ConditionExpression).toContain("#status = :live AND updatedAt = :version");
    expect(input.ConditionExpression).toContain("engineLeaseUntilEpochSeconds <= :now");
    const token = values?.[":token"].S;
    if (
      saved.status !== "live" ||
      saved.updatedAt !== values?.[":version"].S ||
      (Number(saved.engineLeaseUntilEpochSeconds ?? 0) > Number(values?.[":now"].N) &&
        saved.engineLeaseToken !== token)
    ) {
      throw conditionalFailure();
    }
    saved.engineLeaseToken = token;
    saved.engineLeaseUntilEpochSeconds = Number(values?.[":until"].N);
    return {};
  });
  db.close.mockImplementation(async ({ input }) => {
    expect(input.ConditionExpression).toBe("#status = :live AND engineLeaseToken = :token");
    if (
      saved.status !== "live" ||
      saved.engineLeaseToken !== input.ExpressionAttributeValues?.[":token"].S
    ) {
      throw conditionalFailure();
    }
    if (input.UpdateExpression === "REMOVE engineLeaseToken, engineLeaseUntilEpochSeconds") {
      delete saved.engineLeaseToken;
      delete saved.engineLeaseUntilEpochSeconds;
      return {};
    }
    saved.commandsClosed = true;
    return closedWith();
  });
  db.update.mockImplementation(async (row: TestSession) => {
    if (row.status !== "completed") {
      expect(db.progress.mock.calls.at(-1)?.[0].variables.condition).toEqual({
        status: { eq: "live" },
        engineLeaseToken: { eq: saved.engineLeaseToken },
      });
    }
    Object.assign(saved, row, { updatedAt: new Date().toISOString() });
    return { data: { ...saved } };
  });
  db.publish.mockImplementation(async (row: { id: string; matchId: string; sequence: number }) => {
    if (events.has(row.id)) {
      return { errors: [{ message: "Already published" }] };
    }
    events.set(row.id, row);
    return { data: row };
  });
  db.readEvent.mockImplementation(async ({ id }: { id: string }) => ({ data: events.get(id) }));
  db.report.mockImplementation(async (row: { id: string }) => {
    if (reports.has(row.id)) {
      return { errors: [{ message: "Already saved" }] };
    }
    reports.set(row.id, row);
    return { data: row };
  });
  db.readReport.mockImplementation(async ({ id }: { id: string }) => ({ data: reports.get(id) }));
  db.history.mockImplementation(async (_client: unknown, team: string) => {
    histories.add(team);
  });
  const commit = (score: unknown) =>
    Object.assign(match, score, { status: "completed", updatedAt: new Date().toISOString() });
  db.complete.mockImplementation(async (_fixture: unknown, _owners: unknown, score: unknown) => {
    commit(score);
  });
  return { match, saved, events, reports, histories, commit, createSession };
}

test.each([
  "settlement rejection",
  "settlement transport",
  "session lookup",
  "session transport",
  "player index",
  "lineup transaction",
  "session write",
  "session refusal",
  "lost acknowledgement",
  "failed verification",
])(
  "an interruption during %s can resume before the lock on the first workflow retry",
  async (stage) => {
    const { match, saved, events, reports, histories, createSession } = persistedMatch();
    const interruption = new Error("interrupted");
    const errors = [{ message: "unavailable" }];
    if (stage.startsWith("settlement")) {
      match.competitionType = "friendly";
      db.invoke.mockResolvedValueOnce(success);
      if (stage === "settlement rejection") {
        db.invoke.mockResolvedValueOnce({ ...success, FunctionError: "Unhandled" });
      } else {
        db.invoke.mockRejectedValueOnce(interruption);
      }
    } else if (stage === "session lookup") {
      db.session.mockResolvedValueOnce({ data: null, errors });
    } else if (stage === "session transport") {
      db.session.mockRejectedValueOnce(interruption);
    } else if (stage === "player index") {
      db.players.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [], errors });
    } else if (stage === "lineup transaction") {
      db.lineup.mockRejectedValueOnce(interruption);
    } else if (stage === "session write") {
      db.create.mockRejectedValueOnce(interruption);
    } else if (stage === "session refusal") {
      db.create.mockResolvedValueOnce({ data: null, errors });
    } else {
      db.create.mockImplementationOnce(async (input: TestSession) => {
        createSession(input);
        if (stage === "lost acknowledgement") {
          throw interruption;
        }
        db.session.mockRejectedValueOnce(interruption);
        return { data: null, errors };
      });
    }

    const first = startLiveMatch();
    await vi.advanceTimersByTimeAsync(0);
    expect(await first).toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
    expect(saved.engineLeaseToken).toBeUndefined();
    expect(db.claim).not.toHaveBeenCalled();
    expect(db.close).not.toHaveBeenCalled();
    expect(db.subscribe).not.toHaveBeenCalled();
    expect(db.complete).not.toHaveBeenCalled();
    expect(events.size).toBe(0);
    if (saved.status) {
      db.players.mockRejectedValue(new Error("Cannot replace the saved kick-off lineup"));
    }

    await vi.advanceTimersByTimeAsync(5000);
    const resumed = handler(event);
    await vi.advanceTimersByTimeAsync(235_000);
    await expect(resumed).resolves.toMatchObject({ status: "completed" });
    expect(match.status).toBe("completed");
    expect(saved.status).toBe("completed");
    expect(db.create).toHaveBeenCalledTimes(
      stage === "session write" || stage === "session refusal" ? 2 : 1,
    );
    expect(db.claim).toHaveBeenCalledTimes(1);
    expect(db.complete).toHaveBeenCalledTimes(1);
    expect(reports.size).toBe(1);
    expect(histories.size).toBe(2);
    expect([...events.values()].map((item) => item.sequence)).toEqual([0, 1, 2, 3, 4]);
    expect(vi.getTimerCount()).toBe(0);
    if (stage.startsWith("settlement")) {
      expect(settlements()).toHaveLength(4);
      expect(settlements().slice(2)).toEqual(settlements().slice(0, 2));
    }
  },
);

test.each(["missing", "scheduled"])(
  "a stale %s fixture read cannot silently lose a live game",
  async (initial) => {
    const { saved } = persistedMatch();
    db.match.mockResolvedValueOnce({
      data: initial === "missing" ? null : { ...fixture, status: "scheduled" },
    });
    db.previous.mockResolvedValueOnce({ Item: { status: { S: "live" } } });
    await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
    expect(db.previous.mock.calls[0][0].input).toMatchObject({
      TableName: "matches",
      Key: { id: { S: fixture.id } },
      ConsistentRead: true,
      ExpressionAttributeNames: { "#f0": "status" },
    });
    expect(db.invoke).not.toHaveBeenCalled();
    expect(db.profile).not.toHaveBeenCalled();
    expect(db.claim).not.toHaveBeenCalled();
    expectNoSimulation();
    await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
    expect(saved.status).toBe("completed");
    expect(db.previous).toHaveBeenCalledTimes(1);
    expect(db.create).toHaveBeenCalledTimes(1);
    expect(db.complete).toHaveBeenCalledTimes(1);
  },
);

test.each(["missing", "scheduled"])(
  "a confirmed %s fixture stays outside simulation",
  async (initial) => {
    const missing = initial === "missing";
    db.match.mockResolvedValue({ data: missing ? null : { ...fixture, status: "scheduled" } });
    db.previous.mockResolvedValue(missing ? {} : { Item: { status: { S: "scheduled" } } });
    await expect(handler(event)).resolves.toEqual({
      ...event,
      status: missing ? "not_found" : "not_started",
    });
    expect(db.previous).toHaveBeenCalledTimes(1);
    expect(db.session).not.toHaveBeenCalled();
    expect(db.invoke).not.toHaveBeenCalled();
    expectNoSimulation();
  },
);

test("a failed fixture confirmation cannot be confused with a deleted match", async () => {
  db.match.mockResolvedValueOnce({ data: null });
  db.previous.mockRejectedValueOnce(new Error("offline"));
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  expectNoSimulation();
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
});

test("a stale missing fixture cannot silently drop a full-time repair", async () => {
  db.match.mockResolvedValueOnce({ data: null }).mockResolvedValue({ data: finished });
  db.previous.mockResolvedValueOnce({ Item: { status: { S: "completed" } } });
  db.session.mockReset().mockResolvedValue({ data: { status: "live" } });
  const repair = { ...event, finalizeOnly: true };
  await expect(handler(repair)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
  expect(db.invoke).not.toHaveBeenCalled();
  await expect(handler(repair)).resolves.toMatchObject({ status: "completed" });
  expect(db.publish).toHaveBeenCalledTimes(1);
  expect(settlements()).toEqual(postMatch);
  expectNoSimulation();
});

test("a failed settlement waits for the other club before requesting a retry", async () => {
  let finish!: () => void;
  const otherClub = new Promise<void>((resolve) => {
    finish = resolve;
  });
  db.invoke.mockRejectedValueOnce(new Error("offline")).mockImplementationOnce(async () => {
    await otherClub;
    return success;
  });
  const returned = vi.fn();
  const pending = handler(event).catch(returned);
  await vi.waitFor(() => expect(db.invoke).toHaveBeenCalledTimes(2));
  const finishedEarly = returned.mock.calls.length;
  finish();
  await pending;
  expect(finishedEarly).toBe(0);
  expect(returned).toHaveBeenCalledWith(
    expect.objectContaining({ name: MATCH_WORKER_RETRY_ERROR }),
  );
  expectNoSimulation();
});

test.each([false, true])(
  "a delayed retry catches up once even after a stale session miss (%s)",
  async (stale) => {
    const { events, saved, createSession } = persistedMatch();
    db.create.mockImplementationOnce(async (input: TestSession) => {
      createSession(input);
      throw new Error("no reply");
    });
    const first = startLiveMatch();
    await vi.advanceTimersByTimeAsync(0);
    expect(await first).toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
    const snapshot = saved.currentStateJson;
    db.players.mockClear();
    if (stale) {
      db.session.mockResolvedValueOnce({ data: null });
      db.profile.mockImplementation(({ id }: { id: string }) => ({
        data: clubProfile(id, true),
      }));
    } else {
      db.players.mockRejectedValue(new Error("do not rebuild"));
    }
    await vi.advanceTimersByTimeAsync(120_000);
    const resumed = handler(event);
    await vi.advanceTimersByTimeAsync(0);
    expect([...events.values()].map(({ sequence }) => sequence)).toEqual([0, 1, 2]);
    expect(db.players).toHaveBeenCalledTimes(stale ? 2 : 0);
    expect(db.create).toHaveBeenCalledTimes(stale ? 2 : 1);
    expect(db.claim).toHaveBeenCalledTimes(1);
    expect(saved.currentStateJson).toBe(snapshot);
    await vi.advanceTimersByTimeAsync(120_000);
    await expect(resumed).resolves.toMatchObject({ status: "completed" });
    expect([...events.values()].map(({ sequence }) => sequence)).toEqual([0, 1, 2, 3, 4]);
    expect(db.complete).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a cold-start configuration failure can recover on the same worker", async () => {
  vi.resetModules();
  const { handler: coldHandler } = await import("./handler");
  db.configure.mockRejectedValueOnce(new Error("offline"));
  await expect(coldHandler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  expect(db.match).not.toHaveBeenCalled();
  expect(db.claim).not.toHaveBeenCalled();
  await expect(coldHandler(event)).resolves.toMatchObject({ status: "completed" });
  db.match.mockResolvedValue({ data: null });
  await coldHandler(event);
  expect(db.configure).toHaveBeenCalledTimes(2);
  expect(db.create).toHaveBeenCalledTimes(1);
});

test.each([{ id: "other" }, { matchId: "other" }, { updatedAt: null }, { status: "failed" }])(
  "an unverifiable session cannot claim or release a lock (%j)",
  async (change) => {
    persistedMatch();
    db.session.mockResolvedValueOnce({ data: { ...liveSession, ...change } });
    await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
    expect(db.claim).not.toHaveBeenCalled();
    expect(db.close).not.toHaveBeenCalled();
    expectNoSimulation();
    await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  },
);

test.each([
  { id: "another" },
  { homeTeamId: null },
  { awayTeamId: 7 },
  { awayTeamId: fixture.homeTeamId },
  { homeIsBot: "false" },
])("an unverifiable fixture cannot start daily settlement (%j)", async (change) => {
  db.match.mockResolvedValueOnce({ data: { ...fixture, ...change } });
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  expect(db.profile).not.toHaveBeenCalled();
  expect(db.invoke).not.toHaveBeenCalled();
  expectNoSimulation();
});

test("an invalid workflow input stays outside transient retries", async () => {
  await expect(handler({})).rejects.toMatchObject({
    name: "Error",
    message: "matchId is required.",
  });
  expect(db.match).not.toHaveBeenCalled();
  expectNoSimulation();
});

test("a stale live read after a late match waits for the recorded result", async () => {
  db.match.mockResolvedValueOnce({ data: { ...fixture, competitionType: "league" } });
  db.session.mockReset().mockResolvedValue({ data: { status: "completed" } });
  await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
  db.match.mockResolvedValue({
    data: { ...finished, competitionType: "league", matchTimeGmt: "16:00" },
  });
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expect(db.invoke).not.toHaveBeenCalled();
  expect(db.claim).not.toHaveBeenCalled();
  expectNoSimulation();
});

test.each(["first try", "report", "history", "before score", "after score"])(
  "the first five-second retry recovers an interruption at %s",
  async (stage) => {
    const { saved, match, reports, events, histories, commit } = persistedMatch();
    const interruption = new Error("lost connection");
    if (stage === "first try") {
      db.update.mockResolvedValueOnce({ errors: [{ message: interruption.message }] });
    } else if (stage === "report") {
      db.report.mockRejectedValueOnce(interruption);
    } else if (stage === "history") {
      db.history.mockRejectedValueOnce(interruption);
    } else if (stage === "before score") {
      db.complete.mockRejectedValueOnce(interruption);
    } else {
      db.complete.mockImplementationOnce(
        async (_fixture: unknown, _owners: unknown, score: unknown) => {
          commit(score);
          throw interruption;
        },
      );
    }
    const first = startLiveMatch();
    const elapsed = stage === "first try" ? 60_000 : 240_000;
    await vi.advanceTimersByTimeAsync(elapsed);
    expect(await first).toMatchObject({
      name: stage.endsWith("score") ? "PostMatchRecoveryError" : MATCH_WORKER_RETRY_ERROR,
    });
    expect(saved.engineLeaseToken).toBeUndefined();
    expect(saved.engineLeaseUntilEpochSeconds).toBeUndefined();
    expect(Boolean(saved.commandsClosed)).toBe(stage !== "first try");
    expect(db.unsubscribe).toHaveBeenCalledTimes(1);
    expect(match.status).toBe(stage === "after score" ? "completed" : "live");

    await vi.advanceTimersByTimeAsync(5000);
    const resumed = handler(event);
    await vi.advanceTimersByTimeAsync(Math.max(0, 240_000 - elapsed - 5000));
    await expect(resumed).resolves.toMatchObject({ status: "completed" });
    expect(saved.status).toBe("completed");
    expect(match.status).toBe("completed");
    expect(reports.size).toBe(1);
    expect(histories.size).toBe(2);
    expect([...events.values()].map((e) => e.sequence)).toEqual([0, 1, 2, 3, 4]);
    expect(db.create).toHaveBeenCalledTimes(1);
    expect(db.claim).toHaveBeenCalledTimes(stage === "after score" ? 1 : 2);
    expect(db.complete).toHaveBeenCalledTimes(stage === "before score" ? 2 : 1);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a second worker waits without touching the live owner's lease or progress", async () => {
  const { saved } = persistedMatch();
  const first = startLiveMatch();
  await vi.advanceTimersByTimeAsync(65_000);
  const owner = saved.engineLeaseToken;
  expect(owner).toBeTruthy();
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_BUSY_ERROR });
  expect(saved.engineLeaseToken).toBe(owner);
  expect(saved.eventSequence).toBe(1);
  expect(db.close).not.toHaveBeenCalled();
  expect(db.subscribe).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(175_000);
  await expect(first).resolves.toMatchObject({ status: "completed" });
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expect(db.complete).toHaveBeenCalledTimes(1);
});

test("a failed release retains the original error and the workflow can outwait an abandoned lease", async () => {
  const { saved } = persistedMatch();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    db.update.mockRejectedValueOnce(new Error("checkpoint interrupted"));
    db.close.mockRejectedValueOnce(new Error("cleanup offline"));
    const first = startLiveMatch();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await first).toMatchObject({
      name: MATCH_WORKER_RETRY_ERROR,
      message: "checkpoint interrupted",
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Awaiting expiry"));
    expect(saved.engineLeaseUntilEpochSeconds).toBe(
      Date.parse(fixture.liveStartedAtIso) / 1000 + ENGINE_LEASE_SECONDS,
    );
    const owner = saved.engineLeaseToken;
    await vi.advanceTimersByTimeAsync(5000);
    let waited = 0;
    for (let i = 0; i < LEASE_RETRY.maxAttempts; i++) {
      if (Date.now() >= Number(saved.engineLeaseUntilEpochSeconds) * 1000) {
        break;
      }
      await expect(handler(event)).rejects.toMatchObject({ name: MATCH_BUSY_ERROR });
      expect(saved.engineLeaseToken).toBe(owner);
      const delay = Math.min(
        LEASE_RETRY.intervalSeconds * LEASE_RETRY.backoffRate ** i,
        LEASE_RETRY.maxDelaySeconds,
      );
      waited += delay;
      await vi.advanceTimersByTimeAsync(delay * 1000);
    }
    expect(waited).toBeGreaterThan(ENGINE_LEASE_SECONDS);
    await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
    expect(db.complete).toHaveBeenCalledTimes(1);
    expect(db.create).toHaveBeenCalledTimes(1);
  } finally {
    log.mockRestore();
  }
});

test("cleanup cannot remove a successor's lease", async () => {
  const { saved } = persistedMatch();
  db.report.mockImplementationOnce(async () => {
    saved.engineLeaseToken = "successor";
    throw new Error("interrupted");
  });
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  expect(saved.engineLeaseToken).toBe("successor");
  expect(saved.commandsClosed).toBe(true);
  expect(db.complete).not.toHaveBeenCalled();
});

test("a lost lock acknowledgement releases only this invocation's token", async () => {
  const { saved } = persistedMatch();
  const claim = db.claim.getMockImplementation();
  if (!claim) {
    throw new Error("Missing claim simulation");
  }
  db.claim.mockImplementationOnce(async (request) => {
    await claim(request);
    throw new Error("lost lock acknowledgement");
  });
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  expect(saved.engineLeaseToken).toBeUndefined();
  expect(db.subscribe).not.toHaveBeenCalled();
  expect(db.complete).not.toHaveBeenCalled();
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expect(db.create).toHaveBeenCalledTimes(1);
});

test("a stale checkpoint cannot restart a worker even after the previous lock was released", async () => {
  const { saved } = persistedMatch();
  db.report.mockRejectedValueOnce(new Error("interrupted"));
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  db.session.mockResolvedValueOnce({
    data: { ...saved, updatedAt: "2026-12-01T00:00:00.000Z", eventSequence: 0 },
  });
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_BUSY_ERROR });
  expect(db.subscribe).toHaveBeenCalledTimes(1);
  expect(saved.eventSequence).toBe(3);
  expect(db.complete).not.toHaveBeenCalled();
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expect(db.complete).toHaveBeenCalledTimes(1);
});

function submitSwitch() {
  return submit({
    identity: { sub: "home" },
    arguments: {
      matchId: fixture.id,
      managerProfileId: "home",
      commandId: "last-tactic",
      commandType: "strategy",
      payload: JSON.stringify({ switchId: "wideTempo", enabled: true }),
    },
  });
}

const finalId = "fixture-home-last-tactic";
function closedWith(...ids: Array<string>) {
  return { Attributes: { commandsClosed: { BOOL: true }, acceptedCommandIds: { SS: ids } } };
}

test("each manager has space for instructions independent of the other side and final state", async () => {
  await handler(event);
  const created = z
    .object({
      homeCommandBytesLeft: z.number(),
      awayCommandBytesLeft: z.number(),
      initialStateJson: z.string(),
      currentStateJson: z.string(),
    })
    .parse(db.create.mock.calls[0][0]);
  expect(created.homeCommandBytesLeft).toBeGreaterThan(0);
  expect(created.homeCommandBytesLeft).toBe(created.awayCommandBytesLeft);
  expect(
    Buffer.byteLength(created.initialStateJson) +
      Buffer.byteLength(created.currentStateJson) +
      created.homeCommandBytesLeft +
      created.awayCommandBytesLeft,
  ).toBeLessThan(400 * 1024);
});

test.each(["prompt", "delayed", "lost"])(
  "a switch recorded 50 ms before full time survives %s delivery",
  async (delivery) => {
    const match = startLiveMatch();
    await vi.advanceTimersByTimeAsync(239_950);
    db.transaction.mockImplementationOnce(async ({ input }) => {
      const row = input.TransactItems?.[0].Put?.Item;
      expect(row?.submittedAtIso?.S).toBe("2026-12-27T16:03:59.950Z");
      expect(input.TransactItems?.[1].Update).toMatchObject({
        TableName: "sessions",
        Key: { id: { S: fixture.id } },
        UpdateExpression:
          "SET #bytes = #bytes - :cost, #last = :now ADD acceptedCommandIds :receipt",
        ExpressionAttributeNames: {
          "#bytes": "homeCommandBytesLeft",
          "#last": "homeInstructionAt",
        },
        ConditionExpression: expect.stringMatching(
          /attribute_not_exists\(commandsClosed\).*#bytes >= :cost/,
        ),
        ExpressionAttributeValues: {
          ":receipt": { SS: [finalId] },
          ":start": { S: fixture.liveStartedAtIso },
        },
      });
      db.close.mockResolvedValueOnce(closedWith(finalId));
      db.batch.mockResolvedValueOnce({ Responses: { instructions: [row] } });
    });
    db.signal.mockImplementationOnce(async () => {
      if (delivery === "lost") {
        throw new Error("offline");
      }
      const row = command(finalId, true, 239_950);
      const deliver = () => {
        db.subscribe.mock.calls[0][0].next({ data: { onUpdateMatchCommand: row } });
        db.commands.mockResolvedValue({ data: [row] });
      };
      if (delivery === "prompt") {
        deliver();
      } else {
        setTimeout(deliver, 200);
      }
      return { data: {} };
    });
    db.report.mockImplementationOnce(async () => {
      expectSavedState({ appliedCommandIds: [finalId] });
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });
      return {};
    });
    await expect(submitSwitch()).resolves.toMatchObject({ accepted: true, duplicate: false });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(match).resolves.toMatchObject({ status: "completed" });
    expectSavedState({
      appliedCommandIds: [finalId],
      teams: [
        { teamId: "home", managerStrategy: [{ switchId: "wideTempo", enabled: true }] },
        { teamId: "away" },
      ],
    });
    expect(db.close).toHaveBeenCalledTimes(1);
    expect(db.close.mock.calls[0][0].input).toMatchObject({
      UpdateExpression: "SET commandsClosed = :closed",
      ReturnValues: "ALL_NEW",
      ConditionExpression: expect.stringContaining("engineLeaseToken = :token"),
    });
    expect(db.batch).toHaveBeenCalledTimes(delivery === "prompt" ? 0 : 1);
    if (delivery !== "prompt") {
      expect(db.batch.mock.calls[0][0].input.RequestItems?.instructions).toEqual({
        Keys: [{ id: { S: finalId } }],
        ConsistentRead: true,
      });
    }
    expect(db.complete).toHaveBeenCalledTimes(1);
  },
);

test.each([0, 150])(
  "a new command %i ms after the deadline is refused while the report is still being written",
  async (delay) => {
    db.report.mockImplementationOnce(async () => {
      expect(db.close).toHaveBeenCalledTimes(1);
      await new Promise((resolve) => {
        setTimeout(resolve, delay);
      });
      expect(db.complete).not.toHaveBeenCalled();
      await expect(submitSwitch()).rejects.toThrow("no longer accepting");
      return {};
    });
    const result = startLiveMatch();
    await vi.advanceTimersByTimeAsync(241_000);
    await expect(result).resolves.toMatchObject({ status: "completed" });
    expect(db.report).toHaveBeenCalledTimes(1);
    expect(db.transaction).not.toHaveBeenCalled();
    expect(db.signal).not.toHaveBeenCalled();
    expectSavedState({ appliedCommandIds: [] });
  },
);

test("closing the match waits for a concurrent command transaction before collecting its receipt", async () => {
  db.close
    .mockRejectedValueOnce(
      Object.assign(new Error("busy"), { name: "TransactionConflictException" }),
    )
    .mockResolvedValueOnce(closedWith(finalId));
  db.batch.mockResolvedValueOnce({ Responses: { instructions: [attributes(command(finalId))] } });
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expectSavedState({ appliedCommandIds: [finalId] });
  expect(db.close).toHaveBeenCalledTimes(2);
  expect(db.report).toHaveBeenCalledTimes(1);
});

test("a write checked before zero cannot commit after the worker closes acceptance", async () => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  db.transaction.mockImplementationOnce(async ({ input }) => {
    await waiting;
    if (
      input.TransactItems?.[1].Update?.ConditionExpression?.includes(
        "attribute_not_exists(commandsClosed)",
      )
    ) {
      throw new Error("condition failed");
    }
  });
  const game = startLiveMatch();
  await vi.advanceTimersByTimeAsync(239_999);
  const request = submitSwitch();
  await vi.advanceTimersByTimeAsync(2);
  expect(db.transaction).toHaveBeenCalledTimes(1);
  expect(db.close).toHaveBeenCalledTimes(1);
  release();
  await expect(request).rejects.toThrow("no longer accepting");
  await expect(game).resolves.toMatchObject({ status: "completed" });
  expect(db.signal).not.toHaveBeenCalled();
});

test("full-time recovery retries only the outstanding receipts and uses recorded order", async () => {
  db.close.mockResolvedValueOnce(closedWith("later", "earlier"));
  db.batch
    .mockResolvedValueOnce({
      Responses: { instructions: [attributes(command("later", false, 100))] },
    })
    .mockResolvedValueOnce({
      Responses: { instructions: [attributes(command("earlier", true, 50))] },
    });
  await handler(event);
  expect(db.batch.mock.calls[1][0].input.RequestItems?.instructions.Keys).toEqual([
    { id: { S: "earlier" } },
  ]);
  expectSavedState({
    appliedCommandIds: ["earlier", "later"],
    teams: [
      { teamId: "home", managerStrategy: [{ switchId: "wideTempo", enabled: false }] },
      { teamId: "away" },
    ],
  });
});

test("a failed final read leaves the gate closed and no report until a resumed worker recovers it", async () => {
  db.close.mockResolvedValue(closedWith(finalId));
  db.batch
    .mockRejectedValueOnce(new Error("lost connection"))
    .mockResolvedValueOnce({ Responses: { instructions: [attributes(command(finalId))] } });
  await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
  expect(db.report).not.toHaveBeenCalled();
  expect(db.complete).not.toHaveBeenCalled();
  expect(db.close.mock.calls[1][0].input.UpdateExpression).toBe(
    "REMOVE engineLeaseToken, engineLeaseUntilEpochSeconds",
  );
  const session = { ...liveSession, ...db.create.mock.calls[0][0] };
  db.session.mockResolvedValueOnce({ data: session });
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expectSavedState({ appliedCommandIds: [finalId] });
  expect(db.complete).toHaveBeenCalledTimes(1);
});

test("an ambiguous receipt at the deadline can only recover the original setting", async () => {
  vi.setSystemTime(new Date(Date.parse(fixture.liveStartedAtIso) + 239_999));
  db.transaction.mockImplementationOnce(async ({ input }) => {
    db.previous.mockResolvedValueOnce({ Item: input.TransactItems?.[0].Put?.Item });
    vi.setSystemTime(new Date(Date.parse(fixture.liveStartedAtIso) + 240_001));
    throw new Error("response lost");
  });
  const result = await submitSwitch();
  expect(result).toMatchObject({
    accepted: true,
    duplicate: true,
    tactic: { switchId: "wideTempo", enabled: true },
  });
  expect(db.previous.mock.calls[0][0].input.ConsistentRead).toBe(true);
  expect(db.transaction).toHaveBeenCalledTimes(1);
  expect(db.signal).not.toHaveBeenCalled();
});

test("a conflicting write cannot retry beyond the command window", async () => {
  const match = startLiveMatch();
  await vi.advanceTimersByTimeAsync(239_995);
  db.transaction.mockRejectedValueOnce(
    Object.assign(new Error("concurrent update"), {
      name: "TransactionCanceledException",
      CancellationReasons: [{ Code: "TransactionConflict" }],
    }),
  );
  const outcome = expect(submitSwitch()).rejects.toThrow("no longer accepting");
  await vi.advanceTimersByTimeAsync(100);
  await outcome;
  await expect(match).resolves.toMatchObject({ status: "completed" });
  expect(db.transaction).toHaveBeenCalledTimes(1);
  expect(db.signal).not.toHaveBeenCalled();
});

test("a missing final checkpoint response cannot publish a result", async () => {
  db.close.mockResolvedValueOnce(closedWith(finalId));
  db.batch.mockResolvedValueOnce({ Responses: { instructions: [attributes(command(finalId))] } });
  db.update.mockImplementation(
    async (session: { eventSequence?: number; currentStateJson?: string }) =>
      session.currentStateJson?.includes(finalId) ? { data: null } : { data: session },
  );
  await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
  expect(db.report).not.toHaveBeenCalled();
  expect(db.complete).not.toHaveBeenCalled();
});

test("a healthy command stream still wakes the engine immediately and reconciles only at ticks", async () => {
  const result = startLiveMatch();
  await vi.advanceTimersByTimeAsync(1000);
  const [stream] = db.subscribe.mock.calls[0];
  stream.next({ data: { onUpdateMatchCommand: command("first") } });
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
    stream.next({ data: { onUpdateMatchCommand: command("first") } });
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
    stream.next({ data: { onUpdateMatchCommand: command("stale") } });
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
  stream.next({ data: { onUpdateMatchCommand: recent } });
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
  db.session.mockReset().mockResolvedValue({
    data: { ...liveSession, ...db.create.mock.calls[0][0], currentStateJson: checkpoint },
  });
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
    stream.next({ data: { onUpdateMatchCommand: row } });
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
      ...liveSession,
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
      ...liveSession,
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
  expect(db.close).not.toHaveBeenCalled();
  expect(db.create.mock.calls[0][0]).toMatchObject({
    homeCommandBytesLeft: 0,
    awayCommandBytesLeft: 0,
  });
  expect(vi.getTimerCount()).toBe(0);
});

const savedPlayers = z.object({
  teams: z.array(
    z.object({
      teamId: z.string(),
      vacanciesAtKickoff: z.boolean().optional(),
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
    data: !both && id === "away" ? clubProfile(id) : null,
  }));
}

test("generated robot teams field two mirrored starting XVs with distinct bench places and player identities", async () => {
  botFixture();
  const generated = generateBotRosterFromHumanBounds([], 1);
  db.bot
    .mockResolvedValueOnce({
      data: { id: "home", roster: JSON.stringify([...generated].reverse()) },
    })
    .mockResolvedValueOnce({ data: { id: "away", roster: generated } });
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
  expect(db.lineup).not.toHaveBeenCalled();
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

function lineupRead([team, ...ids]: Array<string>, slots = new Map<string, number | null>()) {
  const members = new Map(humanRoster(team).map((player) => [player.id, player.status]));
  return {
    Responses: [
      {
        Item: {
          id: { S: team },
          owner: { S: team },
          isSquadInitialized: { BOOL: true },
          playersRolledCount: { N: String(ids.length) },
          lineupRevision: { N: "2" },
        },
      },
      ...ids.map((id, i) => ({
        Item: {
          id: { S: id },
          owner: { S: i % 2 ? team : team + "::name" },
          managerProfileId: { S: team },
          status: { S: members.get(id) ?? "active" },
          lineupSlot: slots.get(id) ? { N: String(slots.get(id)) } : { NULL: true },
        },
      })),
    ],
  };
}

test("kick-off rejects a foreign player in a correctly linked squad", async () => {
  botFixture(false);
  db.players.mockResolvedValue({ data: humanRoster("away") });
  db.lineup.mockImplementation(async (keys) => {
    const saved = lineupRead(keys);
    saved.Responses[1].Item.owner = { S: "home::away" };
    return saved;
  });
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  expect(db.create).not.toHaveBeenCalled();
  expect(db.publish).not.toHaveBeenCalled();
});

test.each([
  { label: "valid-looking hybrid", stale: [2, 1, 4, 3] },
  { label: "duplicate slot", stale: [2, 2, 4, 3] },
  { label: "entire previous selection", stale: [2, 1, 3, 4] },
])("kick-off ignores an index containing $label during publication", async ({ stale }) => {
  botFixture(false);
  const roster = humanRoster("away");
  const published = new Map(roster.slice(0, 25).map((p, i) => [p.id, [1, 2, 4, 3][i] ?? i + 1]));
  db.players.mockResolvedValue({
    data: roster.map((player, index) => ({
      ...player,
      lineupSlot: stale[index] ?? (index < 25 ? index + 1 : null),
    })),
  });
  db.lineup.mockImplementation(async (keys) => lineupRead(keys, published));
  await handler(event);
  expect(db.lineup).toHaveBeenCalledTimes(1);
  expect(db.lineup).toHaveBeenCalledWith(["away", ...roster.map((p) => p.id)]);
  const [, away] = readPlayers(db.create.mock.calls[0][0].initialStateJson).teams;
  expect(away.players).toHaveLength(25);
  for (const player of away.players) {
    expect(player.lineupSlot).toBe(published.get(player.playerId));
  }
});

test.each(["before", "after", "absent", "closed before", "closed after", "reopened after"])(
  "Watch %s kick-off affects only the matching side with a saved vacancy",
  async (when) => {
    const game = { ...fixture, competitionType: "league" };
    const start = Date.parse(game.liveStartedAtIso);
    db.match.mockResolvedValue({ data: game });
    db.players.mockImplementation(({ managerProfileId }: { managerProfileId: string }) => ({
      data: humanRoster(managerProfileId),
    }));
    db.lineup.mockImplementation(async (keys) => {
      const slots = new Map(keys.slice(1, 26).map((id, i) => [id, i === 2 ? null : i + 1]));
      return lineupRead(keys, slots);
    });
    db.batch.mockImplementation(async ({ input }) => {
      const id = input.RequestItems?.instructions.Keys?.[0]?.id.S;
      const present =
        id === "watch:" + JSON.stringify([game.id, "home", start]) && when !== "absent";
      const visit = {
        windowId: "window-1",
        sequence: 2,
        from: start - 5000,
        until: when === "closed after" ? start + 1 : start - 1,
        closed: true,
      };
      const receipt =
        when === "before" || when === "after"
          ? { openedAt: { N: String(start + (when === "before" ? -1 : 1)) } }
          : {
              visits: {
                S: JSON.stringify(
                  when === "reopened after"
                    ? [
                        visit,
                        {
                          ...visit,
                          windowId: "window-2",
                          from: start + 5,
                          until: start + 45_005,
                          closed: false,
                        },
                      ]
                    : [visit],
                ),
              },
            };
      return { Responses: { instructions: present ? [{ id: { S: id }, ...receipt }] : [] } };
    });
    await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
    const [home, away] = readPlayers(db.create.mock.calls[0][0].initialStateJson).teams;
    const attending = when === "before" || when === "closed after";
    expect(Boolean(home.vacanciesAtKickoff)).toBe(attending);
    expect(home.players.filter((p) => p.position.onField)).toHaveLength(attending ? 14 : 15);
    expect(home.players.some((p) => p.lineupSlot === 3)).toBe(!attending);
    expect(home.players).toHaveLength(25);
    expect(away.players.filter((p) => p.position.onField)).toHaveLength(15);
    expect(db.batch).toHaveBeenCalledTimes(2);
    expect(db.batch.mock.calls[0][0].input.RequestItems?.instructions.ConsistentRead).toBe(true);
  },
);

test("a conflicting read retries the complete roster before the session is created", async () => {
  botFixture(false);
  db.players.mockResolvedValue({ data: humanRoster("away") });
  db.lineup.mockRejectedValueOnce(
    Object.assign(new Error("busy"), { name: "TransactionCanceledException" }),
  );
  await handler(event);
  expect(db.players).toHaveBeenCalledTimes(2);
  expect(db.lineup).toHaveBeenCalledTimes(2);
  expect(db.create).toHaveBeenCalledTimes(1);
});

test("an incomplete snapshot cannot start a match with an invented temporary selection", async () => {
  botFixture(false);
  db.players.mockResolvedValue({ data: humanRoster("away") });
  db.lineup.mockResolvedValue(lineupRead(["away", "away-1"]));
  await expect(handler(event)).rejects.toThrow("squad has changed");
  expect(db.lineup).toHaveBeenCalledTimes(3);
  expect(db.create).not.toHaveBeenCalled();
  expect(db.complete).not.toHaveBeenCalled();
});

const substitution = (ms: number, outPlayerId: string, inPlayerId: string) => ({
  ...command("swap-" + ms, true, ms),
  commandType: "replacement",
  payload: JSON.stringify({ outPlayerId, inPlayerId }),
});

test("a live swap changes Quality by role and restores the outgoing player's own template", async () => {
  db.players.mockImplementation(({ managerProfileId }: { managerProfileId: string }) => ({
    data: humanRoster(managerProfileId).map((player) => ({
      ...player,
      ...Object.fromEntries(PRIORITY_ATTRIBUTE_KEYS.map((key) => [key, 0])),
      templatePosition: 1,
      strength: 100,
      tackling: 100,
      rucking: 100,
      discipline: 100,
    })),
  }));
  db.lineup.mockImplementation(async (keys) =>
    lineupRead(keys, new Map(keys.slice(1, 26).map((id, i) => [id, i + 1]))),
  );
  const result = startLiveMatch();
  await vi.advanceTimersByTimeAsync(500);
  const [stream] = db.subscribe.mock.calls[0];
  stream.next({ data: { onUpdateMatchCommand: substitution(200, "home-11", "home-16") } });
  await vi.advanceTimersByTimeAsync(239_500);
  await expect(result).resolves.toMatchObject({ status: "completed" });

  const snapshot = z.object({
    teams: z.array(
      z.object({
        players: z.array(
          z.object({
            playerId: z.string(),
            lineupSlot: z.number().nullable(),
            attributes: VirtualPlayerSchema.in.omit({ id: true, name: true }),
          }),
        ),
      }),
    ),
  });
  function quality(raw: unknown, id: string) {
    const [home] = snapshot.parse(typeof raw === "string" ? JSON.parse(raw) : raw).teams;
    const player = home.players.find((p) => p.playerId === id);
    if (!player) {
      throw new Error("Missing match player");
    }
    expect(player.attributes.templatePosition).toBe(1);
    return calculatePlayerQuality(player);
  }
  const before = db.create.mock.calls[0][0].initialStateJson;
  const after = db.update.mock.calls.at(-1)?.[0].currentStateJson;
  // Four capped prop skills carry 6/30 of the winger weight and 24/31 of the prop weight.
  expect(quality(before, "home-11")).toBe(20);
  expect(quality(before, "home-16")).toBe(77);
  expect(quality(after, "home-11")).toBe(77);
  expect(quality(after, "home-16")).toBe(20);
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
    stream.next({ data: { onUpdateMatchCommand: row } });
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
  const published = new Map(away.map((player) => [player.id, player.lineupSlot]));
  db.lineup.mockImplementation(async (keys) => lineupRead(keys, published));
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
  db.session.mockReset().mockResolvedValue({ data: { ...liveSession, ...session } });
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expect(db.players).not.toHaveBeenCalled();
  expect(db.create).toHaveBeenCalledTimes(1);
  expect(readPlayers(db.update.mock.calls.at(-1)?.[0].currentStateJson)).toEqual(initial);
  db.session
    .mockReset()
    .mockResolvedValue({ data: { ...liveSession, ...session, currentStateJson: null } });
  db.lineup.mockClear();
  await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
  expect(db.lineup).not.toHaveBeenCalled();
  expect(db.players).not.toHaveBeenCalled();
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
  expect(away).toMatchObject({ vacanciesAtKickoff: true });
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
    .mockResolvedValueOnce({ data: { id: "home", roster } })
    .mockResolvedValueOnce({ data: { id: "home", roster: JSON.stringify([...roster].reverse()) } });
  db.lineup.mockImplementation(async (keys) => lineupRead(keys, new Map([["human", 2]])));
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
  db.bot.mockResolvedValue({ data: { id: "home", roster } });
  await handler(event);
  const [team] = readPlayers(db.create.mock.calls[0][0].initialStateJson).teams;
  expect(team.players.map((player) => player.playerId)).toEqual(roster.map((entry) => entry.id));
  expect(team.players.filter((player) => player.position.onField)).toHaveLength(15);
});

test("a bot roster with duplicate identities cannot overwrite the match state", async () => {
  botFixture(false);
  db.bot.mockResolvedValue({
    data: {
      id: "home",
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

function clubProfile(id: string, marked = false) {
  return { id, owner: id, isSquadInitialized: true, deletionDate: marked ? "2027-03-01" : null };
}

test.each(["home", "away"])(
  "a missing %s manager never turns a human side into a bot",
  async (side) => {
    const { match, histories } = persistedMatch();
    Object.assign(match, { homeIsBot: false, awayIsBot: false });
    db.profile.mockImplementation(({ id }: { id: string }) => ({
      data: id === side ? null : clubProfile(id),
    }));
    await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
    expect(db.bot).not.toHaveBeenCalled();
    expect(db.create).not.toHaveBeenCalled();
    expect(db.publish).not.toHaveBeenCalled();
    expect(db.complete).not.toHaveBeenCalled();
    db.profile.mockImplementation(({ id }: { id: string }) => ({ data: clubProfile(id) }));
    await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
    expect([...histories]).toEqual(["home", "away"]);
    expect(db.complete).toHaveBeenCalledWith(
      expect.anything(),
      ["home", "away"],
      expect.objectContaining({ homeIsBot: false, awayIsBot: false }),
    );
  },
);

test.each([false, true])(
  "recovery waits for a missing club even when kick-off bot control was %s",
  async (marked) => {
    const { match, saved, histories } = persistedMatch();
    Object.assign(match, { homeIsBot: marked, awayIsBot: false });
    db.profile.mockImplementation(({ id }: { id: string }) => ({
      data: clubProfile(id, marked && id === "home"),
    }));
    db.report.mockRejectedValueOnce(new Error("interrupted"));
    await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
    const checkpoint = saved.currentStateJson;
    db.profile.mockResolvedValueOnce({ data: null });
    await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
    expect(db.bot).not.toHaveBeenCalled();
    expect(db.complete).not.toHaveBeenCalled();
    expect(saved.currentStateJson).toBe(checkpoint);
    expect(histories.size).toBe(0);
    await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
    expect(db.create).toHaveBeenCalledTimes(1);
    expect([...histories]).toEqual(["home", "away"]);
    expect(db.complete).toHaveBeenCalledWith(
      expect.anything(),
      ["home", "away"],
      expect.objectContaining({ homeIsBot: marked }),
    );
  },
);

test.each([true, false])(
  "control remains as at kick-off if deletion was initially pending (%s)",
  async (marked) => {
    const { match, saved, histories } = persistedMatch();
    let deleting = marked;
    db.profile.mockImplementation(({ id }: { id: string }) => ({
      data: clubProfile(id, deleting && id === "away"),
    }));
    db.complete.mockRejectedValueOnce(new Error("interrupted after histories"));
    await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
    deleting = !deleting;
    await expect(handler(event)).resolves.toMatchObject({ status: "completed" });
    expect(db.bot).not.toHaveBeenCalled();
    expect(db.create).toHaveBeenCalledTimes(1);
    expect([...histories]).toEqual(["home", "away"]);
    for (const [, , result] of db.history.mock.calls) {
      expect(result).toMatchObject({ awayIsBot: marked, homeIsBot: false });
    }
    expect(db.complete).toHaveBeenCalledTimes(2);
    expect(match).toMatchObject({ awayIsBot: marked, homeIsBot: false });
    expect(JSON.parse(saved.currentStateJson ?? "{}").teams[1]).toMatchObject({
      teamId: "away",
      isBot: marked,
      rosterSource: "club",
    });
    expect(db.publish.mock.calls.at(-1)?.[0].owners).toEqual(["home", "away"]);
  },
);

test.each([
  "wrong club",
  "wrong owner",
  "no owner",
  "unfinished squad",
  "deletion started",
  "profile read error",
  "transport",
])("participant verification stops before kick-off on %s", async (problem) => {
  persistedMatch();
  if (problem === "transport") {
    db.profile.mockRejectedValueOnce(new Error("offline"));
  } else if (problem === "profile read error") {
    db.profile.mockResolvedValueOnce({ errors: [{ message: "profile unavailable" }] });
  } else {
    const row = clubProfile("home");
    db.profile.mockResolvedValueOnce({
      data: {
        ...row,
        id: problem === "wrong club" ? "away" : row.id,
        isSquadInitialized: problem !== "unfinished squad",
        owner:
          problem === "no owner" ? null : problem === "wrong owner" ? "away::someone" : row.owner,
        deletionStartedAt: problem === "deletion started" ? "2026-12-27T00:00:00Z" : null,
      },
    });
  }
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  expect(db.create).not.toHaveBeenCalled();
  expect(db.publish).not.toHaveBeenCalled();
  expect(db.complete).not.toHaveBeenCalled();
});

test.each(["challenge", "friendly"])(
  "an absent robot-controlled %s opponent is still a manager club",
  async (competitionType) => {
    db.match.mockResolvedValue({ data: { ...fixture, competitionType, awayIsBot: true } });
    db.profile.mockImplementation(({ id }: { id: string }) => ({
      data: id === "home" ? clubProfile(id) : null,
    }));
    await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
    expect(db.bot).not.toHaveBeenCalled();
    expect(db.create).not.toHaveBeenCalled();
  },
);

const friendlyWeek = "2026-12-21";
const pendingFriendly = {
  slot: 1,
  opponentTeamId: "away",
  teamName: "Away",
  ranking: 2,
  division: 1,
  seed: 42,
  botControlled: false,
  status: "claimed",
};
function weeklyMatch(claims: ReadonlyArray<unknown>, week = friendlyWeek) {
  const profile = {
    ...clubProfile("home"),
    friendlyMatchGmtWeek: week,
    friendlyMatchClaimsJson: JSON.stringify(claims),
  };
  db.match.mockResolvedValue({
    data: { ...fixture, initiatorFriendlyWeek: friendlyWeek, initiatorFriendlySlot: 1 },
  });
  db.profile.mockImplementation(({ id }: { id: string }) => ({
    data: id === "home" ? { ...profile } : clubProfile(id),
  }));
  return profile;
}

function claimWrites() {
  return db.progress.mock.calls.filter(([r]) => r.query.includes("FinalizeMatchProfile"));
}

test.each([
  ["duplicate slot", [pendingFriendly, pendingFriendly]],
  ["malformed entry", [null, pendingFriendly]],
  ["different opponent", [{ ...pendingFriendly, opponentTeamId: "someone-else" }]],
  [
    "wrong played opponent",
    [{ ...pendingFriendly, status: "played", opponentTeamId: "someone-else" }],
  ],
] as const)(
  "full time preserves weekly records on %s and leaves the match recoverable",
  async (_, claims) => {
    weeklyMatch(claims);
    await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
    expect(claimWrites()).toHaveLength(0);
    expect(db.complete).not.toHaveBeenCalled();
  },
);

test.each([
  { initiatorFriendlySlot: 0 },
  { initiatorFriendlySlot: 6 },
  { initiatorFriendlySlot: 1.5 },
  { initiatorFriendlySlot: null },
  { initiatorFriendlyWeek: null },
  { initiatorFriendlyWeek: "2026-12-28" },
  { initiatorTeamId: "another" },
])("an invalid Friendly fixture cannot settle a slot (%j)", async (fields) => {
  weeklyMatch([pendingFriendly]);
  db.match.mockResolvedValue({
    data: { ...fixture, initiatorFriendlyWeek: friendlyWeek, initiatorFriendlySlot: 1, ...fields },
  });
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  expect(claimWrites()).toHaveLength(0);
  expect(db.complete).not.toHaveBeenCalled();
});

test("full time marks only the verified slot played using the original JSON as its condition", async () => {
  const prior = { ...pendingFriendly, status: "played", extension: "keep" };
  const last = { ...pendingFriendly, slot: 2 };
  const profile = weeklyMatch([prior, last]);
  db.match.mockResolvedValue({
    data: { ...fixture, initiatorFriendlyWeek: friendlyWeek, initiatorFriendlySlot: 2 },
  });
  await handler(event);
  expect(claimWrites()).toHaveLength(1);
  const { input, condition } = claimWrites()[0][0].variables;
  const raw = z
    .object({ friendlyMatchClaimsJson: z.string() })
    .parse(input).friendlyMatchClaimsJson;
  expect(JSON.parse(raw)).toEqual([prior, { ...last, status: "played" }]);
  expect({ condition }).toMatchObject({
    condition: {
      and: [
        { friendlyMatchGmtWeek: { eq: friendlyWeek } },
        { friendlyMatchClaimsJson: { eq: profile.friendlyMatchClaimsJson } },
      ],
    },
  });
  expect(db.complete).toHaveBeenCalledTimes(1);
});

test.each(["played", "wrong club", "damaged", "new week", "unchanged"])(
  "Friendly completion rechecks the full record after an uncertain write (%s)",
  async (outcome) => {
    const profile = weeklyMatch([pendingFriendly]);
    const original = db.progress.getMockImplementation();
    if (!original) {
      throw new Error("Missing progress mock.");
    }
    db.progress.mockImplementation(async (request) => {
      if (!request.query.includes("FinalizeMatchProfile")) {
        return original(request);
      }
      if (outcome === "new week") {
        profile.friendlyMatchGmtWeek = "2026-12-28";
      } else if (outcome !== "unchanged") {
        const played = {
          ...pendingFriendly,
          status: "played",
          opponentTeamId: outcome === "wrong club" ? "another" : pendingFriendly.opponentTeamId,
        };
        profile.friendlyMatchClaimsJson = JSON.stringify(
          outcome === "damaged" ? [played, null] : [played],
        );
      }
      return { errors: [{ message: "write conflict" }] };
    });
    if (outcome === "played" || outcome === "new week") {
      await handler(event);
      expect(db.complete).toHaveBeenCalledTimes(1);
    } else {
      await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
      expect(db.complete).not.toHaveBeenCalled();
    }
    expect(claimWrites()).toHaveLength(outcome === "unchanged" ? 3 : 1);
  },
);

test("a delayed Sunday result cannot mark Monday’s slot with the same number played", async () => {
  weeklyMatch([pendingFriendly], "2026-12-28");
  await handler(event);
  expect(claimWrites()).toHaveLength(0);
  expect(db.complete).toHaveBeenCalledTimes(1);
});

test("full-time recovery waits for both human owners before publishing the score", async () => {
  const { match, saved } = persistedMatch();
  db.complete.mockImplementationOnce(async (_fixture, _ids, score) => {
    Object.assign(match, score, { status: "completed" });
    throw new Error("reply lost");
  });
  await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
  expect(saved.status).toBe("live");
  db.profile.mockResolvedValueOnce({ data: null });
  await expect(handler(event)).rejects.toMatchObject({ name: "PostMatchRecoveryError" });
  expect(saved.status).toBe("live");
  expect(db.publish.mock.calls.some(([item]) => item.sequence === 4)).toBe(false);
  await handler(event);
  expect(saved.status).toBe("completed");
  expect(db.publish.mock.calls.at(-1)?.[0].owners).toEqual(["home", "away"]);
  expect(db.complete).toHaveBeenCalledTimes(1);
});

test.each(["missing", "wrong club", "transport"])(
  "a scheduled bot requires a verified generated team before kick-off (%s)",
  async (problem) => {
    botFixture(false);
    if (problem === "transport") {
      db.bot.mockRejectedValueOnce(new Error("offline"));
    } else {
      db.bot.mockResolvedValueOnce({
        data:
          problem === "missing"
            ? null
            : { id: "other", roster: generateBotRosterFromHumanBounds([], 1) },
      });
    }
    await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
    expect(db.create).not.toHaveBeenCalled();
    expect(db.complete).not.toHaveBeenCalled();
  },
);

function ownerRead(ids: Array<string>, away = "away") {
  return {
    Responses: ids.map((id) => ({
      Item: { id: { S: id }, owner: { S: id === "away" ? away : id } },
    })),
  };
}

test("unrelated stored owner stops settlement and event delivery even when a projected username matches", async () => {
  persistedMatch();
  db.owners.mockImplementation(async (ids) => ownerRead(ids, "elsewhere::away"));
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  expect(db.invoke).not.toHaveBeenCalled();
  expect(db.create).not.toHaveBeenCalled();
  expect(db.publish).not.toHaveBeenCalled();
});

test.each(["away", "manager", "away::manager"])(
  "every live event retains exactly the two stored owners with a projected value of %s",
  async (owner) => {
    db.owners.mockImplementation(async (ids) => ownerRead(ids, "away::manager"));
    persistedMatch();
    db.profile.mockImplementation(({ id }: { id: string }) => ({
      data: { ...clubProfile(id), owner: id === "away" ? owner : id },
    }));
    await handler(event);
    expect(db.publish.mock.calls.length).toBeGreaterThan(1);
    for (const [update] of db.publish.mock.calls) {
      expect(update.owners).toEqual(["home", "away::manager"]);
    }
  },
);

test("a mixed Cup match publishes, records history and releases only the manager club", async () => {
  botFixture(false);
  db.owners.mockImplementation(async (ids) => ownerRead(ids, "away::manager"));
  db.profile.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({
    data: { ...clubProfile("away"), owner: "away::manager" },
  });
  await handler(event);
  expect(db.history).toHaveBeenCalledTimes(1);
  expect(db.history.mock.calls[0][1]).toBe("away");
  expect(db.publish).toHaveBeenCalled();
  for (const [update] of db.publish.mock.calls) {
    expect(update.owners).toEqual(["away::manager"]);
  }
  expect(db.complete).toHaveBeenCalledWith(
    expect.anything(),
    ["away"],
    expect.objectContaining({ homeIsBot: true, awayIsBot: false }),
  );
});

test("a reversed checkpoint cannot attach a score to the wrong clubs", async () => {
  const { saved } = persistedMatch();
  db.report.mockRejectedValueOnce(new Error("interrupted"));
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  const state = z
    .looseObject({ teams: z.array(z.unknown()) })
    .parse(JSON.parse(saved.currentStateJson ?? "{}"));
  state.teams.reverse();
  saved.currentStateJson = JSON.stringify(state);
  await expect(handler(event)).rejects.toMatchObject({ name: MATCH_WORKER_RETRY_ERROR });
  expect(db.complete).not.toHaveBeenCalled();
  expect(db.history).not.toHaveBeenCalled();
});

test("a human club temporarily managed by a robot keeps its own players", async () => {
  db.match.mockResolvedValue({ data: { ...fixture, competitionType: "league", homeIsBot: true } });
  db.profile.mockImplementation(({ id }: { id: string }) => ({
    data: clubProfile(id, id === "home"),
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
    db.bot.mockResolvedValue({ data: { id: "home", roster } });
    await expect(handler(event)).rejects.toThrow(/bot roster/i);
    expect(db.create).not.toHaveBeenCalled();
    expect(db.complete).not.toHaveBeenCalled();
  },
);

test("resuming an older bot match repairs only the empty identities and slots and preserves live progress", async () => {
  botFixture(false);
  const started = {
    ...liveSession,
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
  expect(db.bot).toHaveBeenCalledTimes(2);
});

test("resuming a valid match keeps the checkpoint even if a bot roster is unavailable", async () => {
  botFixture();
  await handler(event);
  const [session] = db.create.mock.calls[0];
  const saved = JSON.parse(session.currentStateJson);
  saved.teams[0].players[0].position.x = 18;
  db.bot.mockClear().mockRejectedValue(new Error("should not re-read rosters"));
  db.session.mockReset().mockResolvedValue({
    data: { ...liveSession, ...session, currentStateJson: JSON.stringify(saved) },
  });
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
      ...liveSession,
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
  expect(writes[2].Update?.ExpressionAttributeValues?.[":homeDelta"].N).toBe("5");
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
      ...liveSession,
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
