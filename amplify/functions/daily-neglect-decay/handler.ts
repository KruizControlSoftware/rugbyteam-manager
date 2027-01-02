import { lineupPlayer } from "../shared/lineup-player";
import { listAllPages, listPages } from "../shared/list-all-pages";
import {
  isEarlyMatch,
  isHumanParticipant,
  isLateAdHocMatch,
  scheduledKickoff,
} from "../shared/match-settlement";
import { beginDay, effectUpdate, effectValues, finishDay, finishDecay } from "./transaction";
import { read } from "../shared/onboarding-store";
import { parseBooking, trainingManager, staleTraining } from "../shared/training-week";
import { checkedOwner, storedManagerOwner, withStoredOwners } from "../shared/training-ownership";
import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  PLAYER_ATTRIBUTE_RULES,
  DECAYABLE_PLAYER_ATTRIBUTES,
  trainingEnergyDue,
  settlementDays,
  trainingGain,
  applyPartialTraining,
  readTrainingCredits,
  nextTrainingWeekStart,
  TrainingScheduleEntrySchema,
  trainingSynergy,
  trainingPosition,
  matchDayPlayerIds,
  LastTrainedTimestampMapSchema,
  PlayerSynergyMapSchema,
  PlayerTrainingBenefitSchema,
  applyTeamTraining,
  TeamTrainingBenefitSchema,
  evaluatePlayerNeglectDecay,
  evaluateTeamSkillDecay,
  getGmtDayInfo,
  getGmtWeekStartDate,
  DAYS_PER_TRAINING_WEEK,
  fitsTrainingWeek,
  builtinDrill,
  normalizeAttunementScore,
  normalizePlayerSynergyMap,
} from "@rugbyteam-manager/schemas";
import type { Schema } from "../../data/resource";
import type {
  PlayerTrainingBenefit,
  TeamTrainingBenefit,
  TrainingCredit,
} from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/daily-neglect-decay";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const managerSchema = z.object({
  id: z.string().min(1),
  owner: z.string().min(1),
  updatedAt: z.string().min(1),
  currentWeek: z.number().int().positive().nullish(),
  trainingRevision: z.string().nullish(),
  pendingTrainingCredits: z.string().nullish(),
  pendingTrainingRest: z.string().nullish(),
  lastProcessedGmtDate: z.iso.date().nullish(),
  lastDecayCheckedGmtDate: z.iso.date().nullish(),
  lastMonthlyRolloverMonth: z.string().nullish(),
  scrumCohesion: z.number().nullish(),
  lineoutSynchronisation: z.number().nullish(),
  halfbackLink: z.number().nullish(),
  defensiveLineChemistry: z.number().nullish(),
  setPieceRoutines: z.number().nullish(),
  phasePlayStructure: z.number().nullish(),
  lastTrainedSkills: z.unknown().optional(),
});
type Manager = z.infer<typeof managerSchema>;
const journalKey = z.object({ managerProfileId: z.string().min(1), gmtDate: z.iso.date() });
const journalSchema = journalKey.extend({
  id: z.string(),
  status: z.string(),
  updatedAt: z.string().min(1),
  plan: z.unknown(),
});
type Journal = z.infer<typeof journalSchema>;

const AtomicRequest = z.object({
  kind: z.literal("atomic"),
  at: z.iso.datetime(),
  week: z.number().int().positive(),
  matchDay: z.boolean().optional(),
  login: z.boolean().optional(),
});

