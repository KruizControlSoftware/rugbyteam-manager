import { getSeasonCalendarDates } from "@rugbyteam-manager/schemas";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/recompute-league-standings";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

function monthExpiryEpoch(month: string): number {
  const [yearText, monthText] = month.split("-");
  return Math.floor(Date.UTC(Number(yearText), Number(monthText), 1) / 1000);
}

type Standing = {
  id: string;
  seasonMonth: string;
  division: number;
  teamId: string;
  teamName: string;
  isBot: boolean;
  rank: number;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  pointsFor: number;
  pointsAgainst: number;
  bonusPoints: number;
  tablePoints: number;
  expiresAt: number;
};

async function upsertStanding(standing: Standing): Promise<void> {
  const { data: existing, errors: getErrors } = await client.models.LeagueStanding.get({
    id: standing.id,
  });
  if (getErrors?.length) {
    throw new Error(getErrors[0]?.message ?? `Could not read standing ${standing.id}.`);
  }
  const result = existing
    ? await client.models.LeagueStanding.update(standing)
    : await client.models.LeagueStanding.create(standing);
  if (result.errors?.length) {
    throw new Error(result.errors[0]?.message ?? `Could not persist standing ${standing.id}.`);
  }
}

export const handler = async (event?: {
  scheduledTime?: string;
}): Promise<{ seasonMonth: string; standingsSaved: number }> => {
  const scheduled = event?.scheduledTime ? new Date(event.scheduledTime) : new Date();
  const seasonMonth = scheduled.toISOString().slice(0, 7);
  // Only short months have a championship result to process on Sunday.
  if (event?.scheduledTime && scheduled.getUTCDay() === 0) {
    const yesterday = new Date(scheduled.getTime() - 86_400_000).toISOString().slice(0, 10);
    const calendar = getSeasonCalendarDates(
      scheduled.getUTCFullYear(),
      scheduled.getUTCMonth() + 1,
    );
    if (!calendar.championshipDates.includes(yesterday)) {
      return { seasonMonth, standingsSaved: 0 };
    }
  }
  const firstPage = await client.models.Match.listMatchesBySeasonAndCompetition({
    seasonMonth,
    competitionType: { eq: "league" },
  });
  if (firstPage.errors?.length) {
    throw new Error(firstPage.errors[0]?.message ?? "Could not load current league fixtures.");
  }
  const matches = [...firstPage.data];
  let nextToken = firstPage.nextToken;
  while (nextToken) {
    const page = await client.models.Match.listMatchesBySeasonAndCompetition({
      seasonMonth,
      competitionType: { eq: "league" },
      nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load all current league fixtures.");
    }
    matches.push(...page.data);
    nextToken = page.nextToken;
  }

  const byDivision = new Map<number, Array<(typeof matches)[number]>>();
  for (const match of matches) {
    const level = Number(match.division ?? 1);
    const rows = byDivision.get(level) ?? [];
    rows.push(match);
    byDivision.set(level, rows);
  }

  const standings: Array<Standing> = [];
  for (const [division, divisionMatches] of byDivision) {
    const table = new Map<string, Omit<Standing, "id" | "seasonMonth" | "rank" | "expiresAt">>();
    for (const match of divisionMatches) {
      for (const [teamId, teamName, isBot] of [
        [String(match.homeTeamId), String(match.homeTeamName), Boolean(match.homeIsBot)],
        [String(match.awayTeamId), String(match.awayTeamName), Boolean(match.awayIsBot)],
      ] as const) {
        if (!table.has(teamId)) {
          table.set(teamId, {
            division,
            teamId,
            teamName,
            isBot,
            played: 0,
            won: 0,
            drawn: 0,
            lost: 0,
            pointsFor: 0,
            pointsAgainst: 0,
            bonusPoints: 0,
            tablePoints: 0,
          });
        }
      }
      if (
        match.status !== "completed" ||
        typeof match.homeScore !== "number" ||
        typeof match.awayScore !== "number"
      ) {
        continue;
      }
      const home = table.get(String(match.homeTeamId));
      const away = table.get(String(match.awayTeamId));
      if (!home || !away) {
        continue;
      }

      home.played += 1;
      away.played += 1;
      home.pointsFor += match.homeScore;
      home.pointsAgainst += match.awayScore;
      away.pointsFor += match.awayScore;
      away.pointsAgainst += match.homeScore;
      if (match.homeScore > match.awayScore) {
        home.won += 1;
        home.tablePoints += 4;
        away.lost += 1;
        if (match.homeScore - match.awayScore <= 7) {
          away.bonusPoints += 1;
          away.tablePoints += 1;
        }
      } else if (match.awayScore > match.homeScore) {
        away.won += 1;
        away.tablePoints += 4;
        home.lost += 1;
        if (match.awayScore - match.homeScore <= 7) {
          home.bonusPoints += 1;
          home.tablePoints += 1;
        }
      } else {
        home.drawn += 1;
        away.drawn += 1;
        home.tablePoints += 2;
        away.tablePoints += 2;
      }
    }

    const sorted = [...table.values()].sort((a, b) => {
      if (b.tablePoints !== a.tablePoints) {
        return b.tablePoints - a.tablePoints;
      }
      const diff = b.pointsFor - b.pointsAgainst - (a.pointsFor - a.pointsAgainst);
      if (diff !== 0) {
        return diff;
      }
      return b.pointsFor - a.pointsFor;
    });
    sorted.forEach((row, index) => {
      standings.push({
        ...row,
        id: `${seasonMonth}-${division}-${row.teamId}`,
        seasonMonth,
        expiresAt: monthExpiryEpoch(seasonMonth),
        rank: index + 1,
      });
    });
  }

  const concurrency = 10;
  for (let index = 0; index < standings.length; index += concurrency) {
    await Promise.all(standings.slice(index, index + concurrency).map(upsertStanding));
  }
  return { seasonMonth, standingsSaved: standings.length };
};
