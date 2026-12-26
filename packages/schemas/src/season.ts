import { BOT_CLUBS } from "./bot-clubs.ts";
import { z } from "zod";
import { INITIAL_PLAYER_MORALE } from "./player.ts";
import type { PositionGroup } from "./player.ts";

export const TEAMS_PER_LEAGUE = 11;
export const TEAMS_PER_CUP = 16;
export const DEFAULT_MATCH_TIME_GMT = "19:00";
export const SUNDAY_CUP_BUFFER_MS = 15 * 60_000;

const BOT_STARTING_XV_SLOTS: ReadonlyArray<{
  slot: number;
  roleLabel: string;
  positionGroup: PositionGroup;
}> = [
  { slot: 1, roleLabel: "Loosehead Prop", positionGroup: "Front Row" },
  { slot: 2, roleLabel: "Hooker", positionGroup: "Front Row" },
  { slot: 3, roleLabel: "Tighthead Prop", positionGroup: "Front Row" },
  { slot: 4, roleLabel: "Lock", positionGroup: "Second Row" },
  { slot: 5, roleLabel: "Lock", positionGroup: "Second Row" },
  { slot: 6, roleLabel: "Blindside Flanker", positionGroup: "Back Row" },
  { slot: 7, roleLabel: "Openside Flanker", positionGroup: "Back Row" },
  { slot: 8, roleLabel: "Number 8", positionGroup: "Back Row" },
  { slot: 9, roleLabel: "Scrum-Half", positionGroup: "Halfbacks" },
  { slot: 10, roleLabel: "Fly-Half", positionGroup: "Halfbacks" },
  { slot: 11, roleLabel: "Left Wing", positionGroup: "Backs" },
  { slot: 12, roleLabel: "Inside Centre", positionGroup: "Backs" },
  { slot: 13, roleLabel: "Outside Centre", positionGroup: "Backs" },
  { slot: 14, roleLabel: "Right Wing", positionGroup: "Backs" },
  { slot: 15, roleLabel: "Fullback", positionGroup: "Fullback" },
];

export interface PromotionRelegationResult {
  orderedHumanClubs: Array<HumanClubSeed>;
  assignedLeagueByTeamId: Map<string, number>;
  maxDivision: number;
}
export interface SeasonCalendarDates {
  championshipDates: Array<string>;
  cupDates: Array<string>;
}

export const MatchTimeGmtSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):00$/)
  .default(DEFAULT_MATCH_TIME_GMT);

export const ScheduledMatchFixtureSchema = z
  .object({
    seasonMonth: z.string(),
    competitionType: z.enum(["league", "cup", "friendly", "challenge"]),
    division: z.number().int().min(1).optional(),
    cupLevel: z.number().int().min(1).optional(),
    cupRound: z.number().int().min(1).max(4).optional(),
    matchDateGmt: z.string(), // 'YYYY-MM-DD'
    // Ad hoc matches start at the actual minute. Championship and cup kick-offs stay hourly.
    matchTimeGmt: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .default(DEFAULT_MATCH_TIME_GMT),
    homeTeamId: z.string(),
    homeTeamName: z.string(),
    homeIsBot: z.boolean(),
    awayTeamId: z.string(),
    awayTeamName: z.string(),
    awayIsBot: z.boolean(),
    // For friendly/challenge matches, tells which side initiated the request.
    initiatedByHomeTeam: z.boolean().optional(),
    initiatorTeamId: z.string().optional(),
    initiatorFriendlySlot: z.number().int().optional(),
    initiatorFriendlyWeek: z.string().optional(),
    liveStartedAtIso: z.string().optional(),
    homeScore: z.number().int().nullable(),
    awayScore: z.number().int().nullable(),
    status: z.enum(["scheduled", "live", "completed"]),
  })
  .refine(
    (match) =>
      match.competitionType === "friendly" ||
      match.competitionType === "challenge" ||
      match.matchTimeGmt.endsWith(":00"),
    { path: ["matchTimeGmt"], message: "Competition kick-offs must be on the hour." },
  );
export type ScheduledMatchFixture = z.infer<typeof ScheduledMatchFixtureSchema>;

export interface SeasonTeamEntry {
  id: string;
  name: string;
  isBot: boolean;
  preferredTimeGmt?: string;
}

