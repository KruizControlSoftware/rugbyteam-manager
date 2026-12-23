// The Match resolver builds leagueLevel#competitionType on every create.
// Divisions start at 1. Reserve 0 for storage only, never for a real division.
export function matchIndexLevel(match: { competitionType?: unknown; leagueLevel?: unknown }) {
  if (
    match.competitionType === "cup" ||
    match.competitionType === "friendly" ||
    match.competitionType === "challenge"
  ) {
    return 0;
  }
  if (
    match.competitionType !== "league" ||
    typeof match.leagueLevel !== "number" ||
    match.leagueLevel < 1 ||
    !Number.isInteger(match.leagueLevel)
  ) {
    throw new Error("A league fixture needs a valid division.");
  }
  return match.leagueLevel;
}

// Leave a full week for the month boundary archive and its retries. Explicit cleanup
// removes old fixtures earlier when rollover succeeds.
export function fixtureExpiryEpoch(month: string) {
  const [year, number] = month.split("-").map(Number);
  return Math.floor(Date.UTC(year, number, 8) / 1000);
}
