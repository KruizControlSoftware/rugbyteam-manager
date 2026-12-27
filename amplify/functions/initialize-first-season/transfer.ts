import type { Row } from "../shared/onboarding-store";
import { cupFixtureId, cupHandoverId, cupHomeWon } from "../shared/cup-handover";
import { attributes } from "../shared/match-admission";
import { fixtureExpiryEpoch } from "../shared/match-index";
import { resolveFixtureKickoffTimeGmt, TEAMS_PER_CUP } from "@rugbyteam-manager/schemas";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { fieldsForUpdate, key, scan, table, valueOf } from "../shared/onboarding-store";

// A win may have no fixture to update yet. Bind the place to this result
// without changing the historical participants or publishing a partial draw.
function undrawnPlace(
  month: string,
  bot: string,
  club: string,
  results: Array<{ match: Row; homeWon: boolean }>,
): Array<TransactWriteItem> {
  const seen = new Set<number>();
  const cupLevel = Number(results[0].match.cupLevel?.N);
  let latestResult = results[0];
  for (const entry of results) {
    const result = entry.match;
    const round = Number(result.cupRound?.N);
    if (
      !Number.isSafeInteger(cupLevel) ||
      cupLevel < 1 ||
      Number(result.cupLevel?.N) !== cupLevel ||
      !Number.isInteger(round) ||
      round < 1 ||
      round > 4 ||
      seen.has(round)
    ) {
      throw new Error("Cannot verify the Cup round. Please retry setup.");
    }
    seen.add(round);
    if (round > Number(latestResult.match.cupRound.N)) {
      latestResult = entry;
    }
  }
  const latest = latestResult.match;
  const cupRound = Number(latest.cupRound.N);
  if (cupRound === 4) {
    return [];
  }
  const home = latest.homeTeamId?.S === bot;
  const sourceMatchId = latest.id?.S;
  const sourceVersion = latest.updatedAt?.S;
  if (
    !sourceMatchId ||
    !sourceVersion ||
    !latest.homeTeamId?.S ||
    !latest.awayTeamId?.S ||
    latest.homeTeamId.S === latest.awayTeamId.S ||
    !(home ? latest.homeIsBot : latest.awayIsBot)?.BOOL
  ) {
    throw new Error("Cannot verify the Cup participant. Please retry setup.");
  }
  if (home !== latestResult.homeWon) {
    return [];
  }

  const next = { seasonMonth: month, cupLevel, cupRound: cupRound + 1 };
  const matchTable = table("Match");
  return [
    {
      Put: {
        TableName: table("MonthlyRolloverRun"),
        Item: attributes({
          id: cupHandoverId(month, sourceMatchId),
          __typename: "MonthlyRolloverRun",
          phase: "cup-handover",
          month,
          cupLevel,
          cupRound,
          sourceMatchId,
          sourceVersion,
          sourceBotId: bot,
          successorId: club,
          expiresAt: fixtureExpiryEpoch(month),
        }),
        ConditionExpression: "attribute_not_exists(id)",
      },
    },
    {
      ConditionCheck: {
        TableName: matchTable,
        Key: key(sourceMatchId),
        ConditionExpression:
          "#status = :completed AND updatedAt = :version AND homeTeamId = :home AND awayTeamId = :away AND attribute_not_exists(rolloverCleanup)",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":completed": valueOf("completed"),
          ":version": latest.updatedAt,
          ":home": latest.homeTeamId,
          ":away": latest.awayTeamId,
        },
      },
    },
    // The scan does not give a snapshot across pages. If the draw won the
    // race, abort activation so setup can re-read and transfer the actual game.
    ...Array.from({ length: TEAMS_PER_CUP / 2 ** next.cupRound }, (_, slot) => ({
      ConditionCheck: {
        TableName: matchTable,
        Key: key(cupFixtureId(next, slot)),
        ConditionExpression: "attribute_not_exists(id)",
      },
    })),
  ];
}

