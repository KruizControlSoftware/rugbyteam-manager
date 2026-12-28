import { z } from "zod";
import {
  getGmtWeekStartDate,
  getSeasonCalendarDates,
  TEAMS_PER_LEAGUE,
  TEAMS_PER_CUP,
} from "@rugbyteam-manager/schemas";
import type { ClubStatus, LeagueStandingRow } from "@rugbyteam-manager/schemas";
import { LIVE_MATCH_WINDOW_MS } from "@rugbyteam-manager/schemas/match-tactics";
import { buildLeagueStandings } from "../shared/championship";

type Team = { id: string; name: string; isBot: boolean };
export const gameSchema = z.object({
  id: z.string(),
  competitionType: z.string(),
  matchDateGmt: z.iso.date(),
  matchTimeGmt: z.string().nullish(),
  homeTeamId: z.string(),
  awayTeamId: z.string(),
  homeTeamName: z.string(),
  awayTeamName: z.string(),
  homeIsBot: z.boolean().nullish(),
  awayIsBot: z.boolean().nullish(),
  cupRound: z.number().nullish(),
  liveStartedAtIso: z.string().nullish(),
  updatedAt: z.string().nullish(),
  status: z.string().nullish(),
  homeScore: z.number().nullish(),
  awayScore: z.number().nullish(),
});
type Game = z.infer<typeof gameSchema>;
export function entrants(
  rows: ReadonlyArray<Pick<LeagueStandingRow, "teamId" | "teamName" | "isBot">>,
  games: Array<Game>,
) {
  const teams = new Map<string, Team>();
  for (const m of games) {
    teams.set(m.homeTeamId, { id: m.homeTeamId, name: m.homeTeamName, isBot: !!m.homeIsBot });
    teams.set(m.awayTeamId, { id: m.awayTeamId, name: m.awayTeamName, isBot: !!m.awayIsBot });
  }
  for (const r of rows) {
    teams.set(r.teamId, { id: r.teamId, name: r.teamName, isBot: r.isBot });
  }
  return [...teams.values()];
}
function complete(m: Game): m is Game & { homeScore: number; awayScore: number } {
  return (
    m.status === "completed" &&
    typeof m.homeScore === "number" &&
    typeof m.awayScore === "number" &&
    (m.competitionType !== "cup" || m.homeScore !== m.awayScore)
  );
}

function kickoffTime(m: Game) {
  return Date.parse(
    m.liveStartedAtIso || m.matchDateGmt + "T" + (m.matchTimeGmt ?? "19:00") + ":00Z",
  );
}

// completeMatch writes the score, completed status and updatedAt together.
// Older fixtures can lack the full-time timestamp.
function resultTime(m: Game) {
  const start = kickoffTime(m);
  const end = Date.parse(m.updatedAt ?? "");
  return end >= start ? end : start + LIVE_MATCH_WINDOW_MS;
}

export function latestResult(
  games: ReadonlyArray<Game>,
  kind: "league" | "challenge",
  club: string,
) {
  let latest: Game | undefined;
  for (const match of games) {
    if (
      match.competitionType !== kind ||
      (match.homeTeamId !== club && match.awayTeamId !== club) ||
      !complete(match)
    ) {
      continue;
    }
    if (
      !latest ||
      resultTime(match) > resultTime(latest) ||
      (resultTime(match) === resultTime(latest) && match.id > latest.id)
    ) {
      latest = match;
    }
  }
  return latest;
}

const standingFields = [
  "rank",
  "played",
  "won",
  "drawn",
  "lost",
  "pointsFor",
  "pointsAgainst",
  "bonusPoints",
  "tablePoints",
] as const;

