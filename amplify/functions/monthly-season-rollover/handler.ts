import { Amplify } from "aws-amplify";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  DEFAULT_MATCH_TIME_GMT,
  LastTrainedTimestampMapSchema,
  LeagueStandingRowSchema,
  PositionGroupSchema,
  TEAMS_PER_CUP,
  TEAMS_PER_LEAGUE,
  TrainingScheduleEntrySchema,
  generateBotRosterFromHumanBounds,
  generateCupOpeningRound,
  generateLeagueDoubleRoundRobin,
  getSeasonCalendarDates,
  normalizeAttunementScore,
  normalizePlayerSynergyMap,
  resolveMonthlyPromotionRelegation,
} from "@rugbyteam-manager/schemas";
import type { HumanClubSeed, LeagueStandingRow, PositionGroup } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/monthly-season-rollover";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();
const lambdaClient = new LambdaClient({});
const DueProfilePageSchema = z.object({
  data: z.array(z.object({ id: z.string() })),
  errors: z
    .array(z.object({ message: z.string().nullable().optional() }))
    .nullable()
    .optional(),
  nextToken: z.string().nullable().optional(),
});

const CONDITIONAL_SCHEDULE_UPDATE = /* GraphQL */ `
  mutation ConditionalScheduleUpdate(
    $input: UpdateTrainingScheduleInput!
    $condition: ModelTrainingScheduleConditionInput
  ) {
    updateTrainingSchedule(input: $input, condition: $condition) {
      id
    }
  }
`;

async function backfillScheduleExpiry(id: string, expiresAt: number): Promise<MutationResult> {
  const updated = await client.graphql({
    query: CONDITIONAL_SCHEDULE_UPDATE,
    variables: {
      input: { id, expiresAt },
      condition: { cleanupStartedAt: { attributeExists: false } },
    },
  });
  if (!("errors" in updated) || !updated.errors?.length) {
    return {};
  }
  const current = await client.models.TrainingSchedule.get({ id });
  if (current.errors?.length) {
    return { errors: current.errors };
  }
  if (!current.data || current.data.cleanupStartedAt) {
    return {};
  }
  return { errors: updated.errors };
}

async function finishDueProfileDeletions(todayGmt: string): Promise<void> {
  const functionName = env.DELETE_MANAGER_PROFILE_FUNCTION_NAME;
  if (!functionName) {
    throw new Error("The profile cleanup function is not configured.");
  }
  const invokeCleanup = async (managerProfileId: string) => {
    const result = await lambdaClient.send(
      new InvokeCommand({
        FunctionName: functionName,
        InvocationType: "RequestResponse",
        Payload: new TextEncoder().encode(
          JSON.stringify({ internalCleanup: true, managerProfileId }),
        ),
      }),
    );
    if (result.FunctionError || result.StatusCode !== 200) {
      throw new Error(`Could not complete scheduled profile deletion ${managerProfileId}.`);
    }
    const responseText = new TextDecoder().decode(result.Payload ?? new Uint8Array());
    let outcome: unknown;
    try {
      outcome = JSON.parse(responseText) as unknown;
    } catch {
      throw new Error(`Profile deletion ${managerProfileId} returned an invalid response.`);
    }
    if (outcome === "busy") {
      throw new Error(`Profile deletion ${managerProfileId} is already being cleaned up.`);
    }
    if (outcome !== "completed" && outcome !== "not-due") {
      throw new Error(`Profile deletion ${managerProfileId} did not confirm completion.`);
    }
  };

  // Resume journals first. Completed cleanup removes its run and profile, so
  // the following due-profile query cannot encounter those IDs a second time.
  let nextToken: string | undefined;
  const seenRunTokens = new Set<string>();
  do {
    const page = await client.models.ProfileDeletionRun.list({ limit: 100, nextToken });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load unfinished profile deletions.");
    }
    for (const run of page.data) {
      await invokeCleanup(String(run.managerProfileId));
    }
    nextToken = page.nextToken ?? undefined;
    if (nextToken && seenRunTokens.has(nextToken)) {
      throw new Error("Profile deletion journal query returned a repeated continuation token.");
    }
    if (nextToken) {
      seenRunTokens.add(nextToken);
    }
  } while (nextToken);

  // Query only due profiles, one page at a time, instead of holding every due
  // profile and journal in Lambda memory until processing starts.
  nextToken = undefined;
  const seenProfileTokens = new Set<string>();
  do {
    const response = await client.models.ManagerProfile.listManagersByPartitionAndDeletionDate({
      managerProfilePartition: "GLOBAL",
      deletionDate: { le: todayGmt },
      limit: 100,
      nextToken,
    });
    const page = DueProfilePageSchema.parse(response);
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load profiles scheduled for deletion.");
    }
    for (const profile of page.data) {
      await invokeCleanup(String(profile.id));
    }
    nextToken = page.nextToken ?? undefined;
    if (nextToken && seenProfileTokens.has(nextToken)) {
      throw new Error("Due profile query returned a repeated continuation token.");
    }
    if (nextToken) {
      seenProfileTokens.add(nextToken);
    }
  } while (nextToken);
}

async function ensureMatch(input: Parameters<typeof client.models.Match.create>[0]): Promise<void> {
  if (!input.id) {
    throw new Error("Resumable season fixtures require deterministic IDs.");
  }
  const { data: existing } = await client.models.Match.get({ id: String(input.id) });
  if (existing) {
    return;
  }
  const created = await client.models.Match.create({
    ...input,
    expiresAt: monthExpiryEpoch(String(input.seasonMonth)),
  });
  if (created.errors?.length && !(await client.models.Match.get({ id: String(input.id) })).data) {
    throw new Error(created.errors[0]?.message ?? `Could not persist fixture ${String(input.id)}.`);
  }
}