// A GSI can omit a newly scheduled match. Only on a bot handover, read the
// authoritative participants and condition every transfer on that snapshot.
export async function planTransfer(
  bot: string,
  level: number,
  today: string,
  club: string,
  name: string,
  times: Map<string, string>,
) {
  const month = today.slice(0, 7);
  const writes: Array<TransactWriteItem> = [];
  const fields = [
    "id",
    "seasonMonth",
    "homeTeamId",
    "awayTeamId",
    "matchDateGmt",
    "homeIsBot",
    "awayIsBot",
    "status",
    "updatedAt",
    "competitionType",
    "division",
    "cupLevel",
    "cupRound",
    "homeScore",
    "awayScore",
  ];
  let hasChampionship = false;
  const completedCup: Array<Row> = [];
  let scheduledCup = false;
  for await (const row of scan("Match", fields, {
    expression: "#f1 = :month AND (#f2 = :bot OR #f3 = :bot)",
    values: { ":month": { S: month }, ":bot": { S: bot } },
  })) {
    if (row.competitionType?.S === "league") {
      if (Number(row.division?.N) !== level) {
        throw new Error("The Championship division changed. Please retry setup.");
      }
      hasChampionship = true;
    } else if (row.competitionType?.S === "cup") {
      if (row.status?.S === "completed") {
        completedCup.push(row);
      } else {
        scheduledCup = true;
      }
    }
    if (row.status?.S === "completed") {
      continue;
    }
    if (row.status?.S !== "scheduled" || !row.updatedAt?.S) {
      throw new Error("A fixture is in progress. Please retry setup later.");
    }
    const home = row.homeTeamId.S === bot;
    const homeId = home ? club : row.homeTeamId.S!;
    const awayId = home ? row.awayTeamId.S! : club;
    const side = home ? "home" : "away";
    const time =
      row.matchDateGmt.S! > today
        ? resolveFixtureKickoffTimeGmt({
            homeIsBot: !home && Boolean(row.homeIsBot?.BOOL),
            homePreferredTimeGmt: times.get(homeId),
            awayIsBot: home && Boolean(row.awayIsBot?.BOOL),
            awayPreferredTimeGmt: times.get(awayId),
          })
        : undefined;
    const fields: Row = {
      [side + "TeamId"]: { S: club },
      [side + "TeamName"]: { S: name },
      [side + "IsBot"]: { BOOL: false },

      updatedAt: { S: new Date().toISOString() },
    };
    if (time) {
      fields.matchTimeGmt = { S: time };
    }
    const update = fieldsForUpdate(fields);
    writes.push({
      Update: {
        TableName: table("Match"),
        Key: key(row.id.S!),
        ...update,
        ConditionExpression:
          "#status = :scheduled AND attribute_not_exists(rolloverCleanup) AND updatedAt = :version AND homeTeamId = :home AND awayTeamId = :away",
        ExpressionAttributeNames: { ...update.ExpressionAttributeNames, "#status": "status" },
        ExpressionAttributeValues: {
          ...update.ExpressionAttributeValues,
          ":scheduled": { S: "scheduled" },
          ":version": row.updatedAt,
          ":home": row.homeTeamId,
          ":away": row.awayTeamId,
        },
      },
    });
  }
  // The season index may have omitted a Cup fixture. Do not delete the
  // bot or publish the planned writes when the authoritative read disagrees.
  if ((scheduledCup || completedCup.length) && !hasChampionship) {
    throw new Error("The Championship vacancy changed. Please retry setup.");
  }
  // A result without a winner cannot justify a handover, even if a later
  // fixture is already present or the match is the Cup final.
  const results = completedCup.map((match) => ({
    match,
    homeWon: cupHomeWon({
      status: "completed",
      homeScore: Number(match.homeScore?.N),
      awayScore: Number(match.awayScore?.N),
    }),
  }));
  if (!scheduledCup && results.length) {
    writes.push(...undrawnPlace(month, bot, club, results));
  }
  writes.push({
    Delete: {
      TableName: table("BotTeam"),
      Key: key(bot),
      ConditionExpression: "seasonMonth = :month AND #division = :level",
      ExpressionAttributeNames: { "#division": "division" },
      ExpressionAttributeValues: { ":month": { S: month }, ":level": valueOf(level) },
    },
  });
  return writes;
}
