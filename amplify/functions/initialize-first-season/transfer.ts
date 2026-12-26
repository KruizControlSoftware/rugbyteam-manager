import type { Row } from "../shared/onboarding-store";
import { resolveFixtureKickoffTimeGmt } from "@rugbyteam-manager/schemas";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { fieldsForUpdate, key, scan, table, valueOf } from "../shared/onboarding-store";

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
  ];
  for await (const row of scan("Match", fields, {
    expression: "#f1 = :month AND (#f2 = :bot OR #f3 = :bot)",
    values: { ":month": { S: month }, ":bot": { S: bot } },
  })) {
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
          "#status = :scheduled AND updatedAt = :version AND homeTeamId = :home AND awayTeamId = :away",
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
