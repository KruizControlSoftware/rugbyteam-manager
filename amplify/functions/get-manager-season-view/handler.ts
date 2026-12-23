import { listAllPages } from "../shared/list-all-pages";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-manager-season-view";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

type SeasonHandler = Schema["getManagerSeasonView"]["functionHandler"];
export const handler = (async (event: {
  arguments: Parameters<SeasonHandler>[0]["arguments"];
  identity?: unknown;
}) => {
  const identity = event.identity;
  if (
    !identity ||
    typeof identity !== "object" ||
    !("sub" in identity) ||
    typeof identity.sub !== "string"
  ) {
    throw new Error("Unauthorized");
  }
  const { managerProfileId, seasonMonth, leagueLevel, archiveSeasonMonth } = event.arguments;
  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: String(managerProfileId),
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not load manager.");
  }
  if (
    !profile ||
    !(profile.owner === identity.sub || String(profile.owner ?? "").startsWith(`${identity.sub}::`))
  ) {
    throw new Error("Not authorized to view this manager's season.");
  }
  const archiveLeagueLevel = archiveSeasonMonth
    ? profile.previousLeagueLevelSeasonMonth === seasonMonth
      ? Number(profile.previousLeagueLevel ?? profile.leagueLevel ?? leagueLevel)
      : Number(profile.leagueLevel ?? leagueLevel)
    : leagueLevel;

  const [home, away, standingRows, archiveRows] = await Promise.all([
    listAllPages(
      (nextToken) =>
        client.models.Match.listMatchesByHomeTeamAndDate({
          homeTeamId: profile.id,
          matchDateGmt: { beginsWith: seasonMonth },
          nextToken,
        }),
      "Could not load home fixtures.",
    ),
    listAllPages(
      (nextToken) =>
        client.models.Match.listMatchesByAwayTeamAndDate({
          awayTeamId: profile.id,
          matchDateGmt: { beginsWith: seasonMonth },
          nextToken,
        }),
      "Could not load away fixtures.",
    ),
    listAllPages(
      (nextToken) =>
        client.models.LeagueStanding.listStandingsBySeasonAndLeague({
          seasonMonth,
          leagueLevel: { eq: leagueLevel },
          nextToken,
        }),
      "Could not load standings.",
    ),
    listAllPages(
      (nextToken) =>
        client.models.SeasonArchive.listArchivesByLeagueAndSeason({
          leagueLevel: archiveLeagueLevel,
          seasonMonth: archiveSeasonMonth ? { eq: archiveSeasonMonth } : { le: seasonMonth },
          nextToken,
        }),
      "Could not load season archives.",
    ),
  ]);
  const matches = [...home, ...away].filter(
    (match) =>
      match.seasonMonth === seasonMonth &&
      (match.homeTeamId === profile.id || match.awayTeamId === profile.id),
  );

  const standings = standingRows.map((row) => ({
    teamId: row.teamId,
    teamName: row.teamName,
    isBot: row.isBot,
    leagueLevel: row.leagueLevel,
    rank: row.rank,
    played: row.played,
    won: row.won,
    drawn: row.drawn,
    lost: row.lost,
    pointsFor: row.pointsFor,
    pointsAgainst: row.pointsAgainst,
    bonusPoints: row.bonusPoints,
    tablePoints: row.tablePoints,
  }));
  const archives = archiveRows.map((archive) => ({
    id: String(archive.id),
    seasonMonth: archive.seasonMonth,
    leagueLevel: archive.leagueLevel,
    standings: archive.standings,
  }));
  return {
    matches: matches.map((match) => ({
      id: String(match.id),
      seasonMonth: match.seasonMonth,
      competitionType: match.competitionType,
      leagueLevel: match.competitionType === "league" ? match.leagueLevel : null,
      cupLevel: match.cupLevel,
      cupRound: match.cupRound,
      matchDateGmt: match.matchDateGmt,
      matchTimeGmt: match.matchTimeGmt,
      homeTeamId: match.homeTeamId,
      homeTeamName: match.homeTeamName,
      homeIsBot: match.homeIsBot,
      awayTeamId: match.awayTeamId,
      awayTeamName: match.awayTeamName,
      awayIsBot: match.awayIsBot,
      initiatedByHomeTeam: match.initiatedByHomeTeam,
      initiatorTeamId: match.initiatorTeamId,
      initiatorFriendlySlot: match.initiatorFriendlySlot,
      initiatorFriendlyWeek: match.initiatorFriendlyWeek,
      liveStartedAtIso: match.liveStartedAtIso,
      homeScore: match.homeScore,
      awayScore: match.awayScore,
      status: match.status,
    })),
    standings,
    archives,
  };
}) satisfies SeasonHandler;
