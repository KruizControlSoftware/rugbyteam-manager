import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  PositionGroupSchema,
  generateBotRosterFromHumanBounds,
  generateFirstUserCupFixtures,
  generateLeagueDoubleRoundRobin,
  getRemainingSaturdaysInMonth,
  getSeasonCalendarDates,
} from "@rugbyteam-manager/schemas";
import type { PositionGroup } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/initialize-first-season";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

export const handler: Schema["initializeFirstSeason"]["functionHandler"] = async (event) => {
  const rawId = event.arguments.managerProfileId;
  if (typeof rawId !== "string" || rawId.length === 0) {
    throw new Error("managerProfileId is required.");
  }
  const managerProfileId = rawId;

  const [{ data: profile }, { data: existingMatches }, { data: allPlayers }] = await Promise.all([
    client.models.ManagerProfile.get({ id: managerProfileId }),
    client.models.Match.list(),
    client.models.Player.list(),
  ]);

  if (!profile) {
    throw new Error("ManagerProfile not found.");
  }

  const now = new Date();
  const todayGmtDate = now.toISOString().slice(0, 10); // 'YYYY-MM-DD'
  const seasonMonth = todayGmtDate.slice(0, 7); // 'YYYY-MM'

  // Guard: if matches already exist for this season, do not re-initialize
  const hasSeasonMatches = existingMatches.some((m) => String(m.seasonMonth ?? "") === seasonMonth);
  if (hasSeasonMatches) {
    return true;
  }

  const clubPlayers = allPlayers
    .filter((p) => String(p.managerProfileId) === managerProfileId)
    .map((p) => {
      const parsedGroup = PositionGroupSchema.safeParse(p.positionGroup);
      const positionGroup: PositionGroup = parsedGroup.success ? parsedGroup.data : "Front Row";

      return {
        positionGroup,
        constitution: Number(p.constitution ?? 60),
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
      };
    });

  // 1. Generate 10 computer-controlled teams in League Level 1
  const createdBots: Array<{ id: string; name: string; isBot: boolean }> = [];

  for (let i = 1; i <= 10; i += 1) {
    const botName = `Division 1 XV #${i}`;
    const roster = generateBotRosterFromHumanBounds(clubPlayers, i);

    const { data: botRecord } = await client.models.BotTeam.create({
      seasonMonth,
      leagueLevel: 1,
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

  const humanTeam = {
    id: managerProfileId,
    name: String(profile.teamName ?? "Club"),
    isBot: false,
  };

  // 2. Generate 20-workday league schedule and ignore any workdays strictly before todayGmtDate
  const [yearStr, monthStr] = seasonMonth.split("-");
  const year = Number(yearStr ?? 2026);
  const month1To12 = Number(monthStr ?? 12);

  const { workdays20 } = getSeasonCalendarDates(year, month1To12);
  const allLeagueFixtures = generateLeagueDoubleRoundRobin({
    seasonMonth,
    leagueLevel: 1,
    teams: [humanTeam, ...createdBots],
    workdays20,
  });

  const upcomingLeagueFixtures = allLeagueFixtures.filter((f) => f.matchDateGmt >= todayGmtDate);

  for (const fixture of upcomingLeagueFixtures) {
    await client.models.Match.create(fixture);
  }

  // 3. Schedule initial Cup round based on remaining Saturdays (1..4) in this month
  const remainingSaturdays = getRemainingSaturdaysInMonth(year, month1To12, todayGmtDate);

  const cupFixtures = generateFirstUserCupFixtures({
    seasonMonth,
    humanTeam,
    botTeams: createdBots,
    remainingSaturdays,
  });

  for (const fixture of cupFixtures) {
    await client.models.Match.create(fixture);
  }

  await client.models.ManagerProfile.update({
    id: managerProfileId,
    leagueLevel: 1,
    lastMonthlyRolloverMonth: seasonMonth,
  });

  return true;
};
