import { lineupPlayer } from "../shared/lineup-player";
import { listAllPages, listPages } from "../shared/list-all-pages";
import {
  isEarlyMatch,
  isHumanParticipant,
  isLateAdHocMatch,
  scheduledKickoff,
} from "../shared/match-settlement";
import { beginDay, effectUpdate, effectValues, finishDay } from "./transaction";
import { read } from "../shared/onboarding-store";
import { loadWeek, trainingManager, staleTraining } from "../shared/training-week";
import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  PLAYER_ATTRIBUTE_RULES,
  matchDayPlayerIds,
  LastTrainedTimestampMapSchema,
  PlayerSynergyMapSchema,
  PlayerTrainingBenefitSchema,
  TEAM_SKILL_RULES,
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
import type { PlayerTrainingBenefit, TeamTrainingBenefit } from "@rugbyteam-manager/schemas";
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
  lastProcessedGmtDate: z.iso.date().nullish(),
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
type SettlementPlan = z.infer<typeof SettlementPlanSchema>;
type SettlementEvent = {
  time?: string;
  managerProfileId?: string;
  trigger?: "pre-match" | "post-match" | "eod";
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
function elapsedDays(lastDate: unknown, today: string): number {
  if (typeof lastDate !== "string") {
    return 1;
  }
  const diff = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastDate}T00:00:00Z`);
  return Number.isFinite(diff) && diff > 0 ? Math.max(1, Math.round(diff / 86_400_000)) : 1;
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
    if (!manager || manager.revision !== profile.trainingRevision || manager.week !== week) {
      throw new Error(staleTraining);
    }
    return loadWeek(client, manager);
  }
  // A journal from a previous week still refers to that week's rows.
  return listAllPages(
    (nextToken) =>
      client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
        managerProfileId,
        weekNumber: { eq: week },
        nextToken,
      }),
    "Could not load weekly schedules.",
  );
}

async function loadInputs(profile: Manager, week: number) {
  const managerProfileId = profile.id;
  const [allPlayers, schedules] = await Promise.all([
    listAllPages(
      (nextToken) =>
        client.models.Player.listPlayersByManagerProfileId({ managerProfileId, nextToken }),
      "Could not load squad players.",
    ),
    loadSchedules(profile, week),
  ]);
  const players = allPlayers.filter(
    (p) =>
      String(p.managerProfileId) === managerProfileId &&
      String(p.owner ?? "") === String(profile.owner ?? ""),
  );

  const entries = schedules.filter(
    (s) =>
      String(s.managerProfileId) === managerProfileId &&
      String(s.owner ?? "") === String(profile.owner ?? "") &&
      number(s.weekNumber, 1) === week &&
      !s.cleanupStartedAt &&
      s.status !== "completed",
  );
  if (
    !players.length ||
    players.length !== allPlayers.length ||
    new Set(players.map((p) => p.id)).size !== players.length
  ) {
    throw new Error("Could not verify the squad for daily processing.");
  }
  return { players, entries, schedules };
}

async function buildPlan(
  profile: Manager,
  date: Date,
  { players, entries }: Awaited<ReturnType<typeof loadInputs>>,
  matchDay: boolean,
): Promise<SettlementPlan> {
  const managerProfileId = profile.id;
  const { gmtDateStr, dayOfWeek } = getGmtDayInfo(date);
  const options = await listAllPages(
    (nextToken) =>
      client.models.TrainingOption.listTrainingOptionsByManagerProfileId({
        managerProfileId,
        nextToken,
      }),
    "Could not load training options.",
  );
  const ownedOptions = options.filter(
    (option) => String(option.owner ?? "") === String(profile.owner ?? ""),
  );
  const optionMap = new Map(ownedOptions.map((option) => [String(option.id), option]));
  const totalElapsedDays = elapsedDays(profile.lastProcessedGmtDate, gmtDateStr);
  const timestamp = date.toISOString();
  const playerState = new Map<
    string,
    {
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
      energy: clamp(number(p.energy, 100) + 12 * totalElapsedDays, 0, 100),
      morale: clamp(number(p.morale), 0, 100),
      managerAttunement: normalizeAttunementScore(p.managerAttunement),
    };
    playerState.set(String(p.id), {
      base,
      attrs,
      synergies,
      synergyTimestamps: parseTimestamps(p.lastTrainedSynergies),
      trainedDays: new Set<number>(),
    });
  }

  const scheduleUpdates: SettlementPlan["scheduleUpdates"] = [];
  const updatedSkills: Record<TeamSkill, number> = {
    scrumCohesion: number(profile.scrumCohesion),
    lineoutSynchronisation: number(profile.lineoutSynchronisation),
    halfbackLink: number(profile.halfbackLink),
    defensiveLineChemistry: number(profile.defensiveLineChemistry),
    setPieceRoutines: number(profile.setPieceRoutines),
    phasePlayStructure: number(profile.phasePlayStructure),
  };
  const skillTimestamps = parseTimestamps(profile.lastTrainedSkills);
  for (const entry of entries) {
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
    const dailyEnergyCost = Math.max(
      1,
      Math.round(
        number(playerBenefit.energyCost) / Math.max(1, number(option.durationDays, duration)),
      ),
    );
    const participants = parseStringList(entry.participantIds);
    for (const id of participants) {
      const rec = playerState.get(id);
      if (!rec) {
        continue;
      }
      for (let d = number(entry.startDay) + priorCompleted; d <= dueDay; d += 1) {
        rec.trainedDays.add(d);
      }
      if (number(playerBenefit.energyCost)) {
        rec.base.energy = clamp(number(rec.base.energy) - dailyEnergyCost * newlyDueDays, 0, 100);
      }
      if (!finished) {
        continue;
      }
      for (const key of PLAYER_ATTRS) {
        const delta = number(playerBenefit[key]);
        if (!delta) {
          continue;
        }
        const max = key === "aggression" ? 100 : PLAYER_ATTRIBUTE_RULES[key].max;
        rec.base[key] = clamp(number(rec.base[key]) + delta, 0, max);
        if (delta > 0) {
          rec.attrs[key] = timestamp;
        }
      }
      if (typeof playerBenefit.moraleBoost === "number") {
        rec.base.morale = clamp(number(rec.base.morale) + playerBenefit.moraleBoost, 0, 100);
      }
      if (number(playerBenefit.managerAttunement) === 1) {
        rec.base.managerAttunement = clamp(number(rec.base.managerAttunement) + 1, 0, 100);
      }
      if (number(playerBenefit.playerSynergy) === 1) {
        for (const teammateId of participants) {
          if (teammateId !== id) {
            rec.synergies[teammateId] = clamp(number(rec.synergies[teammateId]) + 1, 0, 100);
            rec.synergyTimestamps[teammateId] = timestamp;
          }
        }
      }
    }
    if (finished) {
      for (const key of TEAM_SKILLS) {
        const gain = number(teamBenefit[key]);
        if (gain > 0) {
          const rule = TEAM_SKILL_RULES[key];
          updatedSkills[key] = clamp(updatedSkills[key] + gain, rule.min, rule.max);
          skillTimestamps[key] = timestamp;
        }
      }
    }
    scheduleUpdates.push({
      id: String(entry.id),
      daysCompleted: targetCompleted,
      status: finished ? "completed" : "in_progress",
    });
  }

  // Match-day rest excludes the entire selected A-side, including a temporary bench.
  const activePlayerIds = matchDayPlayerIds(players.map(lineupPlayer), matchDay);
  const playerUpdates: SettlementPlan["playerUpdates"] = [];
  for (const [id, rec] of playerState) {
    const restDays = activePlayerIds.has(id)
      ? 0
      : Math.max(0, totalElapsedDays - rec.trainedDays.size);
    rec.base.energy = clamp(number(rec.base.energy) + 6 * restDays, 0, 100);
    const decay = evaluatePlayerNeglectDecay(
      {
        constitution: number(rec.base.constitution),
        strength: number(rec.base.strength),
        speed: number(rec.base.speed),
        agility: number(rec.base.agility),
        stamina: number(rec.base.stamina),
        handling: number(rec.base.handling),
        tackling: number(rec.base.tackling),
        rucking: number(rec.base.rucking),
        kicking: number(rec.base.kicking),
        vision: number(rec.base.vision),
        composure: number(rec.base.composure),
        discipline: number(rec.base.discipline),
      },
      rec.attrs,
      rec.synergies,
      rec.synergyTimestamps,
      date,
    );
    playerUpdates.push({
      id,
      constitution: decay.updatedAttributes.constitution,
      strength: decay.updatedAttributes.strength,
      speed: decay.updatedAttributes.speed,
      agility: decay.updatedAttributes.agility,
      stamina: decay.updatedAttributes.stamina,
      handling: decay.updatedAttributes.handling,
      tackling: decay.updatedAttributes.tackling,
      rucking: decay.updatedAttributes.rucking,
      kicking: decay.updatedAttributes.kicking,
      vision: decay.updatedAttributes.vision,
      composure: decay.updatedAttributes.composure,
      discipline: decay.updatedAttributes.discipline,
      aggression: number(rec.base.aggression),
      energy: number(rec.base.energy),
      morale: number(rec.base.morale),
      managerAttunement: number(rec.base.managerAttunement),
      playerSynergies: JSON.stringify(decay.updatedSynergies),
      lastTrainedAttributes: JSON.stringify(rec.attrs),
      lastTrainedSynergies: JSON.stringify(rec.synergyTimestamps),
    });
  }

  const teamDecay = evaluateTeamSkillDecay(updatedSkills, skillTimestamps, date);
  return {
    playerUpdates,
    scheduleUpdates,
    profileUpdate: {
      ...teamDecay.updatedSkills,
      lastTrainedSkills: JSON.stringify(skillTimestamps),
      lastProcessedGmtDate: gmtDateStr,
      lastDecayCheckedGmtDate: gmtDateStr,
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
  const plan = request
    ? await buildPlan(
        profile,
        new Date(request.at),
        inputs,
        // A 23:59 journal can predate a concurrent friendly claim. A verified
        // match takes precedence while that journal is still pending.
        verifiedMatch || (request.matchDay ?? (await hadFixture(profile.id, day))),
      )
    : parseSettlementPlan(journal.plan);
  if (
    plan.profileUpdate.lastProcessedGmtDate !== day ||
    plan.profileUpdate.lastDecayCheckedGmtDate !== day
  ) {
    throw new Error("Settlement plan does not match the journal date.");
  }
  const players = new Map(inputs.players.map((p) => [p.id, p]));
  const schedules = new Map(inputs.schedules.map((s) => [s.id, s]));
  const now = new Date().toISOString();
  const rows = plan.playerUpdates.map(({ id, ...changes }) => {
    const player = players.get(id);
    if (!player) {
      throw new Error("A settlement player is no longer available.");
    }
    return effectUpdate("Player", profile, player, effectValues(changes), now);
  });
  for (const { id, ...changes } of plan.scheduleUpdates) {
    const schedule = schedules.get(id);
    if (!schedule || schedule.cleanupStartedAt) {
      continue;
    }
    if (schedule.owner !== profile.owner || schedule.managerProfileId !== profile.id) {
      throw new Error("Invalid daily schedule.");
    }
    rows.push(effectUpdate("TrainingSchedule", profile, schedule, effectValues(changes), now));
  }
  await finishDay(profile, journal, { rows, manager: effectValues(plan.profileUpdate) });
  // oxlint-disable-next-line no-console -- Known placeholder, not a settlement failure.
  console.info("Injury handling is not yet implemented.");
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

async function settleManager(id: string, now: Date, fromMatch: boolean, pendingDay?: string) {
  const day = pendingDay ?? getGmtDayInfo(now).gmtDateStr;
  const settlementId = id + "-" + day;
  // Reload all versions after a conditional conflict. Never reuse a plan built
  // before a concurrent lineup change, rollover or schedule cleanup.
  for (let attempt = 0; ; attempt++) {
    const [manager, deletion, existing] = await Promise.all([
      client.models.ManagerProfile.get({ id }),
      client.models.ProfileDeletionRun.get({ id }),
      client.models.DailySettlement.get({ id: settlementId }),
    ]);
    const failure = manager.errors?.[0] ?? deletion.errors?.[0] ?? existing.errors?.[0];
    if (failure) {
      throw new Error(failure.message ?? "Could not check the daily journal.");
    }
    const raw = manager.data;
    if (!raw?.isSquadInitialized || deletion.data || raw.deletionDate || raw.deletionStartedAt) {
      return;
    }
    const profile = managerSchema.parse(raw);
    if (existing.data?.status === "completed") {
      return;
    }
    if (!existing.data && (pendingDay || alreadyProcessed(profile, day))) {
      return;
    }
    try {
      if (existing.data) {
        await applyDay(profile, journalSchema.parse(existing.data), fromMatch);
      } else {
        const source = fromMatch ? "match" : await endOfDayAction(id, day);
        if (source === "skip") {
          return;
        }
        const week = await settlementWeek(profile, now);
        const journal = await beginDay(profile, day, now.toISOString(), source === "match", week);
        await applyDay(profile, journal);
      }
      return;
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

export const handler = async (event: SettlementEvent = {}): Promise<void> => {
  if (event.managerProfileId) {
    const id = event.managerProfileId;
    const fromMatch = event.trigger !== "eod";
    const now = new Date();
    const at = fromMatch ? await matchSettlementTime(event, id, now) : now;
    await settleManager(id, at, fromMatch);
    return;
  }
  // EventBridge can redeliver the 23:59 invocation after midnight.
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