const DEFAULT_CONSTITUTION = 60;
const DEFAULT_ENERGY = 100;
const DEFAULT_MORALE = 0;
const MAX_ACTIVE_SQUAD_SIZE = 25;
const BOT_BOUND_ATTRIBUTES = [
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

type BotBoundAttribute = (typeof BOT_BOUND_ATTRIBUTES)[number];
type HumanPlayerBounds = { positionGroup: PositionGroup } & Record<BotBoundAttribute, number>;
type PositionBounds = {
  min: Record<BotBoundAttribute, number>;
  max: Record<BotBoundAttribute, number>;
};
type BoundsByPosition = Map<PositionGroup, PositionBounds>;
type RolloverProfileFields =
  | "id"
  | "teamName"
  | "leagueLevel"
  | "currentWeek"
  | "preferredMatchTimeGmt"
  | "lastMonthlyRolloverMonth"
  | "isSquadInitialized"
  | "squadState"
  | "deletionDate";
type RolloverProfile = Pick<Schema["ManagerProfile"]["type"], RolloverProfileFields> & {
  owner: string | null;
};
type ManagerProfileForRollover = Omit<Schema["ManagerProfile"]["type"], "owner"> & {
  owner?: unknown;
};

function projectRolloverProfile(profile: ManagerProfileForRollover): RolloverProfile {
  return {
    id: profile.id,
    teamName: profile.teamName,
    owner: typeof profile.owner === "string" ? profile.owner : null,
    leagueLevel: profile.leagueLevel,
    currentWeek: profile.currentWeek,
    preferredMatchTimeGmt: profile.preferredMatchTimeGmt,
    lastMonthlyRolloverMonth: profile.lastMonthlyRolloverMonth,
    isSquadInitialized: profile.isSquadInitialized,
    squadState: profile.squadState,
    deletionDate: profile.deletionDate,
  };
}

function addHumanPlayerBounds(bounds: BoundsByPosition, player: HumanPlayerBounds): void {
  const existing = bounds.get(player.positionGroup);
  if (!existing) {
    const values: Record<BotBoundAttribute, number> = {
      constitution: player.constitution,
      strength: player.strength,
      speed: player.speed,
      agility: player.agility,
      stamina: player.stamina,
      handling: player.handling,
      tackling: player.tackling,
      rucking: player.rucking,
      kicking: player.kicking,
      vision: player.vision,
      composure: player.composure,
      discipline: player.discipline,
      aggression: player.aggression,
    };
    bounds.set(player.positionGroup, { min: { ...values }, max: { ...values } });
    return;
  }
  for (const attribute of BOT_BOUND_ATTRIBUTES) {
    existing.min[attribute] = Math.min(existing.min[attribute], player[attribute]);
    existing.max[attribute] = Math.max(existing.max[attribute], player[attribute]);
  }
}

function summarizeHumanBounds(sources: ReadonlyArray<BoundsByPosition>): Array<HumanPlayerBounds> {
  const merged: BoundsByPosition = new Map();
  for (const source of sources) {
    for (const [positionGroup, values] of source) {
      const current = merged.get(positionGroup);
      if (!current) {
        merged.set(positionGroup, {
          min: { ...values.min },
          max: { ...values.max },
        });
        continue;
      }
      for (const attribute of BOT_BOUND_ATTRIBUTES) {
        current.min[attribute] = Math.min(current.min[attribute], values.min[attribute]);
        current.max[attribute] = Math.max(current.max[attribute], values.max[attribute]);
      }
    }
  }
  const summarized: Array<HumanPlayerBounds> = [];
  for (const [positionGroup, values] of merged) {
    summarized.push({ positionGroup, ...values.min }, { positionGroup, ...values.max });
  }
  return summarized;
}

function monthExpiryEpoch(month: string, monthsAfter = 1): number {
  const [yearText, monthText] = month.split("-");
  return Math.floor(Date.UTC(Number(yearText), Number(monthText) - 1 + monthsAfter, 1) / 1000);
}

async function ensureArchivedMatchHistory(
  managerProfileId: string,
  teamName: string,
  opponentTeamName: string,
  isHome: boolean,
  opponentIsBot: boolean,
  match: Schema["Match"]["type"],
): Promise<void> {
  if (
    match.status !== "completed" ||
    typeof match.homeScore !== "number" ||
    typeof match.awayScore !== "number"
  ) {
    return;
  }
  const id = `${managerProfileId}::${String(match.id)}`;
  const existing = await client.models.MatchHistory.get({ id });
  if (existing.errors?.length) {
    throw new Error(existing.errors[0]?.message ?? "Could not check archived match history.");
  }
  if (existing.data) {
    return;
  }
  const created = await client.models.MatchHistory.create({
    id,
    managerProfileId,
    seasonMonth: String(match.seasonMonth),
    competitionType: String(match.competitionType),
    leagueLevel: typeof match.leagueLevel === "number" ? match.leagueLevel : null,
    cupLevel: typeof match.cupLevel === "number" ? match.cupLevel : null,
    cupRound: typeof match.cupRound === "number" ? match.cupRound : null,
    matchDateGmt: String(match.matchDateGmt),
    matchTimeGmt: String(match.matchTimeGmt ?? "19:00"),
    teamName,
    opponentTeamName,
    isHome,
    teamScore: isHome ? match.homeScore : match.awayScore,
    opponentScore: isHome ? match.awayScore : match.homeScore,
    opponentIsBot,
  });
  if (created.errors?.length) {
    const recovered = await client.models.MatchHistory.get({ id });
    if (recovered.errors?.length || !recovered.data) {
      throw new Error(
        recovered.errors?.[0]?.message ??
          created.errors[0]?.message ??
          "Could not archive a completed match result.",
      );
    }
  }
}

function parsePersistedPlan<T>(value: unknown, schema: z.ZodType<T>): T | null {
  let candidate: unknown = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch {
      return null;
    }
  }
  const parsed = schema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

const SettlementPlanSchema = z.object({
  playerUpdates: z.array(
    z.object({
      id: z.string(),
      constitution: z.number(),
      strength: z.number(),
      speed: z.number(),
      agility: z.number(),
      stamina: z.number(),
      handling: z.number(),
      tackling: z.number(),
      rucking: z.number(),
      kicking: z.number(),
      vision: z.number(),
      composure: z.number(),
      discipline: z.number(),
      aggression: z.number(),
      energy: z.number(),
      morale: z.number(),
      managerAttunement: z.number(),
      playerSynergies: z.string(),
      lastTrainedAttributes: z.string(),
      lastTrainedSynergies: z.string(),
    }),
  ),
  scheduleUpdates: z.array(
    z.object({ id: z.string(), daysCompleted: z.number(), status: z.string() }),
  ),
  profileUpdate: z.object({
    scrumCohesion: z.number(),
    lineoutSynchronisation: z.number(),
    halfbackLink: z.number(),
    defensiveLineChemistry: z.number(),
    setPieceRoutines: z.number(),
    phasePlayStructure: z.number(),
    lastTrainedSkills: z.string(),
    lastProcessedGmtDate: z.string(),
    lastDecayCheckedGmtDate: z.string(),
  }),
});

const WeeklyPlanSchema = z.object({
  managerProfileId: z.string(),
  weekStartGmt: z.string(),
  nextWeek: z.number().int().min(1),
  scheduleCreates: z.array(TrainingScheduleEntrySchema),
});

function sanitizeSettlementPlan(
  raw: unknown,
  validPlayerIds: ReadonlySet<string>,
  validScheduleIds: ReadonlySet<string>,
): string {
  const parsed = parsePersistedPlan(raw, SettlementPlanSchema);
  if (!parsed) {
    return typeof raw === "string" ? raw : JSON.stringify(raw ?? {});
  }
  return JSON.stringify({
    ...parsed,
    playerUpdates: parsed.playerUpdates
      .filter((update) => validPlayerIds.has(update.id))
      .map((update) => {
        const synergies = parseNumberMap(update.playerSynergies);
        const timestamps = parseTimestampMap(update.lastTrainedSynergies);
        for (const playerId of Object.keys(synergies)) {
          if (!validPlayerIds.has(playerId)) {
            delete synergies[playerId];
          }
        }
        for (const playerId of Object.keys(timestamps)) {
          if (!validPlayerIds.has(playerId)) {
            delete timestamps[playerId];
          }
        }
        return {
          ...update,
          playerSynergies: JSON.stringify(synergies),
          lastTrainedSynergies: JSON.stringify(timestamps),
        };
      }),
    scheduleUpdates: parsed.scheduleUpdates.filter((update) => validScheduleIds.has(update.id)),
  });
}

function sanitizeWeeklyPlan(raw: unknown, validPlayerIds: ReadonlySet<string>): string {
  const parsed = parsePersistedPlan(raw, WeeklyPlanSchema);
  if (!parsed) {
    return typeof raw === "string" ? raw : JSON.stringify(raw ?? {});
  }
  return JSON.stringify({
    ...parsed,
    scheduleCreates: parsed.scheduleCreates.map((entry) => ({
      ...entry,
      participantIds: entry.participantIds.filter((id) => validPlayerIds.has(id)),
    })),
  });
}

function parseNumberMap(raw: unknown): Record<string, number> {
  return normalizePlayerSynergyMap(raw);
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

type PaginatedData<T> = {
  data: Array<T>;
  nextToken?: string | null;
  errors?: ReadonlyArray<{ message?: string | null }> | null;
};

async function listAllPages<T>(
  fetchPage: (nextToken?: string) => Promise<PaginatedData<T>>,
  failureMessage: string,
): Promise<Array<T>> {
  const rows: Array<T> = [];
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await fetchPage(nextToken);
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? failureMessage);
    }
    rows.push(...page.data);
    nextToken = page.nextToken ?? undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error("Pagination returned a repeated continuation token.");
      }
      seenTokens.add(nextToken);
    }
  } while (nextToken);
  return rows;
}

