import { getGmtWeekStartDate } from "@rugbyteam-manager/schemas";
import { z } from "zod";

export const FRIENDLY_LIMIT = 5;
export const INVALID_FRIENDLY_SLOTS =
  "Your weekly Friendly match records are inconsistent. Please contact support.";

const friendlySlot = z.int().min(1).max(FRIENDLY_LIMIT);
export function isFriendlySlot(value: unknown): value is number {
  return friendlySlot.safeParse(value).success;
}

// Keep additional fields intact when appending a claim or marking it played.
const claimSchema = z.looseObject({
  slot: friendlySlot,
  opponentTeamId: z.string().regex(/\S/),
  teamName: z.string().regex(/\S/),
  ranking: z.int().positive(),
  division: z.int().positive(),
  botControlled: z.boolean(),
  seed: z.int().positive(),
  status: z.enum(["claimed", "played"]),
});
export type FriendlyClaim = z.infer<typeof claimSchema>;

// A reservation spends its slot immediately. Only the last one can be
// outstanding, and deleting an opponent never frees a played slot.
const claimsSchema = z
  .array(claimSchema)
  .max(FRIENDLY_LIMIT)
  .refine((claims) =>
    claims.every(
      (claim, index) =>
        claim.slot === index + 1 &&
        (claim.status === "played" ||
          (index === claims.length - 1 && claim.opponentTeamId !== "__deleted_team__")),
    ),
  );

export function validateFriendlyClaims(entries: unknown) {
  const parsed = claimsSchema.safeParse(entries);
  if (!parsed.success) {
    throw new Error(INVALID_FRIENDLY_SLOTS);
  }
  return parsed.data;
}

export function readFriendlyClaims(raw: unknown) {
  if (typeof raw !== "string") {
    throw new Error(INVALID_FRIENDLY_SLOTS);
  }
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    throw new Error(INVALID_FRIENDLY_SLOTS);
  }
  return validateFriendlyClaims(entries);
}

const gmtDate = z.iso.date();
export function isFriendlyWeek(week: unknown): week is string {
  return (
    typeof week === "string" && gmtDate.safeParse(week).success && new Date(week).getUTCDay() === 1
  );
}

type FriendlyProfile = { friendlyMatchGmtWeek?: unknown; friendlyMatchClaimsJson?: unknown };

// The transaction must compare the original fields, including last week's JSON.
// Only a genuine earlier Monday can expire a non-empty list of claims.
export function readFriendlyWeek(profile: FriendlyProfile, now: Date) {
  const week = getGmtWeekStartDate(now);
  const storedWeek = profile.friendlyMatchGmtWeek ?? null;
  const raw = profile.friendlyMatchClaimsJson ?? null;
  if (
    (raw !== null && typeof raw !== "string") ||
    (storedWeek !== null && (!isFriendlyWeek(storedWeek) || storedWeek > week))
  ) {
    throw new Error(INVALID_FRIENDLY_SLOTS);
  }
  const expected = { friendlyMatchGmtWeek: storedWeek, friendlyMatchClaimsJson: raw };
  if (storedWeek === null) {
    if (raw !== null && readFriendlyClaims(raw).length) {
      throw new Error(INVALID_FRIENDLY_SLOTS);
    }
    return { week, expected, claims: [] };
  }
  return { week, expected, claims: storedWeek === week ? readFriendlyClaims(raw) : [] };
}

// A corrupt counter disables only Friendlies. Never treat it as five results.
export function friendlyAllowance(profile: FriendlyProfile, now: Date) {
  try {
    const { claims } = readFriendlyWeek(profile, now);
    return { friendlyMatchesRemaining: FRIENDLY_LIMIT - claims.length };
  } catch {
    return { friendlyMatchesRemaining: 0, friendlySlotsInvalid: true };
  }
}
