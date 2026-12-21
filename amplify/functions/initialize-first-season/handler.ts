import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  DEFAULT_MATCH_TIME_GMT,
  PositionGroupSchema,
  generateBotRosterFromHumanBounds,
  generateFirstUserCupFixtures,
  generateLeagueDoubleRoundRobin,
  getRemainingSaturdaysInMonth,
  getSeasonCalendarDates,
  hasRemainingSeasonDates,
  pickHighestPlacedBotId,
  resolveFixtureKickoffTimeGmt,
} from "@rugbyteam-manager/schemas";
import type { PositionGroup } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/initialize-first-season";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

function monthExpiryEpoch(month: string): number {
  const [yearText, monthText] = month.split("-");
  return Math.floor(Date.UTC(Number(yearText), Number(monthText), 1) / 1000);
}

interface MatchTeamReplacementPayload {
  id: string;
  matchTimeGmt?: string;
  homeTeamId?: string;
  homeTeamName?: string;
  homeIsBot?: boolean;
  awayTeamId?: string;
  awayTeamName?: string;
  awayIsBot?: boolean;
}

interface MatchTeamReplacementPayload {
  id: string;
  homeTeamId?: string;
  homeTeamName?: string;
  homeIsBot?: boolean;
  awayTeamId?: string;
  awayTeamName?: string;
  awayIsBot?: boolean;
}