export function competitionStatus(
  month: string,
  division: number,
  club: string,
  teams: Array<Team>,
  league: Array<Game>,
  cup: Array<Game>,
  own: Array<Game>,
  published: ReadonlyArray<LeagueStandingRow>,
  challengeMovement: number | null,
  now = new Date(),
): ClubStatus {
  const day = now.toISOString().slice(0, 10);
  const week = getGmtWeekStartDate(now);
  const weekEnd = new Date(Date.parse(week) + 7 * 86_400_000).toISOString().slice(0, 10);
  const [year, num] = month.split("-").map(Number);
  const { cupDates } = getSeasonCalendarDates(year, num);
  const scores = league.filter(complete);
  const table = buildLeagueStandings(month, division, teams, scores);
  const position =
    teams.length === TEAMS_PER_LEAGUE ? (table.find((r) => r.teamId === club)?.rank ?? null) : null;
  const standingsPending =
    scores.length > 0 &&
    (published.length !== table.length ||
      table.some((row) => {
        const saved = published.find((p) => p.teamId === row.teamId);
        return !saved || standingFields.some((field) => saved[field] !== row[field]);
      }));
  function due(m: Game) {
    return kickoffTime(m) + LIVE_MATCH_WINDOW_MS;
  }
  const delayed = (m: Game) => !complete(m) && now.getTime() > due(m) + 120_000;
  // Schedule reads around expected full time, without polling quiet days.
  let nextDue: number | undefined;
  for (const game of [...league, ...cup, ...own]) {
    if (complete(game) || game.matchDateGmt > day) {
      continue;
    }
    const at = due(game);
    if (Number.isFinite(at) && (nextDue === undefined || at < nextDue)) {
      nextDue = at;
    }
  }
  const firstRound = Math.min(...cup.map((m) => m.cupRound ?? 5));
  const drawPending = cup.some(
    (m) =>
      m.cupRound &&
      m.cupRound < 4 &&
      complete(m) &&
      !cup.some((next) => next.cupRound === Number(m.cupRound) + 1) &&
      cup.filter((other) => other.cupRound === m.cupRound && complete(other)).length ===
        TEAMS_PER_CUP / 2 ** m.cupRound,
  );
  function period(start: string, end: string) {
    const includes = (date: string) => date >= start && date < end;
    function count(rows: Array<Game>) {
      const games = rows.filter((m) => includes(m.matchDateGmt));
      return { received: games.filter(complete).length, expected: games.length };
    }
    const championship = count(league);
    const bracket = count(cup);
    // A winning club's next opponent may not be drawn yet. Never declare a
    // bracket complete just because all currently materialized games finished.
    for (let round = firstRound; round <= 4; round++) {
      const roundGames = cup.filter((m) => m.cupRound === round);
      const date = roundGames[0]?.matchDateGmt ?? cupDates[round - 1];
      if (date && includes(date)) {
        bracket.expected += Math.max(0, TEAMS_PER_CUP / 2 ** round - roundGames.length);
      }
    }
    return {
      league: championship,
      cup: bracket,
      challenge: count(own.filter((m) => m.competitionType === "challenge")),
      friendly: count(own.filter((m) => m.competitionType === "friendly")),
      // Older open dashboards still parse this field in each period.
      movement: null,
    };
  }
  const last = latestResult(scores, "league", club);
  let championshipMovement: number | null = null;
  if (last && position && !standingsPending) {
    const start = kickoffTime(last);
    // Matches scheduled at the same hour may have completed at different
    // times. Only scores already registered at kick-off form the baseline.
    const before = buildLeagueStandings(
      month,
      division,
      teams,
      scores.filter((match) => match.id !== last.id && resultTime(match) < start),
    );
    const previous = before.find((row) => row.teamId === club);
    if (previous) {
      championshipMovement = previous.rank - position;
    }
  }
  return {
    day,
    championshipMovement,
    nextCheckAt:
      drawPending || standingsPending
        ? now.getTime() + 15_000
        : nextDue === undefined
          ? null
          : nextDue > now.getTime()
            ? nextDue + 1500
            : now.getTime() + (now.getTime() - nextDue > 120_000 ? 120_000 : 20_000),
    position,
    challengeMovement,
    standingsPending,
    drawPending,
    delayedLeague: league.some(delayed),
    delayedCup: cup.some(delayed),
    delayedOwn: own.some(delayed),
    today: period(day, day + "~"),
    week: period(week, weekEnd),
    season: period(month, month + "~"),
  };
}