export interface KickoffTimeResolutionParams {
  homeIsBot: boolean;
  homePreferredTimeGmt?: string | null;
  awayIsBot: boolean;
  awayPreferredTimeGmt?: string | null;
}

export function resolveFixtureKickoffTimeGmt(params: KickoffTimeResolutionParams): string {
  const { homeIsBot, homePreferredTimeGmt, awayIsBot, awayPreferredTimeGmt } = params;

  if (!homeIsBot && homePreferredTimeGmt) {
    return homePreferredTimeGmt;
  }
  if (homeIsBot && !awayIsBot && awayPreferredTimeGmt) {
    return awayPreferredTimeGmt;
  }
  return DEFAULT_MATCH_TIME_GMT;
}

export const LeagueStandingRowSchema = z.object({
  teamId: z.string(),
  teamName: z.string(),
  isBot: z.boolean(),
  division: z.number().int().min(1),
  rank: z.number().int().min(1).max(TEAMS_PER_LEAGUE),
  played: z.number().int().min(0),
  won: z.number().int().min(0),
  drawn: z.number().int().min(0),
  lost: z.number().int().min(0),
  pointsFor: z.number().int().min(0),
  pointsAgainst: z.number().int().min(0),
  bonusPoints: z.number().int().min(0),
  tablePoints: z.number().int().min(0),
});
export type LeagueStandingRow = z.infer<typeof LeagueStandingRowSchema>;

export interface HumanClubSeed {
  teamId: string;
  teamName: string;
  previousDivision: number;
  previousRank: number; // 1..11
}

/**
 * Implements Rules A.1b, A.2a-c, A.3, and A.4a-e:
 * - Orders human clubs by previous division (1..N) and previous final rank (1..11)
 * - Applies relegations (9th -> 10th -> 11th) unless at lowest level or target level has 11 human teams
 * - Applies automatic promotions (1st, 2nd, 3rd) unless at Level 1
 * - Applies fill-up promotions (4th -> 5th -> 6th -> 7th -> 8th) top-down if level above has < 11 teams
 */
export function resolveMonthlyPromotionRelegation(
  clubs: ReadonlyArray<HumanClubSeed>,
): PromotionRelegationResult {
  const orderedHumanClubs = [...clubs].sort((a, b) => {
    if (a.previousDivision !== b.previousDivision) {
      return a.previousDivision - b.previousDivision;
    }
    return a.previousRank - b.previousRank;
  });

  const maxDivision = Math.max(1, ...orderedHumanClubs.map((c) => c.previousDivision));

  const assignedLeague = new Map<string, number>();
  for (const club of orderedHumanClubs) {
    assignedLeague.set(club.teamId, club.previousDivision);
  }

  const countInLevel = (lvl: number): number => {
    let count = 0;
    for (const v of assignedLeague.values()) {
      if (v === lvl) {
        count += 1;
      }
    }
    return count;
  };

  // 2a, 2b, 2c: Relegations (9th, then 10th, then 11th)
  for (const rank of [9, 10, 11]) {
    for (const club of orderedHumanClubs) {
      if (club.previousRank !== rank) {
        continue;
      }
      const currentLvl = assignedLeague.get(club.teamId) ?? club.previousDivision;
      if (currentLvl >= maxDivision) {
        continue;
      }
      if (countInLevel(currentLvl + 1) >= TEAMS_PER_LEAGUE) {
        continue;
      }
      assignedLeague.set(club.teamId, currentLvl + 1);
    }
  }

  // 3: Automatic promotions (1st, 2nd, 3rd)
  for (const club of orderedHumanClubs) {
    if (club.previousRank > 3) {
      continue;
    }
    const currentLvl = assignedLeague.get(club.teamId) ?? club.previousDivision;
    if (currentLvl <= 1) {
      continue;
    }
    assignedLeague.set(club.teamId, currentLvl - 1);
  }

  // 4a-4e: Fill-up promotions top-down (Level 2 -> 1, Level 3 -> 2, etc.)
  for (let lvl = 2; lvl <= maxDivision; lvl += 1) {
    for (const rank of [4, 5, 6, 7, 8]) {
      if (countInLevel(lvl - 1) >= TEAMS_PER_LEAGUE) {
        break;
      }
      for (const club of orderedHumanClubs) {
        if (club.previousDivision !== lvl || club.previousRank !== rank) {
          continue;
        }
        if (countInLevel(lvl - 1) >= TEAMS_PER_LEAGUE) {
          break;
        }
        assignedLeague.set(club.teamId, lvl - 1);
      }
    }
  }

  return {
    orderedHumanClubs,
    assignedLeagueByTeamId: assignedLeague,
    maxDivision,
  };
}

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Generates a 25-player bot roster whose attributes per position are randomized
 * between the min and max values observed across all human teams.
 */