const PLAYER_ATTRS = [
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
const TEAM_SKILLS = [
  "scrumCohesion",
  "lineoutSynchronisation",
  "halfbackLink",
  "defensiveLineChemistry",
  "setPieceRoutines",
  "phasePlayStructure",
] as const;
type TeamSkill = (typeof TEAM_SKILLS)[number];
type PlayerAttr = (typeof PLAYER_ATTRS)[number];
type PlayerNumeric = PlayerAttr | "energy" | "morale" | "managerAttunement";
type PlayerValues = Record<PlayerNumeric, number>;
const PlayerUpdateSchema = z.object({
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
  managerAttunement: z.number().int().min(0).max(100),
  playerSynergies: z.string().refine((raw) => {
    try {
      return PlayerSynergyMapSchema.safeParse(JSON.parse(raw) as unknown).success;
    } catch {
      return false;
    }
  }),
  lastTrainedAttributes: z.string(),
  lastTrainedSynergies: z.string(),
});
const SettlementPlanSchema = z.object({
  playerUpdates: z.array(PlayerUpdateSchema),
  scheduleUpdates: z.array(
    z.object({
      id: z.string(),
      daysCompleted: z.number(),
      status: z.string(),
      appliedTeamGains: z.string().optional(),
    }),
  ),
  profileUpdate: z.object({
    scrumCohesion: z.number(),
    lineoutSynchronisation: z.number(),
    halfbackLink: z.number(),
    defensiveLineChemistry: z.number(),
    setPieceRoutines: z.number(),
    phasePlayStructure: z.number(),
    lastTrainedSkills: z.string(),
    pendingTrainingCredits: z.string().optional(),
    pendingTrainingRest: z.string().optional(),
    lastProcessedGmtDate: z.string(),
    lastDecayCheckedGmtDate: z.string().optional(),
  }),
});
type SettlementPlan = z.infer<typeof SettlementPlanSchema>;
type SettlementEvent = {
  fieldName?: string;
  identity?: unknown;
  arguments?: unknown;
  time?: string;
  managerProfileId?: string;
  trigger?: "pre-match" | "post-match" | "eod" | "midnight";
  nextToken?: string | null;
  retry?: number;
  failed?: boolean;
  matchId?: string;
};

function parseWithSchema<T>(value: unknown, schema: z.ZodType<T>, fallback: T): T {
  let candidate: unknown = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value) as unknown;
    } catch {
      return fallback;
    }
  }
  const parsed = schema.safeParse(candidate);
  return parsed.success ? parsed.data : fallback;
}
function parseTimestamps(value: unknown): Record<string, string> {
  return parseWithSchema(value, LastTrainedTimestampMapSchema, {});
}
function parseSynergies(value: unknown): Record<string, number> {
  return normalizePlayerSynergyMap(value);
}
function parsePlayerBenefit(value: unknown): PlayerTrainingBenefit {
  return parseWithSchema(value, PlayerTrainingBenefitSchema, {});
}
function parseTeamBenefit(value: unknown): TeamTrainingBenefit {
  return parseWithSchema(value, TeamTrainingBenefitSchema, {});
}
function parseSettlementPlan(value: unknown): SettlementPlan {
  const parsed = parseWithSchema(value, SettlementPlanSchema, null);
  if (!parsed) {
    throw new Error("Daily settlement plan is invalid.");
  }
  return parsed;
}
function parseStringList(value: unknown): Array<string> {
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === "string");
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parseStringList(parsed);
    } catch {
      return [];
    }
  }
  return [];
}
function number(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
async function matchesForDay(id: string, day: string) {
  const [home, away] = await Promise.all([
    listAllPages(
      (nextToken) =>
        client.models.Match.listMatchesByHomeTeamAndDate({
          homeTeamId: id,
          matchDateGmt: { eq: day },
          nextToken,
        }),
      "Could not load home matches.",
    ),
    listAllPages(
      (nextToken) =>
        client.models.Match.listMatchesByAwayTeamAndDate({
          awayTeamId: id,
          matchDateGmt: { eq: day },
          nextToken,
        }),
      "Could not load away matches.",
    ),
  ]);
  return [...home, ...away];
}

async function endOfDayAction(id: string, day: string) {
  const matches = await matchesForDay(id, day);
  if (!matches.length) {
    return "rest";
  }
  // The result may be durable even when the worker never started a journal.
  // Earlier fixtures must reach full time before this fallback can run.
  return matches.some(
    (match) =>
      match.matchDateGmt === day &&
      isHumanParticipant(match, id) &&
      ((match.status === "completed" && isEarlyMatch(match)) ||
        ((match.status === "live" || match.status === "completed") && isLateAdHocMatch(match))),
  )
    ? "match"
    : "skip";
}

// Older journals did not record whether there was a match.
async function hadFixture(id: string, day: string) {
  const matches = await matchesForDay(id, day);
  return matches.some(
    (match) => match.matchDateGmt === day && (match.homeTeamId === id || match.awayTeamId === id),
  );
}

async function loadSchedules(profile: Manager, week: number) {
  const managerProfileId = profile.id;
  if (profile.trainingRevision && week === profile.currentWeek) {
    const manager = trainingManager(await read("ManagerProfile", managerProfileId));
    if (
      !manager?.ids ||
      manager.id !== managerProfileId ||
      manager.owner !== profile.owner ||
      manager.revision !== profile.trainingRevision ||
      manager.week !== week
    ) {
      throw new Error(staleTraining);
    }
    // These are already consistent reads. A booking can still use the
    // original owner representation even when the profile uses another.
    return Promise.all(
      manager.ids.map(async (id) => {
        const row = await read("TrainingSchedule", id);
        if (!row) {
          throw new Error(staleTraining);
        }
        const owner = checkedOwner(managerProfileId, row.owner?.S);
        return parseBooking({ ...manager, owner }, id, row);
      }),
    );
  }
  // A journal from a previous week still refers to that week's rows.
  const schedules = await listAllPages(
    (nextToken) =>
      client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
        managerProfileId,
        weekNumber: { eq: week },
        nextToken,
      }),
    "Could not load weekly schedules.",
  );
  return withStoredOwners(
    "TrainingSchedule",
    managerProfileId,
    schedules.filter((s) => s.weekNumber === week && !s.cleanupStartedAt),
  );
}

async function loadSquad(profile: Manager) {
  const managerProfileId = profile.id;
  const players = await listAllPages(
    (nextToken) =>
      client.models.Player.listPlayersByManagerProfileId({ managerProfileId, nextToken }),
    "Could not load squad players.",
  );
  if (!players.length) {
    throw new Error("Could not verify the squad for daily processing.");
  }
  return withStoredOwners("Player", managerProfileId, players);
}

async function loadInputs(profile: Manager, week: number) {
  const [players, schedules] = await Promise.all([
    loadSquad(profile),
    loadSchedules(profile, week),
  ]);
  const entries = schedules.filter((s) => s.status !== "completed");
  return { players, entries, schedules };
}

function currentTeamSkills(profile: Pick<Manager, TeamSkill>): Record<TeamSkill, number> {
  return {
    scrumCohesion: number(profile.scrumCohesion),
    lineoutSynchronisation: number(profile.lineoutSynchronisation),
    halfbackLink: number(profile.halfbackLink),
    defensiveLineChemistry: number(profile.defensiveLineChemistry),
    setPieceRoutines: number(profile.setPieceRoutines),
    phasePlayStructure: number(profile.phasePlayStructure),
  };
}

