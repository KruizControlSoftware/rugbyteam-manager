import { expect, test, vi } from "vite-plus/test";
import { profileChanges } from "../profile-update";
import { assertServiceResult } from "../manager-data";
import { viewRecovery } from "../recovery";

const saved = {
  alias: "Manager",
  teamName: "Original Team",
  nationality: "NL",
  preferredLanguage: "en",
  jerseyColor: "#FFFFFF",
  shortsColor: "#001122",
} as const;

test("closing an unchanged profile sends no fields, including equivalent kit colours", () => {
  expect(profileChanges(saved, { ...saved, jerseyColor: "#ffffff" })).toEqual({});
});

test("two tabs editing separate fields send only their own edits and original values", () => {
  expect(profileChanges(saved, { ...saved, teamName: "New Team", jerseyColor: "#ff0000" })).toEqual(
    {
      teamName: "New Team",
      expectedTeamName: "Original Team",
      jerseyColor: "#FF0000",
      expectedJerseyColor: "#FFFFFF",
    },
  );
  expect(
    profileChanges(saved, {
      ...saved,
      alias: "Coach",
      nationality: "NZ",
      preferredLanguage: "nl",
      shortsColor: "#110022",
    }),
  ).toEqual({
    alias: "Coach",
    expectedAlias: "Manager",
    nationality: "NZ",
    expectedNationality: "NL",
    preferredLanguage: "nl",
    expectedPreferredLanguage: "en",
    shortsColor: "#110022",
    expectedShortsColor: "#001122",
  });
});

test("a stale profile triggers Please Reload even if the save has an explicit retry", () => {
  const retry = vi.fn();
  const errors = [
    { message: "ConditionalCheckFailed: The manager profile was updated elsewhere." },
  ];
  expect.assertions(2);
  try {
    assertServiceResult(errors, "Could not save your profile.", false);
  } catch (error) {
    expect(viewRecovery(error, retry)).toEqual({ sync: "conflict" });
    expect(retry).not.toHaveBeenCalled();
  }
});