export const handler: Schema["initializeFirstSeason"]["functionHandler"] = async (event) => {
  const rawId = event.arguments.managerProfileId;
  if (typeof rawId !== "string" || rawId.length === 0) {
    throw new Error("managerProfileId is required.");
  }
  const managerProfileId = rawId;
  const callerSub = getCallerSub(event);

  const [
    { data: profile },
    { data: allProfiles },
    { data: allBots },
    { data: allMatches },
    { data: allPlayers },
  ] = await Promise.all([
    client.models.ManagerProfile.get({ id: managerProfileId }),
    client.models.ManagerProfile.list(),
    client.models.BotTeam.list(),
    client.models.Match.list(),
    client.models.Player.list(),
  ]);

  if (!profile) {
    throw new Error("ManagerProfile not found.");
  }
  if (
    !callerSub ||
    !(profile.owner === callerSub || String(profile.owner ?? "").startsWith(`${callerSub}::`))
  ) {
    throw new Error("Not authorized to initialize this manager profile.");
  }
  if (profile.deletionDate) {
    throw new Error("A profile scheduled for deletion is managed as a bot.");
  }

  // Idempotently assign the registration-order global ranking after onboarding.
  const { data: existingGlobalRanking, errors: rankingLookupErrors } =
    await client.models.GlobalRanking.get({ id: managerProfileId });
  if (rankingLookupErrors?.length) {
    throw new Error(rankingLookupErrors[0]?.message ?? "Could not check the global ranking.");
  }
  if (!existingGlobalRanking) {
    const rankings: Array<number> = [];
    let rankingNextToken: string | null | undefined;
    do {
      const page = await client.models.GlobalRanking.list({ nextToken: rankingNextToken });
      if (page.errors?.length) {
        throw new Error(page.errors[0]?.message ?? "Could not read the global ranking table.");
      }
      rankings.push(
        ...page.data.flatMap((entry) => (typeof entry.ranking === "number" ? [entry.ranking] : [])),
      );
      rankingNextToken = page.nextToken;
    } while (rankingNextToken);

    const nextRanking = rankings.length === 0 ? 1 : Math.max(...rankings) + 1;
    const createdRanking = await client.models.GlobalRanking.create({
      id: managerProfileId,
      teamId: managerProfileId,
      ranking: nextRanking,
      delta: 0,
      globalRankingPartition: "GLOBAL",
    });
    if (createdRanking.errors?.length) {
      // Another retry may have completed the same team's insert while this call was running.
      const { data: racedRanking, errors: racedLookupErrors } =
        await client.models.GlobalRanking.get({ id: managerProfileId });
      if (racedLookupErrors?.length || !racedRanking) {
        throw new Error(
          racedLookupErrors?.[0]?.message ??
            createdRanking.errors[0]?.message ??
            "Could not assign a global ranking.",
        );
      }
    }
  }

  const now = new Date();
  const todayGmtDate = now.toISOString().slice(0, 10); // 'YYYY-MM-DD'
  const seasonMonth = todayGmtDate.slice(0, 7); // 'YYYY-MM'
  const [yearStr, monthStr] = seasonMonth.split("-");
  const year = Number(yearStr ?? 2026);
  const month1To12 = Number(monthStr ?? 12);

  // Idempotency guard: if this manager already has active season matches or was already placed this month
  const managerSeasonMatches = allMatches.filter(
    (m) =>
      String(m.seasonMonth ?? "") === seasonMonth &&
      (String(m.homeTeamId ?? "") === managerProfileId ||
        String(m.awayTeamId ?? "") === managerProfileId),
  );
  if (managerSeasonMatches.length > 0) {
    const hasLeagueFixture = managerSeasonMatches.some((m) => m.competitionType === "league");
    const hasCupFixture = managerSeasonMatches.some((m) => m.competitionType === "cup");
    if (hasLeagueFixture && hasCupFixture) {
      return true;
    }
    throw new Error("Season initialization is incomplete; administrator recovery is required.");
  }
  if (profile.lastMonthlyRolloverMonth === seasonMonth) {
    return true;
  }

  const humanTeamName = String(profile.teamName ?? "Club");
  const humanPreferredTimeGmt = String(profile.preferredMatchTimeGmt ?? DEFAULT_MATCH_TIME_GMT);

  const preferredTimeByHumanId = new Map<string, string>();
  preferredTimeByHumanId.set(managerProfileId, humanPreferredTimeGmt);
  for (const h of allProfiles) {
    preferredTimeByHumanId.set(
      String(h.id),
      String(h.preferredMatchTimeGmt ?? DEFAULT_MATCH_TIME_GMT),
    );
  }

  const seasonBots = allBots.filter((b) => String(b.seasonMonth ?? "") === seasonMonth);
  const seasonMatches = allMatches.filter((m) => String(m.seasonMonth ?? "") === seasonMonth);
  const activeHumans = allProfiles.filter(
    (p) => p.isSquadInitialized && String(p.id) !== managerProfileId,
  );

  // Determine highest existing leagueLevel number (lowest division)
  let maxExistingLevel = 0;
  for (const h of activeHumans) {
    maxExistingLevel = Math.max(maxExistingLevel, Number(h.leagueLevel ?? 1));
  }
  for (const b of seasonBots) {
    maxExistingLevel = Math.max(maxExistingLevel, Number(b.leagueLevel ?? 1));
  }

  // Step 1: Search from lowest league level (highest number) up to Level 1 for a bot to replace
  for (let lvl = maxExistingLevel; lvl >= 1; lvl -= 1) {
    const botsInLvl = seasonBots.filter((b) => Number(b.leagueLevel ?? 1) === lvl);
    if (botsInLvl.length === 0) {
      continue;
    }

    const leagueMatchesInLvl = seasonMatches
      .filter((m) => m.competitionType === "league" && Number(m.leagueLevel ?? 1) === lvl)
      .map((m) => ({
        homeTeamId: String(m.homeTeamId ?? ""),
        awayTeamId: String(m.awayTeamId ?? ""),
        homeScore: typeof m.homeScore === "number" ? m.homeScore : null,
        awayScore: typeof m.awayScore === "number" ? m.awayScore : null,
        status: typeof m.status === "string" ? m.status : null,
      }));

    const targetBotId = pickHighestPlacedBotId({
      botIds: botsInLvl.map((b) => String(b.id)),
      completedLeagueMatches: leagueMatchesInLvl,
    });

    if (!targetBotId) {
      continue;
    }

    // Transfer all remaining scheduled matches (league & cup) from targetBotId to the new human team
    for (const m of seasonMatches) {
      if (m.status !== "scheduled") {
        continue;
      }
      const isHomeBot = String(m.homeTeamId ?? "") === targetBotId;
      const isAwayBot = String(m.awayTeamId ?? "") === targetBotId;
      if (!isHomeBot && !isAwayBot) {
        continue;
      }

      const updatePayload: MatchTeamReplacementPayload = {
        id: String(m.id),
      };

      const nextHomeIsBot = isHomeBot ? false : Boolean(m.homeIsBot);
      const nextAwayIsBot = isAwayBot ? false : Boolean(m.awayIsBot);
      const nextHomeId = isHomeBot ? managerProfileId : String(m.homeTeamId ?? "");
      const nextAwayId = isAwayBot ? managerProfileId : String(m.awayTeamId ?? "");

      if (isHomeBot) {
        updatePayload.homeTeamId = managerProfileId;
        updatePayload.homeTeamName = humanTeamName;
        updatePayload.homeIsBot = false;
      }

      if (isAwayBot) {
        updatePayload.awayTeamId = managerProfileId;
        updatePayload.awayTeamName = humanTeamName;
        updatePayload.awayIsBot = false;
      }

      // Only update kick-off time for matches starting tomorrow or later
      if (String(m.matchDateGmt ?? "") > todayGmtDate) {
        updatePayload.matchTimeGmt = resolveFixtureKickoffTimeGmt({
          homeIsBot: nextHomeIsBot,
          homePreferredTimeGmt: preferredTimeByHumanId.get(nextHomeId),
          awayIsBot: nextAwayIsBot,
          awayPreferredTimeGmt: preferredTimeByHumanId.get(nextAwayId),
        });
      }

      const updatedMatch = await client.models.Match.update(updatePayload);
      if (updatedMatch.errors?.length) {
        throw new Error(updatedMatch.errors[0]?.message ?? "Could not assign the fixture.");
      }
    }

    // Delete replaced bot team and assign leagueLevel on ManagerProfile
    const replacements = await Promise.all([
      client.models.BotTeam.delete({ id: targetBotId }),
      client.models.ManagerProfile.update({
        id: managerProfileId,
        leagueLevel: lvl,
        lastMonthlyRolloverMonth: seasonMonth,
      }),
    ]);
    const replacementError = replacements.find((result) => result.errors?.length);
    if (replacementError?.errors?.length) {
      throw new Error(
        replacementError.errors[0]?.message ?? "Could not finish division assignment.",
      );
    }

    return true;
  }

  // Step 2: No bot teams exist in any existing league -> create new league level (maxExistingLevel + 1, or 1 for first user)
  const newLeagueLevel = maxExistingLevel + 1;

  // Late-month safeguard: if all championship & cup dates for this month have already passed,
  // assign leagueLevel without scheduling season matches (user can play friendly matches until the 1st)
  if (!hasRemainingSeasonDates(year, month1To12, todayGmtDate)) {
    const updatedProfile = await client.models.ManagerProfile.update({
      id: managerProfileId,
      leagueLevel: newLeagueLevel,
      lastMonthlyRolloverMonth: seasonMonth,
    });
    if (updatedProfile.errors?.length) {
      throw new Error(
        updatedProfile.errors[0]?.message ?? "Could not assign the manager's division.",
      );
    }
    return true;
  }

  // Use active (15 starters + 10 replacements) human players in this division. If
  // the division has fewer than two human clubs, extend the pool with lower divisions.
  const boundsProfiles = [
    ...activeHumans,
    { ...profile, isSquadInitialized: true, leagueLevel: newLeagueLevel },
  ].sort((a, b) => Number(a.leagueLevel ?? 1) - Number(b.leagueLevel ?? 1));
  const targetDivisionHumans = boundsProfiles.filter(
    (p) => Number(p.leagueLevel ?? 1) === newLeagueLevel,
  );
  const selectedBoundsProfiles =
    targetDivisionHumans.length >= 2
      ? targetDivisionHumans
      : boundsProfiles.filter((p) => Number(p.leagueLevel ?? 1) >= newLeagueLevel);
  const humanPlayerBounds = allPlayers
    .filter(
      (p) =>
        p.status === "active" &&
        selectedBoundsProfiles.some((h) => String(h.id) === String(p.managerProfileId)),
    )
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

  // Seed 10 bot teams for the new league level
  const createdBots: Array<{ id: string; name: string; isBot: boolean }> = [];

  for (let i = 1; i <= 10; i += 1) {
    const botName = `Division ${newLeagueLevel} XV #${i}`;
    const roster = generateBotRosterFromHumanBounds(humanPlayerBounds, i);

    const { data: botRecord, errors: botErrors } = await client.models.BotTeam.create({
      seasonMonth,
      leagueLevel: newLeagueLevel,
      name: botName,
      roster: JSON.stringify(roster),
      expiresAt: monthExpiryEpoch(seasonMonth),
    });
    if (botErrors?.length || !botRecord) {
      throw new Error(botErrors?.[0]?.message ?? `Could not create bot team ${botName}.`);
    }
    createdBots.push({ id: String(botRecord.id), name: botName, isBot: true });
  }

  const humanTeam = {
    id: managerProfileId,
    name: humanTeamName,
    isBot: false,
    preferredTimeGmt: humanPreferredTimeGmt,
  };

  // Schedule remaining championship league workdays from todayGmtDate onward
  const { workdays20 } = getSeasonCalendarDates(year, month1To12);
  const allLeagueFixtures = generateLeagueDoubleRoundRobin({
    seasonMonth,
    leagueLevel: newLeagueLevel,
    teams: [humanTeam, ...createdBots],
    workdays20,
  });

  const upcomingLeagueFixtures = allLeagueFixtures.filter((f) => f.matchDateGmt >= todayGmtDate);

  for (const fixture of upcomingLeagueFixtures) {
    const created = await client.models.Match.create({
      ...fixture,
      expiresAt: monthExpiryEpoch(seasonMonth),
    });
    if (created.errors?.length || !created.data) {
      throw new Error(created.errors?.[0]?.message ?? "Could not create a league fixture.");
    }
  }

  // Schedule initial cup bracket for this new division based on remaining Saturdays
  const remainingSaturdays = getRemainingSaturdaysInMonth(year, month1To12, todayGmtDate);

  const cupFixtures = generateFirstUserCupFixtures({
    seasonMonth,
    humanTeam,
    botTeams: createdBots,
    remainingSaturdays,
  });

  for (const fixture of cupFixtures) {
    const created = await client.models.Match.create({
      ...fixture,
      cupLevel: newLeagueLevel,
      expiresAt: monthExpiryEpoch(seasonMonth),
    });
    if (created.errors?.length || !created.data) {
      throw new Error(created.errors?.[0]?.message ?? "Could not create a cup fixture.");
    }
  }

  const updatedProfile = await client.models.ManagerProfile.update({
    id: managerProfileId,
    leagueLevel: newLeagueLevel,
    lastMonthlyRolloverMonth: seasonMonth,
  });
  if (updatedProfile.errors?.length) {
    throw new Error(
      updatedProfile.errors[0]?.message ?? "Could not assign the manager's division.",
    );
  }

  return true;
};

function getCallerSub(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("identity" in value)) {
    return undefined;
  }
  const identity = value.identity;
  if (typeof identity !== "object" || identity === null || !("sub" in identity)) {
    return undefined;
  }
  return typeof identity.sub === "string" ? identity.sub : undefined;
}
