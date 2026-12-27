import { normalizeKitColor } from "@rugbyteam-manager/schemas";
import type { SupportedLanguage } from "@rugbyteam-manager/schemas";

type Details = {
  alias: string;
  teamName: string;
  nationality: string;
  preferredLanguage: SupportedLanguage;
  jerseyColor: string;
  shortsColor: string;
};

// Keep each edit paired with the value it replaced, including on an explicit retry.
// Sending the entire form would overwrite unrelated edits from a different tab.
export function profileChanges(saved: Details, edited: Details) {
  const { alias, teamName, nationality, preferredLanguage } = edited;
  const jerseyColor = normalizeKitColor(edited.jerseyColor);
  const shortsColor = normalizeKitColor(edited.shortsColor);
  return {
    ...(alias !== saved.alias && { alias, expectedAlias: saved.alias }),
    ...(teamName !== saved.teamName && { teamName, expectedTeamName: saved.teamName }),
    ...(nationality !== saved.nationality && {
      nationality,
      expectedNationality: saved.nationality,
    }),
    ...(preferredLanguage !== saved.preferredLanguage && {
      preferredLanguage,
      expectedPreferredLanguage: saved.preferredLanguage,
    }),
    ...(jerseyColor !== normalizeKitColor(saved.jerseyColor) && {
      jerseyColor,
      expectedJerseyColor: normalizeKitColor(saved.jerseyColor),
    }),
    ...(shortsColor !== normalizeKitColor(saved.shortsColor) && {
      shortsColor,
      expectedShortsColor: normalizeKitColor(saved.shortsColor),
    }),
  };
}
