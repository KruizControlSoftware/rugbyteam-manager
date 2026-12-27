import { afterEach, expect, test, vi } from "vite-plus/test";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { applyDuePreferredMatchTime } from "../shared/apply-due-preferred-match-time";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { handler } from "./handler";

const mock = vi.hoisted(() => ({
  profile: vi.fn(),
  fixtures: vi.fn(),
  read: vi.fn(),
  away: vi.fn(),
  reserve: vi.fn(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  settle: vi.fn(),
  start: vi.fn(),
}));

vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/daily-match-dispatcher", () => ({
  env: { MATCH_SIMULATOR_STATE_MACHINE_ARN: "test", DAILY_NEGLECT_DECAY_FUNCTION_NAME: "daily" },
}));
vi.mock("../shared/match-admission", () => ({ admitFixture: mock.reserve }));
vi.mock(import("../shared/onboarding-store"), async (original) => ({
  ...(await original()),
  commit: mock.commit,
  read: mock.read,
}));
vi.mock("../shared/start-ad-hoc-match", () => ({ startMatchWorkflow: mock.start }));
vi.mock("@aws-sdk/client-lambda", () => ({
  LambdaClient: class {
    send = mock.settle;
  },
  InvokeCommand: class {
    constructor(public input: { Payload: Uint8Array }) {}
  },
}));
vi.mock("@aws-sdk/client-sfn", () => ({ SFNClient: class {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      ManagerProfile: { get: mock.profile },
      Match: {
        listMatchesByStatusAndDate: mock.fixtures,
        listMatchesByHomeTeamAndDate: async () => ({ data: [] }),
        listMatchesByAwayTeamAndDate: mock.away,
      },
    },
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

test("Monday rollover and dispatch honor the visiting manager's new time against a bot", async () => {
  for (const model of ["ManagerProfile", "Match", "ProfileDeletionRun"]) {
    vi.stubEnv("ONBOARDING_" + model, model);
  }
  const match = {
    id: "fixture",
    homeTeamId: "bot",
    homeIsBot: true,
    awayTeamId: "visitor",
    awayIsBot: false,
    status: "scheduled",
    matchDateGmt: "2026-12-28",
    matchTimeGmt: "19:00",
    updatedAt: "2026-12-01T00:00:00.000Z",
    competitionType: "league",
  };
  const profile = {
    id: "visitor",
    preferredMatchTimeGmt: "19:00",
    pendingPreferredMatchTimeGmt: "18:00",
    preferredMatchTimeEffectiveDateGmt: "2026-12-28",
  };
  mock.profile.mockResolvedValue({ data: profile });
  mock.away.mockResolvedValue({ data: [match] });
  mock.fixtures.mockImplementation(({ status }: { status: string }) => ({
    data: status === match.status ? [match] : [],
  }));
  mock.commit.mockImplementation(async (items) => {
    const kickoff = items.find((item) => item.Update?.TableName === "Match")?.Update;
    expect(kickoff?.Key?.id.S).toBe(match.id);
    match.matchTimeGmt = kickoff?.ExpressionAttributeValues?.[":time"].S ?? "";
    const change = items.find((item) => item.Update?.TableName === "ManagerProfile")?.Update;
    for (const [alias, field] of Object.entries(change?.ExpressionAttributeNames ?? {})) {
      if (alias.startsWith("#c")) {
        const value = change?.ExpressionAttributeValues?.[alias.replace("#c", ":v")];
        Object.assign(profile, { [field]: value?.S ?? value?.N ?? null });
      }
    }
  });
  mock.reserve.mockResolvedValue(true);
  mock.settle.mockResolvedValue({ StatusCode: 200 });
  const client = generateClient<Schema>();
  const preference = {
    id: profile.id,
    owner: "visitor",
    revision: 0,
    pending: "18:00",
    effective: "2026-12-28",
  };
  await applyDuePreferredMatchTime(client, preference, "2026-12-21", "2026-12-27");
  expect(mock.commit).not.toHaveBeenCalled();
  await applyDuePreferredMatchTime(client, preference, "2026-12-28", "2026-12-28");
  expect(mock.away).toHaveBeenCalledWith(
    expect.objectContaining({ awayTeamId: profile.id, matchDateGmt: { ge: "2026-12-28" } }),
  );
  expect(match.matchTimeGmt).toBe("18:00");
  expect(profile.pendingPreferredMatchTimeGmt).toBeNull();

  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-28T17:00:00Z"));
  expect(await handler()).toEqual({ dispatchedCount: 0 });
  expect(mock.settle).not.toHaveBeenCalled();
  vi.setSystemTime(new Date("2026-12-28T18:00:00Z"));
  expect(await handler()).toEqual({ dispatchedCount: 1 });
  expect(mock.reserve).toHaveBeenCalledWith(
    expect.objectContaining({ id: match.id, matchTimeGmt: "18:00" }),
    ["visitor"],
    new Date("2026-12-28T18:00:00Z"),
  );
  expect(mock.start).toHaveBeenCalledTimes(1);
});

test("the hourly dispatcher reuses a recent start and later recovers an abandoned worker", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const started = new Date("2026-12-27T14:59:55Z");
  const live = {
    id: "friendly",
    status: "live",
    homeTeamId: "home",
    awayTeamId: "away",
    liveStartedAtIso: started.toISOString(),
  };
  const due = {
    id: "cup",
    competitionType: "cup",
    status: "scheduled",
    homeTeamId: "away",
    awayTeamId: "bot",
    awayIsBot: true,
    matchDateGmt: "2026-12-27",
    matchTimeGmt: "15:00",
  };
  mock.fixtures.mockImplementation(({ status }: { status: string }) => ({
    data: status === "live" ? [live] : [due],
  }));
  mock.profile.mockImplementation(({ id }: { id: string }) => ({ data: { id } }));
  vi.setSystemTime(new Date("2026-12-27T15:00:00Z"));
  expect(await handler()).toEqual({ dispatchedCount: 1 });
  expect(mock.start).toHaveBeenLastCalledWith(expect.anything(), "test", live.id, started);
  const later = new Date("2026-12-27T16:00:00Z");
  vi.setSystemTime(later);
  await handler();
  expect(mock.start).toHaveBeenLastCalledWith(expect.anything(), "test", live.id, later);
  expect(mock.reserve).not.toHaveBeenCalled();
});

const today = "2026-12-24";
const now = new Date(today + "T16:00:00Z");
function game(id: string) {
  return {
    id,
    status: "scheduled",
    competitionType: "league",
    homeTeamId: id + "-home",
    awayTeamId: id + "-away",
    homeIsBot: false,
    awayIsBot: true,
    matchDateGmt: today,
    matchTimeGmt: "16:00",
    liveStartedAtIso: null as string | null,
  };
}
function arrange(games: Array<ReturnType<typeof game>>) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  mock.fixtures.mockImplementation(({ status }: { status: string }) => ({
    data: games.filter((match) => match.status === status),
  }));
  mock.profile.mockImplementation(({ id }: { id: string }) => ({
    data: id.endsWith("-home") ? { id } : null,
  }));
  mock.settle.mockResolvedValue({ StatusCode: 200 });
  mock.reserve.mockResolvedValue(true);
  mock.start.mockResolvedValue(undefined);
}

function request(command: { input: { Payload: Uint8Array } }) {
  const data: unknown = JSON.parse(new TextDecoder().decode(command.input.Payload));
  if (!data || typeof data !== "object" || !("matchId" in data)) {
    throw new Error("Missing match on settlement request.");
  }
  return data;
}

test.each(["league", "cup"])(
  "an overdue %s keeps its original date and starts on the recovery clock",
  async (competitionType) => {
    const overdue = {
      ...game("late"),
      competitionType,
      matchDateGmt: "2026-12-23",
      matchTimeGmt: "23:00",
    };
    arrange([overdue, { ...game("future"), matchTimeGmt: "17:00" }]);
    await expect(handler()).resolves.toEqual({ dispatchedCount: 1 });
    expect(mock.settle).toHaveBeenCalledTimes(1);
    expect(request(mock.settle.mock.calls[0][0])).toEqual({
      managerProfileId: overdue.homeTeamId,
      matchId: overdue.id,
      trigger: "pre-match",
    });
    expect(mock.settle).toHaveBeenCalledBefore(mock.reserve);
    expect(mock.reserve).toHaveBeenCalledWith(
      expect.objectContaining({
        id: overdue.id,
        matchDateGmt: overdue.matchDateGmt,
        matchTimeGmt: "23:00",
      }),
      [overdue.homeTeamId],
      now,
    );
    expect(mock.start).toHaveBeenCalledWith(expect.anything(), "test", overdue.id, now);
  },
);

test("an overdue early fixture still waits until full time for settlement", async () => {
  arrange([{ ...game("morning"), matchDateGmt: "2026-12-23", matchTimeGmt: "15:00" }]);
  await expect(handler()).resolves.toEqual({ dispatchedCount: 1 });
  expect(mock.settle).not.toHaveBeenCalled();
  expect(mock.reserve).toHaveBeenCalledTimes(1);
});

test.each([
  "profile",
  "profile-transport",
  "settlement",
  "unconfirmed",
  "invoke",
  "admission",
  "start",
])(
  "a %s failure is reported after unrelated fixtures and live recoveries start",
  async (failure) => {
    const broken = { ...game("broken"), matchDateGmt: "2026-12-23" };
    const other = game("other");
    const live = { ...game("live"), status: "live", liveStartedAtIso: now.toISOString() };
    arrange([other, broken, live]);
    if (failure === "profile" || failure === "profile-transport") {
      mock.profile.mockImplementation(async ({ id }: { id: string }) => {
        if (id !== broken.homeTeamId) {
          return { data: id.endsWith("-home") ? { id } : null };
        }
        if (failure === "profile-transport") {
          throw new Error("transport");
        }
        return { data: null, errors: [{ message: "profile unavailable" }] };
      });
    }
    mock.settle.mockImplementation(async (command: { input: { Payload: Uint8Array } }) => {
      if (request(command).matchId === broken.id) {
        if (failure === "invoke") {
          throw new Error("interrupted");
        }
        if (failure === "settlement") {
          return { StatusCode: 200, FunctionError: "Unhandled" };
        }
        if (failure === "unconfirmed") {
          return { StatusCode: 202 };
        }
      }
      return { StatusCode: 200 };
    });
    mock.reserve.mockImplementation(async ({ id }: { id: string }) => {
      if (failure === "admission" && id === broken.id) {
        throw new Error("reservation unavailable");
      }
      return true;
    });
    mock.start.mockImplementation(async (_client: unknown, _arn: string, id: string) => {
      if (failure === "start" && id === broken.id) {
        throw new Error("workflow unavailable");
      }
    });
    await expect(handler()).rejects.toThrow("failed for 1 fixture(s) after starting 2");
    expect(mock.start).toHaveBeenCalledWith(expect.anything(), "test", other.id, now);
    expect(mock.start).toHaveBeenCalledWith(expect.anything(), "test", live.id, now);
    expect(mock.start).toHaveBeenCalledTimes(failure === "start" ? 3 : 2);
    expect(mock.reserve).toHaveBeenCalledTimes(["start", "admission"].includes(failure) ? 2 : 1);
  },
);

test("a slow settlement does not hold up the queue or let a newer shared fixture jump ahead", async () => {
  const first = { ...game("old"), matchDateGmt: "2026-12-23", matchTimeGmt: "19:00" };
  const later = { ...first, id: "later", matchTimeGmt: "21:00" };
  const newest = { ...game("today"), awayTeamId: first.homeTeamId, awayIsBot: false };
  const others = Array.from({ length: 12 }, (_, i) => game("other-" + i));
  arrange([newest, later, first, first, ...others]);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  mock.settle.mockImplementationOnce(async () => {
    await pending;
    return { StatusCode: 200, FunctionError: "Unhandled" };
  });
  const running = handler();
  await vi.waitFor(() => expect(mock.start).toHaveBeenCalledTimes(others.length));
  expect(new Set(mock.start.mock.calls.map((call) => String(call[2])))).toEqual(
    new Set(others.map((m) => m.id)),
  );
  release();
  await expect(running).rejects.toThrow("failed for 1 fixture(s) after starting 12");
  expect(mock.settle).toHaveBeenCalledTimes(13);
  expect(request(mock.settle.mock.calls[0][0]).matchId).toBe(first.id);
  expect(mock.reserve).toHaveBeenCalledTimes(12);
});

test("a lost workflow acknowledgement recovers the live fixture without another reservation", async () => {
  const match = game("admitted");
  arrange([match]);
  const started = new Date(today + "T16:59:50Z");
  vi.setSystemTime(started);
  mock.reserve.mockImplementationOnce(async () => {
    match.status = "live";
    match.liveStartedAtIso = started.toISOString();
    return true;
  });
  mock.start.mockRejectedValueOnce(new Error("lost acknowledgement"));
  await expect(handler()).rejects.toThrow("failed for 1 fixture");
  vi.setSystemTime(new Date(today + "T17:00:00Z"));
  await expect(handler()).resolves.toEqual({ dispatchedCount: 1 });
  expect(mock.reserve).toHaveBeenCalledTimes(1);
  expect(mock.settle).toHaveBeenCalledTimes(1);
  expect(mock.start).toHaveBeenCalledTimes(2);
  expect(mock.start).toHaveBeenLastCalledWith(expect.anything(), "test", match.id, started);
});

test("live recovery survives a failed schedule lookup", async () => {
  const live = { ...game("resume"), status: "live", liveStartedAtIso: now.toISOString() };
  arrange([live]);
  mock.fixtures.mockImplementation(({ status }: { status: string }) =>
    status === "live" ? { data: [live] } : { data: [], errors: [{ message: "unavailable" }] },
  );
  await expect(handler()).rejects.toThrow("scheduled fixtures");
  expect(mock.start).toHaveBeenCalledWith(expect.anything(), "test", live.id, now);
});

test("dispatch cannot admit new fixtures without a complete busy-team list", async () => {
  arrange([game("held")]);
  mock.fixtures.mockRejectedValueOnce(new Error("no live index"));
  await expect(handler()).rejects.toThrow("check live matches");
  expect(mock.reserve).not.toHaveBeenCalled();
  expect(mock.settle).not.toHaveBeenCalled();
});

test("a previous-month fixture can only recover while still open for dispatch", async () => {
  const previous = { ...game("previous"), matchDateGmt: "2026-11-30" };
  arrange([previous]);
  vi.setSystemTime(new Date("2026-12-01T00:01:00Z"));
  const stored = {
    status: { S: "scheduled" },
    homeTeamId: { S: previous.homeTeamId },
    awayTeamId: { S: previous.awayTeamId },
    matchDateGmt: { S: previous.matchDateGmt },
    matchTimeGmt: { S: previous.matchTimeGmt },
  };
  mock.read.mockResolvedValueOnce({ ...stored, rolloverCleanup: { BOOL: true } });
  expect(await handler()).toEqual({ dispatchedCount: 0 });
  expect(mock.read).toHaveBeenCalledWith("Match", previous.id);
  expect(mock.settle).not.toHaveBeenCalled();
  expect(mock.reserve).not.toHaveBeenCalled();
  mock.read.mockResolvedValueOnce(stored);
  expect(await handler()).toEqual({ dispatchedCount: 1 });
});

test("one failed participant holds its own game while another live start also fails", async () => {
  const both = { ...game("both"), awayIsBot: false };
  const live = { ...game("resume"), status: "live", liveStartedAtIso: now.toISOString() };
  const unaffected = game("unaffected");
  arrange([both, live, unaffected]);
  mock.profile.mockImplementation(({ id }: { id: string }) => ({ data: { id } }));
  mock.settle.mockRejectedValueOnce(new Error("first club offline"));
  mock.start.mockRejectedValueOnce(new Error("workflow unavailable"));
  await expect(handler()).rejects.toThrow("failed for 2 fixture(s) after starting 1");
  expect(mock.settle).toHaveBeenCalledTimes(3);
  expect(mock.reserve).toHaveBeenCalledTimes(1);
  expect(mock.reserve).toHaveBeenCalledWith(
    expect.objectContaining({ id: unaffected.id }),
    expect.anything(),
    now,
  );
  expect(mock.start).toHaveBeenCalledWith(expect.anything(), "test", unaffected.id, now);
});

test.each([
  { deletionStartedAt: "2026-12-23T12:00:00Z" },
  { lastMonthlyRolloverMonth: "2027-01" },
  { preferredMatchTimeEffectiveDateGmt: today, pendingPreferredMatchTimeGmt: "17:00" },
])("an overdue fixture still respects profile fences %j", async (changes) => {
  const held = { ...game("held"), matchDateGmt: "2026-12-23" };
  arrange([held]);
  mock.profile.mockResolvedValue({ data: { id: held.homeTeamId, ...changes } });
  expect(await handler()).toEqual({ dispatchedCount: 0 });
  expect(mock.settle).not.toHaveBeenCalled();
  expect(mock.reserve).not.toHaveBeenCalled();
});

test("month-end recovery is scoped to the prior season and keeps the original kickoff while Monday is pending", async () => {
  const past = { ...game("old"), seasonMonth: "2027-01", matchDateGmt: "2027-01-31" };
  const current = {
    ...game("current"),
    seasonMonth: "2027-02",
    matchDateGmt: "2027-02-01",
    matchTimeGmt: "00:00",
  };
  const recovery = new Date("2027-02-01T00:02:00Z");
  arrange([past, current, { ...current, id: "new-live", status: "live", homeTeamId: "another" }]);
  vi.setSystemTime(recovery);
  mock.profile.mockImplementation(async ({ id }) => ({
    data:
      id === past.homeTeamId
        ? {
            id,
            lastMonthlyRolloverMonth: "2027-01",
            preferredMatchTimeEffectiveDateGmt: "2027-02-01",
            pendingPreferredMatchTimeGmt: "12:00",
          }
        : null,
  }));
  mock.read.mockResolvedValue({
    status: { S: "scheduled" },
    seasonMonth: { S: "2027-01" },
    homeTeamId: { S: past.homeTeamId },
    awayTeamId: { S: past.awayTeamId },
    matchDateGmt: { S: past.matchDateGmt },
    matchTimeGmt: { S: past.matchTimeGmt },
  });
  expect(await handler({ recoveryMonth: "2027-01" })).toEqual({ dispatchedCount: 1 });
  expect(mock.reserve).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: past.id, matchTimeGmt: "16:00" }),
    [past.homeTeamId],
    recovery,
  );
  expect(mock.start).toHaveBeenCalledExactlyOnceWith(expect.anything(), "test", past.id, recovery);
});

