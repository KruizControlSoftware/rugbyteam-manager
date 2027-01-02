import { isClubOwner } from "../shared/club-owner";
import { verifyOnboardingPlayers } from "../shared/onboarding-roster";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  DEFAULT_MATCH_TIME_GMT,
  PositionGroupSchema,
  botClubName,
  generateBotRosterFromHumanBounds,
  generateFirstUserCupFixtures,
  generateLeagueDoubleRoundRobin,
  getSeasonCalendarDates,
  hasRemainingSeasonDates,
} from "@rugbyteam-manager/schemas";
import type { PositionGroup, ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/initialize-first-season";
import type { Schema } from "../../data/resource";
import { listAllPages } from "../shared/list-all-pages";
import { read } from "../shared/onboarding-store";
import { prepareSquad, reserveDivision, activate } from "./admission";
import { buildLeagueStandings } from "../shared/championship";
import { groupFixtures, requireScore } from "../shared/competition-job";
import { planTransfer } from "./transfer";
import { matchIndexDivision, fixtureExpiryEpoch } from "../shared/match-index";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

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
    division: matchIndexDivision(fixture),
    expiresAt: fixtureExpiryEpoch(fixture.seasonMonth),
  });
  if (created.errors?.length || !created.data) {
    const saved = await client.models.Match.get({ id });
    if (saved.errors?.length || !saved.data || fixtureKey(saved.data) !== key) {
      throw new Error(created.errors?.[0]?.message ?? "Could not save a season fixture.");
    }
  }
}

