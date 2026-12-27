// The Match resolver builds division#competitionType on every create.
// Divisions start at 1. Reserve 0 for storage only, never for a real division.
export function matchIndexDivision(match: { competitionType?: unknown; division?: unknown }) {
  if (
    match.competitionType === "cup" ||
    match.competitionType === "friendly" ||
    match.competitionType === "challenge"
  ) {
    return 0;
  }
  if (
    match.competitionType !== "league" ||
    typeof match.division !== "number" ||
    match.division < 1 ||
    !Number.isInteger(match.division)
  ) {
    throw new Error("A league fixture needs a valid division.");
  }
  return match.division;
}

// Leave a full week for the month boundary archive and its retries. Explicit cleanup
// removes old fixtures earlier when rollover succeeds.
export function fixtureExpiryEpoch(month: string) {
  const [year, number] = month.split("-").map(Number);
  return Math.floor(Date.UTC(year, number, 8) / 1000);
}

export function previousSeason(month: string) {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 2, 1)).toISOString().slice(0, 7);
}

export function fixturePreferenceDay(fixtureDate: string, now: Date) {
  const today = now.toISOString().slice(0, 10);
  return fixtureDate.slice(0, 7) < today.slice(0, 7) ? fixtureDate : today;
}
