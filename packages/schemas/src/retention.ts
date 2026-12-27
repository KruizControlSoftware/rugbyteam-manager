import { z } from "zod";

// Only the private, pre-registration draft has a time limit. Do not put an
// expiry on the manager profile that contains later stages of onboarding.
export const CLUB_DRAFT_LIFETIME_SECONDS = 30 * 86_400;
export function clubDraftExpiry(now = Date.now()) {
  return Math.floor(now / 1000) + CLUB_DRAFT_LIFETIME_SECONDS;
}

// The season follows the UTC calendar, regardless of the viewer's time zone.
export const MATCH_HISTORY_MONTHS = 3;
export function historyWindow(now = new Date()) {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    first: new Date(Date.UTC(year, month + 1 - MATCH_HISTORY_MONTHS, 1)).toISOString().slice(0, 10),
    last: new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10),
  };
}

export function historyExpiry(matchDateGmt: string) {
  const date = new Date(z.iso.date().parse(matchDateGmt));
  // Retries and history backfills must never extend the original window.
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + MATCH_HISTORY_MONTHS, 1) / 1000;
}
