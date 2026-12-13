import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  LastTrainedTimestampMapSchema,
  SynergyScoreMapSchema,
  evaluatePlayerNeglectDecay,
  evaluateTeamSkillDecay,
  getGmtDayInfo,
} from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/daily-neglect-decay";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

function parseTimestamps(raw: unknown): Record<string, string> {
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

function parseSynergies(raw: unknown): Record<string, number> {
  if (typeof raw === "string") {
    try {
      const parsed = SynergyScoreMapSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }
  const parsed = SynergyScoreMapSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

/**
 * Reusable neglect decay processor for a single club/manager.
 * Can be called directly after processing a match result in the future.
 */
export async function runNeglectDecayForManager(
  managerProfileId: string,
  now: Date = new Date(),
): Promise<void> {
  const { gmtDateStr } = getGmtDayInfo(now);
  const { data: profile } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });

  if (!profile || !profile.isSquadInitialized) {
    return;
  }
  if (profile.lastDecayCheckedGmtDate === gmtDateStr) {
    return;
  }

  const teamDecay = evaluateTeamSkillDecay(
    {
      scrumCohesion: Number(profile.scrumCohesion ?? 0),
      lineoutSynchronisation: Number(profile.lineoutSynchronisation ?? 0),
      halfbackLink: Number(profile.halfbackLink ?? 0),
      defensiveLineChemistry: Number(profile.defensiveLineChemistry ?? 0),
      setPieceRoutines: Number(profile.setPieceRoutines ?? 0),
      phasePlayStructure: Number(profile.phasePlayStructure ?? 0),
    },
    parseTimestamps(profile.lastTrainedSkills),
    now,
  );

  await client.models.ManagerProfile.update({
    id: managerProfileId,
    ...teamDecay.updatedSkills,
    lastDecayCheckedGmtDate: gmtDateStr,
  });

  const { data: allPlayers } = await client.models.Player.list();
  const teamPlayers = allPlayers.filter((p) => String(p.managerProfileId) === managerProfileId);

  for (const player of teamPlayers) {
    const playerDecay = evaluatePlayerNeglectDecay(
      {
        constitution: Number(player.constitution ?? 0),
        strength: Number(player.strength ?? 0),
        speed: Number(player.speed ?? 0),
        agility: Number(player.agility ?? 0),
        stamina: Number(player.stamina ?? 0),
        handling: Number(player.handling ?? 0),
        tackling: Number(player.tackling ?? 0),
        rucking: Number(player.rucking ?? 0),
        kicking: Number(player.kicking ?? 0),
        vision: Number(player.vision ?? 0),
        composure: Number(player.composure ?? 0),
        discipline: Number(player.discipline ?? 0),
      },
      parseTimestamps(player.lastTrainedAttributes),
      parseSynergies(player.playerSynergies),
      parseTimestamps(player.lastTrainedSynergies),
      now,
    );

    if (playerDecay.hasChanges) {
      await client.models.Player.update({
        id: String(player.id),
        ...playerDecay.updatedAttributes,
        playerSynergies: JSON.stringify(playerDecay.updatedSynergies),
      });
    }
  }
}

export const handler = async (): Promise<void> => {
  const now = new Date();
  const { data: profiles } = await client.models.ManagerProfile.list();

  for (const profile of profiles) {
    if (!profile.isSquadInitialized) {
      continue;
    }
    await runNeglectDecayForManager(String(profile.id), now);
  }
};
