import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Row } from "./onboarding-store";
import { afterEach, beforeEach, vi } from "vite-plus/test";

export const db = {
  matches: vi.fn(),
  division: vi.fn(),
  pending: vi.fn(),
  profile: vi.fn(),
  commit: vi.fn<(items: Array<TransactWriteItem>) => Promise<void>>(),
  read: vi.fn<(model: string, id: string) => Promise<Row | undefined>>(),
};
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));

vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      Match: {
        listMatchesBySeasonAndCompetition: db.matches,
        listMatchesBySeasonDivisionAndCompetition: db.division,
        listMatchesByStatusAndDate: db.pending,
      },
      ManagerProfile: { get: db.profile },
    },
  }),
}));
vi.mock(import("./onboarding-store"), async (actual) => ({
  ...(await actual()),
  table: (name: string) => name,
  commit: db.commit,
  read: db.read,
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-02-22T00:00:00Z"));
  db.pending.mockResolvedValue({ data: [] });
  db.commit.mockResolvedValue(undefined);
  db.read.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());