function trainingValues(p: Awaited<ReturnType<typeof loadSquad>>[number]) {
  return {
    constitution: number(p.constitution, 60),
    strength: number(p.strength),
    speed: number(p.speed),
    agility: number(p.agility),
    stamina: number(p.stamina),
    handling: number(p.handling),
    tackling: number(p.tackling),
    rucking: number(p.rucking),
    kicking: number(p.kicking),
    vision: number(p.vision),
    composure: number(p.composure),
    discipline: number(p.discipline),
    aggression: number(p.aggression),
    morale: clamp(number(p.morale), 0, 100),
  };
}

async function loadTrainingOptions(profile: Manager, ids: Array<string>) {
  const requested = new Set(ids.filter((id) => !builtinDrill(id)));
  if (!requested.size) {
    return new Map<string, never>();
  }
  const options = await listAllPages(
    (nextToken) =>
      client.models.TrainingOption.listTrainingOptionsByManagerProfileId({
        managerProfileId: profile.id,
        nextToken,
      }),
    "Could not load training options.",
  );
  const verified = await withStoredOwners(
    "TrainingOption",
    profile.id,
    options.filter((option) => requested.has(option.id)),
  );
  return new Map(verified.map((option) => [option.id, option]));
}

function settleCredits(
  profile: Manager,
  credits: Array<TrainingCredit>,
  day: string,
  options: Awaited<ReturnType<typeof loadTrainingOptions>>,
  apply: (
    credit: TrainingCredit,
    benefit: PlayerTrainingBenefit,
    team: TeamTrainingBenefit,
  ) => void,
) {
  return credits.filter((credit) => {
    const { entry, dueFrom } = credit;
    if (entry.managerProfileId !== profile.id) {
      throw new Error(staleTraining);
    }
    if (dueFrom > day) {
      return true;
    }
    const option = builtinDrill(entry.trainingOptionId) ?? options.get(entry.trainingOptionId);
    // Retain a custom drill through a delayed catalog read.
    if (!option) {
      return true;
    }
    apply(credit, parsePlayerBenefit(option.playerBenefit), parseTeamBenefit(option.teamBenefit));
    return false;
  });
}

