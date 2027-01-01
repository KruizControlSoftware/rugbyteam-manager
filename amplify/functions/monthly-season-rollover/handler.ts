import { withMonthlyRun } from "./journal";
import type { MonthlyRun } from "./journal";
import { participants } from "../shared/training-week";
import { beginRoster, mapAttribute, removeFutureCopy } from "./roster";
import { read, valueOf } from "../shared/onboarding-store";
import { deleteMatchSessionData } from "../shared/match-cleanup";
import { Amplify } from "aws-amplify";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  DEFAULT_MATCH_TIME_GMT,
  INITIAL_PLAYER_MORALE,
  LastTrainedTimestampMapSchema,
  LeagueStandingRowSchema,
  PositionGroupSchema,
  TEAMS_PER_CUP,
  TEAMS_PER_LEAGUE,
  TrainingScheduleEntrySchema,
  botClubName,
  generateBotRosterFromHumanBounds,
  generateCupOpeningRound,
  generateLeagueDoubleRoundRobin,
  getSeasonCalendarDates,
  normalizeAttunementScore,
  normalizePlayerSynergyMap,
  resolveMonthlyPromotionRelegation,
} from "@rugbyteam-manager/schemas";
import type { HumanClubSeed, PositionGroup } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/monthly-season-rollover";
import type { Schema } from "../../data/resource";
import {
  awaitPreviousResults,
  checkedResult,
  historyCompetitions,
  previousFixtures,
} from "./results";
import {
  confirmedTotals,
  buildLeagueStandings,
  divisionVersion,
  fixtureVersion,
} from "../shared/championship";
import { matchIndexDivision, fixtureExpiryEpoch, previousSeason } from "../shared/match-index";
import { saveMatchHistory } from "../shared/match-history";
import { listAllPages } from "../shared/list-all-pages";
import type { PaginatedData } from "../shared/list-all-pages";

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

