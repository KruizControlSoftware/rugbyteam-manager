import { isClubOwner } from "../shared/club-owner";
import { onboardingPlayerCheck } from "../shared/onboarding-roster";
import type { OnboardingPlayer } from "../shared/onboarding-roster";
import { z } from "zod";
import {
  INITIAL_TEAM_SKILL_VALUE,
  TeamChemistryInputSchema,
  TeamSkillKeySchema,
  MAX_ACTIVE_PLAYERS,
  TOTAL_INITIAL_SQUAD_SIZE,
  calculateTeamSkillsPointsSpent,
  initialPlayerBalance,
  GENERATE_SQUAD_DRAFT,
} from "@rugbyteam-manager/schemas";
import {
  commit,
  fieldsForUpdate,
  guardDeletion,
  key,
  notDeleting,
  read,
  table,
  valueOf,
} from "../shared/onboarding-store";
import type { Row } from "../shared/onboarding-store";

const skillsDraft = z.object({
  kind: z.literal("chemistry"),
  revision: z.string().min(1).max(128),
  skills: TeamChemistryInputSchema,
  submitted: z.boolean().optional(),
});
const playerDraft = z.object({
  count: z.number().int().min(0).max(TOTAL_INITIAL_SQUAD_SIZE),
  editingId: z.string().nullable(),
  name: z.string().max(30),
  age: z.number().int(),
  position: z.number().int().nullable(),
  stats: z.record(z.string(), z.number()),
});
export const progressConflict =
  "ConditionalCheckFailed: Reload to check for changes in another window.";
type Progress = {
  id: string;
  owner: string;
  profile: Row;
  action: unknown;
  expectedDraft: string;
  nextDraft: unknown;
  loadRoster: () => Promise<Array<OnboardingPlayer>>;
};

function currentDraft(profile: Row) {
  return profile.onboardingPlayerDraft?.S ?? "null";
}

// Only the owner checked by the handler can request a transition. Repeat the ownership,
// phase and draft checks inside the transaction so a stale tab cannot undo a lock.
export async function saveProgress({
  id,
  owner,
  profile,
  action,
  expectedDraft,
  nextDraft,
  loadRoster,
}: Progress) {
  if (
    typeof nextDraft !== "string" ||
    nextDraft.length > 16_384 ||
    !["lock", "squad", "chemistry", "submit"].includes(String(action)) ||
    profile.deletionDate?.S ||
    profile.deletionStartedAt?.S ||
    profile.isSquadInitialized?.BOOL ||
    currentDraft(profile) === GENERATE_SQUAD_DRAFT
  ) {
    throw new Error(progressConflict);
  }
  const lock = action === "lock";
  const skills = action === "chemistry" || action === "submit";
  const locked = profile.isPlayersLocked?.BOOL === true;
  if (lock && (expectedDraft !== "null" || nextDraft !== "null")) {
    throw new Error(progressConflict);
  }
  if (lock && locked) {
    return true;
  }
  if (locked !== skills) {
    throw new Error(progressConflict);
  }
  const current = currentDraft(profile);
  if (!lock && current === nextDraft) {
    return true;
  }
  if (current !== expectedDraft) {
    throw new Error(progressConflict);
  }
  const now = new Date().toISOString();
  const changes: Row = { updatedAt: { S: now } };
  const count = Number(profile.rosterCount?.N ?? 0);
  let roster;
  if (lock || action === "submit") {
    roster = await loadRoster();
    if (
      roster.length !== TOTAL_INITIAL_SQUAD_SIZE ||
      new Set(roster.map((p) => p.id)).size !== TOTAL_INITIAL_SQUAD_SIZE ||
      roster.filter((p) => p.status === "active").length !== MAX_ACTIVE_PLAYERS ||
      roster.some(
        (p) =>
          !isClubOwner(id, p.owner) ||
          p.managerProfileId !== id ||
          (p.status !== "active" && p.status !== "youth"),
      ) ||
      (profile.rosterCount && count !== roster.length)
    ) {
      throw new Error(progressConflict);
    }
  }
  if (lock) {
    changes.isPlayersLocked = { BOOL: true };
  } else if (skills) {
    if (current !== "null" && skillsDraft.parse(JSON.parse(current)).submitted) {
      throw new Error(progressConflict);
    }
    const allocation = skillsDraft.parse(JSON.parse(nextDraft));
    if (
      (allocation.submitted === true) !== (action === "submit") ||
      TeamSkillKeySchema.options.some((k) => allocation.skills[k] < INITIAL_TEAM_SKILL_VALUE)
    ) {
      throw new Error(progressConflict);
    }
    if (allocation.submitted && roster) {
      const pool = roster.reduce((sum, p) => sum + initialPlayerBalance(p), 0);
      if (calculateTeamSkillsPointsSpent(allocation.skills) > pool) {
        throw new Error("Insufficient training points.");
      }
      const timestamps: Row = {};
      for (const field of TeamSkillKeySchema.options) {
        changes[field] = valueOf(allocation.skills[field]);
        timestamps[field] = { S: now };
      }
      changes.lastTrainedSkills = { M: timestamps };
    }
    changes.onboardingPlayerDraft = { S: nextDraft };
  } else {
    if (nextDraft !== "null") {
      const draft = playerDraft.parse(JSON.parse(nextDraft));
      if (profile.rosterCount && draft.count !== count) {
        throw new Error(progressConflict);
      }
    }
    changes.onboardingPlayerDraft = { S: nextDraft };
  }
  const update = fieldsForUpdate(changes);
  const values: Row = {
    ...update.ExpressionAttributeValues,
    ":owner": { S: owner },
    ":nullType": { S: "NULL" },
    ":no": { BOOL: false },
    ":phase": { BOOL: skills },
    ":previous": { S: expectedDraft },
  };
  const conditions = [
    "#owner = :owner",
    notDeleting,
    "attribute_not_exists(deletionStartedAt)",
    "isSquadInitialized = :no",
    skills
      ? "isPlayersLocked = :phase"
      : "(attribute_not_exists(isPlayersLocked) OR isPlayersLocked = :phase)",
    current === "null"
      ? "(attribute_not_exists(onboardingPlayerDraft) OR attribute_type(onboardingPlayerDraft, :nullType) OR onboardingPlayerDraft = :previous)"
      : "onboardingPlayerDraft = :previous",
  ];
  if (profile.rosterCount) {
    conditions.push("rosterCount = :count");
    values[":count"] = profile.rosterCount;
  } else {
    conditions.push("attribute_not_exists(rosterCount)");
  }
  try {
    await commit([
      guardDeletion(id),
      {
        Update: {
          TableName: table("ManagerProfile"),
          Key: key(id),
          ...update,
          ConditionExpression: conditions.join(" AND "),
          ExpressionAttributeNames: { ...update.ExpressionAttributeNames, "#owner": "owner" },
          ExpressionAttributeValues: values,
        },
      },
      ...(roster ?? []).map((p) => ({ ConditionCheck: onboardingPlayerCheck(p) })),
    ]);
  } catch (error) {
    const latest = await read("ManagerProfile", id);
    if (
      latest?.id?.S === id &&
      isClubOwner(id, latest.owner?.S) &&
      !latest.deletionStartedAt?.S &&
      !latest.isSquadInitialized?.BOOL &&
      !latest.deletionDate?.S &&
      (lock
        ? latest.isPlayersLocked?.BOOL
        : currentDraft(latest) === nextDraft && (latest.isPlayersLocked?.BOOL === true) === skills)
    ) {
      return true;
    }
    throw new Error(progressConflict, { cause: error });
  }
  return true;
}
