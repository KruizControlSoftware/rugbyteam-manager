import { useState } from "react";
import {
  PLAYER_ATTRIBUTE_RULES,
  TEAM_SKILL_RULES,
  getGmtDayInfo,
} from "@rugbyteam-manager/schemas";
import type {
  PlayerTrainingBenefit,
  TeamSkillKey,
  //  TeamTrainingBenefit,
  TrainingOption,
  TrainingScheduleEntry,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import { client } from "@/lib/amplify";

type TeamSkillScores = Record<TeamSkillKey, number>;

interface DailyTrainingBannerProps {
  managerProfileId: string;
  lastProcessedGmtDate: string | null;
  teamSkills: TeamSkillScores;
  lastTrainedSkills: Record<string, string>;
  players: ReadonlyArray<VirtualPlayer>;
  playerExtrasMap: Record<
    string,
    {
      attributes: Record<string, string>;
      synergies: Record<string, string>;
      playerSynergies: Record<string, number>;
      managerAttunement: number;
    }
  >;
  trainingOptions: ReadonlyArray<TrainingOption>;
  scheduleEntries: ReadonlyArray<TrainingScheduleEntry>;
  onCompleted: () => void;
}

type BannerState = "idle" | "in_progress" | "success" | "error";

type NumericPlayerAttr = Exclude<
  keyof PlayerTrainingBenefit,
  "managerAttunement" | "playerSynergy" | "energyCost" | "moraleBoost"
>;

const NUMERIC_ATTR_KEYS: ReadonlyArray<NumericPlayerAttr> = [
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
];

const TEAM_SKILL_KEYS: ReadonlyArray<TeamSkillKey> = [
  "scrumCohesion",
  "lineoutSynchronisation",
  "halfbackLink",
  "defensiveLineChemistry",
  "setPieceRoutines",
  "phasePlayStructure",
];

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

const MS_PER_DAY = 86_400_000;
const OVERNIGHT_SLEEP_ENERGY_RECOVERY = 12;

function getElapsedGmtDays(lastProcessedGmtDate: string | null, todayGmtDate: string): number {
  if (!lastProcessedGmtDate) {
    return 1;
  }
  const lastMs = Date.parse(`${lastProcessedGmtDate}T00:00:00Z`);
  const todayMs = Date.parse(`${todayGmtDate}T00:00:00Z`);
  if (Number.isNaN(lastMs) || Number.isNaN(todayMs)) {
    return 1;
  }
  return Math.max(1, Math.round((todayMs - lastMs) / MS_PER_DAY));
}

export function DailyTrainingBanner({
  managerProfileId,
  lastProcessedGmtDate,
  teamSkills,
  lastTrainedSkills,
  players,
  playerExtrasMap,
  trainingOptions,
  scheduleEntries,
  onCompleted,
}: DailyTrainingBannerProps) {
  const { gmtDateStr, dayOfWeek } = getGmtDayInfo();
  const [status, setStatus] = useState<BannerState>("idle");
  const [dismissed, setDismissed] = useState(false);

  const needsProcessing =
    !dismissed && lastProcessedGmtDate !== gmtDateStr && status !== "idle"
      ? true
      : !dismissed && lastProcessedGmtDate !== gmtDateStr;

  if (!needsProcessing) {
    return null;
  }

  async function handleStartTraining() {
    setStatus("in_progress");
    try {
      const nowIso = new Date().toISOString();
      const totalDaysToProcess = getElapsedGmtDays(lastProcessedGmtDate, gmtDateStr);

      const optionMap = new Map(trainingOptions.map((o) => [o.id, o]));

      // Process all schedule entries covering days 1..dayOfWeek that haven't finished their due days yet
      const updatedTeamSkills: TeamSkillScores = { ...teamSkills };
      const updatedTeamTimestamps = { ...lastTrainedSkills };

      const playerAcc = new Map<
        string,
        {
          player: VirtualPlayer;
          attrTimestamps: Record<string, string>;
          synergyTimestamps: Record<string, string>;
          synergies: Record<string, number>;
          attunement: number;
          trainedDays: Set<number>;
        }
      >();

      // Step 1: Overnight sleep recovery for all elapsed nights before training starts
      const sleepEnergyGain = OVERNIGHT_SLEEP_ENERGY_RECOVERY * totalDaysToProcess;

      for (const p of players) {
        const extra = playerExtrasMap[p.id];
        playerAcc.set(p.id, {
          player: {
            ...p,
            energy: clamp(p.energy + sleepEnergyGain, 0, 100),
          },
          attrTimestamps: { ...(extra?.attributes ?? {}) },
          synergyTimestamps: { ...(extra?.synergies ?? {}) },
          synergies: { ...(extra?.playerSynergies ?? {}) },
          attunement: extra?.managerAttunement ?? 0,
          trainedDays: new Set<number>(),
        });
      }

      for (const entry of scheduleEntries) {
        if (entry.status === "completed") {
          continue;
        }
        const opt = optionMap.get(entry.trainingOptionId);
        if (!opt) {
          continue;
        }

        const endDay = entry.startDay + entry.durationDays - 1;
        const cappedDay = Math.min(dayOfWeek, endDay);
        if (cappedDay < entry.startDay) {
          continue;
        }

        const targetDaysCompleted = cappedDay - entry.startDay + 1;
        const newlyProcessedDays = Math.max(0, targetDaysCompleted - entry.daysCompleted);
        if (newlyProcessedDays === 0) {
          continue;
        }

        const isFinishingNow = targetDaysCompleted >= entry.durationDays;

        // Daily energy deduction per processed day
        const dailyEnergyCost = Math.max(
          1,
          Math.round((opt.playerBenefit.energyCost ?? 0) / opt.durationDays),
        );

        for (const pid of entry.participantIds) {
          const rec = playerAcc.get(pid);
          if (!rec) {
            continue;
          }
          for (let d = entry.startDay + entry.daysCompleted; d <= cappedDay; d += 1) {
            rec.trainedDays.add(d);
          }

          if (opt.playerBenefit.energyCost) {
            rec.player.energy = clamp(
              rec.player.energy - dailyEnergyCost * newlyProcessedDays,
              0,
              100,
            );
          }

          // Update all players (+6 energy for each day in the gap without training)
          for (const [id, rec] of playerAcc.entries()) {
            const restDays = Math.max(0, totalDaysToProcess - rec.trainedDays.size);
            if (restDays > 0) {
              rec.player.energy = clamp(rec.player.energy + 6 * restDays, 0, 100);
            }

            const { errors: pErr } = await client.models.Player.update({
              id,
              constitution: rec.player.constitution,
              strength: rec.player.strength,
              speed: rec.player.speed,
              agility: rec.player.agility,
              stamina: rec.player.stamina,
              handling: rec.player.handling,
              tackling: rec.player.tackling,
              rucking: rec.player.rucking,
              kicking: rec.player.kicking,
              vision: rec.player.vision,
              composure: rec.player.composure,
              discipline: rec.player.discipline,
              aggression: rec.player.aggression,
              energy: rec.player.energy,
              morale: rec.player.morale,
              managerAttunement: rec.attunement,
              playerSynergies: JSON.stringify(rec.synergies),
              lastTrainedAttributes: JSON.stringify(rec.attrTimestamps),
              lastTrainedSynergies: JSON.stringify(rec.synergyTimestamps),
            });
            if (pErr?.length) {
              throw new Error(pErr[0]?.message ?? "Player update failed.");
            }
          }

          if (isFinishingNow) {
            for (const attrKey of NUMERIC_ATTR_KEYS) {
              const delta = opt.playerBenefit[attrKey];
              if (typeof delta === "number" && delta !== 0) {
                const maxVal = attrKey === "aggression" ? 100 : PLAYER_ATTRIBUTE_RULES[attrKey].max;
                rec.player[attrKey] = clamp(rec.player[attrKey] + delta, 0, maxVal);
                if (delta > 0) {
                  rec.attrTimestamps[attrKey] = nowIso;
                }
              }
            }

            if (typeof opt.playerBenefit.moraleBoost === "number") {
              rec.player.morale = clamp(
                rec.player.morale + opt.playerBenefit.moraleBoost,
                -100,
                100,
              );
            }

            if (opt.playerBenefit.managerAttunement === 1) {
              rec.attunement = clamp(rec.attunement + 1, 0, 100);
            }

            if (opt.playerBenefit.playerSynergy === 1) {
              for (const teammateId of entry.participantIds) {
                if (teammateId === pid) {
                  continue;
                }
                rec.synergies[teammateId] = clamp((rec.synergies[teammateId] ?? 0) + 1, 0, 100);
                rec.synergyTimestamps[teammateId] = nowIso;
              }
            }
          }
        }

        if (isFinishingNow) {
          for (const key of TEAM_SKILL_KEYS) {
            const gain = opt.teamBenefit[key];
            if (typeof gain === "number" && gain > 0) {
              const rule = TEAM_SKILL_RULES[key];
              updatedTeamSkills[key] = clamp(updatedTeamSkills[key] + gain, rule.min, rule.max);
              updatedTeamTimestamps[key] = nowIso;
            }
          }
        }

        const { errors: schedErr } = await client.models.TrainingSchedule.update({
          id: entry.id,
          daysCompleted: targetDaysCompleted,
          status: isFinishingNow ? "completed" : "in_progress",
        });
        if (schedErr?.length) {
          throw new Error(schedErr[0]?.message ?? "Schedule update failed.");
        }
      }

      const { errors: profErr } = await client.models.ManagerProfile.update({
        id: managerProfileId,
        lastProcessedGmtDate: gmtDateStr,
        scrumCohesion: updatedTeamSkills.scrumCohesion,
        lineoutSynchronisation: updatedTeamSkills.lineoutSynchronisation,
        halfbackLink: updatedTeamSkills.halfbackLink,
        defensiveLineChemistry: updatedTeamSkills.defensiveLineChemistry,
        setPieceRoutines: updatedTeamSkills.setPieceRoutines,
        phasePlayStructure: updatedTeamSkills.phasePlayStructure,
        lastTrainedSkills: JSON.stringify(updatedTeamTimestamps),
      });
      if (profErr?.length) {
        throw new Error(profErr[0]?.message ?? "Profile update failed.");
      }

      setStatus("success");
      onCompleted();
      window.setTimeout(() => {
        setDismissed(true);
      }, 2000);
    } catch {
      setStatus("error");
    }
  }

  return (
    <div
      role="alert"
      className="sticky top-0 z-50 border-b border-amber-500/50 bg-amber-950/95 px-4 py-3 text-xs text-amber-100 shadow-lg backdrop-blur"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
        {status === "idle" && (
          <>
            <span>
              <strong>Daily Training Notice (0:00 GMT):</strong> It is necessary to start the
              training of that day, so that the results of the training can be added to the
              attributes/energy/morale/synergies of the players that participate in the training of
              that day.
            </span>
            <button
              type="button"
              onClick={() => {
                void handleStartTraining();
              }}
              className="shrink-0 rounded bg-amber-400 px-3 py-1 font-bold text-slate-950 underline hover:bg-amber-300"
            >
              Start training
            </button>
          </>
        )}

        {status === "in_progress" && (
          <span className="font-semibold text-amber-200">Training in progress...</span>
        )}

        {status === "success" && (
          <span className="font-semibold text-emerald-300">Training done successfully</span>
        )}

        {status === "error" && (
          <>
            <span className="font-semibold text-rose-300">
              Retry training; something went wrong...
            </span>
            <button
              type="button"
              onClick={() => {
                void handleStartTraining();
              }}
              className="shrink-0 rounded bg-rose-500 px-3 py-1 font-bold text-white underline hover:bg-rose-400"
            >
              Retry training
            </button>
          </>
        )}
      </div>
    </div>
  );
}