test("a current live reservation blocks recovery of an older game involving the same club", async () => {
  const past = { ...game("held"), seasonMonth: "2026-11", matchDateGmt: "2026-11-30" };
  arrange([past, { ...game("current"), homeTeamId: past.homeTeamId, status: "live" }]);
  expect(await handler({ recoveryMonth: "2026-11" })).toEqual({ dispatchedCount: 0 });
  expect(mock.start).not.toHaveBeenCalled();
  expect(mock.settle).not.toHaveBeenCalled();
});

test("a terminal repair requires a stored result from the prior month and never claims the team", async () => {
  arrange([]);
  const stored = {
    seasonMonth: { S: "2026-11" },
    status: { S: "completed" },
    homeScore: { N: "0" },
    awayScore: { N: "15" },
  };
  const request = { recoveryMonth: "2026-11", closeSessions: ["final", "final"] };
  for (const fields of [
    { seasonMonth: { S: "2026-12" } },
    { status: { S: "live" } },
    { awayScore: undefined },
  ]) {
    mock.read.mockResolvedValueOnce({ ...stored, ...fields });
    await expect(handler(request)).rejects.toThrow("failed for 1");
  }
  mock.read.mockResolvedValueOnce(stored);
  expect(await handler(request)).toEqual({ dispatchedCount: 1 });
  expect(mock.start).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    "test",
    "final",
    now,
    "finalize",
  );
  expect(mock.reserve).not.toHaveBeenCalled();
  expect(mock.settle).not.toHaveBeenCalled();
});

test.each([
  { recoveryMonth: "2026-10" },
  { recoveryMonth: "2026-12" },
  { closeSessions: ["id"] },
  { recoveryMonth: "2026-11", closeSessions: Array<string>(101).fill("a") },
])("invalid recovery request %# never runs a general dispatch", async (request) => {
  arrange([]);
  await expect(handler(request)).rejects.toThrow("Invalid monthly");
  expect(mock.fixtures).not.toHaveBeenCalled();
});
