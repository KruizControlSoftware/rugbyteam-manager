import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { listPages } from "../shared/list-all-pages";
import { opponentOption } from "../shared/opponent-reference";
import { readTogether } from "../shared/read-together";

type Client = ReturnType<typeof generateClient<Schema>>;
type Club = { teamId: string; teamName: string; ranking: number };
const pageSize = 25;
const directoryLifetime = 15_000;
const collator = new Intl.Collator("en", { sensitivity: "base" });

export function directoryRequest(args: {
  page?: unknown;
  search?: unknown;
  sortBy?: unknown;
  reuseDirectory?: unknown;
}) {
  const page = args.page ?? 0;
  const sortBy = args.sortBy ?? "ranking";
  const search = args.search ?? "";
  if (
    typeof page !== "number" ||
    !Number.isSafeInteger(page) ||
    page < 0 ||
    (sortBy !== "name" && sortBy !== "ranking") ||
    typeof search !== "string" ||
    search.length > 64
  ) {
    throw new Error("Invalid friendly opponent search, sort or page.");
  }
  return { page, sortBy, search: search.trim().toLowerCase(), reuse: args.reuseDirectory === true };
}

async function rankedClubs(client: Client) {
  const ranks = new Map<string, number>();
  const positions = new Set<number>();
  for await (const rows of listPages(
    (nextToken) =>
      client.models.GlobalRanking.listGlobalRankingsByGlobalRankingPartition({
        globalRankingPartition: "GLOBAL",
        nextToken,
        limit: 500,
        selectionSet: ["teamId", "ranking"],
      }),
    "Could not load ranked teams.",
  )) {
    for (const { teamId, ranking } of rows) {
      if (
        typeof teamId !== "string" ||
        !teamId ||
        typeof ranking !== "number" ||
        !Number.isSafeInteger(ranking) ||
        ranking < 1
      ) {
        continue;
      }
      if (ranks.get(teamId) === ranking) {
        continue;
      }
      // A rank swap can straddle two index pages. Never offer an ambiguous rank.
      if (ranks.has(teamId) || positions.has(ranking)) {
        throw new Error("The ranking changed. Please reload the opponent list.");
      }
      ranks.set(teamId, ranking);
      positions.add(ranking);
    }
  }
  return ranks;
}

async function activeNames(client: Client) {
  const names = new Map<string, string | null>();
  for await (const rows of listPages(
    (nextToken) =>
      client.models.ManagerProfile.listManagersBySquadState({
        squadState: "active",
        nextToken,
        limit: 500,
        selectionSet: ["id", "teamName", "isSquadInitialized", "deletionStartedAt"],
      }),
    "Could not load active clubs.",
  )) {
    for (const row of rows) {
      if (row.id) {
        names.set(
          row.id,
          row.isSquadInitialized === true &&
            !row.deletionStartedAt &&
            typeof row.teamName === "string"
            ? row.teamName
            : null,
        );
      }
    }
  }
  return names;
}

async function loadDirectory(client: Client) {
  const [ranks, names] = await Promise.all([rankedClubs(client), activeNames(client)]);
  // Older initialized clubs may predate squadState. Cover them and index
  // propagation in batches, without scanning profiles or reading private drafts.
  const missing = [...ranks.keys()].filter((id) => !names.has(id));
  for (let offset = 0; offset < missing.length; offset += 100) {
    const ids = missing.slice(offset, offset + 100);
    const rows = await readTogether(
      ids.map((id) => ({
        model: "ManagerProfile",
        id,
        fields: ["id", "teamName", "isSquadInitialized", "deletionStartedAt"],
      })),
    );
    if (rows.length !== ids.length) {
      throw new Error("Could not verify ranked clubs.");
    }
    for (const [index, row] of rows.entries()) {
      if (
        row?.id?.S === ids[index] &&
        row?.teamName?.S &&
        row.isSquadInitialized?.BOOL &&
        !row.deletionStartedAt?.S
      ) {
        names.set(ids[index], row.teamName.S);
      }
    }
  }
  const clubs: Array<Club> = [];
  for (const [teamId, ranking] of ranks) {
    const teamName = names.get(teamId);
    if (teamName) {
      clubs.push({ teamId, teamName, ranking });
    }
  }
  clubs.sort((a, b) => a.ranking - b.ranking);
  const alphabetic = [...clubs].sort(
    (a, b) => collator.compare(a.teamName, b.teamName) || a.ranking - b.ranking,
  );
  return { ranking: clubs, name: alphabetic };
}

// One short-lived directory per warm worker. Never cache the requester,
// availability, search, lineup, results or a failed/partial directory.
// A fresh open or tab activation bypasses it. Preview and claim always recheck.
export function createFriendlyDirectory(client: Client) {
  let snapshot:
    | { directory: Awaited<ReturnType<typeof loadDirectory>>; expiresAt: number }
    | undefined;
  return async function list(
    requester: string,
    busy: ReadonlySet<string>,
    request: ReturnType<typeof directoryRequest>,
  ) {
    const now = Date.now();
    if (!request.reuse || !snapshot || now >= snapshot.expiresAt) {
      snapshot = undefined;
      const directory = await loadDirectory(client);
      snapshot = { directory, expiresAt: now + directoryLifetime };
    }
    const ordered =
      request.sortBy === "name" ? snapshot.directory.name : snapshot.directory.ranking;
    const available = ordered.filter(
      (club) =>
        club.teamId !== requester &&
        !busy.has(club.teamId) &&
        (!request.search || club.teamName.toLowerCase().includes(request.search)),
    );
    const pageCount = Math.max(1, Math.ceil(available.length / pageSize));
    const page = Math.min(request.page, pageCount - 1);
    const teams = available
      .slice(page * pageSize, (page + 1) * pageSize)
      .map((club) => opponentOption(requester, club));
    return { kind: "teams" as const, teams, page, pageCount };
  };
}
