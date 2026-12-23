import { beforeEach, expect, test, vi } from "vite-plus/test";
import { GENERATE_SQUAD_DRAFT } from "@rugbyteam-manager/schemas";
import { handler } from "./handler";

const profiles = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn() }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: {
      ManagerProfile: profiles,
      ProfileDeletionRun: { listProfileDeletionRunsByOwnerSub: async () => ({ data: [] }) },
    },
  }),
}));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/create-initial-squad", () => ({ env: {} }));

beforeEach(() => {
  vi.resetAllMocks();
  profiles.list.mockResolvedValue({ data: [] });
  profiles.create.mockResolvedValue({ data: { id: "owner" } });
});

const registration = {
  alias: "Manager",
  teamName: "Test Club",
  nationality: "NL",
  preferredLanguage: "en",
  preferredMatchTimeGmt: "21:00",
  jerseyColor: "#0abcde",
  shortsColor: "#a829b1",
};

async function register(changes: Partial<typeof registration> & { autoGenerateSquad?: boolean }) {
  const event = { identity: { sub: "owner" }, arguments: { ...registration, ...changes } };
  return handler(event);
}

test.each([true, false])(
  "stores kit and kickoff on registration, automatic squad %s",
  async (autoGenerateSquad) => {
    await expect(register({ autoGenerateSquad })).resolves.toBe(true);
    expect(profiles.create).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: "owner",
        id: "owner",
        preferredMatchTimeGmt: "21:00",
        jerseyColor: "#0ABCDE",
        shortsColor: "#A829B1",
        onboardingPlayerDraft: autoGenerateSquad ? GENERATE_SQUAD_DRAFT : undefined,
        isSquadInitialized: false,
      }),
    );
  },
);

test("older registration forms still get a white kit and manual setup", async () => {
  await register({ jerseyColor: undefined, shortsColor: undefined });
  expect(profiles.create).toHaveBeenCalledWith(
    expect.objectContaining({
      jerseyColor: "#FFFFFF",
      shortsColor: "#FFFFFF",
      onboardingPlayerDraft: undefined,
    }),
  );
});

test("invalid colors and fractional GMT hours are rejected before creating a club", async () => {
  await expect(register({ jerseyColor: "blue" })).rejects.toThrow();
  await expect(register({ shortsColor: "#12345678" })).rejects.toThrow();
  await expect(register({ preferredMatchTimeGmt: "17:30" })).rejects.toThrow();
  expect(profiles.create).not.toHaveBeenCalled();
});

test("repeating registration cannot queue generation for an existing profile", async () => {
  profiles.list.mockResolvedValue({ data: [{ id: "owner", owner: "owner" }] });
  await expect(register({ autoGenerateSquad: true })).resolves.toBe(true);
  expect(profiles.create).not.toHaveBeenCalled();
});

test("a conflicting alias on a later page prevents registration", async () => {
  profiles.list
    .mockResolvedValueOnce({ data: [], nextToken: "more" })
    .mockResolvedValueOnce({ data: [{ id: "someone", owner: "someone", alias: "MANAGER" }] });
  await expect(register({})).rejects.toThrow("alias is already taken");
  expect(profiles.create).not.toHaveBeenCalled();
});