async function buildPlan(
  profile: Manager,
  date: Date,
  { players, entries }: Awaited<ReturnType<typeof loadInputs>>,
  matchDay: boolean,
  deferRest: boolean,
): Promise<SettlementPlan> {
  const { gmtDateStr, dayOfWeek } = getGmtDayInfo(date);
  const credits = readTrainingCredits(profile.pendingTrainingCredits);
  const optionMap = await loadTrainingOptions(profile, [
    ...entries.map((entry) => String(entry.trainingOptionId)),
    ...credits.map(({ entry }) => entry.trainingOptionId),
  ]);
  const totalElapsedDays = settlementDays(profile.lastProcessedGmtDate, gmtDateStr);
  const timestamp = date.toISOString();
  const playerState = new Map<
    string,
    {
      age: number;
      base: Record<PlayerNumeric, number>;
      attrs: Record<string, string>;
      synergies: Record<string, number>;
      synergyTimestamps: Record<string, string>;
      trainedDays: Set<number>;
    }
  >();
  for (const p of players) {
    const attrs = parseTimestamps(p.lastTrainedAttributes);
    const synergies = parseSynergies(p.playerSynergies);
    const base: PlayerValues = {
      ...trainingValues(p),
      energy: clamp(number(p.energy, 100) + 12 * totalElapsedDays, 0, 100),
      managerAttunement: normalizeAttunementScore(p.managerAttunement),
    };
    playerState.set(String(p.id), {
      age: number(p.age, 22),
      base,
      attrs,
      synergies,
      synergyTimestamps: parseTimestamps(p.lastTrainedSynergies),
      trainedDays: new Set<number>(),
    });
  }

  const scheduleUpdates: SettlementPlan["scheduleUpdates"] = [];
  const updatedSkills = currentTeamSkills(profile);
  const skillTimestamps = parseTimestamps(profile.lastTrainedSkills);
  const hadCredits = credits.length > 0;
  for (const entry of [...entries].sort(
    (a, b) => number(a.startDay) - number(b.startDay) || number(a.laneIndex) - number(b.laneIndex),
  )) {
    if (
      dayOfWeek > DAYS_PER_TRAINING_WEEK ||
      !fitsTrainingWeek(Number(entry.startDay), Number(entry.durationDays))
    ) {
      continue;
    }
    const option =
      builtinDrill(String(entry.trainingOptionId)) ?? optionMap.get(String(entry.trainingOptionId));
    if (!option) {
      continue;
    }
    const playerBenefit = parsePlayerBenefit(option.playerBenefit);
    const teamBenefit = parseTeamBenefit(option.teamBenefit);
    const duration = number(entry.durationDays, 1);
    const priorCompleted = number(entry.daysCompleted);
    const endDay = number(entry.startDay) + duration - 1;
    const dueDay = Math.min(dayOfWeek, endDay);
    if (dueDay < number(entry.startDay)) {
      continue;
    }
    const targetCompleted = dueDay - number(entry.startDay) + 1;
    const newlyDueDays = Math.max(0, targetCompleted - priorCompleted);
    if (!newlyDueDays) {
      continue;
    }
    const finished = targetCompleted >= duration;
    const participants = parseStringList(entry.participantIds);
    const synergyGain = trainingSynergy(
      playerBenefit,
      participants.map((id) => playerState.get(id)?.age ?? 0),
    );
    for (const id of participants) {
      const rec = playerState.get(id);
      if (!rec) {
        continue;
      }
      for (let d = number(entry.startDay) + priorCompleted; d <= dueDay; d += 1) {
        rec.trainedDays.add(d);
      }
      if (number(playerBenefit.energyCost)) {
        rec.base.energy = clamp(
          number(rec.base.energy) -
            trainingEnergyDue(
              rec.age,
              playerBenefit.energyCost,
              duration,
              priorCompleted,
              targetCompleted,
            ),
          0,
          100,
        );
      }
      if (!finished) {
        continue;
      }
      for (const key of PLAYER_ATTRS) {
        const delta = trainingGain(rec.age, key, rec.base[key], playerBenefit[key]).change;
        if (!delta && !playerBenefit[key]) {
          continue;
        }
        const max = key === "aggression" ? 100 : PLAYER_ATTRIBUTE_RULES[key].max;
        rec.base[key] = clamp(number(rec.base[key]) + delta, 0, max);
        if (number(playerBenefit[key]) > 0) {
          rec.attrs[key] = timestamp;
        }
      }
      if (typeof playerBenefit.moraleBoost === "number") {
        rec.base.morale = clamp(number(rec.base.morale) + playerBenefit.moraleBoost, 0, 100);
      }
      if (number(playerBenefit.managerAttunement) === 1) {
        rec.base.managerAttunement = clamp(number(rec.base.managerAttunement) + 1, 0, 100);
      }
      if (synergyGain) {
        for (const teammateId of participants) {
          if (teammateId !== id && playerState.has(teammateId)) {
            rec.synergies[teammateId] = clamp(
              number(rec.synergies[teammateId]) + synergyGain,
              0,
              100,
            );
            rec.synergyTimestamps[teammateId] = timestamp;
          }
        }
      }
    }
    const appliedTeamGains = finished
      ? applyTeamTraining(
          updatedSkills,
          skillTimestamps,
          teamBenefit,
          participants.some((id) => playerState.has(id)),
          timestamp,
        )
      : undefined;
    // A retry for last week can still finish the original drill before the
    // new week's first settlement. Retire or adjust its fallback atomically.
    const index = credits.findIndex(
      ({ entry: old }) => old.id === entry.id && old.weekNumber === entry.weekNumber,
    );
    if (index >= 0) {
      if (finished) {
        credits.splice(index, 1);
      } else {
        credits[index].entry.daysCompleted = targetCompleted;
      }
    } else if (
      duration >= 2 &&
      participants.length &&
      !finished &&
      number(entry.weekNumber) < (profile.currentWeek ?? 1)
    ) {
      // The first processed day can itself arrive after rollover.
      credits.push({
        dueFrom: nextTrainingWeekStart(date),
        entry: TrainingScheduleEntrySchema.parse({
          ...entry,
          status: "in_progress",
          daysCompleted: targetCompleted,
          participantIds: participants,
        }),
      });
    }
    scheduleUpdates.push({
      id: String(entry.id),
      ...(appliedTeamGains && { appliedTeamGains: JSON.stringify(appliedTeamGains) }),
      daysCompleted: targetCompleted,
      status: finished ? "completed" : "in_progress",
    });
  }

  // A journal recovered after midnight must include these gains before its overdue losses.
  const remaining =
    date.getUTCHours() < 16 && gmtDateStr >= getGmtDayInfo().gmtDateStr
      ? credits
      : settleCredits(profile, credits, gmtDateStr, optionMap, (credit, benefit, team) => {
          applyPartialTraining(
            credit,
            benefit,
            team,
            playerState,
            gmtDateStr,
            updatedSkills,
            skillTimestamps,
          );
        });

  // Match-day rest excludes the entire selected A-side, including a temporary bench.
  // A Friendly or Challenge can still start after sign-in. Hold only the
  // match-dependent bonus until the GMT day is closed.
  const activePlayerIds = matchDayPlayerIds(players.map(lineupPlayer), matchDay || deferRest);
  const pendingRest: Array<string> = [];
  const playerUpdates: SettlementPlan["playerUpdates"] = [];
  for (const [id, rec] of playerState) {
    const holdBonus = deferRest && activePlayerIds.has(id) && !rec.trainedDays.has(dayOfWeek);
    if (holdBonus) {
      pendingRest.push(id);
    }
    const restDays =
      matchDay && activePlayerIds.has(id)
        ? 0
        : Math.max(0, totalElapsedDays - rec.trainedDays.size - (holdBonus ? 1 : 0));
    rec.base.energy = clamp(number(rec.base.energy) + 6 * restDays, 0, 100);
    playerUpdates.push({
      id,
      constitution: rec.base.constitution,
      strength: rec.base.strength,
      speed: rec.base.speed,
      agility: rec.base.agility,
      stamina: rec.base.stamina,
      handling: rec.base.handling,
      tackling: rec.base.tackling,
      rucking: rec.base.rucking,
      kicking: rec.base.kicking,
      vision: rec.base.vision,
      composure: rec.base.composure,
      discipline: rec.base.discipline,
      aggression: number(rec.base.aggression),
      energy: number(rec.base.energy),
      morale: number(rec.base.morale),
      managerAttunement: number(rec.base.managerAttunement),
      playerSynergies: JSON.stringify(rec.synergies),
      lastTrainedAttributes: JSON.stringify(rec.attrs),
      lastTrainedSynergies: JSON.stringify(rec.synergyTimestamps),
    });
  }

  return {
    playerUpdates,
    scheduleUpdates,
    profileUpdate: {
      ...updatedSkills,
      ...(pendingRest.length && { pendingTrainingRest: JSON.stringify(pendingRest) }),
      ...((hadCredits || remaining.length > 0) && {
        pendingTrainingCredits: JSON.stringify(remaining),
      }),
      lastTrainedSkills: JSON.stringify(skillTimestamps),
      lastProcessedGmtDate: gmtDateStr,
    },
  };
}