export function generateBotRosterFromHumanBounds(
  humanPlayers: ReadonlyArray<{
    positionGroup: PositionGroup;
    constitution: number;
    strength: number;
    speed: number;
    agility: number;
    stamina: number;
    handling: number;
    tackling: number;
    rucking: number;
    kicking: number;
    vision: number;
    composure: number;
    discipline: number;
    aggression: number;
  }>,
  botIndex: number,
) {
  const attrKeys = [
    "constitution",
    "strength",
    "speed",
    "agility",
    "stamina",
    "handling",
    "tackling",
    "rucking",
    "kicking",
    "vision",
    "composure",
    "discipline",
    "aggression",
  ] as const;

  const replacementGroups: Array<PositionGroup> = [
    "Front Row",
    "Front Row",
    "Front Row",
    "Second Row",
    "Back Row",
    "Back Row",
    "Halfbacks",
    "Backs",
    "Backs",
    "Fullback",
  ];
  const rosterSlots = [
    ...BOT_STARTING_XV_SLOTS,
    ...replacementGroups.map((positionGroup, i) => ({
      slot: 16 + i,
      roleLabel: `Replacement ${i + 1}`,
      positionGroup,
    })),
  ];

  return rosterSlots.map((slot) => {
    const matching = humanPlayers.filter((p) => p.positionGroup === slot.positionGroup);
    const pool = matching.length > 0 ? matching : humanPlayers;

    const stats: Record<string, number> = {};
    for (const key of attrKeys) {
      if (pool.length === 0) {
        stats[key] = 45;
      } else {
        const vals = pool.map((p) => p[key]);
        stats[key] = randInt(Math.min(...vals), Math.max(...vals));
      }
    }

    return {
      slot: slot.slot,
      name: `Bot ${botIndex} #${slot.slot} (${slot.roleLabel})`,
      positionGroup: slot.positionGroup,
      ...stats,
      energy: 100,
      morale: INITIAL_PLAYER_MORALE,
    };
  });
}

// Each of the 11 clubs sits out one round in each leg. Five games per
// date means the division needs 22 dates, even though each club plays 20.
const championshipRoundCount = TEAMS_PER_LEAGUE * 2;

export function getSeasonCalendarDates(year: number, month1To12: number): SeasonCalendarDates {
  const championshipDates: Array<string> = [];
  const cupDates: Array<string> = [];
  for (let day = 1; day <= 31; day++) {
    const d = new Date(Date.UTC(year, month1To12 - 1, day));
    if (d.getUTCMonth() !== month1To12 - 1) {
      break;
    }
    const iso = d.toISOString().slice(0, 10);
    const dow = d.getUTCDay();
    if (dow === 6 && cupDates.length < 4) {
      cupDates.push(iso);
    } else if (dow >= 1 && dow <= 5 && championshipDates.length < championshipRoundCount) {
      championshipDates.push(iso);
    }
  }
  // With 20 or 21 weekdays, take the earliest Saturday(s) and move just
  // those cup rounds to Sunday. The remaining cup dates stay on Saturday.
  const shortfall = championshipRoundCount - championshipDates.length;
  for (let i = 0; i < shortfall; i++) {
    const saturday = cupDates[i];
    championshipDates.push(saturday);
    const sunday = new Date(saturday);
    sunday.setUTCDate(sunday.getUTCDate() + 1);
    cupDates[i] = sunday.toISOString().slice(0, 10);
  }
  return { championshipDates: championshipDates.sort(), cupDates };
}

