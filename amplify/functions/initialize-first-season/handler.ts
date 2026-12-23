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
} from "@rugbyteam-manager/schemas";
import type { PositionGroup, ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/initialize-first-season";
import type { Schema } from "../../data/resource";
import { listAllPages } from "../shared/list-all-pages";
import { read } from "../shared/onboarding-store";
import { prepareSquad, reserveDivision, activate } from "./admission";
import { planTransfer } from "./transfer";
import { matchIndexLevel } from "../shared/match-index";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

function monthExpiryEpoch(month: string): number {
  const [yearText, monthText] = month.split("-");
  return Math.floor(Date.UTC(Number(yearText), Number(monthText), 1) / 1000);
}

type Match = Schema["Match"]["type"];

function fixtureKey(
  match: Pick<Match, "competitionType" | "matchDateGmt" | "homeTeamId" | "awayTeamId">,
) {
  return [match.competitionType, match.matchDateGmt, match.homeTeamId, match.awayTeamId].join(":");
}

async function ensureFixture(fixture: ScheduledMatchFixture, existing: Map<string, Match>) {
  // Old first-season fixtures have generated IDs. Keep them (including any scores).
  const key = fixtureKey(fixture);
  if (existing.has(key)) {
    return;
  }
  const id = "initial:" + key;
  const created = await client.models.Match.create({
    ...fixture,
    id,
    leagueLevel: matchIndexLevel(fixture),
    expiresAt: monthExpiryEpoch(fixture.seasonMonth),
  });
  if (created.errors?.length || !created.data) {
    const saved = await client.models.Match.get({ id });
    if (saved.errors?.length || !saved.data || fixtureKey(saved.data) !== key) {
      throw new Error(created.errors?.[0]?.message ?? "Could not save a season fixture.");
    }
  }
}

export const handler = (async (event: {
  arguments: { managerProfileId?: unknown; submittedRevision?: unknown };
  identity?: unknown;
}) => {
  const rawId = event.arguments.managerProfileId;
  if (typeof rawId !== "string" || rawId.length === 0) {
    throw new Error("managerProfileId is required.");
  }
  const managerProfileId = rawId;
  const callerSub = getCallerSub(event);

  const stored = await read("ManagerProfile", managerProfileId);
  if (
    !callerSub ||
    !stored ||
    !(stored.owner?.S === callerSub || stored.owner?.S?.startsWith(callerSub + "::"))
  ) {
    throw new Error("Not authorized to initialize this manager profile.");
  }
  if (stored.deletionDate?.S) {
    throw new Error("A profile scheduled for deletion is managed as a bot.");
  }
  if (stored.isSquadInitialized?.BOOL) {
    return true;
  }
  const roster = await listAllPages(
    (nextToken) =>
      client.models.Player.listPlayersByManagerProfileId({ managerProfileId, nextToken }),
    "Could not load the locked squad.",
  );
  const playerWrites = prepareSquad(
    stored,
    event.arguments.submittedRevision,
    roster,
    new Date().toISOString(),
  );
  const profile = {
    id: managerProfileId,
    teamName: stored.teamName?.S,
    preferredMatchTimeGmt: stored.preferredMatchTimeGmt?.S,
  };
  const now = new Date();
  const todayGmtDate = now.toISOString().slice(0, 10); // 'YYYY-MM-DD'
  const seasonMonth = todayGmtDate.slice(0, 7); // 'YYYY-MM'
  const [yearStr, monthStr] = seasonMonth.split("-");
  const year = Number(yearStr ?? 2026);
  const month1To12 = Number(monthStr ?? 12);

  if (stored.lastMonthlyRolloverMonth?.S === seasonMonth) {
    // A previous client may have finished the season but lost its activation response.
    return activate(stored, seasonMonth, Number(stored.leagueLevel.N), playerWrites);
  }

  const [allProfiles, seasonBots, seasonMatches] = await Promise.all([
    listAllPages(
      (nextToken) => client.models.ManagerProfile.list({ nextToken }),
      "Could not load teams.",
    ),
    listAllPages(
      (nextToken) => client.models.BotTeam.listBotsBySeasonAndLeague({ seasonMonth, nextToken }),
      "Could not load season bots.",
    ),
    listAllPages(
      (nextToken) =>
        client.models.Match.listMatchesBySeasonAndCompetition({ seasonMonth, nextToken }),
      "Could not load season fixtures.",
    ),
  ]);
  const managerFixtures = seasonMatches.filter(
    (m) =>
      (m.competitionType === "league" || m.competitionType === "cup") &&
      (m.homeTeamId === managerProfileId || m.awayTeamId === managerProfileId),
  );
  // Only resume a division created for this manager. Never mistake an interrupted
  // first season for a new registration and replace one of this same team's bots.
  const botPrefix = `initial-${seasonMonth}-${managerProfileId}-bot-`;
  const seededBots = seasonBots.filter((bot) => bot.id.startsWith(botPrefix));
  const levels = [
    ...(stored.setupMonth?.S === seasonMonth ? [Number(stored.setupLevel.N)] : []),
    ...managerFixtures.map((m) => (m.competitionType === "league" ? m.leagueLevel : m.cupLevel)),
    ...seededBots.map((b) => b.leagueLevel),
  ];
  const resumeLevel = levels.length ? Number(levels[0]) : undefined;
  if (
    resumeLevel !== undefined &&
    (!Number.isInteger(resumeLevel) ||
      resumeLevel < 1 ||
      levels.some((level) => level !== resumeLevel))
  ) {
    throw new Error("Could not verify the division for the existing fixtures.");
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
  for (let lvl = resumeLevel ? 0 : maxExistingLevel; lvl >= 1; lvl -= 1) {
    // A legacy or newly reserved division is private until its first club activates.
    if (!activeHumans.some((p) => p.leagueLevel === lvl)) {
      continue;
    }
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

    const transfer = await planTransfer(
      targetBotId,
      lvl,
      todayGmtDate,
      managerProfileId,
      humanTeamName,
      preferredTimeByHumanId,
    );
    return activate(stored, seasonMonth, lvl, playerWrites, transfer);
  }

  const newLeagueLevel =
    resumeLevel ?? (await reserveDivision(stored, seasonMonth, maxExistingLevel));
  if (!hasRemainingSeasonDates(year, month1To12, todayGmtDate)) {
    return activate(stored, seasonMonth, newLeagueLevel, playerWrites);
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
  const allPlayers = (
    await Promise.all(
      selectedBoundsProfiles.map((p) =>
        listAllPages(
          (nextToken) =>
            client.models.Player.listPlayersByManagerProfileId({
              managerProfileId: p.id,
              nextToken,
            }),
          "Could not load division players.",
        ),
      ),
    )
  ).flat();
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

  // Recover the original numeric seed order, independent of how pages were returned.
  const divisionBots = seasonBots.filter((bot) => bot.leagueLevel === newLeagueLevel);
  const byName = new Map(divisionBots.map((bot) => [bot.name, bot]));
  const expectedNames = Array.from(
    { length: 10 },
    (_, i) => `Division ${newLeagueLevel} XV #${i + 1}`,
  );
  if (
    resumeLevel &&
    (activeHumans.some((p) => p.leagueLevel === newLeagueLevel) ||
      byName.size !== divisionBots.length ||
      divisionBots.some((b) => typeof b.name !== "string" || !expectedNames.includes(b.name)) ||
      (divisionBots.length !== 10 &&
        (seededBots.length !== divisionBots.length ||
          (!seededBots.length && stored.setupMonth?.S !== seasonMonth))))
  ) {
    throw new Error("Could not safely resume the existing division.");
  }
  const createdBots: Array<{ id: string; name: string; isBot: boolean }> = [];

  for (const [index, botName] of expectedNames.entries()) {
    const previous = byName.get(botName);
    if (previous) {
      createdBots.push({ id: previous.id, name: botName, isBot: true });
      continue;
    }
    const i = index + 1;
    const roster = generateBotRosterFromHumanBounds(humanPlayerBounds, i);

    const { data: botRecord, errors: botErrors } = await client.models.BotTeam.create({
      id: botPrefix + i,
      seasonMonth,
      leagueLevel: newLeagueLevel,
      name: botName,
      roster: JSON.stringify(roster),
      expiresAt: monthExpiryEpoch(seasonMonth),
    });
    if (botErrors?.length || !botRecord) {
      const existing = await client.models.BotTeam.get({ id: botPrefix + i });
      if (
        existing.errors?.length ||
        existing.data?.name !== botName ||
        existing.data.leagueLevel !== newLeagueLevel
      ) {
        throw new Error("Could not verify an existing bot team.");
      }
      createdBots.push({ id: botPrefix + i, name: botName, isBot: true });
      continue;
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

  // Schedule initial cup bracket for this new division based on remaining Saturdays
  const remainingSaturdays = getRemainingSaturdaysInMonth(year, month1To12, todayGmtDate);

  const cupFixtures = generateFirstUserCupFixtures({
    seasonMonth,
    humanTeam,
    botTeams: createdBots,
    remainingSaturdays,
  });

  const expected = new Set([...upcomingLeagueFixtures, ...cupFixtures].map(fixtureKey));
  const existing = new Map<string, Match>();
  for (const match of seasonMatches) {
    if (String(match.matchDateGmt) < todayGmtDate) {
      continue;
    }
    const sameDivision =
      (match.competitionType === "league" && match.leagueLevel === newLeagueLevel) ||
      (match.competitionType === "cup" && match.cupLevel === newLeagueLevel);
    if (!sameDivision) {
      continue;
    }
    const key = fixtureKey(match);
    if (!expected.has(key) || existing.has(key)) {
      throw new Error("The existing fixtures do not match the first-season schedule.");
    }
    existing.set(key, match);
  }
  for (const fixture of upcomingLeagueFixtures) {
    await ensureFixture(fixture, existing);
  }
  for (const fixture of cupFixtures) {
    await ensureFixture({ ...fixture, cupLevel: newLeagueLevel }, existing);
  }

  return activate(stored, seasonMonth, newLeagueLevel, playerWrites);
}) satisfies Schema["initializeFirstSeason"]["functionHandler"];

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