function alreadyProcessed(profile: Manager, day: string) {
  return (
    (profile.lastProcessedGmtDate ?? "") >= day ||
    (profile.lastMonthlyRolloverMonth ?? "") > day.slice(0, 7)
  );
}

async function applyDay(profile: Manager, journal: Journal, verifiedMatch = false) {
  const day = journal.gmtDate;
  if (journal.id !== profile.id + "-" + day || journal.managerProfileId !== profile.id) {
    throw new Error("Invalid settlement journal.");
  }
  if (journal.status === "completed") {
    return;
  }
  if (journal.status !== "planned") {
    throw new Error("Unexpected settlement status.");
  }
  if (alreadyProcessed(profile, day)) {
    await finishDay(profile, journal);
    return;
  }
  const request = parseWithSchema(journal.plan, AtomicRequest, null);
  const inputs = await loadInputs(profile, request?.week ?? profile.currentWeek ?? 1);
  if (inputs.players.some((p) => (p.lastRolloverMonth ?? "") > day.slice(0, 7))) {
    // Aging can start before the manager's rollover marker is written.
    await finishDay(profile, journal);
    return;
  }

  // Pre-upgrade journals may have already written some players. Reuse those
  // absolute values instead of computing a second training gain from them.
  const login = request?.login === true;
  const closed = day < getGmtDayInfo().gmtDateStr;
  const played =
    request &&
    (verifiedMatch ||
      request.matchDay === true ||
      ((request.matchDay === undefined || (login && closed)) &&
        (await hadFixture(profile.id, day))));
  const plan = request
    ? await buildPlan(profile, new Date(request.at), inputs, !!played, login && !closed && !played)
    : parseSettlementPlan(journal.plan);
  if (
    plan.profileUpdate.lastProcessedGmtDate !== day ||
    (plan.profileUpdate.lastDecayCheckedGmtDate !== undefined &&
      plan.profileUpdate.lastDecayCheckedGmtDate !== day)
  ) {
    throw new Error("Settlement plan does not match the journal date.");
  }
  const players = new Map(inputs.players.map((p) => [p.id, p]));
  const schedules = new Map(inputs.schedules.map((s) => [s.id, s]));
  const now = new Date().toISOString();
  // Training recovered after midnight must include the overdue losses in
  // the same transaction. A legacy plan already contains its own losses.
  const overdue =
    request && day < now.slice(0, 10) && (profile.lastDecayCheckedGmtDate ?? "") < day;
  if (overdue) {
    const losses = evaluateTeamSkillDecay(
      currentTeamSkills(plan.profileUpdate),
      parseTimestamps(plan.profileUpdate.lastTrainedSkills),
      new Date(day + "T23:59:59Z"),
      settlementDays(profile.lastDecayCheckedGmtDate, day),
    );
    Object.assign(plan.profileUpdate, losses.updatedSkills);
    plan.profileUpdate.lastDecayCheckedGmtDate = day;
  }
  const rows = plan.playerUpdates.map(({ id, ...changes }) => {
    const player = players.get(id);
    if (!player) {
      throw new Error("A settlement player is no longer available.");
    }
    if (overdue) {
      const loss = playerLosses(
        changes,
        number(player.age, 22),
        trainingPosition(lineupPlayer(player)),
        new Date(day + "T23:59:59Z"),
        settlementDays(profile.lastDecayCheckedGmtDate, day),
      );
      Object.assign(changes, loss.updatedAttributes, {
        playerSynergies: JSON.stringify(loss.updatedSynergies),
      });
    }
    return effectUpdate("Player", profile, player, effectValues(changes), now);
  });
  for (const { id, ...changes } of plan.scheduleUpdates) {
    const schedule = schedules.get(id);
    if (!schedule || schedule.cleanupStartedAt) {
      continue;
    }
    rows.push(effectUpdate("TrainingSchedule", profile, schedule, effectValues(changes), now));
  }
  await finishDay(profile, journal, { rows, manager: effectValues(plan.profileUpdate) });
  // oxlint-disable-next-line no-console -- Known placeholder, not a settlement failure.
  console.info("Injury handling is not yet implemented.");
  return plan.profileUpdate.lastDecayCheckedGmtDate === day;
}

async function matchSettlementTime(event: SettlementEvent, id: string, now: Date) {
  const match = event.matchId ? await client.models.Match.get({ id: event.matchId }) : null;
  const fixture = match?.data;
  const invalid = "Daily settlement requires a matching fixture and trigger.";
  if (
    match?.errors?.length ||
    !fixture ||
    !isHumanParticipant(fixture, id) ||
    !fixture.matchTimeGmt ||
    !z.iso.date().safeParse(fixture.matchDateGmt).success
  ) {
    throw new Error(invalid, { cause: match?.errors });
  }
  const kickoff = new Date(`${fixture.matchDateGmt}T${fixture.matchTimeGmt}:00Z`);
  const today = getGmtDayInfo(now).gmtDateStr;
  if (event.trigger === "post-match") {
    if (fixture.status !== "completed" || !isEarlyMatch(fixture) || kickoff > now) {
      throw new Error(invalid);
    }
    // A replay after midnight must never consume the next day's allowance.
    // Use the ordinary end-of-day time if the original worker was interrupted.
    return fixture.matchDateGmt === today ? now : new Date(fixture.matchDateGmt + "T23:59:00Z");
  }
  if (isLateAdHocMatch(fixture)) {
    if (event.trigger !== "pre-match" || fixture.status !== "live" || kickoff > now) {
      throw new Error(invalid);
    }
    return kickoff;
  }
  const scheduled = scheduledKickoff(fixture);
  if (event.trigger !== "pre-match" || !scheduled || scheduled > now || isEarlyMatch(fixture)) {
    throw new Error(invalid);
  }
  return fixture.matchDateGmt === today ? now : scheduled;
}

