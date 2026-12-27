import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { attributes } from "../shared/match-admission";
import {
  competitionDate,
  competitionGroups,
  divisionFixtures,
  processCompetitions,
  requireScore,
} from "../shared/competition-job";
import { commit, fieldsForUpdate, key, read, table, valueOf } from "../shared/onboarding-store";
import type { CompetitionFixture, CompetitionJob } from "../shared/competition-job";
import {
  buildLeagueStandings,
  fixtureVersion,
  divisionVersion,
  snapshotKey,
  prepareTotals,
} from "../shared/championship";
import { fixtureExpiryEpoch } from "../shared/match-index";
import type { LeagueStandingRow } from "@rugbyteam-manager/schemas";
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

type Standing = LeagueStandingRow & { id: string; seasonMonth: string; expiresAt: number };

function standingUpdate(standing: Standing, asOf: string, now: string): TransactWriteItem {
  const { id, ...row } = standing;
  const update = fieldsForUpdate(
    attributes({
      ...row,
      leagueStandingPartition: "GLOBAL",
      __typename: "LeagueStanding",
      updatedAt: now,
      standingsAsOf: asOf,
    }),
  );
  return {
    Update: {
      ...update,
      TableName: table("LeagueStanding"),
      Key: key(id),
      UpdateExpression:
        update.UpdateExpression + ", createdAt = if_not_exists(createdAt, :created)",
      ConditionExpression:
        "attribute_not_exists(id) OR (seasonMonth = :month AND #division = :division AND teamId = :team AND (attribute_not_exists(standingsAsOf) OR standingsAsOf <= :day) AND #played <= :played)",
      ExpressionAttributeNames: {
        ...update.ExpressionAttributeNames,
        "#division": "division",
        "#played": "played",
      },
      ExpressionAttributeValues: {
        ...update.ExpressionAttributeValues,
        ":created": valueOf(now),
        ":month": valueOf(standing.seasonMonth),
        ":division": valueOf(standing.division),
        ":team": valueOf(standing.teamId),
        ":day": valueOf(asOf),
        ":played": valueOf(standing.played),
      },
    },
  };
}

async function saveDivision(rows: Array<Standing>, asOf: string, checkpoint: TransactWriteItem) {
  const now = new Date().toISOString();
  try {
    await commit([...rows.map((row) => standingUpdate(row, asOf, now)), checkpoint]);
  } catch (error) {
    // A reply may be lost after the whole division committed. Never compensate
    // with individual writes or let an old invocation roll back a newer table.
    const confirmed = await Promise.all(
      rows.map(async (row) => {
        const saved = await read("LeagueStanding", row.id);
        if (
          !saved ||
          saved.teamId?.S !== row.teamId ||
          saved.seasonMonth?.S !== row.seasonMonth ||
          Number(saved.division?.N) !== row.division
        ) {
          return false;
        }
        if ((saved.standingsAsOf?.S ?? "") > asOf) {
          return true;
        }
        return (
          saved.standingsAsOf?.S === asOf &&
          Object.entries(row).every(([field, value]) => {
            const stored = saved[field];
            if (typeof value === "number") {
              return Number(stored?.N) === value;
            }
            return typeof value === "boolean" ? stored?.BOOL === value : stored?.S === value;
          })
        );
      }),
    );
    if (!confirmed.every(Boolean)) {
      throw error;
    }
  }
  return rows.length;
}

// A division index can still show the just-finished game (or another game
// finishing alongside it) as live. Read the actual score before publishing.
async function reconcile(match: CompetitionFixture, day: string) {
  if (match.status === "completed" || String(match.matchDateGmt) > day) {
    return match;
  }
  const row = await read("Match", match.id);
  if (
    !row ||
    row.homeTeamId?.S !== match.homeTeamId ||
    row.awayTeamId?.S !== match.awayTeamId ||
    row.seasonMonth?.S !== match.seasonMonth ||
    row.matchDateGmt?.S !== match.matchDateGmt ||
    Number(row.division?.N) !== match.division ||
    row.competitionType?.S !== "league"
  ) {
    throw new Error("Championship fixture changed during scoring.");
  }
  if (row.status?.S !== "completed") {
    return match;
  }
  return {
    ...match,
    status: "completed" as const,
    homeScore: Number(row.homeScore?.N),
    awayScore: Number(row.awayScore?.N),
    updatedAt: row.updatedAt?.S ?? match.updatedAt,
  };
}

