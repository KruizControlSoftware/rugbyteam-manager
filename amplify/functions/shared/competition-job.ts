import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { read } from "./onboarding-store";
import { listPages } from "./list-all-pages";

export type CompetitionFixture = Schema["Match"]["type"];

export function competitionDate(scheduledTime?: string) {
  const now = new Date();
  const scheduled = scheduledTime ? new Date(scheduledTime) : now;
  const day = scheduled.toISOString().slice(0, 10);
  const seasonMonth = day.slice(0, 7);
  // A redrive must not mutate a closed season or use the following month's dates.
  if (seasonMonth !== now.toISOString().slice(0, 7)) {
    throw new Error("Cannot process a competition outside its scheduled season.");
  }
  return { scheduled, day, seasonMonth };
}

// Read the complete index before publishing any results. Ignore an identical
// item at a page boundary. Mixed versions require another pass.
export async function competitionGroups(
  client: ReturnType<typeof generateClient<Schema>>,
  seasonMonth: string,
  competition: "league" | "cup",
) {
  return groupFixtures(
    listPages(
      (nextToken) =>
        client.models.Match.listMatchesBySeasonAndCompetition({
          seasonMonth,
          competitionType: { eq: competition },
          nextToken,
        }),
      "Could not read all competition fixtures.",
    ),
    seasonMonth,
    competition,
  );
}

export function divisionFixtures(
  client: ReturnType<typeof generateClient<Schema>>,
  seasonMonth: string,
  division: number,
) {
  return groupFixtures(
    listPages(
      (nextToken) =>
        client.models.Match.listMatchesBySeasonDivisionAndCompetition({
          seasonMonth,
          divisionCompetitionType: { eq: { division, competitionType: "league" } },
          nextToken,
        }),
      "Could not read the division's fixtures.",
    ),
    seasonMonth,
    "league",
    division,
  );
}

export async function groupFixtures(
  pages: AsyncIterable<Array<CompetitionFixture>> | Iterable<Array<CompetitionFixture>>,
  seasonMonth: string,
  competition: "league" | "cup",
  division?: number,
) {
  const groups = new Map<number, Array<CompetitionFixture>>();
  const seen = new Map<string, CompetitionFixture>();
  for await (const page of pages) {
    for (const match of page) {
      const group = competition === "cup" ? match.cupLevel : match.division;
      if (
        !match.id ||
        typeof group !== "number" ||
        !Number.isSafeInteger(group) ||
        group < 1 ||
        (division !== undefined && group !== division) ||
        match.seasonMonth !== seasonMonth ||
        match.competitionType !== competition
      ) {
        throw new Error("Incomplete competition fixture.");
      }
      const previous = seen.get(match.id);
      if (previous) {
        if (
          previous.updatedAt !== match.updatedAt ||
          previous.status !== match.status ||
          previous.homeTeamId !== match.homeTeamId ||
          previous.awayTeamId !== match.awayTeamId ||
          previous.homeScore !== match.homeScore ||
          previous.awayScore !== match.awayScore ||
          previous.division !== match.division ||
          previous.cupLevel !== match.cupLevel ||
          previous.cupRound !== match.cupRound
        ) {
          throw new Error("Fixture changed while reading competition pages.");
        }
        continue;
      }
      seen.set(match.id, match);
      const rows = groups.get(group) ?? [];
      rows.push(match);
      groups.set(group, rows);
    }
  }
  return groups;
}

export function requireScore(
  match: Pick<CompetitionFixture, "competitionType" | "status" | "homeScore" | "awayScore">,
) {
  const { homeScore, awayScore } = match;
  if (
    match.status !== "completed" ||
    typeof homeScore !== "number" ||
    !Number.isSafeInteger(homeScore) ||
    homeScore < 0 ||
    typeof awayScore !== "number" ||
    !Number.isSafeInteger(awayScore) ||
    awayScore < 0
  ) {
    throw new Error("A competition result is incomplete.");
  }
  // A level Cup score is live, even when the regulation clock is at zero.
  // Never advance a side or clean up the fixture without a deciding score.
  if (match.competitionType === "cup" && homeScore === awayScore) {
    throw new Error("A Cup match needs a deciding score.");
  }
  return { homeScore, awayScore };
}

// Keep transactions local to a single division or cup tier. Report failures
// after the other groups have had their opportunity to publish.
export async function processCompetitions(
  groups: Map<number, Array<CompetitionFixture>>,
  save: (group: number, matches: Array<CompetitionFixture>) => Promise<number>,
) {
  let count = 0;
  let failures = 0;
  let cause: unknown;
  for (const [group, matches] of groups) {
    try {
      count += await save(group, matches);
    } catch (error) {
      failures++;
      cause ??= error;
    }
  }
  if (failures) {
    throw new Error("Could not finish " + failures + " competition group(s).", { cause });
  }
  return count;
}

export type CompetitionJob = { scheduledTime?: string; result?: { id: string; day: string } };

// Use only the date/status index for the usual case where more results are
// due. A stale live entry can be the other side of two simultaneous finishes.
async function waiting(
  client: ReturnType<typeof generateClient<Schema>>,
  result: NonNullable<CompetitionJob["result"]>,
) {
  for (const status of ["scheduled", "live"] as const) {
    for await (const page of listPages(
      (nextToken) =>
        client.models.Match.listMatchesByStatusAndDate({
          status,
          matchDateGmt: { eq: result.day },
          nextToken,
          limit: 20,
        }),
      "Could not check pending fixtures.",
    )) {
      for (const fixture of page) {
        if (fixture.id === result.id || fixture.competitionType !== "cup") {
          continue;
        }
        const current = await read("Match", fixture.id, [
          "status",
          "matchDateGmt",
          "competitionType",
        ]);
        if (
          !current ||
          (current.matchDateGmt?.S === result.day &&
            current.competitionType?.S === "cup" &&
            current.status?.S !== "completed")
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export async function dueCupGroups(
  client: ReturnType<typeof generateClient<Schema>>,
  seasonMonth: string,
  result?: CompetitionJob["result"],
) {
  if (!result) {
    return competitionGroups(client, seasonMonth, "cup");
  }
  const today = new Date().toISOString().slice(0, 10);
  if (
    !result.id ||
    !/^\d{4}-\d{2}-\d{2}$/.test(result.day) ||
    !result.day.startsWith(seasonMonth + "-") ||
    result.day > today ||
    (await waiting(client, result))
  ) {
    return new Map<number, Array<CompetitionFixture>>();
  }
  const groups = await competitionGroups(client, seasonMonth, "cup");
  let found = false;
  for (const fixtures of groups.values()) {
    for (const match of fixtures) {
      if (match.matchDateGmt === result.day && match.id === result.id) {
        found = true;
      }
      if (String(match.matchDateGmt) <= result.day) {
        // The season index may still show the last result as live. Retry the
        // asynchronous read rather than publishing an incomplete table.
        requireScore(match);
      }
    }
  }
  if (!found) {
    throw new Error("The triggering result is not visible in the competition index yet.");
  }
  return groups;
}