async function finishDueProfileDeletions(todayGmt: string, remaining: Set<string>): Promise<void> {
  const functionName = env.DELETE_MANAGER_PROFILE_FUNCTION_NAME;
  if (!functionName) {
    throw new Error("The profile cleanup function is not configured.");
  }
  const invokeCleanup = async (managerProfileId: string) => {
    // The participant reservation is strongly consistent even if the match
    // indexes used by the deletion worker have not caught up yet.
    const activeId = (await read("ManagerProfile", managerProfileId))?.activeMatchId?.S;
    if (activeId && (await read("Match", activeId))?.status?.S === "live") {
      throw new Error("Wait for the live match to finish before deleting a club.");
    }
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
    if (outcome === "completed") {
      remaining.delete(managerProfileId);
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

type WriteResult<T> = MutationResult & { data: T | null };
async function confirmedCreate<T extends { id: string }>(
  id: string,
  create: () => PromiseLike<WriteResult<T>>,
  get: () => PromiseLike<WriteResult<T>>,
): Promise<T> {
  // The server can commit a create and then lose the response.
  const created = await Promise.resolve(create()).catch(() => null);
  const saved = created?.data?.id === id && !created.errors?.length ? created : await get();
  if (saved.errors?.length || saved.data?.id !== id) {
    throw new Error(
      saved.errors?.[0]?.message ??
        created?.errors?.[0]?.message ??
        "Could not confirm the season record.",
    );
  }
  return saved.data;
}

async function ensureMatch(input: Parameters<typeof client.models.Match.create>[0]): Promise<void> {
  const id = input.id;
  if (!id) {
    throw new Error("Resumable season fixtures require deterministic IDs.");
  }
  const get = () => client.models.Match.get({ id });
  const existing = await get();
  if (existing.errors?.length) {
    throw new Error(existing.errors[0]?.message ?? "Could not read the fixture.");
  }
  const division = matchIndexDivision(input);
  const saved =
    existing.data ??
    (await confirmedCreate(
      id,
      () =>
        client.models.Match.create({
          ...input,
          division,
          expiresAt: fixtureExpiryEpoch(String(input.seasonMonth)),
        }),
      get,
    ));
  if (
    saved.id !== id ||
    saved.seasonMonth !== input.seasonMonth ||
    saved.division !== division ||
    saved.competitionType !== input.competitionType ||
    saved.matchDateGmt !== input.matchDateGmt ||
    saved.homeTeamId !== input.homeTeamId ||
    saved.awayTeamId !== input.awayTeamId ||
    (saved.cupLevel ?? null) !== (input.cupLevel ?? null) ||
    (saved.cupRound ?? null) !== (input.cupRound ?? null)
  ) {
    throw new Error("A saved fixture does not match the season draw.");
  }
}

async function ensureBot(
  id: string,
  seasonMonth: string,
  division: number,
  name: string,
  roster: unknown,
) {
  const bot = await confirmedCreate(
    id,
    () =>
      client.models.BotTeam.create({
        id,
        seasonMonth,
        division,
        name,
        roster: JSON.stringify(roster),
        expiresAt: fixtureExpiryEpoch(seasonMonth),
      }),
    () => client.models.BotTeam.get({ id }),
  );
  if (bot.seasonMonth !== seasonMonth || bot.division !== division || bot.name !== name) {
    throw new Error("A saved bot does not match the season draw.");
  }
  return { id, name, isBot: true, preferredTimeGmt: DEFAULT_MATCH_TIME_GMT };
}

const DEFAULT_CONSTITUTION = 60;
const DEFAULT_ENERGY = 100;
const podiumBonus = new Map([
  [1, 15],
  [2, 10],
  [3, 5],
]);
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
  | "division"
  | "previousDivision"
  | "previousDivisionSeasonMonth"
  | "deletionStartedAt"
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
    division: profile.division,
    previousDivision: profile.previousDivision,
    previousDivisionSeasonMonth: profile.previousDivisionSeasonMonth,
    deletionStartedAt: profile.deletionStartedAt,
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
): string | undefined {
  const parsed = parsePersistedPlan(raw, SettlementPlanSchema);
  if (!parsed) {
    return;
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

function sanitizeWeeklyPlan(raw: unknown, validPlayerIds: ReadonlySet<string>): string | undefined {
  const parsed = parsePersistedPlan(raw, WeeklyPlanSchema);
  if (!parsed) {
    return;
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

type MutationResult = { errors?: ReadonlyArray<{ message?: string | null }> | null };

async function deleteInBatches<T extends MutationResult>(
  operations: ReadonlyArray<() => PromiseLike<T>>,
  failureMessage: string,
): Promise<void> {
  for (let start = 0; start < operations.length; start += 25) {
    const batch = operations.slice(start, start + 25);
    // Drain in-flight writes before releasing the run lease on an error.
    const results = await Promise.allSettled(batch.map(async (operation) => operation()));
    for (const result of results) {
      if (result.status === "rejected") {
        throw result.reason;
      }
      if (result.value.errors?.length) {
        throw new Error(result.value.errors[0]?.message ?? failureMessage);
      }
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

// Only legacy plans contain player references. Never overwrite an atomic
// journal or a plan that a concurrent settlement has already completed.
async function updateLegacyPlan(
  model: "DailySettlement" | "WeeklyCycleRun",
  journal: { id: string; updatedAt: string; plan?: unknown },
  profileId: string,
  plan?: string,
): Promise<MutationResult> {
  if (
    !plan ||
    plan === (typeof journal.plan === "string" ? journal.plan : JSON.stringify(journal.plan))
  ) {
    return {};
  }
  const mutation = "update" + model;
  const response = await client.graphql({
    query: `mutation ScrubPlan($input: Update${model}Input!, $condition: Model${model}ConditionInput!) {
      ${mutation}(input: $input, condition: $condition) { id }
    }`,
    variables: {
      input: { id: journal.id, plan },
      condition: {
        updatedAt: { eq: journal.updatedAt },
        managerProfileId: { eq: profileId },
        status: { eq: "planned" },
      },
    },
  });
  const result = z
    .object({ data: z.record(z.string(), z.object({ id: z.string() })) })
    .safeParse(response);
  if (
    ("errors" in response && response.errors?.length) ||
    !result.success ||
    result.data.data[mutation]?.id !== journal.id
  ) {
    throw new Error("Could not verify the updated training journal.");
  }
  return {};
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

async function archiveAndPruneMatches(
  matches: ReadonlyArray<Schema["Match"]["type"]>,
  activeManagerIds: ReadonlySet<string>,
  prune: boolean,
  month: string,
  cutoff: string,
): Promise<void> {
  for (const match of matches) {
    // Recheck the exact row before deleting anything. Never turn a pending
    // fixture into a forfeit or drop a result that arrived during rollover.
    checkedResult(match, month, cutoff);
    for (const teamId of [match.homeTeamId, match.awayTeamId]) {
      if (typeof teamId === "string" && activeManagerIds.has(teamId)) {
        await saveMatchHistory(client, teamId, match);
      }
    }
    if (!prune) {
      continue;
    }
    const matchId = String(match.id);
    await deleteMatchSessionData(client, matchId);
    // Simulations use the match ID as their primary key, so Get avoids an
    // eventually consistent GSI read and needs no collection in memory.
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

// Delete previous-month rows page by page. Keep simulations ahead of their
// matches so a retry can finish partially deleted pages.
async function deletePreviousSeasonData(
  previousSeasonMonth: string,
  divisions: ReadonlyArray<number>,
  activeManagerIds: ReadonlySet<string>,
  cutoff: string,
) {
  for (const competitionType of historyCompetitions) {
    for await (const page of previousFixtures(client, previousSeasonMonth, competitionType)) {
      // Friendly fixtures continue to expire on their existing schedule.
      await archiveAndPruneMatches(
        page,
        activeManagerIds,
        competitionType !== "friendly",
        previousSeasonMonth,
        cutoff,
      );
    }
  }
  for (const division of divisions) {
    await deleteAllQueryPages(
      (nextToken) =>
        client.models.BotTeam.listBotsBySeasonAndDivision({
          seasonMonth: previousSeasonMonth,
          division: { eq: division },
          nextToken,
        }),
      (id) => client.models.BotTeam.delete({ id }),
      `Could not delete previous-season bot teams in division ${division}.`,
    );
    await deleteAllQueryPages(
      (nextToken) =>
        client.models.LeagueStanding.listStandingsBySeasonAndDivision({
          seasonMonth: previousSeasonMonth,
          division: { eq: division },
          nextToken,
        }),
      (id) => client.models.LeagueStanding.delete({ id }),
      `Could not delete previous-season standings in division ${division}.`,
    );
  }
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
        if (saved.errors?.length || saved.data?.squadState !== desiredState) {
          throw new Error(saved.errors?.[0]?.message ?? `Could not index manager ${profile.id}.`);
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

function readFinalStandings(raw: unknown) {
  return LeagueStandingRowSchema.array().parse(typeof raw === "string" ? JSON.parse(raw) : raw);
}

export async function handler(event: { scheduledTime?: string } = {}) {
  const now = new Date();
  const scheduled = event.scheduledTime ? new Date(event.scheduledTime) : now;
  const month = scheduled.toISOString().slice(0, 7);
  if (month !== now.toISOString().slice(0, 7)) {
    throw new Error("Cannot replay a monthly job in another season.");
  }
  await withMonthlyRun(month, (run) => rollSeason(month, now, run));
}

async function rollSeason(currentSeasonMonth: string, now: Date, run: MonthlyRun) {
  const previousSeasonMonth = previousSeason(currentSeasonMonth);
  const leagueVersions = run.reached("cleaned")
    ? undefined
    : await awaitPreviousResults(client, lambdaClient, previousSeasonMonth, run);
  // The due date is fixed for this attempt, including cleanup retries.
  const today = now.toISOString().slice(0, 10);
  let activeProfiles: Array<RolloverProfile>;
  const priorBackfill =
    run.backfilledAt === undefined
      ? (await read("MonthlyRolloverRun", previousSeasonMonth))?.managerIndexBackfilledAt?.N
      : undefined;
  const backfillAt = run.backfilledAt ?? (priorBackfill ? Number(priorBackfill) : undefined);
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
    if (run.backfilledAt === undefined) {
      await run.checkpoint("started", backfillAt);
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
    await run.checkpoint("started", Math.floor(now.getTime() / 1000));
  }
  if (
    activeProfiles.some(
      (p) =>
        typeof p.lastMonthlyRolloverMonth === "string" &&
        p.lastMonthlyRolloverMonth > currentSeasonMonth,
    )
  ) {
    throw new Error("A newer season is already active.");
  }
  // Admission has already initialized clubs founded this month. They have
  // no previous-season results and must not go through an extra aging cycle.
  activeProfiles = activeProfiles.filter(
    (p) =>
      p.lastMonthlyRolloverMonth !== currentSeasonMonth ||
      p.previousDivisionSeasonMonth === currentSeasonMonth,
  );
  // Recover the original division even if a prior attempt saved some promotions.
  activeProfiles.sort((a, b) => a.id.localeCompare(b.id));
  const originalDivision = (profile: RolloverProfile) =>
    Number(
      profile.previousDivisionSeasonMonth === currentSeasonMonth
        ? (profile.previousDivision ?? profile.division ?? 1)
        : (profile.division ?? 1),
    );
  // A prior attempt may have persisted promotion/relegation before failing. One
  // extra level lets a retry still load that club's previous-division archive.
  const maxCurrentDivision = Math.max(1, ...activeProfiles.map(originalDivision));
  const divisions = Array.from(
    { length: Math.max(maxCurrentDivision + 1, ...(leagueVersions?.keys() ?? [])) },
    (_, index) => index + 1,
  );
  await deleteAllQueryPages(
    (nextToken) =>
      client.models.DailySettlement.listDailySettlementsByStatusAndDate({
        status: "completed",
        gmtDate: { lt: `${currentSeasonMonth}-01` },
        nextToken,
      }),
    (id) => client.models.DailySettlement.delete({ id }),
    "Could not delete completed daily journals.",
  );
  await deleteAllQueryPages(
    (nextToken) =>
      client.models.WeeklyCycleRun.listWeeklyCycleRunsByStatusAndWeek({
        status: "completed",
        weekStartGmt: { lt: `${currentSeasonMonth}-01` },
        nextToken,
      }),
    (id) => client.models.WeeklyCycleRun.delete({ id }),
    "Could not delete completed weekly journals.",
  );
  const activeManagerIds = new Set(activeProfiles.map((profile) => String(profile.id)));
  const pending = (p: RolloverProfile) => p.lastMonthlyRolloverMonth !== currentSeasonMonth;
  if (run.reached("cup-fixtures")) {
    await finishManagers(activeProfiles.filter(pending), currentSeasonMonth);
    return;
  }
  // Freeze the previous table before a departing club or its games disappear.
  // Keep the original ranking for morale and promotion even across retries.
  const finalPlaces: Array<HumanClubSeed> = [];
  const moraleByTeam = new Map<string, number>();
  for (const lvl of divisions) {
    const humansInLvl = activeProfiles
      .filter((p) => originalDivision(p) === lvl)
      .map((p) => ({
        id: String(p.id),
        name: String(p.teamName ?? "Club"),
        isBot: Boolean(p.deletionDate),
      }));

    const archives = await listAllPages(
      (nextToken) =>
        client.models.SeasonArchive.listArchivesByDivisionAndSeason({
          division: lvl,
          seasonMonth: { eq: previousSeasonMonth },
          nextToken,
        }),
      `Could not load previous-season archive for division ${lvl}.`,
    );
    const archiveId = `${previousSeasonMonth}-level-${lvl}`;
    let archived = archives.find((archive) => archive.seasonMonth === previousSeasonMonth);
    // A retry can see a new division and already-pruned matches before the
    // archive index catches up. Prefer the original final table in that case.
    if (!archived) {
      const existing = await client.models.SeasonArchive.get({ id: archiveId });
      if (existing.errors?.length) {
        throw new Error(existing.errors[0]?.message ?? `Could not read archived division ${lvl}.`);
      }
      archived = existing.data ?? undefined;
    }
    if (run.reached("archived") && !archived && humansInLvl.length) {
      throw new Error("Missing previously confirmed standings.");
    }

    const versions = leagueVersions?.get(lvl) ?? [];
    const totals =
      archived || run.reached("archived")
        ? undefined
        : await confirmedTotals(previousSeasonMonth, lvl, versions);
    const [bots, rawLeagueMatches] = await Promise.all([
      run.reached("archived")
        ? []
        : listAllPages(
            (nextToken) =>
              client.models.BotTeam.listBotsBySeasonAndDivision({
                seasonMonth: previousSeasonMonth,
                division: { eq: lvl },
                nextToken,
              }),
            `Could not load previous-season bots in division ${lvl}.`,
          ),
      run.reached("archived") || totals
        ? []
        : listAllPages(
            (nextToken) =>
              client.models.Match.listMatchesBySeasonDivisionAndCompetition({
                seasonMonth: previousSeasonMonth,
                divisionCompetitionType: { eq: { division: lvl, competitionType: "league" } },
                nextToken,
              }),
            `Could not load previous-season league matches in division ${lvl}.`,
          ),
    ]);
    // This index can lag behind the season index. Recheck before freezing
    // standings. Reject overlapping pages instead of counting a match twice.
    const seen = new Set<string>();
    const leagueMatches = rawLeagueMatches.map((match) => {
      if (match.competitionType !== "league" || match.division !== lvl || seen.has(match.id)) {
        throw new Error("Inconsistent championship fixture index.");
      }
      seen.add(match.id);
      return {
        homeTeamId: String(match.homeTeamId),
        awayTeamId: String(match.awayTeamId),
        ...checkedResult(match, previousSeasonMonth, run.resultsCutoff),
      };
    });
    if (
      !run.reached("archived") &&
      !totals &&
      divisionVersion(versions) !== divisionVersion(rawLeagueMatches.map(fixtureVersion))
    ) {
      // The division index may lag the season index. A due deletion may
      // also have changed the set. Re-read both before publishing a rank.
      throw new Error("The championship indexes disagree. Retry before archiving standings.");
    }
    // Extra cup entrants share storage with the bottom division, but have no league place.
    const botsInLvl = bots
      .filter((bot) => !bot.id.startsWith(previousSeasonMonth + "-cup-"))
      .map((bot) => ({
        id: String(bot.id),
        name: String(bot.name),
        isBot: true,
      }));
    // A worker can stop between saving the first division and checkpointing
    // all divisions. Do not reuse its table if a result landed afterwards.
    if (archived?.createdAt) {
      for (const match of rawLeagueMatches) {
        checkedResult(match, previousSeasonMonth, archived.createdAt);
      }
    }
    let standings = archived
      ? readFinalStandings(archived.standings)
      : buildLeagueStandings(
          previousSeasonMonth,
          lvl,
          [...humansInLvl, ...botsInLvl],
          leagueMatches,
          totals,
        );

    // A.6: Archive compact final standings per division
    if (!archived && standings.length > 0) {
      const saved = await confirmedCreate(
        archiveId,
        () =>
          client.models.SeasonArchive.create({
            id: archiveId,
            seasonMonth: previousSeasonMonth,
            division: lvl,
            // A bot ID may contain its founding manager's ID. Archived bot
            // rows need only a unique key within this historical table.
            standings: JSON.stringify(
              standings.map((row) =>
                row.isBot && !activeManagerIds.has(row.teamId)
                  ? { ...row, teamId: "archived-bot-" + row.rank }
                  : row,
              ),
            ),
          }),
        () => client.models.SeasonArchive.get({ id: archiveId }),
      );
      if (saved.seasonMonth !== previousSeasonMonth || saved.division !== lvl) {
        throw new Error("Unexpected season archive.");
      }
      standings = readFinalStandings(saved.standings);
    }

    // Score using original ranks. Only active human clubs can be promoted.
    for (const row of standings) {
      if (row.isBot || !activeManagerIds.has(row.teamId)) {
        continue;
      }
      // Use the actual finishing position, before excluding robots from promotion.
      // Unplayed clubs can have a provisional rank but earn no podium bonus.
      if (row.played > 0) {
        moraleByTeam.set(row.teamId, INITIAL_PLAYER_MORALE + (podiumBonus.get(row.rank) ?? 0));
      }
      finalPlaces.push({
        teamId: row.teamId,
        teamName: row.teamName,
        previousDivision: lvl,
        previousRank: row.rank,
      });
    }
  }

  await run.checkpoint("archived");
  if (!run.reached("cleaned")) {
    // Each remaining participant's independent history is checked or written
    // before either the source fixture or a participant can be removed.
    await deletePreviousSeasonData(
      previousSeasonMonth,
      divisions,
      activeManagerIds,
      run.resultsCutoff,
    );
    await finishDueProfileDeletions(today, activeManagerIds);
    activeProfiles = activeProfiles.filter((p) => activeManagerIds.has(p.id));
  }
  if (
    activeProfiles.some(
      (p) => p.deletionStartedAt || (typeof p.deletionDate === "string" && p.deletionDate <= today),
    )
  ) {
    throw new Error("A due deletion is still visible. Retry monthly rollover.");
  }
  const pendingProfiles = activeProfiles.filter(pending);
  if (!pendingProfiles.length) {
    return;
  }
  const humanClubSeeds = finalPlaces.filter((club) => activeManagerIds.has(club.teamId));
  // Fallback for brand-new human clubs with no prior matches
  for (const p of activeProfiles) {
    const id = String(p.id);
    if (!humanClubSeeds.some((s) => s.teamId === id)) {
      humanClubSeeds.push({
        teamId: id,
        teamName: String(p.teamName ?? "Club"),
        previousDivision: originalDivision(p),
        previousRank: 11,
      });
    }
  }

  // A.2a-c, A.3, A.4a-e: Resolve promotions & relegations
  const { orderedHumanClubs, assignedLeagueByTeamId, maxDivision } =
    resolveMonthlyPromotionRelegation(humanClubSeeds);

  if (!run.reached("cleaned")) {
    // Persist new division on each ManagerProfile
    for (const club of orderedHumanClubs) {
      const newLvl = assignedLeagueByTeamId.get(club.teamId) ?? club.previousDivision;
      const saved = await client.models.ManagerProfile.update({
        id: club.teamId,
        previousDivision: club.previousDivision,
        previousDivisionSeasonMonth: currentSeasonMonth,
        division: newLvl,
      });
      if (
        saved.errors?.length ||
        saved.data?.division !== newLvl ||
        saved.data.previousDivisionSeasonMonth !== currentSeasonMonth
      ) {
        throw new Error(saved.errors?.[0]?.message ?? "Could not save league placement.");
      }
    }

    await run.checkpoint("cleaned");
  }
  // =========================================================================
  // PART B: Player Aging, Retirement (36), Youth Promotion/Release (19) & Reset
  // =========================================================================

  const survivingHumanPlayersForBotBounds: BoundsByPosition = new Map();
  const survivingHumanPlayersByLevel = new Map<number, BoundsByPosition>();

  for (const profile of activeProfiles) {
    const profileId = String(profile.id);
    const startingMorale = moraleByTeam.get(profileId) ?? INITIAL_PLAYER_MORALE;
    const roster = run.reached("players-aged")
      ? undefined
      : await beginRoster(
          { id: profileId, owner: profile.owner, currentWeek: Number(profile.currentWeek ?? 1) },
          currentSeasonMonth,
        );
    const [clubPlayers, currentSchedules] = await Promise.all([
      listAllPages(
        (nextToken) =>
          client.models.Player.listPlayersByManagerProfileId({
            managerProfileId: profileId,
            nextToken,
          }),
        `Could not load players for manager ${profileId}.`,
      ),
      run.reached("players-aged")
        ? []
        : listAllPages(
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
    if (!run.reached("players-aged")) {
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
        // Only the old weekly writer could leave future rows. A newer atomic
        // week appearing here means this monthly attempt used an old profile.
        async (id) => {
          if (!id.startsWith("weekly-" + profileId + "-")) {
            throw new Error("The training week advanced. Retry monthly cleanup.");
          }
          await removeFutureCopy(profileId, currentWeek, id);
          return {};
        },
        `Could not delete future schedules for manager ${profileId}.`,
      );
    }
    if (
      !profile.owner ||
      clubPlayers.some(
        (p) => p.owner !== profile.owner || (p.lastRolloverMonth ?? "") > currentSeasonMonth,
      )
    ) {
      throw new Error("Player data changed during rollover.");
    }
    if (
      (roster?.expectedCount !== undefined && roster.expectedCount !== clubPlayers.length) ||
      new Set(clubPlayers.map((player) => player.id)).size !== clubPlayers.length
    ) {
      throw new Error("An incomplete roster cannot be rolled forward.");
    }
    const clubPlayersForOwner = clubPlayers.sort((a, b) => a.id.localeCompare(b.id));

    // B.1: Retire players who are 36 years old
    const afterRetirements: typeof clubPlayersForOwner = [];
    for (const p of clubPlayersForOwner) {
      if (Number(p.age ?? 18) >= 36 && p.lastRolloverMonth !== currentSeasonMonth) {
        roster?.remove(p);
      } else {
        afterRetirements.push(p);
      }
    }

    // B.2: Check youth players who are 19 (promote if an A-side spot is free)
    let activeCount = afterRetirements.filter((p) => p.status === "active").length;

    const finalClubPlayers: Array<{
      record: (typeof afterRetirements)[number];
      nextStatus: "active" | "youth";
    }> = [];

    for (const p of afterRetirements) {
      const isYouth19 =
        p.status === "youth" &&
        Number(p.age ?? 16) === 19 &&
        p.lastRolloverMonth !== currentSeasonMonth;
      if (isYouth19) {
        if (activeCount < MAX_ACTIVE_SQUAD_SIZE) {
          activeCount += 1;
          finalClubPlayers.push({ record: p, nextStatus: "active" });
        } else {
          roster?.remove(p);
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
    const validScheduleIds = new Set(
      currentSchedules.filter((s) => !s.cleanupStartedAt).map((schedule) => String(schedule.id)),
    );
    for (const { record: p, nextStatus } of finalClubPlayers) {
      const alreadyRolled = p.lastRolloverMonth === currentSeasonMonth;
      const nextAge = alreadyRolled ? Number(p.age ?? 18) : Number(p.age ?? 18) + 1;
      const synergies = parseNumberMap(p.playerSynergies);
      const synergyTimestamps = parseTimestampMap(p.lastTrainedSynergies);

      let scrubbed = false;
      for (const playerId of Object.keys(synergies)) {
        if (!validPlayerIds.has(playerId)) {
          scrubbed = true;
          delete synergies[playerId];
        }
      }
      for (const playerId of Object.keys(synergyTimestamps)) {
        if (!validPlayerIds.has(playerId)) {
          scrubbed = true;
          delete synergyTimestamps[playerId];
        }
      }

      if (roster && (!alreadyRolled || scrubbed)) {
        const links = {
          playerSynergies: mapAttribute(synergies),
          lastTrainedSynergies: mapAttribute(synergyTimestamps),
        };
        roster.update(
          p,
          alreadyRolled
            ? links
            : {
                ...links,
                lastRolloverMonth: valueOf(currentSeasonMonth),
                status: valueOf(nextStatus),
                age: valueOf(nextAge),
                constitution: valueOf(DEFAULT_CONSTITUTION),
                energy: valueOf(DEFAULT_ENERGY),
                morale: valueOf(startingMorale),
                managerAttunement: valueOf(normalizeAttunementScore(p.managerAttunement)),
              },
          p.status !== nextStatus,
        );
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
          assignedLeagueByTeamId.get(profileId) ?? Number(profile.division ?? 1);
        addHumanPlayerBounds(survivingHumanPlayersForBotBounds, boundsPlayer);
        const levelPlayers =
          survivingHumanPlayersByLevel.get(assignedLevel) ??
          new Map<PositionGroup, PositionBounds>();
        addHumanPlayerBounds(levelPlayers, boundsPlayer);
        survivingHumanPlayersByLevel.set(assignedLevel, levelPlayers);
      }
    }

    if (run.reached("players-aged")) {
      continue;
    }
    for (const schedule of currentSchedules) {
      if (schedule.cleanupStartedAt) {
        continue;
      }
      const currentIds = participants(schedule.participantIds);
      const filteredIds = currentIds.filter((id) => validPlayerIds.has(id));
      const desiredExpiry = Math.floor(now.getTime() / 1000) + 90 * 24 * 60 * 60;
      if (
        filteredIds.length !== currentIds.length ||
        typeof schedule.expiresAt !== "number" ||
        schedule.expiresAt < desiredExpiry - 30 * 24 * 60 * 60
      ) {
        roster?.schedule(
          schedule,
          desiredExpiry,
          filteredIds.length !== currentIds.length ? filteredIds : undefined,
        );
      }
    }
    await roster?.save(validScheduleIds, validPlayerIds.size);
    await updateAllQueryPages(
      (nextToken) =>
        client.models.DailySettlement.listDailySettlementsByManagerAndStatus({
          managerProfileId: profileId,
          status: { eq: "planned" },
          nextToken,
        }),
      (settlement) =>
        updateLegacyPlan(
          "DailySettlement",
          settlement,
          profileId,
          sanitizeSettlementPlan(settlement.plan, validPlayerIds, validScheduleIds),
        ),
      `Could not sanitize planned daily journals for manager ${profileId}.`,
    );
    await updateAllQueryPages(
      (nextToken) =>
        client.models.WeeklyCycleRun.listWeeklyCycleRunsByManagerAndStatus({
          managerProfileId: profileId,
          status: { eq: "planned" },
          nextToken,
        }),
      (weekly) =>
        updateLegacyPlan(
          "WeeklyCycleRun",
          weekly,
          profileId,
          sanitizeWeeklyPlan(weekly.plan, validPlayerIds),
        ),
      `Could not sanitize planned weekly journals for manager ${profileId}.`,
    );
  }
  await run.checkpoint("players-aged");

  // =========================================================================
  // PART A.5, A.8 & A.9: Generate Bot Teams, 22-Round League & 16-Team Cups
  // =========================================================================

  const [yearStr, monthStr] = currentSeasonMonth.split("-");
  const { cupDates } = getSeasonCalendarDates(Number(yearStr ?? 2026), Number(monthStr ?? 12));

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
  if (run.reached("league-fixtures")) {
    botCounter += TEAMS_PER_LEAGUE * maxDivision - orderedHumanClubs.length;
  } else {
    for (let lvl = 1; lvl <= maxDivision; lvl += 1) {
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
        for (let lowerLevel = lvl + 1; lowerLevel <= maxDivision; lowerLevel += 1) {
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
        const botName = botClubName(currentSeasonMonth, "league", lvl, i + 1);
        const roster = generateBotRosterFromHumanBounds(boundsForDivision, botCounter);
        botCounter += 1;

        const botId = `${currentSeasonMonth}-L${lvl}-bot-${i + 1}`;
        createdBots.push(await ensureBot(botId, currentSeasonMonth, lvl, botName, roster));
      }

      const leagueFixtures = generateLeagueDoubleRoundRobin({
        seasonMonth: currentSeasonMonth,
        division: lvl,
        teams: [...humansInLvl, ...createdBots],
      });

      for (let fixtureIndex = 0; fixtureIndex < leagueFixtures.length; fixtureIndex += 1) {
        const fixture = leagueFixtures[fixtureIndex];
        await ensureMatch({
          ...fixture,
          id: `${currentSeasonMonth}-L${lvl}-fixture-${fixtureIndex + 1}`,
        });
      }
    }
    await run.checkpoint("league-fixtures");
  }
  // A.9: Slice orderedHumanClubs into 16-team Championship Cups (first cup date)
  const firstCupDate = cupDates[0];
  if (firstCupDate && orderedHumanClubs.length > 0) {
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
        survivingHumanPlayersByLevel.get(maxDivision) ?? survivingHumanPlayersForBotBounds,
      ]);

      while (slice.length < TEAMS_PER_CUP) {
        const cupSlot = slice.length + 1;
        const cupBotName = botClubName(currentSeasonMonth, "cup", cupLevel, cupSlot);
        const roster = generateBotRosterFromHumanBounds(cupBounds, botCounter);
        botCounter += 1;

        const botId = `${currentSeasonMonth}-cup-${cupLevel}-bot-${cupSlot}`;
        slice.push(await ensureBot(botId, currentSeasonMonth, maxDivision, cupBotName, roster));
      }

      const cupFixtures = generateCupOpeningRound({
        seasonMonth: currentSeasonMonth,
        cupLevel,
        teams16: slice,
        firstCupDateGmt: firstCupDate,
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
  await run.checkpoint("cup-fixtures");
  await finishManagers(pendingProfiles, currentSeasonMonth);
}

async function finishManagers(profiles: ReadonlyArray<RolloverProfile>, month: string) {
  for (const profile of profiles) {
    const saved = await client.models.ManagerProfile.update({
      id: profile.id,
      lastMonthlyRolloverMonth: month,
    });
    if (saved.errors?.length || saved.data?.lastMonthlyRolloverMonth !== month) {
      throw new Error(saved.errors?.[0]?.message ?? "Could not mark rollover complete.");
    }
  }
}
