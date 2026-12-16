import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  DEFAULT_MATCH_TIME_GMT,
  LastTrainedTimestampMapSchema,
  PositionGroupSchema,
  SynergyScoreMapSchema,
  TEAMS_PER_CUP,
  TEAMS_PER_LEAGUE,
  generateBotRosterFromHumanBounds,
  generateCupOpeningRound,
  generateLeagueDoubleRoundRobin,
  getSeasonCalendarDates,
  resolveMonthlyPromotionRelegation,
} from "@rugbyteam-manager/schemas";
import type { HumanClubSeed, LeagueStandingRow, PositionGroup } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/monthly-season-rollover";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

const DEFAULT_CONSTITUTION = 60;
const DEFAULT_ENERGY = 100;
const DEFAULT_MORALE = 0;
const MAX_ACTIVE_SQUAD_SIZE = 23;

function parseNumberMap(raw: unknown): Record<string, number> {
  if (typeof raw === "string") {
    try {
      const parsed = SynergyScoreMapSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }
  const parsed = SynergyScoreMapSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

function parseTimestampMap(raw: unknown): Record<string, string> {
  if (typeof raw === "string") {
    try {
      const parsed = LastTrainedTimestampMapSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }
  const parsed = LastTrainedTimestampMapSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

function parseStringArray(raw: unknown): Array<string> {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === "string")
        : [];
    } catch {
      return [];
    }
  }
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
}

function getPreviousMonthKey(currentMonthKey: string): string {
  const [yearStr, monthStr] = currentMonthKey.split("-");
  const year = Number(yearStr ?? 2026);
  const month = Number(monthStr ?? 1);
  if (month === 1) {
    return `${year - 1}-12`;
  }
  return `${year}-${String(month - 1).padStart(2, "0")}`;
}

interface TeamStandingAccumulator {
  teamId: string;
  teamName: string;
  isBot: boolean;
  leagueLevel: number;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  pointsFor: number;
  pointsAgainst: number;
  bonusPoints: number;
  tablePoints: number;
}

function buildFinalLeagueStandings(
  leagueLevel: number,
  teamsInLevel: ReadonlyArray<{ id: string; name: string; isBot: boolean }>,
  completedLeagueMatches: ReadonlyArray<{
    homeTeamId: string;
    awayTeamId: string;
    homeScore: number | null;
    awayScore: number | null;
    status: string | null;
  }>,
): Array<LeagueStandingRow> {
  const table = new Map<string, TeamStandingAccumulator>();

  for (const t of teamsInLevel) {
    table.set(t.id, {
      teamId: t.id,
      teamName: t.name,
      isBot: t.isBot,
      leagueLevel,
      played: 0,
      won: 0,
      drawn: 0,
      lost: 0,
      pointsFor: 0,
      pointsAgainst: 0,
      bonusPoints: 0,
      tablePoints: 0,
    });
  }

  for (const m of completedLeagueMatches) {
    if (m.status !== "completed") {
      continue;
    }
    if (typeof m.homeScore !== "number" || typeof m.awayScore !== "number") {
      continue;
    }

    const home = table.get(m.homeTeamId);
    const away = table.get(m.awayTeamId);
    if (!home || !away) {
      continue;
    }

    home.played += 1;
    away.played += 1;
    home.pointsFor += m.homeScore;
    home.pointsAgainst += m.awayScore;
    away.pointsFor += m.awayScore;
    away.pointsAgainst += m.homeScore;

    if (m.homeScore > m.awayScore) {
      home.won += 1;
      home.tablePoints += 4;
      away.lost += 1;
      // Losing bonus point if within 7 points
      if (m.homeScore - m.awayScore <= 7) {
        away.bonusPoints += 1;
        away.tablePoints += 1;
      }
    } else if (m.awayScore > m.homeScore) {
      away.won += 1;
      away.tablePoints += 4;
      home.lost += 1;
      if (m.awayScore - m.homeScore <= 7) {
        home.bonusPoints += 1;
        home.tablePoints += 1;
      }
    } else {
      home.drawn += 1;
      away.drawn += 1;
      home.tablePoints += 2;
      away.tablePoints += 2;
    }
  }

  const sorted = [...table.values()].sort((a, b) => {
    if (b.tablePoints !== a.tablePoints) {
      return b.tablePoints - a.tablePoints;
    }
    const diffA = a.pointsFor - a.pointsAgainst;
    const diffB = b.pointsFor - b.pointsAgainst;
    if (diffB !== diffA) {
      return diffB - diffA;
    }
    return b.pointsFor - a.pointsFor;
  });

  return sorted.map((row, idx) => ({
    ...row,
    rank: idx + 1,
  }));
}
export const handler = async (): Promise<void> => {
  const now = new Date();
  const currentSeasonMonth = now.toISOString().slice(0, 7); // 'YYYY-MM'
  const previousSeasonMonth = getPreviousMonthKey(currentSeasonMonth);

  const [
    { data: allProfiles },
    { data: allPlayers },
    { data: allMatches },
    { data: allBots },
    { data: allSchedules },
  ] = await Promise.all([
    client.models.ManagerProfile.list(),
    client.models.Player.list(),
    client.models.Match.list(),
    client.models.BotTeam.list(),
    client.models.TrainingSchedule.list(),
  ]);

  const activeProfiles = allProfiles.filter((p) => p.isSquadInitialized);
  if (activeProfiles.length === 0) {
    return;
  }

  // Idempotency guard: if all profiles already rolled over for currentSeasonMonth, exit
  const pendingProfiles = activeProfiles.filter(
    (p) => p.lastMonthlyRolloverMonth !== currentSeasonMonth,
  );
  if (pendingProfiles.length === 0) {
    return;
  }

  // =========================================================================
  // PART A: Season Cleanup, Archive, Promotion/Relegation & New Fixtures
  // =========================================================================

  // Group previous season teams (human + bot) by leagueLevel
  const previousLevels = new Set<number>();
  for (const p of activeProfiles) {
    previousLevels.add(Number(p.leagueLevel ?? 1));
  }
  for (const b of allBots) {
    previousLevels.add(Number(b.leagueLevel ?? 1));
  }

  const humanClubSeeds: Array<HumanClubSeed> = [];
  const sortedPrevLevels = [...previousLevels].sort((a, b) => a - b);

  for (const lvl of sortedPrevLevels) {
    const humansInLvl = activeProfiles
      .filter((p) => Number(p.leagueLevel ?? 1) === lvl)
      .map((p) => ({
        id: String(p.id),
        name: String(p.teamName ?? "Club"),
        isBot: false,
      }));

    const botsInLvl = allBots
      .filter((b) => Number(b.leagueLevel ?? 1) === lvl)
      .map((b) => ({
        id: String(b.id),
        name: String(b.name),
        isBot: true,
      }));

    const leagueMatches = allMatches
      .filter((m) => m.competitionType === "league" && Number(m.leagueLevel ?? 1) === lvl)
      .map((m) => ({
        homeTeamId: String(m.homeTeamId ?? ""),
        awayTeamId: String(m.awayTeamId ?? ""),
        homeScore: typeof m.homeScore === "number" ? m.homeScore : null,
        awayScore: typeof m.awayScore === "number" ? m.awayScore : null,
        status: typeof m.status === "string" ? m.status : null,
      }));

    const standings = buildFinalLeagueStandings(lvl, [...humansInLvl, ...botsInLvl], leagueMatches);

    // A.6: Archive compact final standings per league level
    if (standings.length > 0) {
      await client.models.SeasonArchive.create({
        seasonMonth: previousSeasonMonth,
        leagueLevel: lvl,
        standings: JSON.stringify(standings),
      });
    }

    // A.1a & A.1b: Exclude bots and collect human club ranks in level order
    for (const row of standings) {
      if (row.isBot) {
        continue;
      }
      humanClubSeeds.push({
        teamId: row.teamId,
        teamName: row.teamName,
        previousLeagueLevel: lvl,
        previousRank: row.rank,
      });
    }
  }

  // Fallback for brand-new human clubs with no prior matches
  for (const p of activeProfiles) {
    const id = String(p.id);
    if (!humanClubSeeds.some((s) => s.teamId === id)) {
      humanClubSeeds.push({
        teamId: id,
        teamName: String(p.teamName ?? "Club"),
        previousLeagueLevel: Number(p.leagueLevel ?? 1),
        previousRank: 11,
      });
    }
  }

  // A.2a-c, A.3, A.4a-e: Resolve promotions & relegations
  const { orderedHumanClubs, assignedLeagueByTeamId, maxLeagueLevel } =
    resolveMonthlyPromotionRelegation(humanClubSeeds);

  // Persist new leagueLevel on each ManagerProfile
  for (const club of orderedHumanClubs) {
    const newLvl = assignedLeagueByTeamId.get(club.teamId) ?? club.previousLeagueLevel;
    await client.models.ManagerProfile.update({
      id: club.teamId,
      leagueLevel: newLvl,
      lastMonthlyRolloverMonth: currentSeasonMonth,
    });
  }

  // A.7: Delete all regular match & bot data from previous season
  await Promise.all([
    ...allMatches.map((m) => client.models.Match.delete({ id: String(m.id) })),
    ...allBots.map((b) => client.models.BotTeam.delete({ id: String(b.id) })),
  ]);

  // =========================================================================
  // PART B: Player Aging, Retirement (36), Youth Promotion/Release (19) & Reset
  // =========================================================================

  const removedPlayerIds = new Set<string>();
  const survivingHumanPlayersForBotBounds: Array<{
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
  }> = [];

  for (const profile of activeProfiles) {
    const profileId = String(profile.id);
    const clubPlayers = allPlayers.filter((p) => String(p.managerProfileId) === profileId);

    // B.1: Retire players who are 36 years old
    const afterRetirements: typeof clubPlayers = [];
    for (const p of clubPlayers) {
      if (Number(p.age ?? 18) >= 36) {
        removedPlayerIds.add(String(p.id));
        await client.models.Player.delete({ id: String(p.id) });
      } else {
        afterRetirements.push(p);
      }
    }

    // B.2: Check youth players who are 19 (promote if active < 23, else cancel contract)
    let activeCount = afterRetirements.filter((p) => p.status === "active").length;

    const finalClubPlayers: Array<{
      record: (typeof afterRetirements)[number];
      nextStatus: "active" | "youth";
    }> = [];

    for (const p of afterRetirements) {
      const isYouth19 = p.status === "youth" && Number(p.age ?? 16) === 19;
      if (isYouth19) {
        if (activeCount < MAX_ACTIVE_SQUAD_SIZE) {
          activeCount += 1;
          finalClubPlayers.push({ record: p, nextStatus: "active" });
        } else {
          removedPlayerIds.add(String(p.id));
          await client.models.Player.delete({ id: String(p.id) });
        }
      } else {
        finalClubPlayers.push({
          record: p,
          nextStatus: p.status === "youth" ? "youth" : "active",
        });
      }
    }

    // B.3 & B.4: Increment age +1, reset constitution/energy/morale, and scrub removed player references
    for (const { record: p, nextStatus } of finalClubPlayers) {
      const nextAge = Number(p.age ?? 18) + 1;
      const synergies = parseNumberMap(p.playerSynergies);
      const synergyTimestamps = parseTimestampMap(p.lastTrainedSynergies);

      for (const deadId of removedPlayerIds) {
        delete synergies[deadId];
        delete synergyTimestamps[deadId];
      }

      await client.models.Player.update({
        id: String(p.id),
        status: nextStatus,
        age: nextAge,
        constitution: DEFAULT_CONSTITUTION,
        energy: DEFAULT_ENERGY,
        morale: DEFAULT_MORALE,
        playerSynergies: JSON.stringify(synergies),
        lastTrainedSynergies: JSON.stringify(synergyTimestamps),
      });

      const parsedGroup = PositionGroupSchema.safeParse(p.positionGroup);
      survivingHumanPlayersForBotBounds.push({
        positionGroup: parsedGroup.success ? parsedGroup.data : "Front Row",
        constitution: DEFAULT_CONSTITUTION,
        strength: Number(p.strength ?? 40),
        speed: Number(p.speed ?? 40),
        agility: Number(p.agility ?? 40),
        stamina: Number(p.stamina ?? 50),
        handling: Number(p.handling ?? 30),
        tackling: Number(p.tackling ?? 30),
        rucking: Number(p.rucking ?? 30),
        kicking: Number(p.kicking ?? 20),
        vision: Number(p.vision ?? 20),
        composure: Number(p.composure ?? 20),
        discipline: Number(p.discipline ?? 20),
        aggression: Number(p.aggression ?? 75),
      });
    }
  }

  // Remove retired/released player IDs from any existing TrainingSchedule participant lists
  if (removedPlayerIds.size > 0) {
    for (const sched of allSchedules) {
      const currentIds = parseStringArray(sched.participantIds);
      const filteredIds = currentIds.filter((id) => !removedPlayerIds.has(id));
      if (filteredIds.length !== currentIds.length) {
        await client.models.TrainingSchedule.update({
          id: String(sched.id),
          participantIds: JSON.stringify(filteredIds),
        });
      }
    }
  }

  // =========================================================================
  // PART A.5, A.8 & A.9: Generate Bot Teams, 20-Workday League & 16-Team Cups
  // =========================================================================

  const [yearStr, monthStr] = currentSeasonMonth.split("-");
  const { workdays20, saturdays4 } = getSeasonCalendarDates(
    Number(yearStr ?? 2026),
    Number(monthStr ?? 12),
  );

  const preferredTimeByProfileId = new Map<string, string>();
  for (const profile of activeProfiles) {
    preferredTimeByProfileId.set(
      String(profile.id),
      String(profile.preferredMatchTimeGmt ?? DEFAULT_MATCH_TIME_GMT),
    );
  }
  let botCounter = 1;

  // A.5 & A.8: Generate 11-team leagues and 20-match double round-robin schedules
  for (let lvl = 1; lvl <= maxLeagueLevel; lvl += 1) {
    const humansInLvl = orderedHumanClubs
      .filter((c) => (assignedLeagueByTeamId.get(c.teamId) ?? 1) === lvl)
      .map((c) => ({
        id: c.teamId,
        name: c.teamName,
        isBot: false,
        preferredTimeGmt: preferredTimeByProfileId.get(c.teamId) ?? DEFAULT_MATCH_TIME_GMT,
      }));

    const botsNeeded = Math.max(0, TEAMS_PER_LEAGUE - humansInLvl.length);
    const createdBots: Array<{ id: string; name: string; isBot: boolean }> = [];

    for (let i = 0; i < botsNeeded; i += 1) {
      const botName = `Division ${lvl} XV #${botCounter}`;
      const roster = generateBotRosterFromHumanBounds(
        survivingHumanPlayersForBotBounds,
        botCounter,
      );
      botCounter += 1;

      const { data: botRecord } = await client.models.BotTeam.create({
        seasonMonth: currentSeasonMonth,
        leagueLevel: lvl,
        name: botName,
        roster: JSON.stringify(roster),
      });

      if (botRecord) {
        createdBots.push({
          id: String(botRecord.id),
          name: botName,
          isBot: true,
        });
      }
    }

    const leagueFixtures = generateLeagueDoubleRoundRobin({
      seasonMonth: currentSeasonMonth,
      leagueLevel: lvl,
      teams: [...humansInLvl, ...createdBots],
      workdays20,
    });

    for (const fixture of leagueFixtures) {
      await client.models.Match.create(fixture);
    }
  }

  // A.9: Slice orderedHumanClubs into 16-team Championship Cups (Saturday #1)
  const firstSaturday = saturdays4[0];
  if (firstSaturday && orderedHumanClubs.length > 0) {
    const cupEntries = orderedHumanClubs.map((c) => ({
      id: c.teamId,
      name: c.teamName,
      isBot: false,
      preferredTimeGmt: preferredTimeByProfileId.get(c.teamId) ?? DEFAULT_MATCH_TIME_GMT,
    }));

    const totalCups = Math.ceil(cupEntries.length / TEAMS_PER_CUP);

    for (let cupIdx = 0; cupIdx < totalCups; cupIdx += 1) {
      const cupLevel = cupIdx + 1;
      const slice = cupEntries.slice(cupIdx * TEAMS_PER_CUP, (cupIdx + 1) * TEAMS_PER_CUP);

      while (slice.length < TEAMS_PER_CUP) {
        const cupBotName = `Cup Tier ${cupLevel} Invitational #${botCounter}`;
        const roster = generateBotRosterFromHumanBounds(
          survivingHumanPlayersForBotBounds,
          botCounter,
        );
        botCounter += 1;

        const { data: botRecord } = await client.models.BotTeam.create({
          seasonMonth: currentSeasonMonth,
          leagueLevel: maxLeagueLevel,
          name: cupBotName,
          roster: JSON.stringify(roster),
        });

        if (botRecord) {
          slice.push({
            id: String(botRecord.id),
            name: cupBotName,
            isBot: true,
            preferredTimeGmt: DEFAULT_MATCH_TIME_GMT,
          });
        }
      }

      const cupFixtures = generateCupOpeningRound({
        seasonMonth: currentSeasonMonth,
        cupLevel,
        teams16: slice,
        firstSaturdayGmt: firstSaturday,
      });

      for (const fixture of cupFixtures) {
        await client.models.Match.create(fixture);
      }
    }
  }
};