async function publish(
  seasonMonth: string,
  day: string,
  division: number,
  matches: Array<CompetitionFixture>,
  early?: { checkpoint: Awaited<ReturnType<typeof read>> },
) {
  const id = snapshotKey(seasonMonth, division);
  const previous = early ? early.checkpoint : await read("MonthlyRolloverRun", id);
  const inputVersion = divisionVersion(matches.map(fixtureVersion));
  if (!early && matches.some((m) => m.status !== "completed" && String(m.matchDateGmt) < day)) {
    throw new Error("Waiting for a championship result.");
  }
  if (previous?.inputVersion?.S === inputVersion || (previous?.standingsAsOf?.S ?? "") > day) {
    return 0;
  }
  const teams = new Map<string, { id: string; name: string; isBot: boolean }>();
  const games = [];
  for (const match of matches) {
    if (
      !match.homeTeamId ||
      !match.homeTeamName ||
      !match.awayTeamName ||
      !match.awayTeamId ||
      match.homeTeamId === match.awayTeamId ||
      !String(match.matchDateGmt).startsWith(seasonMonth + "-")
    ) {
      throw new Error("Missing or repeated championship participant.");
    }
    for (const [teamId, name, isBot] of [
      [String(match.homeTeamId), String(match.homeTeamName), Boolean(match.homeIsBot)],
      [String(match.awayTeamId), String(match.awayTeamName), Boolean(match.awayIsBot)],
    ] as const) {
      if (!teams.has(teamId)) {
        teams.set(teamId, { id: teamId, name, isBot: Boolean(isBot) });
      }
    }
    if (match.status !== "completed") {
      continue;
    }
    games.push({
      homeTeamId: String(match.homeTeamId),
      awayTeamId: String(match.awayTeamId),
      ...requireScore(match),
    });
  }
  const rows = buildLeagueStandings(seasonMonth, division, [...teams.values()], games);
  const now = new Date().toISOString();
  // Only a complete division read through the independent division index
  // can replace that read at rollover. The season index must agree then.
  const totals = early && games.length === matches.length ? prepareTotals(rows) : undefined;
  const checkpoint: TransactWriteItem = {
    Put: {
      TableName: table("MonthlyRolloverRun"),
      Item: attributes({
        id,
        __typename: "MonthlyRolloverRun",
        month: seasonMonth,
        phase: "standings",
        inputVersion,
        totals,
        standingsAsOf: day,
        createdAt: previous?.createdAt?.S ?? now,
        updatedAt: now,
        expiresAt: fixtureExpiryEpoch(seasonMonth),
      }),
      ...(previous
        ? {
            ConditionExpression: "inputVersion = :prior",
            ExpressionAttributeValues: { ":prior": valueOf(previous.inputVersion?.S) },
          }
        : { ConditionExpression: "attribute_not_exists(id)" }),
    },
  };
  return saveDivision(
    rows.map((row) => ({
      ...row,
      id: seasonMonth + "-" + division + "-" + row.teamId,
      seasonMonth,
      expiresAt: monthExpiryEpoch(seasonMonth),
    })),
    day,
    checkpoint,
  );
}

async function publishResult(
  seasonMonth: string,
  day: string,
  result: NonNullable<CompetitionJob["result"]>,
) {
  if (!result.id || !result.day?.startsWith(seasonMonth + "-") || result.day > day) {
    return 0;
  }
  const source = await read("Match", result.id);
  const division = Number(source?.division?.N);
  if (
    !Number.isSafeInteger(division) ||
    division < 1 ||
    source?.status?.S !== "completed" ||
    source.competitionType?.S !== "league" ||
    source.seasonMonth?.S !== seasonMonth ||
    source.matchDateGmt?.S !== result.day
  ) {
    throw new Error("Could not verify completed Championship fixture.");
  }
  async function refreshDivision() {
    const checkpoint = await read("MonthlyRolloverRun", snapshotKey(seasonMonth, division));
    const group = await divisionFixtures(client, seasonMonth, division);
    const fixtures = group.get(division) ?? [];
    const matches = await Promise.all(fixtures.map((match) => reconcile(match, day)));
    const trigger = matches.find((m) => m.id === result.id);
    if (
      !trigger ||
      trigger.matchDateGmt !== result.day ||
      trigger.homeTeamId !== source?.homeTeamId?.S ||
      trigger.awayTeamId !== source?.awayTeamId?.S ||
      trigger.status !== "completed" ||
      trigger.homeScore !== Number(source?.homeScore?.N) ||
      trigger.awayScore !== Number(source?.awayScore?.N)
    ) {
      throw new Error("Waiting for the completed match in the division index.");
    }
    return publish(seasonMonth, day, division, matches, { checkpoint });
  }
  // Re-read after concurrent finishes. Never combine scores from different
  // reads by adding deltas to an already published table.
  for (let attempt = 0; ; attempt++) {
    try {
      return await refreshDivision();
    } catch (error) {
      if (attempt >= 2) {
        throw error;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 80 * 2 ** attempt);
      });
    }
  }
}

export const handler = async (
  event?: CompetitionJob,
): Promise<{ seasonMonth: string; standingsSaved: number }> => {
  const { scheduled, day, seasonMonth } = competitionDate(event?.scheduledTime);
  if (event?.result) {
    return { seasonMonth, standingsSaved: await publishResult(seasonMonth, day, event.result) };
  }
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
  const byDivision = await competitionGroups(client, seasonMonth, "league");
  const standingsSaved = await processCompetitions(byDivision, (division, matches) =>
    publish(seasonMonth, day, division, matches),
  );
  return { seasonMonth, standingsSaved };
};
