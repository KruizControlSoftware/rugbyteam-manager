import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  getSeasonCalendarDates,
  MatchTimeGmtSchema,
  TEAMS_PER_CUP,
  resolveFixtureKickoffTimeGmt,
} from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/weekly-cup-draw";
import type { Schema } from "../../data/resource";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { attributes } from "../shared/match-admission";
import { competitionDate, dueCupGroups, processCompetitions } from "../shared/competition-job";
import { cupFixtureId, cupHandoverId, cupHomeWon } from "../shared/cup-handover";
import type { CompetitionFixture, CompetitionJob } from "../shared/competition-job";
import { commit, key, read, table, valueOf } from "../shared/onboarding-store";
import type { Row } from "../shared/onboarding-store";
import { matchIndexDivision, fixtureExpiryEpoch } from "../shared/match-index";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

function winner(match: CompetitionFixture) {
  const home = cupHomeWon(match);
  return {
    inherited: false,
    id: String(home ? match.homeTeamId : match.awayTeamId),
    name: String(home ? match.homeTeamName : match.awayTeamName),
    isBot: Boolean(home ? match.homeIsBot : match.awayIsBot),
  };
}
type Winner = ReturnType<typeof winner>;
type Pair = { id: string; home: Winner; away: Winner };
type Round = { seasonMonth: string; cupLevel: number; cupRound: number; matchDateGmt: string };

async function advancingTeam(
  match: CompetitionFixture,
  checks: Array<TransactWriteItem>,
): Promise<Winner> {
  const team = winner(match);
  if (!team.isBot) {
    return team;
  }

  const id = cupHandoverId(String(match.seasonMonth), match.id);
  const marker = await read("MonthlyRolloverRun", id);
  const target = { TableName: table("MonthlyRolloverRun"), Key: key(id) };
  if (!marker) {
    // If activation commits after this read, the retired bot cannot be drawn.
    checks.push({ ConditionCheck: { ...target, ConditionExpression: "attribute_not_exists(id)" } });
    return team;
  }
  const successorId = marker.successorId?.S;
  if (
    marker.id?.S !== id ||
    marker.phase?.S !== "cup-handover" ||
    marker.month?.S !== match.seasonMonth ||
    marker.sourceMatchId?.S !== match.id ||
    marker.sourceVersion?.S !== match.updatedAt ||
    marker.sourceBotId?.S !== team.id ||
    Number(marker.cupLevel?.N) !== match.cupLevel ||
    Number(marker.cupRound?.N) !== match.cupRound ||
    !successorId ||
    successorId === team.id
  ) {
    throw new Error("Cannot verify the Cup handover.");
  }
  checks.push({
    ConditionCheck: {
      ...target,
      ConditionExpression:
        "sourceVersion = :version AND sourceBotId = :bot AND successorId = :club",
      ExpressionAttributeValues: {
        ":version": marker.sourceVersion,
        ":bot": marker.sourceBotId,
        ":club": marker.successorId,
      },
    },
  });
  return { id: successorId, name: "", isBot: false, inherited: true };
}

function matchesWinner(team: Winner, id: unknown, isBot: unknown) {
  // A transfer after a draw changes the scheduled side directly.
  return (
    id === team.id || (team.isBot && typeof id === "string" && id.length > 0 && isBot === false)
  );
}

function sourceGuard(match: CompetitionFixture): TransactWriteItem {
  return {
    ConditionCheck: {
      TableName: table("Match"),
      Key: key(match.id),
      ConditionExpression:
        "#status = :completed AND updatedAt = :version AND attribute_not_exists(rolloverCleanup)",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: {
        ":completed": valueOf("completed"),
        ":version": valueOf(match.updatedAt),
      },
    },
  };
}

