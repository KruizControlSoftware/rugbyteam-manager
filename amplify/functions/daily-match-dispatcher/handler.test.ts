import { afterEach, expect, test, vi } from "vite-plus/test";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { applyDuePreferredMatchTime } from "../shared/apply-due-preferred-match-time";
import { handler } from "./handler";

const mock = vi.hoisted(() => ({
  profile: vi.fn(),
  fixtures: vi.fn(),
  away: vi.fn(),
  update: vi.fn(),
  graphql: vi.fn(),
  settle: vi.fn(),
  start: vi.fn(),
}));

vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/daily-match-dispatcher", () => ({
  env: { MATCH_SIMULATOR_STATE_MACHINE_ARN: "test" },
}));
vi.mock("../shared/start-ad-hoc-match", () => ({ startMatchWorkflow: mock.start }));
vi.mock("@aws-sdk/client-lambda", () => ({
  LambdaClient: class {
    send = mock.settle;
  },
  InvokeCommand: class {},
}));
vi.mock("@aws-sdk/client-sfn", () => ({ SFNClient: class {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    graphql: mock.graphql,
    models: {
      ManagerProfile: { get: mock.profile },
      Match: {
        listMatchesByStatusAndDate: mock.fixtures,
        listMatchesByHomeTeamAndDate: async () => ({ data: [] }),
        listMatchesByAwayTeamAndDate: mock.away,
        update: mock.update,
      },
    },
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

test("Monday rollover and dispatch honor the visiting manager's new time against a bot", async () => {
  const match = {
    id: "fixture",
    homeTeamId: "bot",
    homeIsBot: true,
    awayTeamId: "visitor",
    awayIsBot: false,
    status: "scheduled",
    matchDateGmt: "2026-12-28",
    matchTimeGmt: "19:00",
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
  mock.graphql.mockImplementation(({ variables }: { variables: { input: { id: string } } }) => {
    Object.assign(variables.input.id === match.id ? match : profile, variables.input);
    return { data: {} };
  });
  mock.update.mockResolvedValue({});
  mock.settle.mockResolvedValue({});
  const client = generateClient<Schema>();
  await applyDuePreferredMatchTime(client, profile.id, "2026-12-27");
  expect(mock.graphql).not.toHaveBeenCalled();
  await applyDuePreferredMatchTime(client, profile.id, "2026-12-28");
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
  expect(mock.update).toHaveBeenCalledWith({
    id: match.id,
    status: "live",
    liveStartedAtIso: "2026-12-28T18:00:00.000Z",
  });
  expect(mock.start).toHaveBeenCalledTimes(1);
});