export const handler = (async (event: {
  arguments: {
    managerProfileId?: unknown;
    submittedRevision?: unknown;
    expectedLineupDraft?: unknown;
  };
  identity?: unknown;
}) => {
  const rawId = event.arguments.managerProfileId;
  if (typeof rawId !== "string" || rawId.length === 0) {
    throw new Error("managerProfileId is required.");
  }
  const managerProfileId = rawId;
  const callerSub = getCallerSub(event.identity);

  if (callerSub !== managerProfileId) {
    throw new Error("Not authorized to initialize this manager profile.");
  }
  const stored = await read("ManagerProfile", managerProfileId);
  if (stored?.id?.S !== managerProfileId || !isClubOwner(managerProfileId, stored.owner?.S)) {
    throw new Error("Not authorized to initialize this manager profile.");
  }
  if (stored.deletionDate?.S || stored.deletionStartedAt?.S) {
    throw new Error("A profile scheduled for deletion is managed as a bot.");
  }
  if (stored.isSquadInitialized?.BOOL) {
    return true;
  }
  if (
    !stored.lineupEditDraft?.S ||
    event.arguments.expectedLineupDraft !== stored.lineupEditDraft.S
  ) {
    throw new Error("The lineup was updated elsewhere. Please reload.");
  }
  const roster = await listAllPages(
    (nextToken) =>
      client.models.Player.listPlayersByManagerProfileId({ managerProfileId, nextToken }),
    "Could not load the locked squad.",
  );
  const playerWrites = prepareSquad(
    stored,
    event.arguments.submittedRevision,
    await verifyOnboardingPlayers(
      managerProfileId,
      roster,
      "Could not verify the locked squad. Reload before retrying setup.",
    ),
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
    return activate(stored, seasonMonth, Number(stored.division.N), playerWrites);
  }

  const [allProfiles, allBots, seasonMatches] = await Promise.all([
    listAllPages(
      (nextToken) => client.models.ManagerProfile.list({ nextToken }),
      "Could not load teams.",
    ),
    listAllPages(
      (nextToken) => client.models.BotTeam.listBotsBySeasonAndDivision({ seasonMonth, nextToken }),
      "Could not load season bots.",
    ),
    listAllPages(
      (nextToken) =>
        client.models.Match.listMatchesBySeasonAndCompetition({ seasonMonth, nextToken }),
      "Could not load season fixtures.",
    ),
  ]);
  // Rollover stores extra Cup entrants in the lowest division for roster
  // generation. They never own a Championship slot, even before the draw.
  const seasonBots = allBots.filter((bot) => !bot.id.startsWith(seasonMonth + "-cup-"));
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
    ...managerFixtures.map((m) => (m.competitionType === "league" ? m.division : m.cupLevel)),
    ...seededBots.map((b) => b.division),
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

  // Find the highest existing division number
  let maxExistingLevel = 0;
  for (const h of activeHumans) {
    maxExistingLevel = Math.max(maxExistingLevel, Number(h.division ?? 1));
  }
  for (const b of seasonBots) {
    maxExistingLevel = Math.max(maxExistingLevel, Number(b.division ?? 1));
  }

  // Legacy bot IDs may not encode their competition. A Championship bot
  // can also play in the Cup, so check both sides of both draws.
  const cupParticipants = new Set(
    seasonMatches.flatMap((m) => (m.competitionType === "cup" ? [m.homeTeamId, m.awayTeamId] : [])),
  );

  // Step 1: Search from lowest division (highest number) up to Level 1 for a bot to replace
  for (let lvl = resumeLevel ? 0 : maxExistingLevel; lvl >= 1; lvl -= 1) {
    // A legacy or newly reserved division is private until its first club activates.
    if (!activeHumans.some((p) => p.division === lvl)) {
      continue;
    }
    const botsInLvl = seasonBots.filter((b) => Number(b.division ?? 1) === lvl);
    if (botsInLvl.length === 0) {
      continue;
    }

    // Reuse the fixtures already fetched for setup. Apply the same page
    // consistency checks as standings to this division before picking a bot.
    const groups = await groupFixtures(
      [seasonMatches.filter((m) => m.competitionType === "league" && m.division === lvl)],
      seasonMonth,
      "league",
      lvl,
    );
    const fixtures = groups.get(lvl) ?? [];
    const entrants = new Set(fixtures.flatMap((m) => [m.homeTeamId, m.awayTeamId]));
    const eligible = botsInLvl
      .filter(({ id }) => !cupParticipants.has(id) || entrants.has(id))
      .map(({ id, name }) => ({ id, name: String(name), isBot: true }));
    if (!eligible.length) {
      continue;
    }

    // Only rank eligible bots, but count their games against every opponent.
    // The full Championship table uses the same scoring and seasonal draw.
    const results = fixtures
      .filter((m) => m.status === "completed")
      .map((m) => {
        if (!m.homeTeamId || !m.awayTeamId || m.homeTeamId === m.awayTeamId) {
          throw new Error("Missing or repeated championship participant.");
        }
        return {
          homeTeamId: String(m.homeTeamId),
          awayTeamId: String(m.awayTeamId),
          ...requireScore(m),
        };
      });
    const targetBotId = buildLeagueStandings(seasonMonth, lvl, eligible, results)[0]?.teamId;
    if (!targetBotId) {
      continue;
    }

    const plan = () =>
      planTransfer(
        targetBotId,
        lvl,
        todayGmtDate,
        managerProfileId,
        humanTeamName,
        preferredTimeByHumanId,
      );
    const transfer = await plan();
    try {
      return await activate(stored, seasonMonth, lvl, playerWrites, transfer);
    } catch (error) {
      // Only a definite cancellation permits replay. If the Cup draw landed
      // between the scan and activation, re-plan once for the very same bot.
      if (
        error instanceof Error &&
        error.cause instanceof Error &&
        error.cause.name === "TransactionCanceledException" &&
        transfer.some((item) => item.Put?.Item?.phase?.S === "cup-handover")
      ) {
        return activate(stored, seasonMonth, lvl, playerWrites, await plan());
      }
      throw error;
    }
  }

  const newDivision = resumeLevel ?? (await reserveDivision(stored, seasonMonth, maxExistingLevel));
  if (!hasRemainingSeasonDates(year, month1To12, todayGmtDate)) {
    return activate(stored, seasonMonth, newDivision, playerWrites);
  }

  // Use active (15 starters + 10 replacements) human players in this division. If
  // the division has fewer than two human clubs, extend the pool with lower divisions.
  const boundsProfiles = [
    ...activeHumans,
    { ...profile, isSquadInitialized: true, division: newDivision },
  ].sort((a, b) => Number(a.division ?? 1) - Number(b.division ?? 1));
  const targetDivisionHumans = boundsProfiles.filter(
    (p) => Number(p.division ?? 1) === newDivision,
  );
  const selectedBoundsProfiles =
    targetDivisionHumans.length >= 2
      ? targetDivisionHumans
      : boundsProfiles.filter((p) => Number(p.division ?? 1) >= newDivision);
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
  const divisionBots = seasonBots.filter((bot) => bot.division === newDivision);
  const byName = new Map(divisionBots.map((bot) => [bot.name, bot]));
  // Legacy fixture draws included the names in their seed. Finish interrupted
  // legacy draws with their original names to preserve existing pairings.
  const legacyNames = Array.from({ length: 10 }, (_, i) => `Division ${newDivision} XV #${i + 1}`);
  const expectedNames = divisionBots.some((bot) => legacyNames.includes(String(bot.name)))
    ? legacyNames
    : legacyNames.map((_, i) => botClubName(seasonMonth, "league", newDivision, i + 1));
  if (
    resumeLevel &&
    (activeHumans.some((p) => p.division === newDivision) ||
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
      division: newDivision,
      name: botName,
      roster: JSON.stringify(roster),
      expiresAt: fixtureExpiryEpoch(seasonMonth),
    });
    if (botErrors?.length || !botRecord) {
      const existing = await client.models.BotTeam.get({ id: botPrefix + i });
      if (
        existing.errors?.length ||
        existing.data?.name !== botName ||
        existing.data.division !== newDivision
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

  // Schedule only today and the remaining rounds of this division.
  const allLeagueFixtures = generateLeagueDoubleRoundRobin({
    seasonMonth,
    division: newDivision,
    teams: [humanTeam, ...createdBots],
  });

  const upcomingLeagueFixtures = allLeagueFixtures.filter((f) => f.matchDateGmt >= todayGmtDate);

  // Schedule initial cup bracket for this new division based on remaining cup dates
  const remainingCupDates = getSeasonCalendarDates(year, month1To12).cupDates.filter(
    (date) => date >= todayGmtDate,
  );

  const cupFixtures = generateFirstUserCupFixtures({
    seasonMonth,
    humanTeam,
    botTeams: createdBots,
    remainingCupDates,
  });

  const expected = new Set([...upcomingLeagueFixtures, ...cupFixtures].map(fixtureKey));
  const existing = new Map<string, Match>();
  for (const match of seasonMatches) {
    if (String(match.matchDateGmt) < todayGmtDate) {
      continue;
    }
    const sameDivision =
      (match.competitionType === "league" && match.division === newDivision) ||
      (match.competitionType === "cup" && match.cupLevel === newDivision);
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
    await ensureFixture({ ...fixture, cupLevel: newDivision }, existing);
  }

  return activate(stored, seasonMonth, newDivision, playerWrites);
}) satisfies Schema["initializeFirstSeason"]["functionHandler"];

function getCallerSub(identity: unknown): string | undefined {
  if (typeof identity !== "object" || identity === null || !("sub" in identity)) {
    return undefined;
  }
  return typeof identity.sub === "string" ? identity.sub : undefined;
}
