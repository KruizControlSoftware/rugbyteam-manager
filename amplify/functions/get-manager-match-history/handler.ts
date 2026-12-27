import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { MATCH_HISTORY_PAGE_SIZE, historyWindow } from "@rugbyteam-manager/schemas";
import { z } from "zod";
import { env } from "$amplify/env/get-manager-match-history";
import type { Schema } from "../../data/resource";
import { listPages } from "../shared/list-all-pages";
import type { PaginatedData } from "../shared/list-all-pages";
import { historyId, legacyHistoryId, resultFor } from "../shared/match-history";
import type { Archive } from "../shared/match-history";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

type Fixture = Schema["Match"]["type"];
type Result = ReturnType<typeof resultFor>;
const caller = z.object({ sub: z.string().min(1) });

// Each index sorts by date only. Keep an entire day together, even across
// continuation tokens, so every representation of a game meets on one page.
async function* days<T extends { matchDateGmt: unknown }>(
  fetch: (token?: string) => Promise<PaginatedData<T>>,
  first: string,
  last: string,
) {
  let date = "";
  let rows: Array<T> = [];
  for await (const page of listPages(fetch, "Could not load match history.")) {
    for (const row of page) {
      const current = String(row.matchDateGmt);
      if (current < first || current > last) {
        continue;
      }
      if (date && current !== date) {
        yield { date, rows };
        rows = [];
      }
      date = current;
      rows.push(row);
    }
  }
  if (rows.length) {
    yield { date, rows };
  }
}

function publicResult(match: Archive | Result) {
  return {
    id: match.id,
    seasonMonth: String(match.seasonMonth),
    competitionType: String(match.competitionType),
    division:
      match.competitionType === "league" && typeof match.division === "number"
        ? match.division
        : undefined,
    cupLevel: typeof match.cupLevel === "number" ? match.cupLevel : undefined,
    cupRound: typeof match.cupRound === "number" ? match.cupRound : undefined,
    matchDateGmt: String(match.matchDateGmt),
    matchTimeGmt: String(match.matchTimeGmt ?? "19:00"),
    teamName: String(match.teamName),
    opponentTeamName: String(match.opponentTeamName),
    teamScore: Number(match.teamScore),
    opponentScore: Number(match.opponentScore),
    opponentIsBot: Boolean(match.opponentIsBot),
  };
}

function mergeDay(managerId: string, archives: Array<Archive>, fixtures: Array<Fixture>) {
  const results = new Map<string, Archive | Result>();
  const prefix = historyId(managerId, "");
  for (const row of archives) {
    if (row.managerProfileId === managerId) {
      results.set(row.id, row);
    }
  }
  // Old rollover rows contain the exact match ID. Generate their old worker
  // alias forwards, since reversing its underscore escaping is ambiguous.
  for (const key of results.keys()) {
    if (key.startsWith(prefix)) {
      results.delete(legacyHistoryId(managerId, key.slice(prefix.length)));
    }
  }
  const completed = new Set<string>();
  const pending = new Set<string>();
  for (const match of fixtures) {
    if (match.homeTeamId !== managerId && match.awayTeamId !== managerId) {
      continue;
    }
    if (match.status !== "completed") {
      pending.add(match.id);
      continue;
    }
    completed.add(match.id);
    if (typeof match.homeScore === "number" && typeof match.awayScore === "number") {
      results.delete(legacyHistoryId(managerId, match.id));
      results.set(historyId(managerId, match.id), resultFor(managerId, match));
    }
  }
  // The worker writes history before committing full time. Hide provisional
  // results unless a later page has already confirmed the same fixture.
  for (const id of pending) {
    if (!completed.has(id)) {
      results.delete(historyId(managerId, id));
      results.delete(legacyHistoryId(managerId, id));
    }
  }
  return Array.from(results.values(), publicResult).sort(
    (a, b) => b.matchTimeGmt.localeCompare(a.matchTimeGmt) || a.id.localeCompare(b.id),
  );
}

export async function handler(event: {
  identity?: unknown;
  arguments: Parameters<Schema["getManagerMatchHistory"]["functionHandler"]>[0]["arguments"];
}) {
  const identity = caller.safeParse(event.identity);
  if (!identity.success) {
    throw new Error("Unauthorized");
  }
  const { sub } = identity.data;
  const managerProfileId = z.string().min(1).parse(event.arguments.managerProfileId);
  const before = z.iso.date().nullish().parse(event.arguments.beforeDate);
  const { data: profile, errors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (errors?.length) {
    throw new Error("Could not load manager profile.", { cause: errors });
  }
  const owner = profile?.owner;
  if (typeof owner !== "string" || (owner !== sub && !owner.startsWith(sub + "::"))) {
    throw new Error("Not authorized to view this manager's match history.");
  }

  // Apply the same inclusive UTC range to all three indexes. The cursor is
  // exclusive and always points to the last complete day of the prior page.
  const { first, last: seasonEnd } = historyWindow();
  if (before && before <= first) {
    return [];
  }
  const last =
    before && before <= seasonEnd
      ? new Date(Date.parse(before) - 86_400_000).toISOString().slice(0, 10)
      : seasonEnd;
  const range: [string, string] = [first, last];
  const query = {
    matchDateGmt: { between: range },
    sortDirection: "DESC" as const,
    limit: MATCH_HISTORY_PAGE_SIZE + 1,
  };
  const history = days(
    (nextToken) =>
      client.models.MatchHistory.listMatchHistoryByManagerAndDate({
        managerProfileId,
        ...query,
        nextToken,
      }),
    first,
    last,
  );
  const home = days(
    (nextToken) =>
      client.models.Match.listMatchesByHomeTeamAndDate({
        homeTeamId: managerProfileId,
        ...query,
        nextToken,
      }),
    first,
    last,
  );
  const away = days(
    (nextToken) =>
      client.models.Match.listMatchesByAwayTeamAndDate({
        awayTeamId: managerProfileId,
        ...query,
        nextToken,
      }),
    first,
    last,
  );

  let [archived, host, visitor] = await Promise.all([history.next(), home.next(), away.next()]);
  const results: Array<ReturnType<typeof publicResult>> = [];
  while (!archived.done || !host.done || !visitor.done) {
    const date = [
      archived.value?.date ?? "",
      host.value?.date ?? "",
      visitor.value?.date ?? "",
    ].sort()[2];
    const useArchive = archived.value?.date === date;
    const useHome = host.value?.date === date;
    const useAway = visitor.value?.date === date;
    results.push(
      ...mergeDay(managerProfileId, useArchive ? (archived.value?.rows ?? []) : [], [
        ...(useHome ? (host.value?.rows ?? []) : []),
        ...(useAway ? (visitor.value?.rows ?? []) : []),
      ]),
    );
    if (results.length >= MATCH_HISTORY_PAGE_SIZE) {
      break;
    }
    [archived, host, visitor] = await Promise.all([
      useArchive ? history.next() : archived,
      useHome ? home.next() : host,
      useAway ? away.next() : visitor,
    ]);
  }
  return results;
}
