import { expect, test, vi } from "vite-plus/test";
import { createProgressCheck } from "../onboarding-progress";

const get = vi.hoisted(() => vi.fn());
vi.mock("../load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({ models: { ManagerProfile: { get } } }),
}));

const squad = { isPlayersLocked: false, isSquadInitialized: false };
const skills = { ...squad, isPlayersLocked: true };
const dashboard = { ...skills, isSquadInitialized: true };

test.each([
  ["/onboarding", null, squad],
  ["/onboarding-squad", squad, skills],
  ["/onboarding-chemistry", skills, dashboard],
  ["/onboarding", null, dashboard],
] as const)("blocks the old %s form when another session advances", async (step, before, after) => {
  get.mockReset().mockResolvedValueOnce({ data: before }).mockResolvedValueOnce({ data: after });
  const stale = vi.fn();
  const check = createProgressCheck("owner", step, stale);
  await expect(check()).resolves.toBe(true);
  expect(stale).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledWith(
    { id: "owner" },
    { selectionSet: ["isPlayersLocked", "isSquadInitialized", "rosterCount"] },
  );
  // A click and the submit handler share a read. No more actions can pass until reload.
  await expect(Promise.all([check(), check()])).resolves.toEqual([false, false]);
  await expect(check()).resolves.toBe(false);
  expect(get).toHaveBeenCalledTimes(2);
  expect(stale).toHaveBeenCalledTimes(1);
});

test("a failed check can be retried and never looks like a missing club", async () => {
  const stale = vi.fn();
  const check = createProgressCheck("owner", "/onboarding", stale);
  get
    .mockReset()
    .mockRejectedValueOnce(new Error("network offline"))
    .mockResolvedValueOnce({ data: null, errors: [{ message: "load failed" }] })
    .mockResolvedValueOnce({ data: null });
  await expect(check()).rejects.toThrow("offline");
  await expect(check()).rejects.toThrow("verify");
  await expect(check()).resolves.toBe(true);
  expect(stale).not.toHaveBeenCalled();
});

test("the first click after focus checks again even if the earlier read is in flight", async () => {
  const stale = vi.fn();
  const check = createProgressCheck("owner", "/onboarding-chemistry", stale);
  get
    .mockReset()
    .mockResolvedValueOnce({ data: skills })
    .mockResolvedValueOnce({ data: dashboard });
  const resumed = check(true);
  await expect(check()).resolves.toBe(false);
  await resumed;

  await expect(check()).resolves.toBe(false);
  expect(stale).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(2);
});

test.each([1, 35])(
  "blocks Generate All after another session saved %i players without locking",
  async (rosterCount) => {
    const stale = vi.fn();
    const check = createProgressCheck("owner", "/onboarding-squad", stale, 0);
    get
      .mockReset()
      .mockResolvedValueOnce({ data: { ...squad, rosterCount: 0 } })
      .mockResolvedValueOnce({ data: { ...squad, rosterCount } });
    await expect(check()).resolves.toBe(true);
    await expect(check()).resolves.toBe(false);
    expect(stale).toHaveBeenCalledTimes(1);
  },
);

test("a loaded generated squad stays editable when the saved count matches", async () => {
  const stale = vi.fn();
  get.mockReset().mockResolvedValueOnce({ data: { ...squad, rosterCount: 35 } });
  const check = createProgressCheck("owner", "/onboarding-squad", stale, 35);
  await expect(check()).resolves.toBe(true);
  expect(stale).not.toHaveBeenCalled();
});
