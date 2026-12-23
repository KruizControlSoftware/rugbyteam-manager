import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-manager-season-view";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

export const handler: Schema["getManagerSeasonView"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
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

  const [matchResult, standingResult, archiveResult] = await Promise.all([
    Promise.all([
      client.models.Match.listMatchesByHomeTeamAndDate({
        homeTeamId: String(profile.id),
        matchDateGmt: { beginsWith: seasonMonth },
      }),
      client.models.Match.listMatchesByAwayTeamAndDate({
        awayTeamId: String(profile.id),
        matchDateGmt: { beginsWith: seasonMonth },
      }),
    ]),
    client.models.LeagueStanding.listStandingsBySeasonAndLeague({
      seasonMonth,
      leagueLevel: archiveLeagueLevel,
    }),
    client.models.SeasonArchive.listArchivesByLeagueAndSeason({
      leagueLevel: archiveLeagueLevel,
      seasonMonth: archiveSeasonMonth ? { eq: archiveSeasonMonth } : { le: seasonMonth },
    }),
  ]);
  const [homeMatchesResult, awayMatchesResult] = matchResult;
  const errors = [
    ...(homeMatchesResult.errors ?? []),
    ...(awayMatchesResult.errors ?? []),
    ...(standingResult.errors ?? []),
    ...(archiveResult.errors ?? []),
  ];
  if (errors.length) {
    throw new Error(errors[0]?.message ?? "Could not load season data.");
  }
  const matches = [...homeMatchesResult.data, ...awayMatchesResult.data].filter(
    (match) =>
      match.seasonMonth === seasonMonth &&
      (match.homeTeamId === String(profile.id) || match.awayTeamId === String(profile.id)),
  );

  const standings = standingResult.data.map((row) => ({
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
  const archives = archiveResult.data.map((archive) => ({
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
};