// A delayed fixture may be the first request for its day after Monday's
// rollover. Pin the original training week when creating the journal, just as
// a retry of an existing journal already does.
async function settlementWeek(profile: Manager, date: Date) {
  const current = profile.currentWeek ?? 1;
  const monday = getGmtWeekStartDate(date);
  if (current === 1 || monday === getGmtWeekStartDate()) {
    return current;
  }
  const row = await read("ManagerProfile", profile.id);
  if (!row || row.updatedAt?.S !== profile.updatedAt || Number(row.currentWeek?.N) !== current) {
    throw new Error(staleTraining);
  }
  const weekStart = row.lastTrainingWeekStart?.S;
  if (!weekStart || weekStart <= monday) {
    return current;
  }
  const weeks = (Date.parse(weekStart) - Date.parse(monday)) / (7 * 86_400_000);
  if (!Number.isInteger(weeks) || weeks >= current) {
    throw new Error("Cannot verify the original training week for daily processing.");
  }
  return current - weeks;
}

// An interrupted midnight pass can leave prior losses outstanding. Applying
// them changes the profile version, so settlement must restart with fresh data.
async function closePreviousTrainingDay(profile: Manager, day: string, attempt: number) {
  const { lastProcessedGmtDate, lastDecayCheckedGmtDate } = profile;
  if (
    !lastProcessedGmtDate ||
    lastProcessedGmtDate >= day ||
    !lastDecayCheckedGmtDate ||
    lastDecayCheckedGmtDate >= lastProcessedGmtDate
  ) {
    return false;
  }
  await applyLosses(profile, lastProcessedGmtDate);
  if (attempt >= 2) {
    throw new Error(staleTraining);
  }
  return true;
}

async function settleManager(
  id: string,
  now: Date,
  fromMatch: boolean,
  pendingDay?: string,
  run?: "login" | "rollover",
) {
  const day = pendingDay ?? getGmtDayInfo(now).gmtDateStr;
  const settlementId = id + "-" + day;
  // Reload all versions after a conditional conflict. Never reuse a plan built
  // before a concurrent lineup change, rollover or schedule cleanup.
  for (let attempt = 0; ; attempt++) {
    const [manager, deletion, existing, owner] = await Promise.all([
      client.models.ManagerProfile.get({ id }),
      client.models.ProfileDeletionRun.get({ id }),
      client.models.DailySettlement.get({ id: settlementId }),
      storedManagerOwner(id),
    ]);
    const failure = manager.errors?.[0] ?? deletion.errors?.[0] ?? existing.errors?.[0];
    if (failure) {
      throw new Error(failure.message ?? "Could not check the daily journal.");
    }
    const raw = manager.data;
    if (!raw?.isSquadInitialized || deletion.data || raw.deletionDate || raw.deletionStartedAt) {
      return;
    }
    if (raw.id !== id) {
      throw new Error("Cannot process another club’s training.");
    }
    const profile = managerSchema.parse({ ...raw, owner: checkedOwner(id, owner) });
    if (existing.data?.status === "completed") {
      return;
    }
    if (!existing.data && (pendingDay || alreadyProcessed(profile, day))) {
      return;
    }
    try {
      if (await closePreviousTrainingDay(profile, day, attempt)) {
        continue;
      }
      if (existing.data) {
        return await applyDay(profile, journalSchema.parse(existing.data), fromMatch);
      } else {
        const source = fromMatch
          ? "match"
          : run
            ? (await hadFixture(id, day))
              ? "match"
              : "rest"
            : await endOfDayAction(id, day);
        if (source === "skip") {
          return;
        }
        const week = await settlementWeek(profile, now);
        const journal = await beginDay(
          profile,
          day,
          now.toISOString(),
          source === "match",
          week,
          run === "login",
        );
        return await applyDay(profile, journal);
      }
    } catch (error) {
      // A lost write acknowledgement may be a committed settlement.
      const current = await read("DailySettlement", settlementId);
      if (current?.status?.S === "completed") {
        return;
      }
      if (
        attempt >= 2 ||
        !(error instanceof Error) ||
        (error.message !== staleTraining &&
          !["TransactionCanceledException", "TransactionConflictException"].includes(error.name))
      ) {
        throw error;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 50 * (attempt + 1));
      });
    }
  }
}

type LossInputs = Pick<
  Schema["Player"]["type"],
  | (typeof DECAYABLE_PLAYER_ATTRIBUTES)[number]
  | "lastTrainedAttributes"
  | "lastTrainedSynergies"
  | "playerSynergies"