async function participant(team: Winner, checks: Array<TransactWriteItem>) {
  if (team.isBot) {
    return { ...team, preferred: undefined };
  }
  const { data, errors } = await client.models.ManagerProfile.get({ id: team.id });
  if (errors?.length || !data || data.id !== team.id || data.deletionStartedAt || !data.updatedAt) {
    throw new Error("Cannot verify a cup participant.", { cause: errors });
  }
  const name = team.inherited ? data.teamName : team.name;
  if (
    typeof name !== "string" ||
    !name.trim() ||
    (team.inherited && data.isSquadInitialized !== true)
  ) {
    throw new Error("Cannot verify the club inheriting a Cup place.");
  }
  // Also protect a preference change or a deletion between the read and draw.
  checks.push({
    ConditionCheck: {
      TableName: table("ManagerProfile"),
      Key: key(team.id),
      ConditionExpression: "updatedAt = :version",
      ExpressionAttributeValues: { ":version": valueOf(data.updatedAt) },
    },
  });
  return {
    ...team,
    name,
    isBot: Boolean(data.deletionDate),
    preferred: MatchTimeGmtSchema.unwrap().parse(data.preferredMatchTimeGmt),
  };
}

function sameFixture(saved: Row | undefined, round: Round, pair: Pair) {
  // A later weekly preference change may legitimately have moved the time.
  return (
    saved?.id?.S === pair.id &&
    saved.competitionType?.S === "cup" &&
    saved.seasonMonth?.S === round.seasonMonth &&
    Number(saved.cupLevel?.N) === round.cupLevel &&
    Number(saved.cupRound?.N) === round.cupRound &&
    saved.matchDateGmt?.S === round.matchDateGmt &&
    saved.homeTeamId?.S === pair.home.id &&
    saved.awayTeamId?.S === pair.away.id &&
    !saved.rolloverCleanup?.BOOL
  );
}

async function resolveWinners(
  current: Array<CompetitionFixture>,
  writes: Array<TransactWriteItem>,
) {
  const winners = await Promise.all(current.map((match) => advancingTeam(match, writes)));
  if (new Set(winners.map((team) => team.id)).size !== winners.length) {
    throw new Error("Duplicate participant in the next cup round.");
  }
  return winners;
}

async function saveRound(
  round: Round,
  current: Array<CompetitionFixture>,
  existing: Array<CompetitionFixture>,
  retryConflict = true,
): Promise<number> {
  const writes = current.map(sourceGuard);
  const winners = await resolveWinners(current, writes);
  const pairs: Array<Pair> = [];
  for (let i = 0; i < winners.length; i += 2) {
    pairs.push({
      id: cupFixtureId(round, i / 2),
      home: winners[i],
      away: winners[i + 1],
    });
  }
  if (existing.some((match) => !pairs.some((pair) => pair.id === match.id))) {
    throw new Error("Unexpected fixture in the next cup round.");
  }
  const at = new Date().toISOString();
  let created = 0;
  for (const pair of pairs) {
    const saved = await read("Match", pair.id);
    if (saved) {
      if (!sameFixture(saved, round, pair)) {
        throw new Error("Conflicting fixture in the next cup round.");
      }
      writes.push({
        ConditionCheck: {
          TableName: table("Match"),
          Key: key(pair.id),
          ConditionExpression: "updatedAt = :version AND attribute_not_exists(rolloverCleanup)",
          ExpressionAttributeValues: { ":version": saved.updatedAt },
        },
      });
      continue;
    }
    const home = await participant(pair.home, writes);
    const away = await participant(pair.away, writes);
    const division = matchIndexDivision({ competitionType: "cup" });
    const item = attributes({
      ...round,
      id: pair.id,
      __typename: "Match",
      matchPartition: "GLOBAL",
      competitionType: "cup",
      division,
      "division#competitionType": division + "#cup",
      matchTimeGmt: resolveFixtureKickoffTimeGmt({
        homeIsBot: home.isBot,
        homePreferredTimeGmt: home.preferred,
        awayIsBot: away.isBot,
        awayPreferredTimeGmt: away.preferred,
      }),
      homeTeamId: home.id,
      homeTeamName: home.name,
      homeIsBot: home.isBot,
      awayTeamId: away.id,
      awayTeamName: away.name,
      awayIsBot: away.isBot,
      status: "scheduled",
      expiresAt: fixtureExpiryEpoch(round.seasonMonth),
      createdAt: at,
      updatedAt: at,
    });
    writes.push({
      Put: {
        TableName: table("Match"),
        Item: item,
        ConditionExpression: "attribute_not_exists(id)",
      },
    });
    created++;
  }
  if (created) {
    try {
      await commit(writes);
    } catch (error) {
      // A concurrent draw or a lost acknowledgement is safe only when every
      // fixture has the expected two participants in the correct order.
      for (const pair of pairs) {
        if (!sameFixture(await read("Match", pair.id), round, pair)) {
          if (
            retryConflict &&
            error instanceof Error &&
            error.name === "TransactionCanceledException"
          ) {
            return saveRound(round, current, existing, false);
          }
          throw error;
        }
      }
    }
  }
  return created;
}

