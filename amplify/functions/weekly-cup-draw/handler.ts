import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { DEFAULT_MATCH_TIME_GMT, resolveFixtureKickoffTimeGmt } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/weekly-cup-draw";
import type { Schema } from "../../data/resource";
import { matchIndexLevel } from "../shared/match-index";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

function monthExpiryEpoch(month: string): number {
  const [yearText, monthText] = month.split("-");
  return Math.floor(Date.UTC(Number(yearText), Number(monthText), 1) / 1000);
}

interface CupTeam {
  id: string;
  name: string;
  isBot: boolean;
}

function parseNextSaturday(date: string): string {
  const next = new Date(`${date}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 7);
  return next.toISOString().slice(0, 10);
}

async function ensureFixture(
  input: Omit<Schema["Match"]["type"], "createdAt" | "updatedAt">,
): Promise<void> {
  const { data: existing, errors: getErrors } = await client.models.Match.get({
    id: String(input.id),
  });
  if (getErrors?.length) {
    throw new Error(getErrors[0]?.message ?? `Could not check cup fixture ${String(input.id)}.`);
  }
  if (existing) {
    return;
  }
  const created = await client.models.Match.create({
    ...input,
    leagueLevel: matchIndexLevel(input),
    expiresAt: monthExpiryEpoch(String(input.seasonMonth)),
  });
  if (created.errors?.length && !(await client.models.Match.get({ id: String(input.id) })).data) {
    throw new Error(
      created.errors[0]?.message ?? `Could not persist cup fixture ${String(input.id)}.`,
    );
  }
}

export const handler = async (): Promise<{ seasonMonth: string; roundsCreated: number }> => {
  const seasonMonth = new Date().toISOString().slice(0, 7);
  const firstPage = await client.models.Match.listMatchesBySeasonAndCompetition({
    seasonMonth,
    competitionType: "cup",
  });
  if (firstPage.errors?.length) {
    throw new Error(firstPage.errors[0]?.message ?? "Could not load current cup fixtures.");
  }
  const matches = [...firstPage.data];
  let nextToken = firstPage.nextToken;
  while (nextToken) {
    const page = await client.models.Match.listMatchesBySeasonAndCompetition({
      seasonMonth,
      competitionType: "cup",
      nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load all current cup fixtures.");
    }
    matches.push(...page.data);
    nextToken = page.nextToken;
  }

  const matchesByCup = new Map<number, typeof matches>();
  for (const match of matches) {
    const level = Number(match.cupLevel ?? 1);
    const rows = matchesByCup.get(level) ?? [];
    rows.push(match);
    matchesByCup.set(level, rows);
  }

  const roundsToCreate: Array<{
    level: number;
    nextRound: number;
    matchDate: string;
    winners: Array<CupTeam>;
  }> = [];
  for (const [level, cupMatches] of matchesByCup) {
    for (let round = 1; round < 4; round += 1) {
      const current = cupMatches
        .filter((match) => Number(match.cupRound ?? 0) === round)
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
      if (current.length < 2 || !current.every((match) => match.status === "completed")) {
        continue;
      }

      const nextRound = round + 1;
      const scheduled = cupMatches.filter((match) => Number(match.cupRound ?? 0) === nextRound);
      const expectedCount = Math.ceil(current.length / 2);
      if (scheduled.length >= expectedCount) {
        continue;
      }

      const winners = current.map((match): CupTeam => {
        const homeWins = Number(match.homeScore ?? 0) >= Number(match.awayScore ?? 0);
        return homeWins
          ? {
              id: String(match.homeTeamId),
              name: String(match.homeTeamName),
              isBot: Boolean(match.homeIsBot),
            }
          : {
              id: String(match.awayTeamId),
              name: String(match.awayTeamName),
              isBot: Boolean(match.awayIsBot),
            };
      });
      const nextDate = current.map((match) => String(match.matchDateGmt)).sort()[0];
      if (!nextDate) {
        continue;
      }
      roundsToCreate.push({
        level,
        nextRound,
        matchDate: parseNextSaturday(nextDate),
        winners,
      });
    }
  }

  const humanIds = [
    ...new Set(
      roundsToCreate.flatMap((round) =>
        round.winners.filter((team) => !team.isBot).map((team) => team.id),
      ),
    ),
  ];
  const profiles = await Promise.all(
    humanIds.map((id) => client.models.ManagerProfile.get({ id })),
  );
  const preferredById = new Map<string, string>();
  const scheduledDeletionById = new Set<string>();
  for (const profile of profiles) {
    if (profile.data) {
      if (profile.data.deletionDate) {
        scheduledDeletionById.add(String(profile.data.id));
      }
      preferredById.set(
        String(profile.data.id),
        String(profile.data.preferredMatchTimeGmt ?? DEFAULT_MATCH_TIME_GMT),
      );
    }
  }

  let createdCount = 0;
  for (const round of roundsToCreate) {
    for (let index = 0; index + 1 < round.winners.length; index += 2) {
      const home = round.winners[index];
      const away = round.winners[index + 1];
      if (!home || !away) {
        continue;
      }
      const id = `${seasonMonth}-cup-${round.level}-round-${round.nextRound}-${index / 2}`;
      const homeIsBot = home.isBot || scheduledDeletionById.has(home.id);
      const awayIsBot = away.isBot || scheduledDeletionById.has(away.id);
      await ensureFixture({
        id,
        seasonMonth,
        competitionType: "cup",
        cupLevel: round.level,
        cupRound: round.nextRound,
        matchDateGmt: round.matchDate,
        matchTimeGmt: resolveFixtureKickoffTimeGmt({
          homeIsBot,
          homePreferredTimeGmt: preferredById.get(home.id),
          awayIsBot,
          awayPreferredTimeGmt: preferredById.get(away.id),
        }),
        homeTeamId: home.id,
        homeTeamName: home.name,
        homeIsBot,
        awayTeamId: away.id,
        awayTeamName: away.name,
        awayIsBot,
        homeScore: null,
        awayScore: null,
        status: "scheduled",
      });
      createdCount += 1;
    }
  }
  return { seasonMonth, roundsCreated: createdCount };
};
