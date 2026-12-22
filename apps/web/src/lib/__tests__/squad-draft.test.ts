import { beforeEach, expect, test, vi } from "vite-plus/test";
import { createDraftWriter, lockSquad, writeSquadDraft } from "../squad-draft";
const graphql = vi.hoisted(() => vi.fn());
vi.mock("../load-amplify-data-client", () => ({
  loadAmplifyDataClient: async () => ({ graphql }),
}));

beforeEach(() => {
  graphql.mockReset();
});

test("finishing player 35 clears the draft with an owner update, then allows a new edit", async () => {
  let stored = JSON.stringify({ count: 34, name: "Final player" });
  graphql.mockImplementation(({ variables: { input, condition } }) => {
    // The owner resolver rejects null field removals, but allows string updates.
    if (input.onboardingPlayerDraft === null) {
      return { errors: [{ message: "Unauthorized on [onboardingPlayerDraft]" }] };
    }
    const expected = condition.and[1];
    expect(expected.or ?? [expected]).toContainEqual({ onboardingPlayerDraft: { eq: stored } });
    stored = input.onboardingPlayerDraft;
    return { data: { updateManagerProfile: { id: "club" } } };
  });
  const writer = createDraftWriter("club", stored);
  writer.stage(null);
  await writer.flush();
  expect(stored).toBe("null");

  const reloaded = createDraftWriter("club", stored);
  reloaded.stage(null);
  await reloaded.flush();
  expect(graphql).toHaveBeenCalledTimes(1);
  const edit = JSON.stringify({ count: 35, editingId: "player" });
  reloaded.stage(edit);
  await reloaded.flush();
  expect(stored).toBe(edit);
  reloaded.stage(null);
  await reloaded.flush();
  expect(stored).toBe("null");
});

test("coalesces edits and compares writes against the last successful draft", async () => {
  const write = vi.fn().mockResolvedValue(undefined);
  const writer = createDraftWriter("club", null, write);
  writer.stage("first");
  const pending = writer.flush();
  writer.stage("second");
  writer.stage("last");
  await pending;
  expect(write.mock.calls).toEqual([
    ["club", null, "first"],
    ["club", "first", "last"],
  ]);
  await writer.flush();
  expect(write).toHaveBeenCalledTimes(2);
});

test("a failed final draft cleanup leaves the acknowledged draft available for a retry", async () => {
  graphql
    .mockResolvedValueOnce({ errors: [{ message: "ConditionalCheckFailed" }] })
    .mockResolvedValueOnce({ data: { updateManagerProfile: { id: "club" } } });
  const writer = createDraftWriter("club", "original");
  writer.stage(null);
  await expect(writer.flush()).rejects.toThrow();
  await writer.flush();
  expect(graphql).toHaveBeenCalledTimes(2);
  expect(graphql.mock.calls[1]).toEqual(graphql.mock.calls[0]);
  expect(graphql.mock.calls[1][0].variables.condition.and[1]).toEqual({
    onboardingPlayerDraft: { eq: "original" },
  });
});

test("locking never removes draft data and rejects concurrent changes", async () => {
  graphql
    .mockResolvedValueOnce({ errors: [{ message: "ConditionalCheckFailed" }] })
    .mockResolvedValueOnce({ data: { updateManagerProfile: { id: "club" } } });
  await expect(lockSquad("club")).rejects.toThrow("Could not lock the squad");
  expect(graphql.mock.calls[0][0].variables).toEqual({
    input: { id: "club", isPlayersLocked: true },
    condition: {
      and: [
        {
          or: [{ isPlayersLocked: { attributeExists: false } }, { isPlayersLocked: { eq: false } }],
        },
        {
          or: [
            { onboardingPlayerDraft: { attributeExists: false } },
            { onboardingPlayerDraft: { attributeType: "_null" } },
            { onboardingPlayerDraft: { eq: "null" } },
          ],
        },
      ],
    },
  });
  await expect(lockSquad("club")).resolves.toBeUndefined();
});

test("a stale write on a changed or locked squad cannot silently replace the server draft", async () => {
  graphql.mockResolvedValueOnce({ errors: [{ message: "ConditionalCheckFailed" }] });
  await expect(writeSquadDraft("club", "original", "edited")).rejects.toThrow();
  expect(graphql).toHaveBeenCalledWith(
    expect.objectContaining({
      variables: expect.objectContaining({
        input: { id: "club", onboardingPlayerDraft: "edited" },
        condition: {
          and: [
            expect.objectContaining({
              or: expect.arrayContaining([{ isPlayersLocked: { eq: false } }]),
            }),
            { onboardingPlayerDraft: { eq: "original" } },
          ],
        },
      }),
    }),
  );
});