export const handler = async (event?: CompetitionJob) => {
  const { seasonMonth, day, scheduled } = competitionDate(event?.scheduledTime);
  const { cupDates } = getSeasonCalendarDates(
    scheduled.getUTCFullYear(),
    scheduled.getUTCMonth() + 1,
  );
  const groups = await dueCupGroups(client, seasonMonth, event?.result);
  const resultDay = event?.result?.day;
  const roundsCreated = await processCompetitions(groups, async (cupLevel, matches) => {
    // Late first-season entrants can begin at the quarter-final, semi-final
    // or final. Only advance a complete bracket, including all its results.
    for (let round = 1; round < 4; round++) {
      const current = matches
        .filter((m) => m.cupRound === round)
        .sort((a, b) => a.id.localeCompare(b.id));
      if (!current.length) {
        continue;
      }
      if (resultDay && current.some((m) => String(m.matchDateGmt) > resultDay)) {
        continue;
      }
      const existing = matches.filter((m) => m.cupRound === round + 1);
      const size = TEAMS_PER_CUP / 2 ** round;
      if (current.some((m) => m.status !== "completed" && String(m.matchDateGmt) >= day)) {
        continue;
      }
      const teams = current.flatMap((m) => [m.homeTeamId, m.awayTeamId]);
      if (
        current.length !== size ||
        new Set(teams).size !== size * 2 ||
        teams.some((id) => !id) ||
        current.some((m) => !m.updatedAt || !m.matchDateGmt || !m.homeTeamName || !m.awayTeamName)
      ) {
        throw new Error("The source cup round is incomplete.");
      }
      const matchDateGmt = cupDates[round];
      if (!matchDateGmt) {
        throw new Error("The next cup date is missing.");
      }
      const next = { seasonMonth, cupLevel, cupRound: round + 1, matchDateGmt };
      if (existing.length === size / 2) {
        // A newly registered club can take a bot's place after the draw.
        // Check the bracket without overwriting an authorized handover.
        const winners = await resolveWinners(current, []);
        const clubs = new Set<string>();
        for (let i = 0; i < existing.length; i++) {
          const match = existing.find((m) => m.id === cupFixtureId(next, i));
          if (
            match?.matchDateGmt !== matchDateGmt ||
            !matchesWinner(winners[2 * i], match.homeTeamId, match.homeIsBot) ||
            !matchesWinner(winners[2 * i + 1], match.awayTeamId, match.awayIsBot)
          ) {
            throw new Error("Conflicting fixture in the drawn cup round.");
          }
          clubs.add(String(match.homeTeamId));
          clubs.add(String(match.awayTeamId));
        }
        if (clubs.size !== size) {
          throw new Error("Duplicate participant in the drawn cup round.");
        }
        continue;
      }
      return saveRound(next, current, existing);
    }
    return 0;
  });
  return { seasonMonth, roundsCreated };
};
