import { BatchGetItemCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { InvokeCommand } from "@aws-sdk/client-lambda";
import type { LambdaClient } from "@aws-sdk/client-lambda";
import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { fixtureVersion } from "../shared/championship";
import { requireScore } from "../shared/competition-job";
import { listPages } from "../shared/list-all-pages";
import { key, read, table } from "../shared/onboarding-store";
import type { MonthlyRun } from "./journal";

const db = new DynamoDBClient({});
type Client = ReturnType<typeof generateClient<Schema>>;
type Match = Schema["Match"]["type"];

export const historyCompetitions = ["league", "cup", "challenge", "friendly"] as const;

export function previousFixtures(
  client: Client,
  month: string,
  type: (typeof historyCompetitions)[number],
) {
  return listPages(
    (nextToken) =>
      client.models.Match.listMatchesBySeasonAndCompetition({
        seasonMonth: month,
        competitionType: { eq: type },
        nextToken,
      }),
    `Could not load previous-season ${type} matches.`,
  );
}

// A score is committed just before the terminal event. Check only session
// keys and status, without loading every game's roster and private state.
async function openSessions(ids: Array<string>) {
  const name = table("MatchSession");
  const pending = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 100) {
    let keys = ids.slice(offset, offset + 100).map(key);
    for (let attempt = 0; keys.length; attempt++) {
      if (attempt === 4) {
        throw new Error("Could not verify every previous-season match session.");
      }
      if (attempt) {
        await new Promise((resolve) => {
          setTimeout(resolve, 40 * 2 ** attempt);
        });
      }
      const result = await db.send(
        new BatchGetItemCommand({
          RequestItems: {
            [name]: {
              Keys: keys,
              ConsistentRead: true,
              ProjectionExpression: "id, #status",
              ExpressionAttributeNames: { "#status": "status" },
            },
          },
        }),
      );
      for (const row of result.Responses?.[name] ?? []) {
        if (!row.id?.S) {
          throw new Error("Invalid previous-season match session.");
        }
        if (row.status?.S !== "completed") {
          pending.add(row.id.S);
        }
      }
      // DynamoDB may return partial results. A missing session is safe only
      // once its key was processed (older sessions may already have expired).
      keys = (result.UnprocessedKeys?.[name]?.Keys ?? []).map((row) => {
        if (!row.id?.S) {
          throw new Error("Invalid unprocessed session key.");
        }
        return key(row.id.S);
      });
    }
  }
  return pending;
}

export function checkedResult(match: Match, month: string, cutoff: string) {
  if (
    !match.id ||
    match.seasonMonth !== month ||
    !match.homeTeamId ||
    !match.awayTeamId ||
    match.homeTeamId === match.awayTeamId ||
    !String(match.matchDateGmt).startsWith(month + "-")
  ) {
    throw new Error("Invalid previous-season fixture.");
  }
  if (
    match.competitionType === "league" &&
    match.updatedAt &&
    Date.parse(match.updatedAt) > Date.parse(cutoff)
  ) {
    throw new Error(
      "A championship result changed after the standings snapshot. Verify the archive before cleanup.",
    );
  }
  return requireScore(match);
}

// Run before due deletions and any irreversible season step. Admission still
// checks both participants and the exact schedule in the original dispatcher.
export async function awaitPreviousResults(
  client: Client,
  lambda: LambdaClient,
  month: string,
  run: MonthlyRun,
) {
  let unfinished = false;
  let invalid: unknown;
  const counts: Record<string, number> = {};
  const leagueVersions = new Map<number, Array<string>>();
  const closeSessions = new Set<string>();
  for (const type of historyCompetitions) {
    counts[type] = 0;
    for await (const page of previousFixtures(client, month, type)) {
      counts[type] += page.length;
      const completed = new Set<string>();
      for (const match of page) {
        if (!match.id || match.seasonMonth !== month || match.competitionType !== type) {
          throw new Error("Unexpected previous-season fixture.");
        }
        if (match.status === "scheduled" || match.status === "live") {
          const current = await read("Match", match.id);
          // Never reopen a legacy cleanup claim or dispatch from a stale
          // secondary index. A later pass must see the completed result.
          if (
            !current ||
            current.seasonMonth?.S !== month ||
            current.status?.S !== match.status ||
            current.rolloverCleanup?.BOOL
          ) {
            invalid ??= new Error(
              "A previous season fixture changed. Retry when the result is available.",
            );
            continue;
          }
          unfinished = true;
        } else {
          try {
            checkedResult(match, month, run.resultsCutoff);
          } catch (error) {
            invalid ??= error;
            continue;
          }
          if (type === "league") {
            const division = Number(match.division);
            if (!Number.isSafeInteger(division) || division < 1) {
              throw new Error("Missing championship division.");
            }
            const versions = leagueVersions.get(division) ?? [];
            versions.push(fixtureVersion(match));
            leagueVersions.set(division, versions);
          }
          completed.add(match.id);
        }
      }
      if (completed.size) {
        for (const id of await openSessions([...completed])) {
          if (closeSessions.size < 100) {
            closeSessions.add(id);
          }
        }
      }
    }
  }
  // While blocked, no previous-season cleanup is allowed. Losing a fixture
  // (e.g. to TTL) cannot stand in for receiving the missing result. Keep
  // four counts on the leased journal, regardless of the number of matches.
  if (historyCompetitions.some((type) => counts[type] < (run.waitingCounts[type] ?? 0))) {
    throw new Error("Previous-season fixtures disappeared before results were confirmed.");
  }
  if (!unfinished && !closeSessions.size && !invalid) {
    if (Object.keys(run.waitingCounts).length) {
      await run.rememberCounts({});
    }
    return leagueVersions;
  }
  await run.rememberCounts(counts);
  if (!unfinished && !closeSessions.size) {
    throw invalid;
  }
  const dispatcher = process.env.RECOVERY_DISPATCHER_NAME;
  if (!dispatcher) {
    throw new Error("Previous-season match recovery is not configured.");
  }
  const result = await lambda.send(
    new InvokeCommand({
      FunctionName: dispatcher,
      InvocationType: "RequestResponse",
      Payload: new TextEncoder().encode(
        JSON.stringify({ recoveryMonth: month, closeSessions: [...closeSessions] }),
      ),
    }),
  );
  if (result.FunctionError || result.StatusCode !== 200) {
    throw new Error("Previous-season match recovery failed.");
  }
  // Dispatch success only acknowledges an attempt, never the final score.
  throw new Error("Waiting for previous-season match results and full-time notifications.");
}
