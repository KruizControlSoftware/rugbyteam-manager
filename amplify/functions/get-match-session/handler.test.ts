import type { readTogether } from "../shared/read-together";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { attributes } from "../shared/match-admission";
import { handler as read } from "./handler";
import { handler as send } from "../submit-match-command/handler";

const db = vi.hoisted(() => ({
  session: vi.fn(),
  match: vi.fn(),
  profile: vi.fn(),
  control: vi.fn<typeof readTogether>(),
  submit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  notify: vi.fn(),
  previousCommand: vi.fn(),
  commands: vi.fn(),
}));
vi.mock(import("../shared/read-together"), () => ({ readTogether: db.control }));
vi.mock("../shared/onboarding-store", async (original) => ({
  ...(await original<object>()),
  commit: db.submit,
  read: db.previousCommand,
  table: (name: string) => name,
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/get-match-session", () => ({ env: {} }));
vi.mock("$amplify/env/submit-match-command", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      Match: { get: db.match },
      ManagerProfile: { get: db.profile },
      MatchSession: { get: db.session },
      MatchCommand: {
        update: db.notify,
        listMatchCommandsByMatchAndTime: db.commands,
      },
    },
  }),
}));
const game = {
  get liveStartedAtIso() {
    return new Date(Date.now() - 1000).toISOString();
  },
  homeTeamId: "home",
  awayTeamId: "away",
  status: "live",
};
const plan = ["away", "home", "away"];
const session = {
  status: "live",
  tryWinnersJson: JSON.stringify(plan),
  initialStateJson: JSON.stringify({
    teams: [{ teamId: "home", private: "private-roster" }, { teamId: "away" }],
  }),
};
function request(sub: string, id: string) {
  return {
    identity: { sub },
    arguments: {
      matchId: "fixture",
      managerProfileId: id,
      commandId: "test-command",
      commandType: "strategy",
      payload: JSON.stringify({ switchId: "wideTempo", enabled: true }),
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  db.control.mockImplementation(async ([{ id }]) => [
    { id: { S: id }, owner: { S: id + "::account" } },
  ]);
  db.profile.mockImplementation(async ({ id }) => ({
    data: { id, owner: id + "::account", training: "private-training" },
  }));
  db.match.mockResolvedValue({ data: game });
  db.session.mockResolvedValue({ data: { ...session, eventSequence: 0 } });
  db.notify.mockResolvedValue({ data: {} });
  db.commands.mockResolvedValue({ data: [] });
});

test.each([0, 1, 2, 3, 4])(
  "only published tries reach each participant at checkpoint %i",
  async (eventSequence) => {
    db.session.mockResolvedValue({ data: { ...session, eventSequence } });
    for (const id of ["home", "away"]) {
      const response = await read(request(id, id));
      expect(response.winners).toBe(JSON.stringify(plan.slice(0, eventSequence)));
      expect(JSON.stringify(response)).not.toContain("private-");
    }
  },
);

test.each([
  ["other", "home"],
  ["home", "away"],
  ["other", "other"],
  ["", "home"],
  ["home::account", "home"],
])("separate manager %s cannot use %s to read or submit", async (sub, id) => {
  const input = request(sub, id);
  await expect(read(input)).rejects.toThrow();
  await expect(send(input)).rejects.toThrow();
  expect(db.submit).not.toHaveBeenCalled();
  expect(db.commands).not.toHaveBeenCalled();
});
const watchKickoff = Date.parse("2026-12-29T19:00:00Z");
const watchFixture = {
  ...game,
  id: "fixture",
  status: "live",
  matchDateGmt: "2026-12-29",
  matchTimeGmt: "19:00",
  liveStartedAtIso: new Date(watchKickoff).toISOString(),
};

function watch(commandId: string, open: boolean, sequence: number) {
  const input = request("home", "home");
  input.arguments = {
    ...input.arguments,
    commandType: "watch",
    commandId,
    payload: JSON.stringify({ open, sequence }),
  };
  return input;
}

function rememberVisits() {
  let row: ReturnType<typeof attributes> | undefined;
  db.previousCommand.mockImplementation(async () => row);
  db.submit.mockImplementation(async ([item]) => {
    row = item.Put?.Item;
  });
}

test("Watch requires ownership and a scheduled or live match within the viewing window", async () => {
  const input = watch("window-1", true, 1);
  db.match.mockResolvedValue({ data: { ...watchFixture, status: "scheduled" } });
  const clock = vi.spyOn(Date, "now").mockReturnValue(watchKickoff - 10_001);
  try {
    await expect(send(input)).rejects.toThrow("not available");
    clock.mockReturnValue(watchKickoff - 10_000);
    await expect(send({ ...input, identity: { sub: "other" } })).rejects.toThrow("Not authorized");
    await expect(send(watch("window-1", true, -1))).rejects.toThrow();
    expect(db.submit).not.toHaveBeenCalled();
    await expect(send(input)).resolves.toMatchObject({ accepted: true, attending: true });
    const items = db.submit.mock.calls[0][0];
    expect(items).toHaveLength(1);
    expect(items[0].Put?.ConditionExpression).toBe("attribute_not_exists(id)");
    expect(items[0].Put?.Item).toEqual({
      id: { S: "watch:" + JSON.stringify(["fixture", "home", watchKickoff]) },
      watchRevision: { N: "1" },
      visits: { S: expect.any(String) },
      expiresAt: { N: expect.any(String) },
    });
    db.match.mockResolvedValue({ data: watchFixture });
    clock.mockReturnValue(watchKickoff + 240_000);
    await expect(send(input)).rejects.toThrow("not available");
    db.match.mockResolvedValue({ data: { ...watchFixture, status: "completed" } });
    await expect(send(input)).rejects.toThrow("cannot issue");
    expect(db.submit).toHaveBeenCalledTimes(1);
    expect(db.notify).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

test("late entry, two tabs, a delayed heartbeat and re-entry do not alter tactics or start cooldown", async () => {
  db.match.mockResolvedValue({ data: watchFixture });
  const clock = vi.spyOn(Date, "now").mockReturnValue(watchKickoff + 65_000);
  rememberVisits();
  try {
    const saved = stored("prior", true, "home", 55);
    db.commands.mockResolvedValue({ data: [saved] });
    const before = await read(request("home", "home"));
    expect(before.managerStrategy).toHaveLength(1);
    await expect(send(watch("window-1", true, 1))).resolves.toMatchObject({ attending: true });
    db.submit.mockRejectedValueOnce(
      Object.assign(new Error("conflict"), { name: "TransactionCanceledException" }),
    );
    await expect(send(watch("window-2", true, 1))).resolves.toMatchObject({ attending: true });
    clock.mockReturnValue(watchKickoff + 70_000);
    await expect(send(watch("window-1", false, 3))).resolves.toMatchObject({ attending: true });
    await expect(send(watch("window-2", false, 2))).resolves.toMatchObject({ attending: false });
    await expect(send(watch("window-1", true, 2))).resolves.toMatchObject({ attending: false });
    await expect(send(watch("window-3", true, 1))).resolves.toMatchObject({ attending: true });
    const after = await read(request("home", "home"));
    expect(after.managerStrategy).toEqual(before.managerStrategy);
    expect(after.instructionAt).toEqual(before.instructionAt);
    for (const [items] of db.submit.mock.calls) {
      expect(items).toHaveLength(1);
      expect(items[0].Put?.TableName).toBe("MatchCommand");
      expect(items[0].Put?.Item).not.toHaveProperty("matchId");
    }
    expect(db.notify).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

test("a missed close expires unless the viewer renews, and an out-of-order opening cannot undo a close", async () => {
  db.match.mockResolvedValue({ data: watchFixture });
  const clock = vi.spyOn(Date, "now").mockReturnValue(watchKickoff);
  rememberVisits();
  try {
    await send(watch("window-1", false, 2));
    await expect(send(watch("window-1", true, 1))).resolves.toMatchObject({ attending: false });
    await send(watch("window-2", true, 1));
    clock.mockReturnValue(watchKickoff + 30_000);
    await send(watch("window-2", true, 2));
    clock.mockReturnValue(watchKickoff + 46_000);
    await expect(send(watch("window-1", false, 2))).resolves.toMatchObject({ attending: true });
    clock.mockReturnValue(watchKickoff + 75_000);
    await expect(send(watch("window-1", false, 2))).resolves.toMatchObject({ attending: false });
  } finally {
    clock.mockRestore();
  }
});

test.each(["attendedWithVacancies", "vacanciesAtKickoff"])(
  "only the affected manager sees the vacancy warning for %s",
  async (flag) => {
    db.session.mockResolvedValue({
      data: {
        ...session,
        initialStateJson: JSON.stringify({
          teams: [{ teamId: "home", [flag]: true }, { teamId: "away" }],
        }),
      },
    });
    expect((await read(request("home", "home"))).lineupWarning).toBe(true);
    expect((await read(request("away", "away"))).lineupWarning).toBe(false);
    db.match.mockResolvedValue({ data: { ...game, status: "completed" } });
    expect((await read(request("home", "home"))).lineupWarning).toBe(false);
  },
);

test("admission without a worker session keeps the clock and reports starting", async () => {
  db.session.mockResolvedValueOnce({ data: null });
  const result = await read(request("home", "home"));
  expect(result.status).toBe("starting");
  expect(Date.parse(result.startedAtIso)).toBeGreaterThan(0);
});

test("only the correct live team can submit a command", async () => {
  await expect(send(request("home", "home"))).resolves.toMatchObject({ accepted: true });
  db.match.mockResolvedValue({ data: { ...game, awayIsBot: true } });
  await expect(send(request("away", "away"))).rejects.toThrow();
  db.match.mockResolvedValue({
    data: { ...game, status: "completed", homeScore: 5, awayScore: 10 },
  });
  await expect(send(request("home", "home"))).rejects.toThrow();
  expect(db.submit).toHaveBeenCalledTimes(1);
  expect((await read(request("away", "away"))).status).toBe("completed");
});
test.each([
  { eventSequence: -1 },
  { eventSequence: 99 },
  { eventSequence: 1, tryWinnersJson: "bad" },
  { eventSequence: 1, tryWinnersJson: '["unknown"]' },
])("invalid commentary fails closed %j", async (fields) => {
  db.session.mockResolvedValue({ data: { ...session, ...fields } });
  expect((await read(request("home", "home"))).winners).toBe("[]");
});

function stored(id: string, enabled: boolean, team = "home", time = 0) {
  return {
    id,
    managerProfileId: team,
    matchId: "fixture",
    commandType: "strategy",
    submittedAtIso: new Date(Date.parse("2026-12-27T16:00:00Z") + time).toISOString(),
    payload: JSON.stringify({ switchId: "wideTempo", enabled, extra: "private-command" }),
  };
}

const checkpoint = {
  ...session,
  currentStateJson: JSON.stringify({
    matchId: "fixture",
    teams: [
      {
        teamId: "home",
        managerStrategy: [
          { switchId: "territoryKick", enabled: false, extra: "private-details" },
          { switchId: "wideTempo", enabled: true },
          { switchId: "unknown", enabled: true },
          { switchId: "benchImpact", enabled: "false" },
        ],
      },
      { teamId: "away", managerStrategy: [{ switchId: "pickAndGo", enabled: false }] },
    ],
    appliedCommandIds: ["private-previous"],
  }),
};

test("a reconnect returns only each manager's switches and catches accepted commands before a checkpoint", async () => {
  db.session.mockResolvedValue({ data: checkpoint });
  db.commands.mockImplementation(({ nextToken }: { nextToken?: string }) =>
    nextToken
      ? {
          data: [
            stored("private-earlier", true, "home", 10),
            stored("private-other-team", true, "away", 50),
            { ...stored("private-other-match", true, "home", 50), matchId: "unrelated" },
            { ...stored("private-instruction", true, "home", 55), commandType: "replacement" },
            { ...stored("private-malformed", true, "home", 60), payload: "invalid" },
          ],
        }
      : { data: [stored("private-later", false, "home", 20)], nextToken: "more" },
  );
  const home = await read(request("home", "home"));
  const away = await read(request("away", "away"));
  expect(db.commands).toHaveBeenCalledTimes(4);
  expect(db.commands).toHaveBeenCalledWith(
    expect.objectContaining({
      matchId: "fixture",
      filter: { managerProfileId: { eq: "home" }, commandType: { eq: "strategy" } },
    }),
    expect.anything(),
  );
  expect(home.managerStrategy).toEqual([
    { switchId: "territoryKick", enabled: false },
    { switchId: "wideTempo", enabled: false, version: expect.any(String) },
  ]);
  expect(away.managerStrategy).toEqual([
    { switchId: "pickAndGo", enabled: false },
    { switchId: "wideTempo", enabled: true, version: expect.any(String) },
  ]);
  expect(JSON.stringify([home, away])).not.toContain("private-");
});

test("the away manager is charged only against the away team's available space", async () => {
  await expect(send(request("away", "away"))).resolves.toMatchObject({ accepted: true });
  const update = db.submit.mock.calls[0][0][1].Update;
  expect(update?.ExpressionAttributeNames?.["#bytes"]).toBe("awayCommandBytesLeft");
  expect(Number(update?.ExpressionAttributeValues?.[":cost"]?.N)).toBeGreaterThan(0);
});

test("a newer saved switch wins over an older command page and a duplicate returns the original receipt", async () => {
  const input = request("home", "home");
  const receipt = await send(input);
  const command = db.submit.mock.calls[0][0][0].Put?.Item;
  expect(receipt.tactic).toEqual({
    switchId: "wideTempo",
    enabled: true,
    version: expect.any(String),
  });
  db.session.mockResolvedValue({
    data: {
      ...session,
      currentStateJson: {
        matchId: "fixture",
        teams: [{ teamId: "home", managerStrategy: [receipt.tactic] }],
      },
    },
  });
  db.commands.mockResolvedValue({
    data: [{ ...stored("earlier", false), submittedAtIso: "2020-01-01T00:00:00.000Z" }],
  });
  expect((await read(input)).managerStrategy).toEqual([receipt.tactic]);
  db.submit.mockRejectedValueOnce(new Error("duplicate"));
  db.previousCommand.mockResolvedValue(command);
  input.arguments.payload = JSON.stringify({ switchId: "wideTempo", enabled: false });
  expect(await send(input)).toMatchObject({ duplicate: true, tactic: receipt.tactic });
  expect(db.notify).toHaveBeenCalledTimes(1);
});

test("a lost response recovers the original stored setting instead of the resubmitted value", async () => {
  db.submit.mockRejectedValueOnce(new Error("write interrupted"));
  db.previousCommand.mockResolvedValueOnce(attributes(stored("test-command", false)));
  expect(await send(request("home", "home"))).toMatchObject({
    accepted: true,
    duplicate: true,
    tactic: { switchId: "wideTempo", enabled: false },
  });
});

test("equal timestamps give the same answer regardless of command order", async () => {
  const rows = [stored("a", true), stored("b", false)];
  db.commands
    .mockResolvedValueOnce({ data: rows })
    .mockResolvedValueOnce({ data: [rows[1], rows[0]] });
  const first = await read(request("home", "home"));
  expect(first.managerStrategy).toHaveLength(1);
  expect((await read(request("home", "home"))).managerStrategy).toEqual(first.managerStrategy);
});

test("a failed page retains the last complete checkpoint and score for a retry", async () => {
  db.session.mockResolvedValue({ data: { ...checkpoint, homeTries: 1, eventSequence: 1 } });
  db.commands
    .mockResolvedValueOnce({ data: [stored("later", false)], nextToken: "second" })
    .mockResolvedValueOnce({ errors: [{ message: "offline" }] });
  const result = await read(request("home", "home"));
  expect(result).toMatchObject({
    tacticsAvailable: false,
    homeTries: 1,
    managerStrategy: [
      { switchId: "territoryKick", enabled: false },
      { switchId: "wideTempo", enabled: true },
    ],
  });
  expect((await read(request("home", "home"))).tacticsAvailable).toBe(true);
});

test("a completed match needs no index read and ignores a different fixture's checkpoint", async () => {
  db.session.mockResolvedValue({
    data: {
      ...checkpoint,
      currentStateJson: checkpoint.currentStateJson.replace("fixture", "unrelated"),
    },
  });
  db.match.mockResolvedValue({ data: { ...game, status: "completed" } });
  expect((await read(request("home", "home"))).managerStrategy).toEqual([]);
  expect(db.commands).not.toHaveBeenCalled();
});

test.each([
  "{}",
  "not json",
  '{"switchId":"__proto__","enabled":true}',
  '{"switchId":"wideTempo","enabled":"false"}',
])("malformed strategy %s is rejected before recording", async (payload) => {
  const input = request("home", "home");
  input.arguments.payload = payload;
  await expect(send(input)).rejects.toThrow("valid tactical switch");
  expect(db.submit).not.toHaveBeenCalled();
});

test("the command and per-side cooldown are committed together, with an inclusive 15-second boundary", async () => {
  for (const id of ["home", "away"]) {
    await send(request(id, id));
    const transaction = db.submit.mock.calls.at(-1)?.[0];
    const update = transaction?.[1].Update;
    expect(update?.ExpressionAttributeNames?.["#last"]).toBe(id + "InstructionAt");
    expect(update?.ConditionExpression).toContain(
      "attribute_not_exists(#last) OR #last <= :cutoff",
    );
    expect(update?.UpdateExpression).toContain("#last = :now");
    const values = update?.ExpressionAttributeValues;
    expect(values?.[":now"]).toEqual(transaction?.[0].Put?.Item?.submittedAtIso);
    expect(Date.parse(values?.[":now"].S ?? "") - Date.parse(values?.[":cutoff"].S ?? "")).toBe(
      15_000,
    );
  }
  db.submit.mockRejectedValueOnce(new Error("cooldown"));
  await expect(send(request("home", "home"))).rejects.toThrow("Could not accept");
  expect(db.notify).toHaveBeenCalledTimes(2);
});

test("reopening the match restores only the manager's cooldown", async () => {
  const homeInstructionAt = "2026-12-27T16:00:00.000Z";
  const awayInstructionAt = "2026-12-27T16:00:01.000Z";
  db.session.mockResolvedValue({ data: { ...session, homeInstructionAt, awayInstructionAt } });
  expect(await read(request("home", "home"))).toMatchObject({
    canManage: true,
    instructionAt: homeInstructionAt,
  });
  expect(await read(request("away", "away"))).toMatchObject({
    canManage: true,
    instructionAt: awayInstructionAt,
  });
  db.match.mockResolvedValue({ data: { ...game, homeIsBot: true } });
  expect(await read(request("home", "home"))).toMatchObject({
    canManage: false,
    instructionAt: null,
  });
});

test.each(["home", "home::account"])(
  "session and Watch use only stored control fields with owner %s",
  async (owner) => {
    db.control.mockResolvedValue([{ id: { S: "home" }, owner: { S: owner } }]);
    db.match.mockResolvedValue({ data: watchFixture });
    const clock = vi.spyOn(Date, "now").mockReturnValue(watchKickoff);
    try {
      await expect(read(request("home", "home"))).resolves.toMatchObject({ matchId: "fixture" });
      await expect(send(watch("window-1", true, 1))).resolves.toMatchObject({ accepted: true });
      expect(db.control).toHaveBeenCalledTimes(2);
      expect(db.control).toHaveBeenCalledWith([
        {
          model: "ManagerProfile",
          id: "home",
          fields: ["id", "owner", "deletionDate", "deletionStartedAt"],
        },
      ]);
    } finally {
      clock.mockRestore();
    }
  },
);

test("a projected name cannot authorize a different stored owner or restore a deleting team's control", async () => {
  db.control.mockResolvedValue([{ id: { S: "home" }, owner: { S: "away::home" } }]);
  await expect(read(request("home", "home"))).rejects.toThrow("Not authorized");
  await expect(send(watch("window-1", true, 1))).rejects.toThrow("Not authorized");
  db.control.mockResolvedValue([
    { id: { S: "home" }, owner: { S: "home::account" }, deletionDate: { S: "2027-01-31" } },
  ]);
  await expect(send(request("home", "home"))).rejects.toThrow("cannot issue");
  expect(db.submit).not.toHaveBeenCalled();
});
