import { z } from "zod";
import {
  ClubDraftValuesSchema,
  MAX_ACTIVE_PLAYERS,
  STARTING_POSITIONS,
} from "@rugbyteam-manager/schemas";

export const ProfileDraftFields = [
  "alias",
  "teamName",
  "nationality",
  "preferredLanguage",
  "jerseyColor",
  "shortsColor",
] as const;
export const DashboardFieldSchema = z.enum([...ProfileDraftFields, "lineup"]);
export type DashboardField = z.infer<typeof DashboardFieldSchema>;
export type DraftColumn = `${DashboardField}EditDraft`;

export function draftColumn(field: DashboardField): DraftColumn {
  return `${field}EditDraft`;
}

const playerId = z.string().min(1).max(160);
export const DraftLineupSchema = z
  .strictObject({
    starters: z.record(z.coerce.number().int().min(1).max(15), playerId.nullable()),
    replacementIds: z.array(playerId).max(MAX_ACTIVE_PLAYERS),
  })
  .refine(({ starters, replacementIds }) => {
    if (!STARTING_POSITIONS.every(({ number }) => Object.hasOwn(starters, number))) {
      return false;
    }
    const ids = [...Object.values(starters).filter((id) => id !== null), ...replacementIds];
    return ids.length <= MAX_ACTIVE_PLAYERS && new Set(ids).size === ids.length;
  });

export type DraftLineup = z.infer<typeof DraftLineupSchema>;
const revision = z.string().regex(/^[0-9a-z-]{1,72}$/);
const cleared = z.strictObject({ revision });
const data = z.strictObject({ revision, base: z.string().max(512), value: z.string().max(8192) });
export const draftConflict = "The draft was updated elsewhere. Please reload.";

// Drafts may be incomplete while typing. The final save validates the full form.

export function parseDashboardDraft(field: DashboardField, raw: string) {
  if (raw.length > 16_384) {
    throw new Error("Invalid draft.");
  }
  const parsed = z.union([cleared, data]).parse(JSON.parse(raw));
  if ("value" in parsed) {
    if (field === "lineup") {
      z.string()
        .regex(/^\d{1,10}$/)
        .parse(parsed.base);
      DraftLineupSchema.parse(JSON.parse(parsed.value));
    } else {
      ClubDraftValuesSchema.shape[field].parse(parsed.value);
    }
  }
  return parsed;
}

// Leave only a version after publishing. An earlier offline tab can never
// mistake a just-cleared draft for a field that has never been edited.
export function publishedDraft(field: DashboardField, raw: string) {
  return JSON.stringify({ revision: parseDashboardDraft(field, raw).revision });
}