type MutationResult = { errors?: ReadonlyArray<{ message?: string | null }> | null };

async function deleteInBatches<T extends MutationResult>(
  operations: ReadonlyArray<() => PromiseLike<T>>,
  failureMessage: string,
): Promise<void> {
  for (let start = 0; start < operations.length; start += 25) {
    const batch = operations.slice(start, start + 25);
    const results = await Promise.all(batch.map((operation) => operation()));
    const failed = results.find((result) => result.errors?.length);
    if (failed?.errors?.length) {
      throw new Error(failed.errors[0]?.message ?? failureMessage);
    }
  }
}

async function deleteAllQueryPages<T extends { id?: string | null }>(
  fetchPage: (nextToken?: string) => Promise<PaginatedData<T>>,
  deleteRow: (id: string) => PromiseLike<MutationResult>,
  failureMessage: string,
): Promise<void> {
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await fetchPage(nextToken);
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? failureMessage);
    }
    await deleteInBatches(
      page.data.flatMap((row) => (row.id ? [() => deleteRow(String(row.id))] : [])),
      failureMessage,
    );
    nextToken = page.nextToken ?? undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error("Pagination returned a repeated continuation token.");
      }
      seenTokens.add(nextToken);
    }
  } while (nextToken);
}

async function updateAllQueryPages<T extends { id?: string | null }>(
  fetchPage: (nextToken?: string) => Promise<PaginatedData<T>>,
  updateRow: (row: T) => PromiseLike<MutationResult>,
  failureMessage: string,
): Promise<void> {
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await fetchPage(nextToken);
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? failureMessage);
    }
    for (const row of page.data) {
      const updated = await updateRow(row);
      if (updated.errors?.length) {
        throw new Error(updated.errors[0]?.message ?? failureMessage);
      }
    }
    nextToken = page.nextToken ?? undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error("Pagination returned a repeated continuation token.");
      }
      seenTokens.add(nextToken);
    }
  } while (nextToken);
}

async function deleteMatchesWithSimulations(
  matches: ReadonlyArray<Schema["Match"]["type"]>,
): Promise<void> {
  for (const match of matches) {
    // A match crossing the GMT month boundary owns a live session. It finishes
    // under the simulator and expires shortly afterwards; rollover must not
    // delete its checkpoint while the four-minute engine is still running.
    if (match.status === "live") {
      continue;
    }
    const matchId = String(match.id);
    const { data: session, errors: sessionErrors } = await client.models.MatchSession.get({
      id: matchId,
    });
    if (sessionErrors?.length) {
      throw new Error(sessionErrors[0]?.message ?? `Could not read match session ${matchId}.`);
    }
    if (session) {
      const deletedSession = await client.models.MatchSession.delete({ id: matchId });
      if (deletedSession.errors?.length) {
        throw new Error(
          deletedSession.errors[0]?.message ?? `Could not delete match session ${matchId}.`,
        );
      }
    }
    for (const [label, fetchPage] of [
      [
        "live event",
        (nextToken?: string) =>
          client.models.MatchLiveEvent.listMatchLiveEventsByMatchAndSequence({
            matchId,
            limit: 100,
            nextToken,
          }),
      ],
      [
        "command",
        (nextToken?: string) =>
          client.models.MatchCommand.listMatchCommandsByMatchAndTime({
            matchId,
            limit: 100,
            nextToken,
          }),
      ],
    ] as const) {
      let nextToken: string | undefined;
      const seenTokens = new Set<string>();
      do {
        const page = await fetchPage(nextToken);
        if (page.errors?.length) {
          throw new Error(page.errors[0]?.message ?? `Could not list match ${label}s ${matchId}.`);
        }
        for (const item of page.data) {
          const deleted = await (label === "live event"
            ? client.models.MatchLiveEvent.delete({ id: String(item.id) })
            : client.models.MatchCommand.delete({ id: String(item.id) }));
          if (deleted.errors?.length) {
            throw new Error(deleted.errors[0]?.message ?? `Could not delete match ${label}.`);
          }
        }
        nextToken = page.nextToken ?? undefined;
        if (nextToken && seenTokens.has(nextToken)) {
          throw new Error(`The match ${label} cleanup query repeated a continuation token.`);
        }
        if (nextToken) {
          seenTokens.add(nextToken);
        }
      } while (nextToken);
    }
    // Simulations use the match ID as their primary key, so Get avoids a
    // eventually-consistent GSI read and needs no collection in memory.
    const { data: simulation, errors } = await client.models.MatchSimulation.get({
      id: matchId,
    });
    if (errors?.length) {
      throw new Error(errors[0]?.message ?? `Could not read simulation for match ${matchId}.`);
    }
    if (simulation) {
      const deletedSimulation = await client.models.MatchSimulation.delete({
        id: String(simulation.id),
      });
      if (deletedSimulation.errors?.length) {
        throw new Error(
          deletedSimulation.errors[0]?.message ??
            `Could not delete simulation for match ${matchId}.`,
        );
      }
    }
    const deleted = await client.models.Match.delete({ id: matchId });
    if (deleted.errors?.length) {
      throw new Error(deleted.errors[0]?.message ?? `Could not delete match ${matchId}.`);
    }
  }
}