>;
function playerLosses(
  p: LossInputs,
  age: number,
  position: number | null,
  closed: Date,
  days: number,
) {
  return evaluatePlayerNeglectDecay(
    {
      constitution: number(p.constitution, 60),
      strength: number(p.strength),
      speed: number(p.speed),
      agility: number(p.agility),
      stamina: number(p.stamina),
      handling: number(p.handling),
      tackling: number(p.tackling),
      rucking: number(p.rucking),
      kicking: number(p.kicking),
      vision: number(p.vision),
      composure: number(p.composure),
      discipline: number(p.discipline),
    },
    parseTimestamps(p.lastTrainedAttributes),
    parseSynergies(p.playerSynergies),
    parseTimestamps(p.lastTrainedSynergies),
    closed,
    age,
    position,
    days,
  );
}

// Process a closed GMT day only once, after its training results are durable.
// The previous marker can be several days old after an interrupted rollover.
async function applyLosses(profile: Manager, through: string) {
  if ((profile.lastDecayCheckedGmtDate ?? "") >= through) {
    return;
  }
  const now = new Date().toISOString();
  const days = settlementDays(profile.lastDecayCheckedGmtDate, through);
  const closed = new Date(through + "T23:59:59Z");
  const players = await loadSquad(profile);
  // Early matches may have closed the day's journal before 16:00. Persist
  // any outstanding boosts with the same guarded write as midnight decay.
  const credits = readTrainingCredits(profile.pendingTrainingCredits);
  const skillsBefore = currentTeamSkills(profile);
  const skillsAfter = { ...skillsBefore };
  const trainedSkills = parseTimestamps(profile.lastTrainedSkills);
  const recipients = new Set(
    credits.flatMap((c) => (c.dueFrom <= through ? c.entry.participantIds : [])),
  );
  const boosts = new Map(
    players
      .filter((p) => recipients.has(p.id))
      .map(
        (p) =>
          [
            p.id,
            {
              age: number(p.age, 22),
              base: {
                ...trainingValues(p),
                managerAttunement: normalizeAttunementScore(p.managerAttunement),
              },
              attrs: parseTimestamps(p.lastTrainedAttributes),
              synergies: parseSynergies(p.playerSynergies),
              synergyTimestamps: parseTimestamps(p.lastTrainedSynergies),
            },
          ] as const,
      ),
  );
  const remaining = recipients.size
    ? settleCredits(
        profile,
        credits,
        through,
        await loadTrainingOptions(
          profile,
          credits.map(({ entry }) => entry.trainingOptionId),
        ),
        (credit, benefit, team) => {
          applyPartialTraining(credit, benefit, team, boosts, through, skillsAfter, trainedSkills);
        },
      )
    : credits;
  const deferred = z.array(z.string()).parse(JSON.parse(profile.pendingTrainingRest || "[]"));
  const rested = new Set(
    deferred.length && !(await hadFixture(profile.id, through)) ? deferred : [],
  );
  const rows = players.flatMap((p) => {
    const changes: Record<string, number | string> = {};
    if (rested.has(p.id)) {
      changes.energy = clamp(number(p.energy, 100) + 6, 0, 100);
    }
    const award = boosts.get(p.id);
    if (award) {
      const initial = {
        ...trainingValues(p),
        managerAttunement: normalizeAttunementScore(p.managerAttunement),
      };
      for (const key of [...PLAYER_ATTRS, "morale", "managerAttunement"] as const) {
        if (award.base[key] !== initial[key]) {
          changes[key] = award.base[key];
        }
      }
      if (
        JSON.stringify(award.attrs) !== JSON.stringify(parseTimestamps(p.lastTrainedAttributes))
      ) {
        changes.lastTrainedAttributes = JSON.stringify(award.attrs);
      }
      if (JSON.stringify(award.synergies) !== JSON.stringify(parseSynergies(p.playerSynergies))) {
        changes.playerSynergies = JSON.stringify(award.synergies);
      }
      if (
        JSON.stringify(award.synergyTimestamps) !==
        JSON.stringify(parseTimestamps(p.lastTrainedSynergies))
      ) {
        changes.lastTrainedSynergies = JSON.stringify(award.synergyTimestamps);
      }
    }
    const decay = playerLosses(
      { ...p, ...changes },
      number(p.age, 22),
      trainingPosition(lineupPlayer(p)),
      closed,
      days,
    );
    if (!decay.hasChanges && !Object.keys(changes).length) {
      return [];
    }
    for (const key of DECAYABLE_PLAYER_ATTRIBUTES) {
      if (key in changes || decay.updatedAttributes[key] !== number(p[key])) {
        changes[key] = decay.updatedAttributes[key];
      }
    }
    if (
      JSON.stringify(decay.updatedSynergies) !== JSON.stringify(parseSynergies(p.playerSynergies))
    ) {
      changes.playerSynergies = JSON.stringify(decay.updatedSynergies);
    }
    return [effectUpdate("Player", profile, p, effectValues(changes), now)];
  });
  const losses = evaluateTeamSkillDecay(skillsAfter, trainedSkills, closed, days);
  const skills: Partial<Record<TeamSkill, number>> = {};
  for (const key of TEAM_SKILLS) {
    if (skillsBefore[key] !== losses.updatedSkills[key]) {
      skills[key] = losses.updatedSkills[key];
    }
  }
  await finishDecay(profile, through, rows, {
    ...skills,
    ...(remaining.length !== credits.length && {
      lastTrainedSkills: JSON.stringify(trainedSkills),
      pendingTrainingCredits: JSON.stringify(remaining),
    }),
    ...(deferred.length && { pendingTrainingRest: "[]" }),
  });
}

