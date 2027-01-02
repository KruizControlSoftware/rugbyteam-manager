import { beforeEach, expect, test, vi } from "vite-plus/test";
import { handler } from "./handler";

const api = vi.hoisted(() => ({ read: vi.fn(), update: vi.fn() }));
vi.mock("../shared/onboarding-store", async (original) => ({
  ...(await original()),
  read: api.read,
  db: { send: api.update },
  table: (model) => model,
}));

function heartbeat(sub = "club") {
  return handler({ identity: { sub }, arguments: { managerProfileId: "club" } });
}
const stored = {
  id: { S: "club" },
  owner: { S: "club::login" },
  createdAt: { S: "2027-01-01T10:00:00Z" },
};
beforeEach(() => {
  vi.resetAllMocks();
  api.read.mockResolvedValue(stored);
});
test.each(["club", "club::login"])(
  "record activity only on the same live profile owned by %s",
  async (owner) => {
    api.read.mockResolvedValue({ ...stored, owner: { S: owner } });
    const time = await heartbeat();
    expect(api.update).toHaveBeenCalledTimes(1);
    const input = api.update.mock.calls[0][0].input;
    expect(input.Key).toEqual({ id: { S: "club" } });
    expect(input.ExpressionAttributeValues).toMatchObject({
      ":owner": { S: owner },
      ":created": stored.createdAt,
      ":now": { S: time },
    });
    expect(input.UpdateExpression).toBe("SET lastActiveAtIso = :now, updatedAt = :now");
    for (const guard of [
      "#owner = :owner",
      "createdAt = :created",
      "attribute_not_exists(deletionDate)",
      "attribute_not_exists(deletionStartedAt)",
      "lastActiveAtIso <= :now",
    ]) {
      expect(input.ConditionExpression).toContain(guard);
    }
  },
);
test("reject unrelated subjects before reading a profile", async () => {
  for (const other of ["unrelated", "clu", "login", "club::login", ""]) {
    await expect(heartbeat(other)).rejects.toThrow();
  }
  expect(api.read).not.toHaveBeenCalled();
  expect(api.update).not.toHaveBeenCalled();
});
test("reject missing, mismatched, malformed and deleting profiles", async () => {
  for (const record of [
    undefined,
    {},
    { ...stored, owner: undefined },
    { ...stored, id: { S: "other" } },
    { ...stored, owner: { S: "club::" } },
    { ...stored, owner: { S: "login" } },
    { ...stored, createdAt: undefined },
    { ...stored, deletionDate: { S: "2027-02-01" } },
    { ...stored, deletionStartedAt: stored.createdAt },
  ]) {
    api.read.mockResolvedValueOnce(record);
    await expect(heartbeat()).rejects.toThrow();
  }
  expect(api.update).not.toHaveBeenCalled();
});
test("a concurrent change cannot trigger an unconditional retry", async () => {
  const failure = Object.assign(new Error("conflict"), { name: "ConditionalCheckFailedException" });
  api.update.mockRejectedValueOnce(failure);
  await expect(heartbeat()).rejects.toBe(failure);
  expect(api.update).toHaveBeenCalledTimes(1);
});
