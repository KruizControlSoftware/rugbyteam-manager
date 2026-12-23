import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  PLAYER_ATTRIBUTE_RULES,
  LastTrainedTimestampMapSchema,
  PlayerSynergyMapSchema,
  PlayerTrainingBenefitSchema,
  TEAM_SKILL_RULES,
  TeamTrainingBenefitSchema,
  evaluatePlayerNeglectDecay,
  evaluateTeamSkillDecay,
  getGmtDayInfo,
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

async function isProfileDeleting(managerProfileId: string): Promise<boolean> {
  const [deletion, profile] = await Promise.all([
    client.models.ProfileDeletionRun.get({ id: managerProfileId }),
    client.models.ManagerProfile.get({ id: managerProfileId }),
  ]);
  if (deletion.errors?.length || profile.errors?.length) {
    throw new Error(
      deletion.errors?.[0]?.message ??
        profile.errors?.[0]?.message ??
        "Could not verify profile deletion state.",
    );
  }
  return Boolean(deletion.data) || !profile.data || Boolean(profile.data.deletionDate);
}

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

async function buildPlan(managerProfileId: string, date: Date): Promise<SettlementPlan> {
  const { gmtDateStr, dayOfWeek } = getGmtDayInfo(date);
  const [
    profileResult,
    playerResult,
    optionResult,
    scheduleResult,
    homeMatchResult,
    awayMatchResult,
  ] = await Promise.all([
    client.models.ManagerProfile.get({ id: managerProfileId }),
    client.models.Player.listPlayersByManagerProfileId({ managerProfileId }),
    client.models.TrainingOption.listTrainingOptionsByManagerProfileId({ managerProfileId }),
    client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({ managerProfileId }),
    client.models.Match.listMatchesByHomeTeamAndDate({
      homeTeamId: managerProfileId,
      matchDateGmt: { eq: gmtDateStr },
    }),
    client.models.Match.listMatchesByAwayTeamAndDate({
      awayTeamId: managerProfileId,
      matchDateGmt: { eq: gmtDateStr },
    }),
  ]);
  const matchRecords = [...homeMatchResult.data, ...awayMatchResult.data];
  const queryError = [
    profileResult.errors?.[0],
    playerResult.errors?.[0],
    optionResult.errors?.[0],
    scheduleResult.errors?.[0],
    homeMatchResult.errors?.[0],
    awayMatchResult.errors?.[0],
  ].find(Boolean);
  if (queryError) {
    throw new Error(queryError.message ?? "Could not load daily settlement inputs.");
  }
  const profile = profileResult.data;
  const allPlayers = playerResult.data;
  const options = optionResult.data;
  const schedules = scheduleResult.data;
  const matches = matchRecords;
  if (!profile || !profile.isSquadInitialized) {
    throw new Error("Manager profile is not initialized.");
  }

  const players = allPlayers.filter(
    (p) =>
      String(p.managerProfileId) === managerProfileId &&
      String(p.owner ?? "") === String(profile.owner ?? ""),
  );
  const week = number(profile.currentWeek, 1);
  const entries = schedules.filter(
    (s) =>
      String(s.managerProfileId) === managerProfileId &&
      String(s.owner ?? "") === String(profile.owner ?? "") &&
      number(s.weekNumber, 1) === week &&
      !s.cleanupStartedAt &&
      s.status !== "completed",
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

  const matchesToday = matches.filter(
    (m) =>
      String(m.matchDateGmt) === gmtDateStr &&
      (String(m.homeTeamId) === managerProfileId || String(m.awayTeamId) === managerProfileId),
  );
  const activePlayerIds = new Set<string>();
  if (matchesToday.length > 0) {
    for (const p of players) {
      if (p.lineupSlot !== null && p.lineupSlot !== undefined) {
        activePlayerIds.add(String(p.id));
      }
    }
  }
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

async function settleManager(
  managerProfileId: string,
  now: Date,
  event: SettlementEvent,
): Promise<void> {
  if (await isProfileDeleting(managerProfileId)) {
    return;
  }
  const { gmtDateStr } = getGmtDayInfo(now);
  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not load the manager profile.");
  }
  if (!profile?.isSquadInitialized) {
    return;
  }

  if (event.trigger === "pre-match") {
    const { data: match } = event.matchId
      ? await client.models.Match.get({ id: event.matchId })
      : { data: null };
    if (
      !match ||
      match.status !== "scheduled" ||
      String(match.matchDateGmt) !== gmtDateStr ||
      String(match.matchTimeGmt) < "16:00"
    ) {
      throw new Error(
        "Pre-match settlement requires today's scheduled match at or after 16:00 GMT.",
      );
    }
  } else if (event.trigger === "post-match") {
    const { data: match } = event.matchId
      ? await client.models.Match.get({ id: event.matchId })
      : { data: null };
    if (
      !match ||
      match.status !== "completed" ||
      String(match.matchDateGmt) !== gmtDateStr ||
      String(match.matchTimeGmt) >= "16:00"
    ) {
      throw new Error("Post-match settlement requires a completed match before 16:00 GMT today.");
    }
  } else if (event.trigger === "eod") {
    const [homeResult, awayResult] = await Promise.all([
      client.models.Match.listMatchesByHomeTeamAndDate({
        homeTeamId: managerProfileId,
        matchDateGmt: { eq: gmtDateStr },
      }),
      client.models.Match.listMatchesByAwayTeamAndDate({
        awayTeamId: managerProfileId,
        matchDateGmt: { eq: gmtDateStr },
      }),
    ]);
    const matches = [...homeResult.data, ...awayResult.data];
    const errors = [...(homeResult.errors ?? []), ...(awayResult.errors ?? [])];
    if (errors?.length) {
      throw new Error(errors[0]?.message ?? "Could not check today's match state.");
    }
    if (
      matches.some(
        (match) => match.homeTeamId === managerProfileId || match.awayTeamId === managerProfileId,
      )
    ) {
      return;
    }
  }

  const settlementId = `${managerProfileId}-${gmtDateStr}`;
  let { data: settlement } = await client.models.DailySettlement.get({ id: settlementId });
  if (!settlement && profile.lastProcessedGmtDate === gmtDateStr) {
    return;
  }
  if (!settlement) {
    const plan = await buildPlan(managerProfileId, now);
    const created = await client.models.DailySettlement.create({
      id: settlementId,
      managerProfileId,
      gmtDate: gmtDateStr,
      status: "planned",
      plan: JSON.stringify(plan),
      expiresAt: Math.floor(Date.now() / 1000) + 400 * 24 * 60 * 60,
    });
    if (created.errors?.length) {
      const existing = await client.models.DailySettlement.get({ id: settlementId });
      if (!existing.data) {
        throw new Error(created.errors[0]?.message ?? "Could not persist daily settlement plan.");
      }
      settlement = existing.data;
    } else {
      settlement = created.data;
    }
  }
  if (!settlement) {
    throw new Error("Daily settlement plan is missing.");
  }
  if (settlement.status === "completed") {
    return;
  }
  if (await isProfileDeleting(managerProfileId)) {
    const deleted = await client.models.DailySettlement.delete({ id: settlementId });
    if (deleted.errors?.length) {
      throw new Error(
        deleted.errors[0]?.message ?? "Could not clean a settlement during deletion.",
      );
    }
    return;
  }
  await applySavedSettlement(managerProfileId, gmtDateStr, settlementId, settlement.plan);
}

async function applySavedSettlement(
  managerProfileId: string,
  gmtDateStr: string,
  settlementId: string,
  rawPlan: unknown,
): Promise<void> {
  const planValue = parseSettlementPlan(rawPlan);

  for (const update of planValue.playerUpdates) {
    if (await isProfileDeleting(managerProfileId)) {
      return;
    }
    const result = await client.models.Player.update(update);
    if (result.errors?.length) {
      throw new Error(result.errors[0]?.message ?? "Daily player effects could not be saved.");
    }
  }
  for (const update of planValue.scheduleUpdates) {
    if (await isProfileDeleting(managerProfileId)) {
      return;
    }
    const result = await client.graphql({
      query: CONDITIONAL_SCHEDULE_UPDATE,
      variables: {
        input: {
          ...update,
          expiresAt: Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60,
        },
        condition: { cleanupStartedAt: { attributeExists: false } },
      },
    });
    if ("errors" in result && result.errors?.length) {
      const current = await client.models.TrainingSchedule.get({ id: update.id });
      if (current.errors?.length) {
        throw new Error(current.errors[0]?.message ?? "Could not recheck daily schedule progress.");
      }
      if (!current.data || current.data.cleanupStartedAt) {
        continue;
      }
      throw new Error(result.errors[0]?.message ?? "Daily schedule progress could not be saved.");
    }
  }
  if (await isProfileDeleting(managerProfileId)) {
    return;
  }
  const profileUpdate = await client.models.ManagerProfile.update({
    id: managerProfileId,
    ...planValue.profileUpdate,
  });
  if (profileUpdate.errors?.length) {
    throw new Error(
      profileUpdate.errors[0]?.message ?? "Daily profile effects could not be saved.",
    );
  }
  if (await isProfileDeleting(managerProfileId)) {
    return;
  }
  const marked = await client.models.DailySettlement.update({
    id: settlementId,
    status: "completed",
    expiresAt: Math.floor(
      Date.UTC(Number(gmtDateStr.slice(0, 4)), Number(gmtDateStr.slice(5, 7)), 1) / 1000,
    ),
  });
  if (marked.errors?.length) {
    throw new Error(marked.errors[0]?.message ?? "Daily settlement completion could not be saved.");
  }
  console.error("This functionality (injury handling) is not yet implemented.", {
    managerProfileId,
    gmtDateStr,
  });
}

export const handler = async (event: SettlementEvent = {}): Promise<void> => {
  const now = new Date();
  if (event.managerProfileId) {
    await settleManager(event.managerProfileId, now, event);
    return;
  }
  const { data: pendingSettlements, errors: settlementErrors } =
    await client.models.DailySettlement.listDailySettlementsByStatusAndDate({ status: "planned" });
  if (settlementErrors?.length) {
    throw new Error(settlementErrors[0]?.message ?? "Could not load retryable daily settlements.");
  }
  for (const settlement of pendingSettlements) {
    if (settlement.status === "planned") {
      const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
        id: String(settlement.managerProfileId),
      });
      if (profileErrors?.length) {
        throw new Error(profileErrors[0]?.message ?? "Could not check the settlement marker.");
      }
      if (profile?.lastProcessedGmtDate === settlement.gmtDate) {
        const marked = await client.models.DailySettlement.update({
          id: String(settlement.id),
          status: "completed",
          expiresAt: Math.floor(
            Date.UTC(
              Number(String(settlement.gmtDate).slice(0, 4)),
              Number(String(settlement.gmtDate).slice(5, 7)),
              1,
            ) / 1000,
          ),
        });
        if (marked.errors?.length) {
          throw new Error(
            marked.errors[0]?.message ?? "Could not close an already applied settlement.",
          );
        }
        continue;
      }
      await applySavedSettlement(
        String(settlement.managerProfileId),
        String(settlement.gmtDate),
        String(settlement.id),
        settlement.plan,
      );
    }
  }
  const { data: profiles, errors: profileErrors } = await client.models.ManagerProfile.list({
    filter: { isSquadInitialized: { eq: true } },
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not load initialized managers.");
  }
  const gmtDateStr = getGmtDayInfo(now).gmtDateStr;
  const profilesNeedingSettlement = profiles.filter(
    (profile) => profile.lastProcessedGmtDate !== gmtDateStr,
  );
  for (const profile of profilesNeedingSettlement) {
    await settleManager(String(profile.id), now, { trigger: "eod" });
  }
};