async function readRolloverProfile(id: string, failureMessage: string) {
  const [{ data, errors }, owner] = await Promise.all([
    client.models.ManagerProfile.get({ id }),
    storedManagerOwner(id),
  ]);
  if (errors?.length) {
    throw new Error(failureMessage, { cause: errors });
  }
  if (!data?.isSquadInitialized || data.deletionDate || data.deletionStartedAt) {
    return;
  }
  if (data.id !== id) {
    throw new Error("Cannot process another club’s training.");
  }
  return managerSchema.parse({ ...data, owner: checkedOwner(id, owner) });
}

async function processMidnightClub(id: string, through: string) {
  const profile = await readRolloverProfile(id, "Could not confirm the training date.");
  if (!profile) {
    return;
  }
  if (alreadyProcessed(profile, through)) {
    return applyLosses(profile, through);
  }
  // For a club that did not sign in, applyDay writes training and overdue
  // losses in one transaction. Its journal also covers retries after midnight.
  const complete = await settleManager(
    id,
    new Date(through + "T23:59:59Z"),
    false,
    undefined,
    "rollover",
  );
  if (complete) {
    return;
  }
  // A concurrent login may have finished the journal just before midnight
  // without applying losses. Verify the fresh checkpoint before proceeding.
  const latest = await readRolloverProfile(id, "Could not verify training completion.");
  if (!latest) {
    return;
  }
  if (!alreadyProcessed(latest, through)) {
    throw new Error("Training is still pending.");
  }
  await applyLosses(latest, through);
}

async function midnightPage(event: SettlementEvent) {
  const time = z.iso.datetime().parse(event.time);
  const through = new Date(Date.parse(time) - 86_400_000).toISOString().slice(0, 10);
  if (through >= getGmtDayInfo().gmtDateStr) {
    throw new Error("Cannot process an open training day.");
  }
  const page = await client.models.ManagerProfile.list({
    filter: { isSquadInitialized: { eq: true } },
    limit: 50,
    nextToken: event.nextToken ?? undefined,
    selectionSet: ["id", "lastDecayCheckedGmtDate", "createdAt"],
  });
  if (page.errors?.length || (page.nextToken && page.nextToken === event.nextToken)) {
    throw new Error("Could not load the next rollover page.", { cause: page.errors });
  }
  const work = page.data.values();
  const failures: Array<unknown> = [];
  async function processPage() {
    for (const item of work) {
      if (
        (item.lastDecayCheckedGmtDate ?? "") >= through ||
        item.createdAt?.slice(0, 10) > through
      ) {
        continue;
      }
      try {
        await processMidnightClub(item.id, through);
      } catch (error) {
        failures.push(error);
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, processPage));
  if (failures.length && (event.retry ?? 0) < 3) {
    throw new Error("Training rollover pending for " + failures.length + " clubs.", {
      cause: failures[0],
    });
  }
  return {
    scheduledTime: time,
    nextToken: page.nextToken ?? null,
    failed: event.failed === true || failures.length > 0,
  };
}

export const handler = async (event: SettlementEvent = {}) => {
  // AppSync can request settlement for the signed-in club only. Never
  // accept a manager, timestamp or internal trigger from GraphQL arguments.
  if ("fieldName" in event || "identity" in event || "arguments" in event) {
    const identity = z.object({ sub: z.string().min(1) }).safeParse(event.identity);
    if (event.fieldName !== "settleTrainingOnLogin" || !identity.success) {
      throw new Error("Unauthorized");
    }
    const now = new Date();
    if (now.getUTCHours() >= 16 && getGmtDayInfo(now).dayOfWeek <= DAYS_PER_TRAINING_WEEK) {
      await settleManager(identity.data.sub, now, false, undefined, "login");
    }
    return true;
  }
  if (event.trigger === "midnight") {
    return midnightPage(event);
  }
  if (event.managerProfileId) {
    const id = event.managerProfileId;
    const fromMatch = event.trigger !== "eod";
    const now = new Date();
    const at = fromMatch ? await matchSettlementTime(event, id, now) : now;
    await settleManager(id, at, fromMatch);
    return;
  }
  // Preserve the original GMT date on redelivery of legacy scheduled events.
  const now = event.time ? new Date(z.iso.datetime().parse(event.time)) : new Date();
  const day = getGmtDayInfo(now).gmtDateStr;
  const failed = new Set<string>();
  let firstError: unknown;
  async function processClub(id: string, pendingDay?: string) {
    if (failed.has(id)) {
      return;
    }
    try {
      await settleManager(id, now, false, pendingDay);
    } catch (error) {
      // Do not advance past this club's failed day, or block unrelated clubs.
      failed.add(id);
      firstError ??= error;
    }
  }
  for await (const page of listPages(
    (nextToken) =>
      client.models.DailySettlement.listDailySettlementsByStatusAndDate(
        { status: "planned", gmtDate: { le: day }, nextToken },
        { selectionSet: ["managerProfileId", "gmtDate"] },
      ),
    "Could not load pending daily settlements.",
  )) {
    for (const entry of page) {
      const pending = journalKey.parse(entry);
      await processClub(pending.managerProfileId, pending.gmtDate);
    }
  }
  for await (const page of listPages(
    (nextToken) =>
      client.models.ManagerProfile.list({
        filter: { isSquadInitialized: { eq: true } },
        nextToken,
        selectionSet: ["id", "lastProcessedGmtDate"],
      }),
    "Could not load initialized managers.",
  )) {
    for (const profile of page) {
      if ((profile.lastProcessedGmtDate ?? "") < day) {
        await processClub(profile.id);
      }
    }
  }
  if (failed.size) {
    throw new Error(`Daily settlement failed for ${failed.size} club(s).`, { cause: firstError });
  }
};