async function deleteMatchQueryPages(
  fetchPage: (nextToken?: string) => Promise<PaginatedData<Schema["Match"]["type"]>>,
  failureMessage: string,
): Promise<void> {
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await fetchPage(nextToken);
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? failureMessage);
    }
    await deleteMatchesWithSimulations(page.data);
    nextToken = page.nextToken ?? undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error("Match cleanup returned a repeated continuation token.");
      }
      seenTokens.add(nextToken);
    }
  } while (nextToken);
}

async function backfillExpirationPages<T extends { id?: string | null; expiresAt?: unknown }>(
  fetchPage: (nextToken?: string) => Promise<PaginatedData<T>>,
  updateExpiry: (id: string, expiresAt: number) => PromiseLike<MutationResult>,
  expiresAt: number,
  failureMessage: string,
): Promise<void> {
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await fetchPage(nextToken);
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? failureMessage);
    }
    for (const row of page.data) {
      if (!row.id || typeof row.expiresAt === "number") {
        continue;
      }
      const saved = await updateExpiry(String(row.id), expiresAt);
      if (saved.errors?.length) {
        throw new Error(saved.errors[0]?.message ?? failureMessage);
      }
    }
    nextToken = page.nextToken ?? undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error("Expiration backfill returned a repeated continuation token.");
      }
      seenTokens.add(nextToken);
    }
  } while (nextToken);
}

