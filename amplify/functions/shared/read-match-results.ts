import type { generateClient } from "aws-amplify/data";
import { MATCH_HISTORY_PAGE_SIZE, historyWindow } from "@rugbyteam-manager/schemas";
import type { Schema } from "../../data/resource";
import { listPages } from "./list-all-pages";
import type { PaginatedData } from "./list-all-pages";
import { historyId, legacyHistoryId, resultFor } from "./match-history";
import type { Archive } from "./match-history";

type Client = ReturnType<typeof generateClient<Schema>>;
type Fixture = Schema["Match"]["type"];
type Result = ReturnType<typeof resultFor>;

// Each index sorts by date only. Keep an entire day together, even across
// continuation tokens, so every representation of a game meets on one page.
async function* days<T extends { matchDateGmt?: unknown }>(
  fetch: (token?: string) => Promise<PaginatedData<T>>,
  first: string,
  last: string,
  knownOnLastDay?: T,
) {
  // A reopened claim is verified on the initiating club's index. Include
  // that same fixture even if the opponent's index has not caught up yet.
  let rows: Array<T> = knownOnLastDay?.matchDateGmt === last ? [knownOnLastDay] : [];
  let date = rows.length ? last : "";
  for await (const page of listPages(fetch, "Could not load match history.")) {
    for (const row of page) {
      const current = row.matchDateGmt;
      if (typeof current !== "string" || current < first || current > last) {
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
    isHome: match.isHome,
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
    if (
      row.managerProfileId === managerId &&
      typeof row.teamScore === "number" &&
      typeof row.opponentScore === "number"
    ) {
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

// Callers must establish ownership or validate the selected opponent before reading.
export async function readMatchResults(
  client: Client,
  managerProfileId: string,
  before?: string | null,
) {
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
  return readRange(client, managerProfileId, first, last, { pageSize: MATCH_HISTORY_PAGE_SIZE });
}

async function readRange(
  client: Client,
  managerProfileId: string,
  first: string,
  last: string,
  { pageSize, claim }: { pageSize?: number; claim?: Fixture },
) {
  const range: [string, string] = [first, last];
  const query = {
    matchDateGmt: { between: range },
    sortDirection: "DESC" as const,
    limit: pageSize ? pageSize + 1 : 100,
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
    claim,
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
    if (pageSize && results.length >= pageSize) {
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

// Only return scoreboard fields. Both fixture and archive IDs can contain manager IDs.
export async function opponentResults(client: Client, teamId: string, now: Date, claim?: Fixture) {
  const results = await readRange(
    client,
    teamId,
    historyWindow(now).first,
    now.toISOString().slice(0, 10),
    { claim },
  );
  return results.map((row) => ({
    competitionType: row.competitionType,
    cupRound: row.cupRound,
    matchDateGmt: row.matchDateGmt,
    matchTimeGmt: row.matchTimeGmt,
    isHome: row.isHome,
    teamName: row.teamName,
    opponentTeamName: row.opponentTeamName,
    teamScore: row.teamScore,
    opponentScore: row.opponentScore,
    opponentIsBot: row.opponentIsBot,
  }));
}
