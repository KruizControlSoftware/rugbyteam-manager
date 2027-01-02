import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { deletionFields } from "./deletion-fields";
import type { Row as StoredRow } from "./onboarding-store";
import { handler as schedule } from "../schedule-profile-deletion/handler";
import { handler as undo } from "../cancel-profile-deletion/handler";

type Row = typeof original & {
  deletionDate?: string | null;
  deletionRevision?: number;
  deletionStartedAt?: string;
  orphanedAt?: string;
};
type Response =
  | { data: { updateManagerProfile: Row | null } }
  | { errors: Array<{ message: string }> };
type Condition =
  | { and: Array<Condition> }
  | { or: Array<Condition> }
  | Record<string, { eq?: string | number; attributeExists?: boolean; attributeType?: string }>;
type Change = {
  variables: { condition: Condition; input: Pick<Row, "id" | "deletionDate" | "deletionRevision"> };
};
const api = vi.hoisted(() => ({
  read: vi.fn<
    (model: string, id: string, fields?: Array<string>) => Promise<StoredRow | undefined>
  >(),
  change: vi.fn<(request: Change) => Promise<Response>>(),
}));
vi.mock(import("./onboarding-store"), async (original) => ({
  ...(await original()),
  read: api.read,
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({ graphql: api.change }),
}));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/cancel-profile-deletion", () => ({ env: {} }));
vi.mock("$amplify/env/schedule-profile-deletion", () => ({ env: {} }));

const identity = { sub: "manager" };
const createdAt = "2026-10-19T13:00:00.000Z";
const firstDate = "2027-02-01";
const laterDate = "2027-03-01";
const original = { id: "manager", owner: "manager::login", alias: "Manager", createdAt };
let row: Row;
function confirm(expectedRevision = 0) {
  return schedule({
    identity,
    arguments: {
      managerProfileId: original.id,
      expectedRevision,
      expectedCreatedAt: createdAt,
      confirmationAlias: "Manager",
    },
  });
}
function cancel(expectedRevision = 1, expectedDate = firstDate) {
  return undo({
    identity,
    arguments: {
      managerProfileId: original.id,
      expectedRevision,
      expectedCreatedAt: createdAt,
      expectedDate,
    },
  });
}

// Evaluate the conditions the actual handlers sent against the state at write
// time. A stale read must never make the next write unconditional.
function matches(c: Condition): boolean {
  if ("and" in c && Array.isArray(c.and)) {
    return c.and.every(matches);
  }
  if ("or" in c && Array.isArray(c.or)) {
    return c.or.some(matches);
  }
  return Object.entries(c).every(([key, rule]) => {
    if (Array.isArray(rule)) {
      return false;
    }
    if ("attributeExists" in rule) {
      return Object.hasOwn(row, key) === rule.attributeExists;
    }
    const value = Object.entries(row).find(([field]) => field === key)?.[1];
    if ("attributeType" in rule) {
      return rule.attributeType === "_null" && value === null;
    }
    return "eq" in rule && value === rule.eq;
  });
}
function apply({ variables: { condition, input } }: Change) {
  if (!matches(condition)) {
    return { errors: [{ message: "ConditionalCheckFailedException" }] };
  }
  Object.assign(row, input);
  if (input.deletionDate === null) {
    delete row.deletionDate;
  }
  return { data: { updateManagerProfile: { ...row, deletionDate: row.deletionDate ?? null } } };
}
function stored(row: Row): StoredRow {
  return Object.fromEntries(
    Object.entries(row).map(([field, value]) => [
      field,
      typeof value === "number"
        ? { N: String(value) }
        : value === null
          ? { NULL: true }
          : { S: value },
    ]),
  );
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-26T23:59:59Z"));
  row = { ...original };
  api.read.mockReset().mockImplementation(async () => stored(row));
  api.change.mockReset().mockImplementation(async (request) => apply(request));
});
afterEach(() => vi.useRealTimers());