async function listInitializedManagersFromTable(
  backfillSquadState: boolean,
): Promise<Array<RolloverProfile>> {
  const profiles: Array<RolloverProfile> = [];
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await client.models.ManagerProfile.list({ nextToken });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load manager profiles.");
    }
    for (const profile of page.data) {
      const desiredState = profile.isSquadInitialized ? "active" : "inactive";
      if (profile.isSquadInitialized) {
        profiles.push(projectRolloverProfile(profile));
      }
      if (backfillSquadState && profile.squadState !== desiredState) {
        const saved = await client.models.ManagerProfile.update({
          id: String(profile.id),
          squadState: desiredState,
        });
        if (saved.errors?.length) {
          throw new Error(saved.errors[0]?.message ?? `Could not index manager ${profile.id}.`);
        }
      }
    }
    nextToken = page.nextToken ?? undefined;
    if (nextToken) {
      if (seenTokens.has(nextToken)) {
        throw new Error("Manager profile query returned a repeated continuation token.");
      }
      seenTokens.add(nextToken);
    }
  } while (nextToken);
  return profiles;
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
  // Remove profiles whose grace period ended before any new-month fixtures,
  // schedules, or cup draw rows can include their teams.
  await finishDueProfileDeletions(now.toISOString().slice(0, 10));
  const currentSeasonMonth = now.toISOString().slice(0, 7); // 'YYYY-MM'
  const previousSeasonMonth = getPreviousMonthKey(currentSeasonMonth);
  const [currentRunRead, previousRunRead] = await Promise.all([
    client.models.MonthlyRolloverRun.get({ id: currentSeasonMonth }),
    client.models.MonthlyRolloverRun.get({ id: previousSeasonMonth }),
  ]);
  if (currentRunRead.errors?.length || previousRunRead.errors?.length) {
    const firstError = currentRunRead.errors?.[0] ?? previousRunRead.errors?.[0];
    throw new Error(firstError?.message ?? "Could not read the monthly rollover journal.");
  }
  const existingRun = currentRunRead.data;
  const previousRun = previousRunRead.data;
  if (!existingRun) {
    const created = await client.models.MonthlyRolloverRun.create({
      id: currentSeasonMonth,
      month: currentSeasonMonth,
      phase: "started",
    });
    if (
      created.errors?.length &&
      !(await client.models.MonthlyRolloverRun.get({ id: currentSeasonMonth })).data
    ) {
      throw new Error(created.errors[0]?.message ?? "Could not create monthly rollover journal.");
    }
  }

  let activeProfiles: Array<RolloverProfile>;
  const backfillAt = existingRun?.managerIndexBackfilledAt ?? previousRun?.managerIndexBackfilledAt;
  if (typeof backfillAt === "number") {
    if (Math.floor(now.getTime() / 1000) - backfillAt < 120) {
      // Use a bounded-memory base-table page read during GSI propagation. This
      // also makes a fast retry safe without waiting for another scheduled run.
      activeProfiles = await listInitializedManagersFromTable(false);
    } else {
      const indexedProfiles = await listAllPages(
        (nextToken) =>
          client.models.ManagerProfile.listManagersBySquadState({
            squadState: "active",
            nextToken,
          }),
        "Could not load initialized managers from the squad-state index.",
      );
      activeProfiles = indexedProfiles
        .filter((profile) => profile.isSquadInitialized)
        .map(projectRolloverProfile);
    }
    if (typeof existingRun?.managerIndexBackfilledAt !== "number") {
      const saved = await client.models.MonthlyRolloverRun.update({
        id: currentSeasonMonth,
        managerIndexBackfilledAt: backfillAt,
      });
      if (saved.errors?.length) {
        throw new Error(saved.errors[0]?.message ?? "Could not copy the manager-index checkpoint.");
      }
    }
  } else {
    // One-time migration for profiles created before squadState existed. Process
    // one DynamoDB page at a time; retries repeat idempotent key updates.
    activeProfiles = await listInitializedManagersFromTable(true);
    const journalExpiry = Math.floor(now.getTime() / 1000) + 400 * 24 * 60 * 60;
    const scheduleExpiry = Math.floor(now.getTime() / 1000) + 90 * 24 * 60 * 60;
    await backfillExpirationPages(
      (token) => client.models.TrainingSchedule.list({ nextToken: token }),
      backfillScheduleExpiry,
      scheduleExpiry,
      "Could not backfill training-schedule expiry.",
    );
    await backfillExpirationPages(
      (token) =>
        client.models.DailySettlement.listDailySettlementsByStatusAndDate({
          status: "planned",
          nextToken: token,
        }),
      (id, expiresAt) => client.models.DailySettlement.update({ id, expiresAt }),
      journalExpiry,
      "Could not backfill daily-journal expiry.",
    );
    await backfillExpirationPages(
      (token) =>
        client.models.WeeklyCycleRun.listWeeklyCycleRunsByStatusAndWeek({
          status: "planned",
          nextToken: token,
        }),
      (id, expiresAt) => client.models.WeeklyCycleRun.update({ id, expiresAt }),
      journalExpiry,
      "Could not backfill weekly-journal expiry.",
    );
    const saved = await client.models.MonthlyRolloverRun.update({
      id: currentSeasonMonth,
      managerIndexBackfilledAt: Math.floor(now.getTime() / 1000),
    });
    if (saved.errors?.length) {
      throw new Error(saved.errors[0]?.message ?? "Could not checkpoint manager-index backfill.");
    }
  }
  // A prior attempt may have persisted promotion/relegation before failing. One
  // extra level lets a retry still load that club's previous-division archive.
  const maxCurrentLeagueLevel = Math.max(
    1,
    ...activeProfiles.map((profile) => Number(profile.leagueLevel ?? 1)),
  );
  const leagueLevels = Array.from({ length: maxCurrentLeagueLevel + 1 }, (_, index) => index + 1);
  await Promise.all([
    deleteAllQueryPages(
      (nextToken) =>
        client.models.DailySettlement.listDailySettlementsByStatusAndDate({
          status: "completed",
          gmtDate: { lt: `${currentSeasonMonth}-01` },
          nextToken,
        }),
      (id) => client.models.DailySettlement.delete({ id }),
      "Could not delete completed daily journals.",
    ),
    deleteAllQueryPages(
      (nextToken) =>
        client.models.WeeklyCycleRun.listWeeklyCycleRunsByStatusAndWeek({
          status: "completed",
          weekStartGmt: { lt: `${currentSeasonMonth}-01` },
          nextToken,
        }),
      (id) => client.models.WeeklyCycleRun.delete({ id }),
      "Could not delete completed weekly journals.",
    ),
  ]);
  if (activeProfiles.length === 0) {
    for (const competitionType of ["league", "cup", "challenge"] as const) {
      await deleteMatchQueryPages(
        (nextToken) =>
          client.models.Match.listMatchesBySeasonAndCompetition({
            seasonMonth: previousSeasonMonth,
            competitionType,
            nextToken,
          }),
        `Could not delete previous-season ${competitionType} matches.`,
      );
    }
    for (const leagueLevel of leagueLevels) {
      await deleteAllQueryPages(
        (nextToken) =>
          client.models.BotTeam.listBotsBySeasonAndLeague({
            seasonMonth: previousSeasonMonth,
            leagueLevel,
            nextToken,
          }),
        (id) => client.models.BotTeam.delete({ id }),
        `Could not delete previous-season bot teams in division ${leagueLevel}.`,
      );
      await deleteAllQueryPages(
        (nextToken) =>
          client.models.LeagueStanding.listStandingsBySeasonAndLeague({
            seasonMonth: previousSeasonMonth,
            leagueLevel,
            nextToken,
          }),
        (id) => client.models.LeagueStanding.delete({ id }),
        `Could not delete previous-season standings in division ${leagueLevel}.`,
      );
    }
    await client.models.MonthlyRolloverRun.update({
      id: currentSeasonMonth,
      phase: "completed",
      expiresAt: monthExpiryEpoch(currentSeasonMonth, 13),
    });
    return;
  }

  // Idempotency guard: if all profiles already rolled over for currentSeasonMonth, exit
  const pendingProfiles = activeProfiles.filter(
    (p) => p.lastMonthlyRolloverMonth !== currentSeasonMonth,
  );
  if (pendingProfiles.length === 0) {
    await client.models.MonthlyRolloverRun.update({
      id: currentSeasonMonth,
      phase: "completed",
      expiresAt: monthExpiryEpoch(currentSeasonMonth, 13),
    });
    return;
  }

  // =========================================================================
  // PART A: Season Cleanup, Archive, Promotion/Relegation & New Fixtures
  // =========================================================================

  // Group previous season teams (human + bot) by leagueLevel
  const humanClubSeeds: Array<HumanClubSeed> = [];
  const sortedPrevLevels = leagueLevels;

  for (const lvl of sortedPrevLevels) {
    const humansInLvl = activeProfiles
      .filter((p) => Number(p.leagueLevel ?? 1) === lvl)
      .map((p) => ({
        id: String(p.id),
        name: String(p.teamName ?? "Club"),
        isBot: Boolean(p.deletionDate),
      }));

    const [bots, rawLeagueMatches, archives] = await Promise.all([
      listAllPages(
        (nextToken) =>
          client.models.BotTeam.listBotsBySeasonAndLeague({
            seasonMonth: previousSeasonMonth,
            leagueLevel: lvl,
            nextToken,
          }),
        `Could not load previous-season bots in division ${lvl}.`,
      ),
      listAllPages(
        (nextToken) =>
          client.models.Match.listMatchesBySeasonLeagueAndCompetition({
            seasonMonth: previousSeasonMonth,
            leagueLevel: lvl,
            competitionType: "league",
            nextToken,
          }),
        `Could not load previous-season league matches in division ${lvl}.`,
      ),
      listAllPages(
        (nextToken) =>
          client.models.SeasonArchive.listArchivesByLeagueAndSeason({
            leagueLevel: lvl,
            seasonMonth: { eq: previousSeasonMonth },
            nextToken,
          }),
        `Could not load previous-season archive for division ${lvl}.`,
      ),
    ]);
    const botsInLvl = bots.map((bot) => ({
      id: String(bot.id),
      name: String(bot.name),
      isBot: true,
    }));
    const leagueMatches = rawLeagueMatches.map((match) => ({
      homeTeamId: String(match.homeTeamId ?? ""),
      awayTeamId: String(match.awayTeamId ?? ""),
      homeScore: typeof match.homeScore === "number" ? match.homeScore : null,
      awayScore: typeof match.awayScore === "number" ? match.awayScore : null,
      status: typeof match.status === "string" ? match.status : null,
    }));
    const archived = archives.find((archive) => archive.seasonMonth === previousSeasonMonth);
    let standings = buildFinalLeagueStandings(lvl, [...humansInLvl, ...botsInLvl], leagueMatches);
    if (archived) {
      const raw =
        typeof archived.standings === "string"
          ? (JSON.parse(archived.standings) as unknown)
          : archived.standings;
      const parsedArchive = LeagueStandingRowSchema.array().safeParse(raw);
      if (parsedArchive.success) {
        standings = parsedArchive.data;
      }
    }

    // A.6: Archive compact final standings per league level
    if (standings.length > 0) {
      const archiveId = `${previousSeasonMonth}-level-${lvl}`;
      const exists = await client.models.SeasonArchive.get({ id: archiveId });
      if (!exists.data) {
        const saved = await client.models.SeasonArchive.create({
          id: archiveId,
          seasonMonth: previousSeasonMonth,
          leagueLevel: lvl,
          standings: JSON.stringify(standings),
        });
        if (
          saved.errors?.length &&
          !(await client.models.SeasonArchive.get({ id: archiveId })).data
        ) {
          throw new Error(saved.errors[0]?.message ?? `Could not archive division ${lvl}.`);
        }
      }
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

  // Persist one compact, per-manager result row before previous-season Match
  // rows are pruned. Deterministic IDs make this safe when rollover retries.
  const activeManagerIds = new Set(activeProfiles.map((profile) => String(profile.id)));
  const previousSeasonMatches = (
    await Promise.all(
      (["league", "cup", "challenge"] as const).map((competitionType) =>
        listAllPages(
          (nextToken) =>
            client.models.Match.listMatchesBySeasonAndCompetition({
              seasonMonth: previousSeasonMonth,
              competitionType,
              nextToken,
            }),
          `Could not load previous-season ${competitionType} matches for history.`,
        ),
      ),
    )
  ).flat();
  for (const match of previousSeasonMatches) {
    if (
      match.status !== "completed" ||
      typeof match.homeScore !== "number" ||
      typeof match.awayScore !== "number"
    ) {
      continue;
    }
    const homeTeamId = String(match.homeTeamId);
    const awayTeamId = String(match.awayTeamId);
    if (activeManagerIds.has(homeTeamId)) {
      await ensureArchivedMatchHistory(
        homeTeamId,
        String(match.homeTeamName),
        String(match.awayTeamName),
        true,
        Boolean(match.awayIsBot),
        match,
      );
    }
    if (activeManagerIds.has(awayTeamId)) {
      await ensureArchivedMatchHistory(
        awayTeamId,
        String(match.awayTeamName),
        String(match.homeTeamName),
        false,
        Boolean(match.homeIsBot),
        match,
      );
    }
  }

  const archivedCheckpoint = await client.models.MonthlyRolloverRun.update({
    id: currentSeasonMonth,
    phase: "archived",
  });
  if (archivedCheckpoint.errors?.length) {
    throw new Error("Could not checkpoint archived standings.");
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
    const saved = await client.models.ManagerProfile.update({
      id: club.teamId,
      previousLeagueLevel: club.previousLeagueLevel,
      previousLeagueLevelSeasonMonth: currentSeasonMonth,
      leagueLevel: newLvl,
    });
    if (saved.errors?.length) {
      throw new Error(saved.errors[0]?.message ?? "Could not save league placement.");
    }
  }

  // Delete previous-month rows page-by-page. Simulations are removed by primary
  // key before their match, so a retry safely completes any partially deleted page.
  for (const competitionType of ["league", "cup", "challenge"] as const) {
    await deleteMatchQueryPages(
      (nextToken) =>
        client.models.Match.listMatchesBySeasonAndCompetition({
          seasonMonth: previousSeasonMonth,
          competitionType,
          nextToken,
        }),
      `Could not delete previous-season ${competitionType} matches.`,
    );
  }
  for (const leagueLevel of leagueLevels) {
    await deleteAllQueryPages(
      (nextToken) =>
        client.models.BotTeam.listBotsBySeasonAndLeague({
          seasonMonth: previousSeasonMonth,
          leagueLevel,
          nextToken,
        }),
      (id) => client.models.BotTeam.delete({ id }),
      `Could not delete previous-season bot teams in division ${leagueLevel}.`,
    );
    await deleteAllQueryPages(
      (nextToken) =>
        client.models.LeagueStanding.listStandingsBySeasonAndLeague({
          seasonMonth: previousSeasonMonth,
          leagueLevel,
          nextToken,
        }),
      (id) => client.models.LeagueStanding.delete({ id }),
      `Could not delete previous-season standings in division ${leagueLevel}.`,
    );
  }

  const cleanupCheckpoint = await client.models.MonthlyRolloverRun.update({
    id: currentSeasonMonth,
    phase: "cleaned",
  });
  if (cleanupCheckpoint.errors?.length) {
    throw new Error("Could not checkpoint previous season cleanup.");
  }

  // =========================================================================
  // PART B: Player Aging, Retirement (36), Youth Promotion/Release (19) & Reset
  // =========================================================================

  const survivingHumanPlayersForBotBounds: BoundsByPosition = new Map();
  const survivingHumanPlayersByLevel = new Map<number, BoundsByPosition>();

  for (const profile of activeProfiles) {
    const profileId = String(profile.id);
    const [clubPlayers, currentSchedules] = await Promise.all([
      listAllPages(
        (nextToken) =>
          client.models.Player.listPlayersByManagerProfileId({
            managerProfileId: profileId,
            nextToken,
          }),
        `Could not load players for manager ${profileId}.`,
      ),
      listAllPages(
        (nextToken) =>
          client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
            managerProfileId: profileId,
            weekNumber: { eq: Number(profile.currentWeek ?? 1) },
            nextToken,
          }),
        `Could not load current schedules for manager ${profileId}.`,
      ),
    ]);
    const currentWeek = Number(profile.currentWeek ?? 1);
    await deleteAllQueryPages(
      (nextToken) =>
        client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
          managerProfileId: profileId,
          weekNumber: { lt: currentWeek },
          nextToken,
        }),
      (id) => client.models.TrainingSchedule.delete({ id }),
      `Could not delete old schedules for manager ${profileId}.`,
    );
    await deleteAllQueryPages(
      (nextToken) =>
        client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
          managerProfileId: profileId,
          weekNumber: { gt: currentWeek },
          nextToken,
        }),
      (id) => client.models.TrainingSchedule.delete({ id }),
      `Could not delete future schedules for manager ${profileId}.`,
    );
    const clubPlayersForOwner = clubPlayers.filter(
      (p) => String(p.owner ?? "") === String(profile.owner ?? ""),
    );

    // B.1: Retire players who are 36 years old
    const afterRetirements: typeof clubPlayersForOwner = [];
    for (const p of clubPlayersForOwner) {
      if (Number(p.age ?? 18) >= 36 && p.lastRolloverMonth !== currentSeasonMonth) {
        const deleted = await client.models.Player.delete({ id: String(p.id) });
        if (deleted.errors?.length) {
          throw new Error(deleted.errors[0]?.message ?? `Could not remove retired player ${p.id}.`);
        }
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
          const deleted = await client.models.Player.delete({ id: String(p.id) });
          if (deleted.errors?.length) {
            throw new Error(
              deleted.errors[0]?.message ?? `Could not release youth player ${p.id}.`,
            );
          }
        }
      } else {
        finalClubPlayers.push({
          record: p,
          nextStatus: p.status === "youth" ? "youth" : "active",
        });
      }
    }

    // B.3 & B.4: Increment age +1, reset constitution/energy/morale, and scrub removed player references
    const validPlayerIds = new Set(finalClubPlayers.map(({ record }) => String(record.id)));
    const validScheduleIds = new Set(currentSchedules.map((schedule) => String(schedule.id)));
    for (const { record: p, nextStatus } of finalClubPlayers) {
      const alreadyRolled = p.lastRolloverMonth === currentSeasonMonth;
      const nextAge = alreadyRolled ? Number(p.age ?? 18) : Number(p.age ?? 18) + 1;
      const synergies = parseNumberMap(p.playerSynergies);
      const synergyTimestamps = parseTimestampMap(p.lastTrainedSynergies);

      for (const playerId of Object.keys(synergies)) {
        if (!validPlayerIds.has(playerId)) {
          delete synergies[playerId];
        }
      }
      for (const playerId of Object.keys(synergyTimestamps)) {
        if (!validPlayerIds.has(playerId)) {
          delete synergyTimestamps[playerId];
        }
      }

      if (!alreadyRolled) {
        const saved = await client.models.Player.update({
          id: String(p.id),
          lastRolloverMonth: currentSeasonMonth,
          status: nextStatus,
          age: nextAge,
          constitution: DEFAULT_CONSTITUTION,
          energy: DEFAULT_ENERGY,
          morale: DEFAULT_MORALE,
          managerAttunement: normalizeAttunementScore(p.managerAttunement),
          playerSynergies: JSON.stringify(synergies),
          lastTrainedSynergies: JSON.stringify(synergyTimestamps),
        });
        if (saved.errors?.length) {
          throw new Error(saved.errors[0]?.message ?? `Could not age player ${String(p.id)}.`);
        }
      }

      if (nextStatus === "active") {
        const parsedGroup = PositionGroupSchema.safeParse(p.positionGroup);
        const boundsPlayer: HumanPlayerBounds = {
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
        };
        const assignedLevel =
          assignedLeagueByTeamId.get(profileId) ?? Number(profile.leagueLevel ?? 1);
        addHumanPlayerBounds(survivingHumanPlayersForBotBounds, boundsPlayer);
        const levelPlayers =
          survivingHumanPlayersByLevel.get(assignedLevel) ??
          new Map<PositionGroup, PositionBounds>();
        addHumanPlayerBounds(levelPlayers, boundsPlayer);
        survivingHumanPlayersByLevel.set(assignedLevel, levelPlayers);
      }
    }

    for (const schedule of currentSchedules) {
      if (schedule.cleanupStartedAt) {
        continue;
      }
      const currentIds = parseStringArray(schedule.participantIds);
      const filteredIds = currentIds.filter((id) => validPlayerIds.has(id));
      const desiredExpiry = Math.floor(now.getTime() / 1000) + 90 * 24 * 60 * 60;
      if (
        filteredIds.length !== currentIds.length ||
        typeof schedule.expiresAt !== "number" ||
        schedule.expiresAt < desiredExpiry - 30 * 24 * 60 * 60
      ) {
        const updated = await client.graphql({
          query: CONDITIONAL_SCHEDULE_UPDATE,
          variables: {
            input: {
              id: String(schedule.id),
              participantIds: JSON.stringify(filteredIds),
              expiresAt: desiredExpiry,
            },
            condition: { cleanupStartedAt: { attributeExists: false } },
          },
        });
        if ("errors" in updated && updated.errors?.length) {
          const current = await client.models.TrainingSchedule.get({ id: String(schedule.id) });
          if (current.errors?.length) {
            throw new Error(current.errors[0]?.message ?? "Could not recheck a training schedule.");
          }
          if (!current.data || current.data.cleanupStartedAt) {
            continue;
          }
          throw new Error(updated.errors[0]?.message ?? "Could not prune schedule participants.");
        }
      }
    }
    await updateAllQueryPages(
      (nextToken) =>
        client.models.DailySettlement.listDailySettlementsByManagerAndStatus({
          managerProfileId: profileId,
          status: "planned",
          nextToken,
        }),
      (settlement) =>
        client.models.DailySettlement.update({
          id: String(settlement.id),
          plan: sanitizeSettlementPlan(settlement.plan, validPlayerIds, validScheduleIds),
        }),
      `Could not sanitize planned daily journals for manager ${profileId}.`,
    );
    await updateAllQueryPages(
      (nextToken) =>
        client.models.WeeklyCycleRun.listWeeklyCycleRunsByManagerAndStatus({
          managerProfileId: profileId,
          status: "planned",
          nextToken,
        }),
      (run) =>
        client.models.WeeklyCycleRun.update({
          id: String(run.id),
          plan: sanitizeWeeklyPlan(run.plan, validPlayerIds),
        }),
      `Could not sanitize planned weekly journals for manager ${profileId}.`,
    );
  }
  await client.models.MonthlyRolloverRun.update({ id: currentSeasonMonth, phase: "players-aged" });

  // =========================================================================
  // PART A.5, A.8 & A.9: Generate Bot Teams, 20-Workday League & 16-Team Cups
  // =========================================================================

  const [yearStr, monthStr] = currentSeasonMonth.split("-");
  const { workdays20, saturdays4 } = getSeasonCalendarDates(
    Number(yearStr ?? 2026),
    Number(monthStr ?? 12),
  );

  const preferredTimeByProfileId = new Map<string, string>();
  const deletionScheduledByProfileId = new Set<string>();
  for (const profile of activeProfiles) {
    if (profile.deletionDate) {
      deletionScheduledByProfileId.add(String(profile.id));
    }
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
        isBot: deletionScheduledByProfileId.has(c.teamId),
        preferredTimeGmt: preferredTimeByProfileId.get(c.teamId) ?? DEFAULT_MATCH_TIME_GMT,
      }));

    const botsNeeded = Math.max(0, TEAMS_PER_LEAGUE - humansInLvl.length);
    const createdBots: Array<{ id: string; name: string; isBot: boolean }> = [];
    const humanClubsInDivision = humansInLvl.length;
    const sources = [
      survivingHumanPlayersByLevel.get(lvl) ?? new Map<PositionGroup, PositionBounds>(),
    ];
    if (humanClubsInDivision <= 1) {
      for (let lowerLevel = lvl + 1; lowerLevel <= maxLeagueLevel; lowerLevel += 1) {
        const lowerBounds = survivingHumanPlayersByLevel.get(lowerLevel);
        if (lowerBounds) {
          sources.push(lowerBounds);
        }
      }
    }
    let boundsForDivision = summarizeHumanBounds(sources);
    if (boundsForDivision.length === 0) {
      boundsForDivision = summarizeHumanBounds([survivingHumanPlayersForBotBounds]);
    }

    for (let i = 0; i < botsNeeded; i += 1) {
      const botName = `Division ${lvl} XV #${i + 1}`;
      const roster = generateBotRosterFromHumanBounds(boundsForDivision, botCounter);
      botCounter += 1;

      const botId = `${currentSeasonMonth}-L${lvl}-bot-${i + 1}`;
      let { data: botRecord } = await client.models.BotTeam.create({
        id: botId,
        seasonMonth: currentSeasonMonth,
        leagueLevel: lvl,
        name: botName,
        roster: JSON.stringify(roster),
        expiresAt: monthExpiryEpoch(currentSeasonMonth),
      });
      if (!botRecord) {
        ({ data: botRecord } = await client.models.BotTeam.get({ id: botId }));
      }

      if (!botRecord) {
        throw new Error(`Could not persist bot team ${botId}.`);
      }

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

    for (let fixtureIndex = 0; fixtureIndex < leagueFixtures.length; fixtureIndex += 1) {
      const fixture = leagueFixtures[fixtureIndex];
      await ensureMatch({
        ...fixture,
        id: `${currentSeasonMonth}-L${lvl}-fixture-${fixtureIndex + 1}`,
      });
    }
  }
  await client.models.MonthlyRolloverRun.update({
    id: currentSeasonMonth,
    phase: "league-fixtures",
  });

  // A.9: Slice orderedHumanClubs into 16-team Championship Cups (Saturday #1)
  const firstSaturday = saturdays4[0];
  if (firstSaturday && orderedHumanClubs.length > 0) {
    const cupEntries = orderedHumanClubs.map((c) => ({
      id: c.teamId,
      name: c.teamName,
      isBot: deletionScheduledByProfileId.has(c.teamId),
      preferredTimeGmt: preferredTimeByProfileId.get(c.teamId) ?? DEFAULT_MATCH_TIME_GMT,
    }));

    const totalCups = Math.ceil(cupEntries.length / TEAMS_PER_CUP);

    for (let cupIdx = 0; cupIdx < totalCups; cupIdx += 1) {
      const cupLevel = cupIdx + 1;
      const slice = cupEntries.slice(cupIdx * TEAMS_PER_CUP, (cupIdx + 1) * TEAMS_PER_CUP);
      const cupBounds = summarizeHumanBounds([
        survivingHumanPlayersByLevel.get(maxLeagueLevel) ?? survivingHumanPlayersForBotBounds,
      ]);

      while (slice.length < TEAMS_PER_CUP) {
        const cupSlot = slice.length + 1;
        const cupBotName = `Cup Tier ${cupLevel} Invitational #${cupSlot}`;
        const roster = generateBotRosterFromHumanBounds(cupBounds, botCounter);
        botCounter += 1;

        const botId = `${currentSeasonMonth}-cup-${cupLevel}-bot-${cupSlot}`;
        let { data: botRecord } = await client.models.BotTeam.create({
          id: botId,
          seasonMonth: currentSeasonMonth,
          leagueLevel: maxLeagueLevel,
          name: cupBotName,
          roster: JSON.stringify(roster),
          expiresAt: monthExpiryEpoch(currentSeasonMonth),
        });
        if (!botRecord) {
          ({ data: botRecord } = await client.models.BotTeam.get({ id: botId }));
        }

        if (!botRecord) {
          throw new Error(`Could not persist bot team ${botId}.`);
        }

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

      for (let fixtureIndex = 0; fixtureIndex < cupFixtures.length; fixtureIndex += 1) {
        const fixture = cupFixtures[fixtureIndex];
        await ensureMatch({
          ...fixture,
          id: `${currentSeasonMonth}-cup-${cupLevel}-fixture-${fixtureIndex + 1}`,
        });
      }
    }
  }
  await client.models.MonthlyRolloverRun.update({ id: currentSeasonMonth, phase: "cup-fixtures" });

  for (const club of orderedHumanClubs) {
    const saved = await client.models.ManagerProfile.update({
      id: club.teamId,
      lastMonthlyRolloverMonth: currentSeasonMonth,
    });
    if (saved.errors?.length) {
      throw new Error(saved.errors[0]?.message ?? "Could not mark rollover complete.");
    }
  }
  await client.models.MonthlyRolloverRun.update({
    id: currentSeasonMonth,
    phase: "completed",
    expiresAt: monthExpiryEpoch(currentSeasonMonth, 13),
  });
};