function shuffleArray<T>(items: ReadonlyArray<T>, salt = ""): Array<T> {
  const arr: Array<T> = [...items];
  const seedText = JSON.stringify(items) + salt;
  let seed = 2_166_136_261;
  for (let i = 0; i < seedText.length; i += 1) {
    seed = Math.imul(seed ^ seedText.charCodeAt(i), 16_777_619) >>> 0;
  }
  for (let i = arr.length - 1; i > 0; i -= 1) {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    const j = seed % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

const clubPool = Object.values(BOT_CLUBS).flat();
if (new Set(clubPool.map((name) => name.trim().toLowerCase())).size !== clubPool.length) {
  throw new Error("Duplicate bot club name.");
}

// A stable seasonal draw lets a retry reconstruct exactly the same teams.
// Reserve separate league and cup slots so newly admitted teams cannot reshuffle others.
export function botClubName(
  seasonMonth: string,
  competition: "league" | "cup",
  level: number,
  slot: number,
) {
  const size = competition === "cup" ? TEAMS_PER_CUP : TEAMS_PER_LEAGUE;
  if (
    !Number.isSafeInteger(level) ||
    level < 1 ||
    !Number.isInteger(slot) ||
    slot < 1 ||
    slot > size
  ) {
    throw new Error("Invalid bot club slot.");
  }
  const names = shuffleArray(clubPool, seasonMonth);
  const position =
    (level - 1) * (TEAMS_PER_LEAGUE + TEAMS_PER_CUP) +
    (competition === "cup" ? TEAMS_PER_LEAGUE : 0) +
    slot -
    1;
  const name = names[position % names.length];
  const cycle = Math.floor(position / names.length);
  return cycle === 0 ? name : name + " " + (cycle + 1);
}

/** Shuffle complete rounds so every pairing occurs once at each venue, on separate dates. */
export function generateLeagueDoubleRoundRobin(params: {
  seasonMonth: string;
  division: number;
  teams: ReadonlyArray<SeasonTeamEntry>;
}): Array<ScheduledMatchFixture> {
  const { seasonMonth, division, teams } = params;
  const clubs = new Map(teams.map((team) => [team.id, team]));
  if (teams.length !== TEAMS_PER_LEAGUE || clubs.size !== TEAMS_PER_LEAGUE) {
    throw new Error("A championship division requires 11 distinct teams.");
  }
  const [year, month] = seasonMonth.split("-").map(Number);
  const { championshipDates } = getSeasonCalendarDates(year, month);
  // Stable IDs keep a retry identical even if query order, names or kick-offs have changed.
  const seed = seasonMonth + ":" + division;
  const ring: Array<string | null> = [...shuffleArray([...clubs.keys()].sort(), seed), null];
  type Pair = [string, string];
  const rounds: Array<Array<Pair>> = [];
  for (let round = 0; round < TEAMS_PER_LEAGUE; round++) {
    const outward: Array<Pair> = [];
    const reverse: Array<Pair> = [];
    for (let i = 0; i < ring.length / 2; i++) {
      const first = ring[i];
      const second = ring[ring.length - 1 - i];
      if (first === null || second === null) {
        continue;
      }
      outward.push([first, second]);
      reverse.push([second, first]);
    }
    rounds.push(outward, reverse);
    // Keep one team fixed while rotating all other teams and the bye.
    ring.splice(1, 0, ring.pop()!);
  }
  return shuffleArray(rounds, seed).flatMap((round, index) =>
    round.map(([homeId, awayId]): ScheduledMatchFixture => {
      const home = clubs.get(homeId)!;
      const away = clubs.get(awayId)!;
      return {
        seasonMonth,
        competitionType: "league",
        division,
        matchDateGmt: championshipDates[index],
        matchTimeGmt: resolveFixtureKickoffTimeGmt({
          homeIsBot: home.isBot,
          homePreferredTimeGmt: home.preferredTimeGmt,
          awayIsBot: away.isBot,
          awayPreferredTimeGmt: away.preferredTimeGmt,
        }),
        homeTeamId: home.id,
        homeTeamName: home.name,
        homeIsBot: home.isBot,
        awayTeamId: away.id,
        awayTeamName: away.name,
        awayIsBot: away.isBot,
        homeScore: null,
        awayScore: null,
        status: "scheduled",
      };
    }),
  );
}

/**
 * Generates Round 1 (8 matches per 16-team cup tier) on the first cup date.
 */
export function generateCupOpeningRound(params: {
  seasonMonth: string;
  cupLevel: number;
  teams16: ReadonlyArray<SeasonTeamEntry>;
  firstCupDateGmt: string;
}): Array<ScheduledMatchFixture> {
  const { seasonMonth, cupLevel, teams16, firstCupDateGmt } = params;
  const randomized = shuffleArray(teams16);
  const fixtures: Array<ScheduledMatchFixture> = [];

  for (let i = 0; i < randomized.length; i += 2) {
    const home = randomized[i];
    const away = randomized[i + 1];
    if (!home || !away) {
      continue;
    }

    fixtures.push({
      seasonMonth,
      competitionType: "cup",
      cupLevel,
      cupRound: 1,
      matchDateGmt: firstCupDateGmt,
      matchTimeGmt: resolveFixtureKickoffTimeGmt({
        homeIsBot: home.isBot,
        homePreferredTimeGmt: home.preferredTimeGmt,
        awayIsBot: away.isBot,
        awayPreferredTimeGmt: away.preferredTimeGmt,
      }),
      homeTeamId: home.id,
      homeTeamName: home.name,
      homeIsBot: home.isBot,
      awayTeamId: away.id,
      awayTeamName: away.name,
      awayIsBot: away.isBot,
      homeScore: null,
      awayScore: null,
      status: "scheduled",
    });
  }

  return fixtures;
}

/**
 * Generates initial cup matches for the very first registered user based on
 * how many cup dates remain in the registration month (1..4).
 */
export function generateFirstUserCupFixtures(params: {
  seasonMonth: string;
  humanTeam: { id: string; name: string; preferredTimeGmt?: string };
  botTeams: ReadonlyArray<{ id: string; name: string }>;
  remainingCupDates: ReadonlyArray<string>;
}): Array<ScheduledMatchFixture> {
  const { seasonMonth, humanTeam, botTeams, remainingCupDates } = params;
  const count = remainingCupDates.length;
  if (count === 0) {
    return [];
  }

  const shuffledBots = shuffleArray(botTeams);
  const firstBot = shuffledBots[0];
  if (!firstBot) {
    return [];
  }

  let targetDate: string | undefined;
  let cupRound: number;
  let extraBotPairs: number;

  if (count === 1) {
    targetDate = remainingCupDates[0];
    cupRound = 4;
    extraBotPairs = 0;
  } else if (count === 2) {
    targetDate = remainingCupDates[0];
    cupRound = 3;
    extraBotPairs = 1;
  } else if (count === 3) {
    targetDate = remainingCupDates[0];
    cupRound = 2;
    extraBotPairs = 3;
  } else {
    targetDate = remainingCupDates[1];
    cupRound = 2;
    extraBotPairs = 3;
  }

  if (!targetDate) {
    return [];
  }

  const fixtures: Array<ScheduledMatchFixture> = [
    {
      seasonMonth,
      competitionType: "cup",
      cupLevel: 1,
      cupRound,
      matchDateGmt: targetDate,
      matchTimeGmt: resolveFixtureKickoffTimeGmt({
        homeIsBot: false,
        homePreferredTimeGmt: humanTeam.preferredTimeGmt,
        awayIsBot: true,
      }),
      homeTeamId: humanTeam.id,
      homeTeamName: humanTeam.name,
      homeIsBot: false,
      awayTeamId: firstBot.id,
      awayTeamName: firstBot.name,
      awayIsBot: true,
      homeScore: null,
      awayScore: null,
      status: "scheduled",
    },
  ];

  for (let i = 0; i < extraBotPairs; i += 1) {
    const botA = shuffledBots[1 + i * 2];
    const botB = shuffledBots[2 + i * 2];
    if (!botA || !botB) {
      break;
    }

    fixtures.push({
      seasonMonth,
      competitionType: "cup",
      cupLevel: 1,
      cupRound,
      matchDateGmt: targetDate,
      matchTimeGmt: DEFAULT_MATCH_TIME_GMT,
      homeTeamId: botA.id,
      homeTeamName: botA.name,
      homeIsBot: true,
      awayTeamId: botB.id,
      awayTeamName: botB.name,
      awayIsBot: true,
      homeScore: null,
      awayScore: null,
      status: "scheduled",
    });
  }

  return fixtures;
}

export function hasRemainingSeasonDates(
  year: number,
  month1To12: number,
  todayGmtDate: string,
): boolean {
  const { championshipDates, cupDates } = getSeasonCalendarDates(year, month1To12);
  return [...championshipDates, ...cupDates].some((date) => date >= todayGmtDate);
}

export function pickHighestPlacedBotId(params: {
  botIds: ReadonlyArray<string>;
  completedLeagueMatches: ReadonlyArray<{
    homeTeamId: string;
    awayTeamId: string;
    homeScore: number | null;
    awayScore: number | null;
    status: string | null;
  }>;
}): string | undefined {
  const { botIds, completedLeagueMatches } = params;
  if (botIds.length === 0) {
    return undefined;
  }
  if (botIds.length === 1) {
    return botIds[0];
  }

  const stats = new Map<string, { points: number; diff: number; scored: number }>();
  for (const id of botIds) {
    stats.set(id, { points: 0, diff: 0, scored: 0 });
  }

  for (const m of completedLeagueMatches) {
    if (m.status !== "completed") {
      continue;
    }
    if (typeof m.homeScore !== "number" || typeof m.awayScore !== "number") {
      continue;
    }

    const home = stats.get(m.homeTeamId);
    const away = stats.get(m.awayTeamId);

    if (home) {
      home.diff += m.homeScore - m.awayScore;
      home.scored += m.homeScore;
      if (m.homeScore > m.awayScore) {
        home.points += 4;
      } else if (m.homeScore === m.awayScore) {
        home.points += 2;
      } else if (m.awayScore - m.homeScore <= 7) {
        home.points += 1;
      }
    }

    if (away) {
      away.diff += m.awayScore - m.homeScore;
      away.scored += m.awayScore;
      if (m.awayScore > m.homeScore) {
        away.points += 4;
      } else if (m.awayScore === m.homeScore) {
        away.points += 2;
      } else if (m.homeScore - m.awayScore <= 7) {
        away.points += 1;
      }
    }
  }

  const ranked = [...botIds].sort((a, b) => {
    const sa = stats.get(a) ?? { points: 0, diff: 0, scored: 0 };
    const sb = stats.get(b) ?? { points: 0, diff: 0, scored: 0 };
    if (sb.points !== sa.points) {
      return sb.points - sa.points;
    }
    if (sb.diff !== sa.diff) {
      return sb.diff - sa.diff;
    }
    return sb.scored - sa.scored;
  });

  return ranked[0];
}

//  Temporary to facilitate testing of the daily, weekly and monthly cycles
//  without having to determine and design the complex match simulations now
export interface FakeMatchResult {
  homeScore: 14 | 7;
  awayScore: 14 | 7;
  winnerTeamId: string;
  winnerTeamName: string;
  winnerIsBot: boolean;
  winnerPreferredTimeGmt?: string;
}

export function generateFakeMatchResult(params: {
  homeTeamId: string;
  homeTeamName: string;
  homeIsBot: boolean;
  homePreferredTimeGmt?: string;
  awayTeamId: string;
  awayTeamName: string;
  awayIsBot: boolean;
  awayPreferredTimeGmt?: string;
  /** Stable seed for idempotent display-only challenge retries. */
  seed?: number;
}): FakeMatchResult {
  let homeWins: boolean;
  if (typeof params.seed === "number") {
    let value = params.seed >>> 0;
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    homeWins = (value >>> 0) / 0x1_00_00_00_00 < 0.5;
  } else {
    homeWins = Math.random() < 0.5;
  }
  if (homeWins) {
    return {
      homeScore: 14,
      awayScore: 7,
      winnerTeamId: params.homeTeamId,
      winnerTeamName: params.homeTeamName,
      winnerIsBot: params.homeIsBot,
      winnerPreferredTimeGmt: params.homePreferredTimeGmt,
    };
  }
  return {
    homeScore: 7,
    awayScore: 14,
    winnerTeamId: params.awayTeamId,
    winnerTeamName: params.awayTeamName,
    winnerIsBot: params.awayIsBot,
    winnerPreferredTimeGmt: params.awayPreferredTimeGmt,
  };
}
