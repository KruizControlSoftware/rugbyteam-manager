import { competitionStatus, entrants, gameSchema, latestResult } from "./status";
import { applySeasonDraw, buildLeagueStandings } from "../shared/championship";
import { TEAMS_PER_LEAGUE } from "@rugbyteam-manager/schemas";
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
  const { managerProfileId, seasonMonth, division, archiveSeasonMonth } = event.arguments;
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
  if (
    typeof seasonMonth !== "string" ||
    typeof division !== "number" ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(seasonMonth) ||
    division !== (profile.division ?? 1)
  ) {
    throw new Error("Please reload to verify the current division.");
  }
  const { purpose } = event.arguments;
  const homeView = purpose === "home";
  const archiveDivision = archiveSeasonMonth
    ? profile.previousDivisionSeasonMonth === seasonMonth
      ? Number(profile.previousDivision ?? profile.division ?? division)
      : Number(profile.division ?? division)
    : division;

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
    purpose === "fixtures"
      ? []
      : listAllPages(
          (nextToken) =>
            client.models.LeagueStanding.listStandingsBySeasonAndDivision({
              seasonMonth,
              division: { eq: division },
              nextToken,
            }),
          "Could not load standings.",
        ),
    homeView || purpose === "fixtures"
      ? []
      : listAllPages(
          (nextToken) =>
            client.models.SeasonArchive.listArchivesByDivisionAndSeason({
              division: archiveDivision,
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

  // A retired robot still belongs to the scored games. Its past opponents
  // keep their points, but it no longer competes for a place in the table.
  let current = standingRows;
  if (standingRows.length > TEAMS_PER_LEAGUE) {
    const bots = await listAllPages(
      (nextToken) =>
        client.models.BotTeam.listBotsBySeasonAndDivision({
          seasonMonth,
          division: { eq: division },
          nextToken,
          selectionSet: ["id"],
        }),
      "Could not verify current Championship entrants.",
    );
    const active = new Set(bots.map((b) => b.id));
    current = standingRows
      .filter((row) => {
        const id = String(row.teamId);
        // A manager awaiting deletion may also be playing under robot control.
        return (
          !(id.startsWith("initial-" + seasonMonth + "-") || id.startsWith(seasonMonth + "-L")) ||
          active.has(id)
        );
      })
      .sort((a, b) => Number(a.rank) - Number(b.rank))
      .map((row, i) => ({ ...row, rank: i + 1 }));
  }
  let standings = current.map((row) => ({
    teamId: String(row.teamId),
    teamName: String(row.teamName),
    isBot: Boolean(row.isBot),
    division: Number(row.division),
    rank: Number(row.rank),
    played: Number(row.played),
    won: Number(row.won),
    drawn: Number(row.drawn),
    lost: Number(row.lost),
    pointsFor: Number(row.pointsFor),
    pointsAgainst: Number(row.pointsAgainst),
    bonusPoints: Number(row.bonusPoints),
    tablePoints: Number(row.tablePoints),
  }));
  if (homeView || purpose === "standings") {
    standings = applySeasonDraw(seasonMonth, standings);
  }
  let status;
  if (homeView || (purpose === "standings" && standings.length < TEAMS_PER_LEAGUE)) {
    const cupLevel = matches.find((m) => m.competitionType === "cup" && m.cupLevel)?.cupLevel;
    const own = homeView ? gameSchema.array().parse(matches) : [];
    const challenge = latestResult(own, "challenge", profile.id);
    const [divisionRows, bracket, session] = await Promise.all([
      listAllPages(
        (nextToken) =>
          client.models.Match.listMatchesBySeasonDivisionAndCompetition({
            seasonMonth,
            divisionCompetitionType: { eq: { division, competitionType: "league" } },
            nextToken,
          }),
        "Could not read the Championship fixtures.",
      ),
      homeView && cupLevel
        ? listAllPages(
            (nextToken) =>
              client.models.Match.listMatchesByCupLevelAndSeason({
                cupLevel,
                seasonMonth: { eq: seasonMonth },
                nextToken,
              }),
            "Could not read the Cup bracket.",
          )
        : [],
      challenge
        ? client.models.MatchSession.get(
            { id: challenge.id },
            { selectionSet: ["challengeHomeDelta"] },
          )
        : undefined,
    ]);
    // Never return other clubs' fixtures. During index convergence, prefer a
    // completed score over an older scheduled copy of the same match.
    function merge(rows: typeof matches, kind: string) {
      const unique = new Map<string, (typeof matches)[number]>();
      for (const row of [...rows, ...matches]) {
        if (
          row.seasonMonth !== seasonMonth ||
          row.competitionType !== kind ||
          (kind === "league" ? row.division !== division : row.cupLevel !== cupLevel)
        ) {
          continue;
        }
        if (unique.get(row.id)?.status !== "completed") {
          unique.set(row.id, row);
        }
      }
      return gameSchema.array().parse([...unique.values()]);
    }
    const league = merge(divisionRows, "league");
    const cup = merge(bracket, "cup");
    let teams = entrants(standings, league);
    if (teams.length > TEAMS_PER_LEAGUE) {
      const bots = await listAllPages(
        (nextToken) =>
          client.models.BotTeam.listBotsBySeasonAndDivision({
            seasonMonth,
            division: { eq: division },
            nextToken,
            selectionSet: ["id"],
          }),
        "Could not verify Championship entrants.",
      );
      const active = new Set(bots.map((b) => b.id));
      teams = teams.filter(
        (t) =>
          !(
            t.id.startsWith("initial-" + seasonMonth + "-") || t.id.startsWith(seasonMonth + "-L")
          ) || active.has(t.id),
      );
    }
    if (!league.some((m) => m.status === "completed") && !standings.some((r) => r.played > 0)) {
      standings =
        teams.length === TEAMS_PER_LEAGUE
          ? buildLeagueStandings(seasonMonth, division, teams, [])
          : [];
    }
    if (homeView) {
      const delta = session?.data?.challengeHomeDelta;
      const movement =
        !session?.errors?.length && typeof delta === "number"
          ? challenge?.homeTeamId === profile.id
            ? delta
            : -delta
          : null;
      status = competitionStatus(
        seasonMonth,
        division,
        String(profile.id),
        teams,
        league,
        cup,
        own,
        standings,
        movement,
      );
    }
  }
  const archives = archiveRows.map((archive) => ({
    id: String(archive.id),
    seasonMonth: archive.seasonMonth,
    division: archive.division,
    standings: archive.standings,
  }));
  return {
    matches: matches.map((match) => ({
      id: String(match.id),
      seasonMonth: match.seasonMonth,
      competitionType: match.competitionType,
      division: match.competitionType === "league" ? match.division : null,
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
    status,
  };
}) satisfies SeasonHandler;
