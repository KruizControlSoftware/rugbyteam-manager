import { Outlet, createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { getCurrentUser } from "aws-amplify/auth";
import {
  LastTrainedTimestampMapSchema,
  PlayerTrainingBenefitSchema,
  PositionGroupSchema,
  TeamTrainingBenefitSchema,
  TrainingOptionSchema,
  TrainingScheduleEntrySchema,
  VirtualPlayerSchema,
} from "@rugbyteam-manager/schemas";
import type {
  LastTrainedTimestampMap,
  PlayerTrainingBenefit,
  TeamSkillKey,
  TeamTrainingBenefit,
  TrainingOption,
  TrainingScheduleEntry,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import { z } from "zod";
import { client } from "@/lib/amplify";
import { DailyTrainingBanner } from "@/components/DailyTrainingBanner";

const NumberRecordSchema = z.record(z.string(), z.number());
const StringArraySchema = z.array(z.string());

function parseTimestampMap(raw: unknown): LastTrainedTimestampMap {
  const value = typeof raw === "string" ? safeJsonParse(raw) : raw;
  const parsed = LastTrainedTimestampMapSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

function parseNumberRecord(raw: unknown): Record<string, number> {
  const value = typeof raw === "string" ? safeJsonParse(raw) : raw;
  const parsed = NumberRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

function parseStringArray(raw: unknown): Array<string> {
  const value = typeof raw === "string" ? safeJsonParse(raw) : raw;
  const parsed = StringArraySchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

function parseTeamBenefit(raw: unknown): TeamTrainingBenefit {
  const value = typeof raw === "string" ? safeJsonParse(raw) : raw;
  const parsed = TeamTrainingBenefitSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

function parsePlayerBenefit(raw: unknown): PlayerTrainingBenefit {
  const value = typeof raw === "string" ? safeJsonParse(raw) : raw;
  const parsed = PlayerTrainingBenefitSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

function safeJsonParse(text: string): object | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

export const Route = createFileRoute("/_authenticated")({
  beforeLoad: async () => {
    try {
      const user = await getCurrentUser();
      return { user };
    } catch {
      throw redirect({ to: "/auth" });
    }
  },
  loader: async () => {
    const { data: profiles } = await client.models.ManagerProfile.list();
    const rawProfile = profiles[0];

    if (!rawProfile || !rawProfile.isSquadInitialized) {
      return { bannerData: null };
    }

    const profileId = String(rawProfile.id);
    const currentWeek = Number(rawProfile.currentWeek ?? 1);

    const teamSkills: Record<TeamSkillKey, number> = {
      scrumCohesion: Number(rawProfile.scrumCohesion ?? 0),
      lineoutSynchronisation: Number(rawProfile.lineoutSynchronisation ?? 0),
      halfbackLink: Number(rawProfile.halfbackLink ?? 0),
      defensiveLineChemistry: Number(rawProfile.defensiveLineChemistry ?? 0),
      setPieceRoutines: Number(rawProfile.setPieceRoutines ?? 0),
      phasePlayStructure: Number(rawProfile.phasePlayStructure ?? 0),
    };

    const [{ data: rawPlayers }, { data: rawOptions }, { data: rawSchedules }] = await Promise.all([
      client.models.Player.list(),
      client.models.TrainingOption.list(),
      client.models.TrainingSchedule.list(),
    ]);

    const players: Array<VirtualPlayer> = [];
    const playerExtrasMap: Record<
      string,
      {
        attributes: LastTrainedTimestampMap;
        synergies: LastTrainedTimestampMap;
        playerSynergies: Record<string, number>;
        managerAttunement: number;
      }
    > = {};

    for (const p of rawPlayers) {
      if (String(p.managerProfileId) !== profileId) {
        continue;
      }
      const id = String(p.id);
      const parsedGroup = PositionGroupSchema.safeParse(p.positionGroup);

      players.push(
        VirtualPlayerSchema.parse({
          id,
          name: String(p.name),
          status: p.status === "youth" ? "youth" : "active",
          positionGroup: parsedGroup.success ? parsedGroup.data : "Front Row",
          lineupSlot: typeof p.lineupSlot === "number" ? p.lineupSlot : null,
          age: Number(p.age ?? 18),
          constitution: Number(p.constitution ?? 60),
          height: Number(p.height ?? 0),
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
          energy: Number(p.energy ?? 100),
          morale: Number(p.morale ?? 0),
          availableTrainingPoints: Number(p.availableTrainingPoints ?? 0),
        }),
      );

      playerExtrasMap[id] = {
        attributes: parseTimestampMap(p.lastTrainedAttributes),
        synergies: parseTimestampMap(p.lastTrainedSynergies),
        playerSynergies: parseNumberRecord(p.playerSynergies),
        managerAttunement: Number(p.managerAttunement ?? 0),
      };
    }

    const trainingOptions: Array<TrainingOption> = rawOptions.flatMap((item) => {
      const parsed = TrainingOptionSchema.safeParse({
        id: String(item.id),
        name: String(item.name),
        description: String(item.description),
        level: item.level,
        eligible: item.eligible,
        maxParticipants: Number(item.maxParticipants ?? 1),
        durationDays: Number(item.durationDays ?? 1),
        trainingLanes: Number(item.trainingLanes ?? 1),
        teamBenefit: parseTeamBenefit(item.teamBenefit),
        playerBenefit: parsePlayerBenefit(item.playerBenefit),
        isActive: item.isActive ?? true,
      });
      return parsed.success ? [parsed.data] : [];
    });

    const scheduleEntries: Array<TrainingScheduleEntry> = rawSchedules.flatMap((item) => {
      if (String(item.managerProfileId) !== profileId) {
        return [];
      }
      if (Number(item.weekNumber ?? 1) !== currentWeek) {
        return [];
      }
      const parsed = TrainingScheduleEntrySchema.safeParse({
        id: String(item.id),
        managerProfileId: profileId,
        trainingOptionId: String(item.trainingOptionId),
        exerciseName: String(item.exerciseName),
        weekNumber: Number(item.weekNumber ?? 1),
        startDay: Number(item.startDay ?? 1),
        laneIndex: Number(item.laneIndex ?? 0),
        durationDays: Number(item.durationDays ?? 1),
        trainingLanes: Number(item.trainingLanes ?? 1),
        participantIds: parseStringArray(item.participantIds),
        daysCompleted: Number(item.daysCompleted ?? 0),
        status: item.status ?? "scheduled",
      });
      return parsed.success ? [parsed.data] : [];
    });

    return {
      bannerData: {
        managerProfileId: profileId,
        lastProcessedGmtDate: rawProfile.lastProcessedGmtDate
          ? String(rawProfile.lastProcessedGmtDate)
          : null,
        teamSkills,
        lastTrainedSkills: parseTimestampMap(rawProfile.lastTrainedSkills),
        players,
        playerExtrasMap,
        trainingOptions,
        scheduleEntries,
      },
    };
  },
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { bannerData } = Route.useLoaderData();
  const router = useRouter();

  return (
    <>
      {bannerData && (
        <DailyTrainingBanner
          managerProfileId={bannerData.managerProfileId}
          lastProcessedGmtDate={bannerData.lastProcessedGmtDate}
          teamSkills={bannerData.teamSkills}
          lastTrainedSkills={bannerData.lastTrainedSkills}
          players={bannerData.players}
          playerExtrasMap={bannerData.playerExtrasMap}
          trainingOptions={bannerData.trainingOptions}
          scheduleEntries={bannerData.scheduleEntries}
          onCompleted={() => {
            void router.invalidate();
          }}
        />
      )}
      <Outlet />
    </>
  );
}
