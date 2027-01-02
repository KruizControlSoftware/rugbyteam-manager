import { beforeEach, expect, test, vi } from "vite-plus/test";
import { BUILTIN_TRAINING_OPTIONS } from "@rugbyteam-manager/schemas";
import { handler } from "./handler";

const db = vi.hoisted(() => ({
  read: vi.fn(),
  graphql: vi.fn(),
  ManagerProfile: { get: vi.fn() },
  ProfileDeletionRun: { get: vi.fn() },
  TrainingOption: { create: vi.fn(), delete: vi.fn() },
}));
vi.mock("../shared/onboarding-store", () => ({ read: db.read }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/create-training-option", () => ({ env: {} }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({ models: db, graphql: db.graphql }),
}));

const admin = { sub: "one", groups: ["Admin"] };
const profile = { id: "one", owner: "one::manager" };
const option = { id: "option", managerProfileId: profile.id, owner: profile.owner };
const version = "2027-01-01T10:00:00Z";
function stored(data) {
  return Object.fromEntries(Object.entries(data).map(([field, S]) => [field, { S }]));
}
const save = (identity, optionId) =>
  handler({
    identity,
    arguments: { ...BUILTIN_TRAINING_OPTIONS[0], managerProfileId: profile.id, optionId },
  });

beforeEach(() => {
  vi.resetAllMocks();
  db.ManagerProfile.get.mockResolvedValue({ data: { ...profile, owner: "manager" } });
  db.ProfileDeletionRun.get.mockResolvedValue({ data: null });
  db.read.mockImplementation(async (model) =>
    stored(model === "ManagerProfile" ? profile : { ...option, updatedAt: version }),
  );
  db.TrainingOption.create.mockResolvedValue({ data: option });
  db.graphql.mockResolvedValue({ data: { updateTrainingOption: option } });
});

function expectNoWrites() {
  expect(db.TrainingOption.create).not.toHaveBeenCalled();
  expect(db.graphql).not.toHaveBeenCalled();
  expect(db.TrainingOption.delete).not.toHaveBeenCalled();
}

test.each([
  [null, "Unauthorized"],
  [{ sub: "one" }, "administrator access"],
  [{ sub: "one", groups: ["Manager"] }, "administrator access"],
])("the catalogue rejects %j before reading a club", async (identity, reason) => {
  await expect(save(identity)).rejects.toThrow(reason);
  await expect(save(identity, option.id)).rejects.toThrow(reason);
  expect(db.ManagerProfile.get).not.toHaveBeenCalled();
  expect(db.read).not.toHaveBeenCalled();
  expectNoWrites();
});

test("administrator membership does not grant another club's catalogue", async () => {
  const other = { ...admin, sub: "two" };
  await expect(save(other)).rejects.toThrow("Not authorized");
  await expect(save(other, option.id)).rejects.toThrow("Not authorized");
  expect(db.read).not.toHaveBeenCalled();
  expectNoWrites();
});

test.each([{ owner: "two::manager" }, { managerProfileId: "other-club" }])(
  "editing requires the existing option to match both owner and club, mismatch %j",
  async (change) => {
    db.read
      .mockResolvedValueOnce(stored(profile))
      .mockResolvedValueOnce(stored({ ...option, updatedAt: version, ...change }));
    await expect(save(admin, option.id)).rejects.toThrow("Cannot edit");
    expectNoWrites();
  },
);

test("the owning administrator can create and edit within their active club", async () => {
  await expect(save(admin)).resolves.toBe(true);
  expect(db.TrainingOption.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ managerProfileId: profile.id, owner: profile.owner }),
  );
  await expect(save(admin, option.id)).resolves.toBe(true);
  expect(db.graphql).toHaveBeenCalledTimes(1);
  expect(db.graphql.mock.calls[0][0].variables.input.id).toBe(option.id);
});

test.each([
  ["one", "one::manager"],
  ["one::manager", "one"],
])(
  "admin edit uses the stored option owner when profile %s and option %s differ",
  async (parent, child) => {
    db.read
      .mockResolvedValueOnce(stored({ ...profile, owner: parent }))
      .mockResolvedValueOnce(stored({ ...option, owner: child, updatedAt: version }));
    await expect(save(admin, option.id)).resolves.toBe(true);
    expect(db.graphql.mock.calls[0][0].variables.condition).toEqual({
      managerProfileId: { eq: profile.id },
      owner: { eq: child },
      updatedAt: { eq: version },
    });
  },
);

test("a stale catalogue write is never silently accepted or retried", async () => {
  db.graphql.mockResolvedValueOnce({ errors: [{ message: "Conditional check failed" }] });
  await expect(save(admin, option.id)).rejects.toThrow("Could not save");
  expect(db.graphql).toHaveBeenCalledTimes(1);
});

test("even a matching projected name cannot override a foreign stored owner", async () => {
  db.read.mockResolvedValueOnce(stored({ ...profile, owner: "two::one" }));
  await expect(save(admin)).rejects.toThrow("Not authorized");
  expectNoWrites();
});