test("a legacy profile can schedule, undo and schedule again with the original grace period", async () => {
  expect(await confirm()).toBe(firstDate);
  expect(row).toEqual({ ...original, deletionDate: firstDate, deletionRevision: 1 });
  expect(await cancel()).toBe(true);
  expect(row).toEqual({ ...original, deletionRevision: 2 });
  await expect(confirm()).rejects.toThrow("updated elsewhere");
  expect(await confirm(2)).toBe(firstDate);
  expect(row.deletionRevision).toBe(3);
});
test("an existing scheduled profile can undo without a backfill", async () => {
  row.deletionDate = firstDate;
  await expect(cancel(0)).resolves.toBe(true);
  expect(row).toEqual({ ...original, deletionRevision: 1 });
});
test.each([firstDate, laterDate])(
  "an old Undo cannot cancel a later request for %s",
  async (date) => {
    await confirm();
    await cancel();
    if (date === laterDate) {
      vi.setSystemTime(new Date("2027-01-03T10:00:00Z"));
    }
    expect(await confirm(2)).toBe(date);
    await expect(cancel()).rejects.toThrow("updated elsewhere");
    expect(row).toMatchObject({ deletionDate: date, deletionRevision: 3 });
  },
);
test("a delayed Schedule cannot reverse Undo even if the profile read is stale", async () => {
  await confirm();
  await cancel();
  api.read.mockResolvedValueOnce(stored(original));
  await expect(confirm()).rejects.toThrow("updated elsewhere");
  expect(row).toEqual({ ...original, deletionRevision: 2 });
});
test("a delayed Undo with a stale read cannot remove a new request with the identical date", async () => {
  await confirm();
  const earlier = { ...row };
  await cancel();
  await confirm(2);
  api.read.mockResolvedValueOnce(stored(earlier));
  await expect(cancel()).rejects.toThrow("updated elsewhere");
  expect(row).toMatchObject({ deletionDate: firstDate, deletionRevision: 3 });
});
test.each(["schedule", "undo"])("only one simultaneous %s wins", async (action) => {
  if (action === "undo") {
    await confirm();
  }
  const click = action === "undo" ? cancel : confirm;
  const results = await Promise.allSettled([click(), click()]);
  expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((x) => x.status === "rejected")).toHaveLength(1);
  expect(row.deletionRevision).toBe(action === "undo" ? 2 : 1);
});
test("a stale login cannot undo a confirmed orphan, including a race during Undo", async () => {
  await confirm();
  api.change.mockImplementationOnce(async (request) => {
    row.orphanedAt = new Date().toISOString();
    return apply(request);
  });
  await expect(cancel()).rejects.toThrow("updated elsewhere");
  await expect(cancel()).rejects.toThrow("updated elsewhere");
  expect(row.deletionDate).toBe(firstDate);
  expect(api.change).toHaveBeenCalledTimes(2);
});
test("an intervening permanent deletion claim prevents Undo", async () => {
  await confirm();
  api.change.mockImplementationOnce(async (request) => {
    row.deletionStartedAt = new Date().toISOString();
    return apply(request);
  });
  await expect(cancel()).rejects.toThrow("updated elsewhere");
  expect(row.deletionDate).toBe(firstDate);
  await expect(cancel()).rejects.toThrow("updated elsewhere");
  expect(api.change).toHaveBeenCalledTimes(2);
});
test.each(["owner", "createdAt", "alias"] as const)(
  "a change to %s before the write invalidates confirmation",
  async (field) => {
    api.change.mockImplementationOnce(async (request) => {
      row[field] = "changed";
      return apply(request);
    });
    await expect(confirm()).rejects.toThrow("updated elsewhere");
    expect(row.deletionDate).toBeUndefined();
  },
);
test("an invalid caller, alias, revision or date cannot change deletion state", async () => {
  row.owner = "unrelated";
  await expect(confirm()).rejects.toThrow("unavailable");
  row.owner = "manager";
  row.alias = "Different";
  await expect(confirm()).rejects.toThrow("updated elsewhere");
  await expect(confirm(-1)).rejects.toThrow("updated elsewhere");
  row.deletionDate = firstDate;
  await expect(cancel(0, laterDate)).rejects.toThrow("updated elsewhere");
  expect(api.change).not.toHaveBeenCalled();
});
test("an interrupted confirmation cannot trigger a second write", async () => {
  api.change.mockImplementationOnce(async (request) => {
    apply(request);
    throw new Error("offline");
  });
  await expect(confirm()).rejects.toThrow("reload");
  expect(row).toMatchObject({ deletionDate: firstDate, deletionRevision: 1 });
  await expect(confirm()).rejects.toThrow("updated elsewhere");
  expect(api.change).toHaveBeenCalledTimes(1);
});
test("an incomplete response to Undo requires reloading", async () => {
  await confirm();
  api.change.mockResolvedValueOnce({ data: { updateManagerProfile: null } });
  await expect(cancel()).rejects.toThrow("reload");
  expect(api.change).toHaveBeenCalledTimes(2);
});

test.each(["manager", "manager::unrelated-username"])(
  "schedule and Undo condition on the exact stored owner %s",
  async (owner) => {
    row.owner = owner;
    expect(await confirm()).toBe(firstDate);
    expect(await cancel()).toBe(true);
    expect(api.read).toHaveBeenCalledWith("ManagerProfile", original.id, deletionFields);
    expect(api.change).toHaveBeenCalledTimes(2);
    for (const [request] of api.change.mock.calls) {
      expect(request.variables.condition).toMatchObject({
        and: expect.arrayContaining([{ owner: { eq: owner } }, { createdAt: { eq: createdAt } }]),
      });
    }
  },
);

test.each(["other::manager", "manager::", "manager::login::extra", "manager-longer", "", "login"])(
  "rejects a foreign or malformed stored owner %s before either write",
  async (owner) => {
    row.owner = owner;
    await expect(confirm()).rejects.toThrow("unavailable");
    row.deletionDate = firstDate;
    await expect(cancel(0)).rejects.toThrow("unavailable");
    expect(api.change).not.toHaveBeenCalled();
  },
);

test("a caller cannot use a different manager key even if a stored owner points back to them", async () => {
  await expect(
    schedule({
      identity: { sub: "other" },
      arguments: {
        managerProfileId: original.id,
        expectedRevision: 0,
        expectedCreatedAt: createdAt,
        confirmationAlias: original.alias,
      },
    }),
  ).rejects.toThrow("unavailable");
  await expect(
    undo({
      identity: { sub: "other" },
      arguments: {
        managerProfileId: original.id,
        expectedRevision: 1,
        expectedCreatedAt: createdAt,
        expectedDate: firstDate,
      },
    }),
  ).rejects.toThrow("unavailable");
  expect(api.read).not.toHaveBeenCalled();
  expect(api.change).not.toHaveBeenCalled();
});

test("a different owner representation between read and Undo requires a fresh confirmation", async () => {
  await confirm();
  api.change.mockImplementationOnce(async (request) => {
    row.owner = "manager";
    return apply(request);
  });
  await expect(cancel()).rejects.toThrow("updated elsewhere");
  expect(row.deletionRevision).toBe(1);
  expect(await cancel()).toBe(true);
});
