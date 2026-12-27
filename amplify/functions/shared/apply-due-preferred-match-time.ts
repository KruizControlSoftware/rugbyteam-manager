import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { changeKickoff, readKickoff } from "./kickoff-preference";
import type { Kickoff } from "./kickoff-preference";
import { listPages } from "./list-all-pages";
import { commit, guardDeletion, key, table, valueOf } from "./onboarding-store";

type DataClient = ReturnType<typeof generateClient<Schema>>;
type Fixture = Schema["Match"]["type"];

function reschedule(match: Fixture, time: string, at: string): TransactWriteItem {
  // A bot can be replaced by a human between the index read and the commit.
  // Never move a fixture that has started, changed sides or already moved.
  return {
    Update: {
      TableName: table("Match"),
      Key: key(match.id),
      UpdateExpression: "SET matchTimeGmt = :time, updatedAt = :now",
      ConditionExpression:
        "#status = :scheduled AND matchDateGmt = :day AND competitionType = :type AND " +
        "homeTeamId = :home AND awayTeamId = :away AND homeIsBot = :bot AND " +
        "matchTimeGmt = :oldTime AND updatedAt = :version",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: {
        ":time": valueOf(time),
        ":now": valueOf(at),
        ":scheduled": valueOf("scheduled"),
        ":day": valueOf(String(match.matchDateGmt)),
        ":type": valueOf(String(match.competitionType)),
        ":home": valueOf(String(match.homeTeamId)),
        ":away": valueOf(String(match.awayTeamId)),
        ":bot": valueOf(Boolean(match.homeIsBot)),
        ":oldTime": valueOf(String(match.matchTimeGmt ?? "19:00")),
        ":version": valueOf(match.updatedAt),
      },
    },
  };
}

export async function applyDuePreferredMatchTime(
  client: DataClient,
  preference: Kickoff,
  weekStartGmt: string,
  todayGmt = new Date().toISOString().slice(0, 10),
) {
  const { id, pending, effective } = preference;
  if (!pending || !effective || effective > weekStartGmt || effective > todayGmt) {
    return;
  }
  const at = new Date().toISOString();
  const query = { matchDateGmt: { ge: todayGmt }, limit: 100 };
  const matchUpdates = new Map<string, TransactWriteItem>();
  for (const fetch of [
    (nextToken?: string) =>
      client.models.Match.listMatchesByHomeTeamAndDate({ homeTeamId: id, ...query, nextToken }),
    (nextToken?: string) =>
      client.models.Match.listMatchesByAwayTeamAndDate({ awayTeamId: id, ...query, nextToken }),
  ]) {
    for await (const page of listPages(fetch, "Could not load upcoming fixtures.")) {
      for (const match of page) {
        if (
          match.status !== "scheduled" ||
          String(match.matchDateGmt) < todayGmt ||
          (match.competitionType !== "league" && match.competitionType !== "cup") ||
          (match.homeTeamId !== id && !(match.homeIsBot && match.awayTeamId === id))
        ) {
          continue;
        }
        matchUpdates.set(match.id, reschedule(match, pending, at));
      }
    }
  }

  // One season has at most 20 championship games and four cup rounds per team.
  // Keep the pending marker intact if any part of the change cannot commit.
  try {
    await commit([
      guardDeletion(id),
      changeKickoff(preference, {
        preferredMatchTimeGmt: valueOf(pending),
        pendingPreferredMatchTimeGmt: valueOf(null),
        preferredMatchTimeEffectiveDateGmt: valueOf(null),
      }),
      ...matchUpdates.values(),
    ]);
  } catch (error) {
    // A competing rollover or a lost response may have already finished this
    // change. Never compensate by overwriting a newer week's fixture times.
    const latest = await readKickoff(id);
    if (!latest || !latest.effective || latest.effective > weekStartGmt) {
      return;
    }
    throw error;
  }
}
