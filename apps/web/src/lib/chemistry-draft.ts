import {
  calculateTeamSkillsPointsSpent,
  INITIAL_TEAM_SKILL_VALUE,
  TEAM_SKILL_RULES,
  TeamChemistryInputSchema,
  TeamSkillKeySchema,
} from "@rugbyteam-manager/schemas";
import type { TeamChemistryInput, TeamSkillKey } from "@rugbyteam-manager/schemas";
import { z } from "zod";
import { readDraft, saveDraft } from "./onboarding-draft";
import { createDraftWriter, updateChemistryProfile } from "./squad-draft";

// GraphQL errors may arrive in the response or as a rejected request.
export function chemistryDraftFailure(error: unknown): "conflict" | "connection" | "failed" {
  const failure = error instanceof Error && error.cause ? error.cause : error;
  const errors =
    failure && typeof failure === "object" && "errors" in failure && Array.isArray(failure.errors)
      ? failure.errors
      : [failure];
  const messages = errors.map((entry: unknown) => {
    if (!entry || typeof entry !== "object") {
      return typeof entry === "string" ? entry : "";
    }
    const type = "errorType" in entry ? entry.errorType : "";
    const message = "message" in entry ? entry.message : "";
    return `${type} ${message}`;
  });
  if (
    messages.some((message) => /ConditionalCheckFailed|conditional request failed/i.test(message))
  ) {
    return "conflict";
  }
  const connectionError =
    /offline|network|failed to fetch|fetch failed|load failed|timed? ?out|internet connection/i;
  return messages.some((message) => connectionError.test(message)) ||
    globalThis.navigator?.onLine === false
    ? "connection"
    : "failed";
}

export const INITIAL_TEAM_SKILLS: TeamChemistryInput = {
  scrumCohesion: INITIAL_TEAM_SKILL_VALUE,
  lineoutSynchronisation: INITIAL_TEAM_SKILL_VALUE,
  halfbackLink: INITIAL_TEAM_SKILL_VALUE,
  defensiveLineChemistry: INITIAL_TEAM_SKILL_VALUE,
  setPieceRoutines: INITIAL_TEAM_SKILL_VALUE,
  phasePlayStructure: INITIAL_TEAM_SKILL_VALUE,
};

export function canIncreaseTeamSkill(
  skills: TeamChemistryInput,
  key: TeamSkillKey,
  remaining: number,
  levels: 1 | 5 = 1,
) {
  const rule = TEAM_SKILL_RULES[key];
  return skills[key] + levels <= rule.max && remaining >= levels * rule.pointCost;
}

export function canSpendTeamPoints(skills: TeamChemistryInput, remaining: number) {
  return TeamSkillKeySchema.options.some((key) => canIncreaseTeamSkill(skills, key, remaining));
}

const chemistryDraft = z.object({
  kind: z.literal("chemistry"),
  revision: z.string(),
  skills: TeamChemistryInputSchema,
  submitted: z.boolean().optional(),
});

// Only replay unsynced local edits against the exact server version they started from.
const pendingDraft = z.object({
  base: z.string().nullable(),
  revision: z.string(),
  skills: TeamChemistryInputSchema,
});

function localSkills(key: string, base: string | null) {
  const pending = readDraft(key, pendingDraft);
  if (pending) {
    return pending.base === base ? pending.skills : undefined;
  }
  // The old editor saved even an untouched zero form locally. Only migrate actual allocations.
  if (base === null) {
    const legacy = readDraft(key, TeamChemistryInputSchema);
    if (legacy && calculateTeamSkillsPointsSpent(legacy) > 0) {
      return legacy;
    }
  }
}

function parseServerDraft(raw: string) {
  try {
    return chemistryDraft.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

function snapshot(skills: TeamChemistryInput, submitted = false) {
  // A phone may reach the local dev server over HTTP, where randomUUID is unavailable.
  const revision = crypto.getRandomValues(new Uint32Array(4)).join("-");
  return { kind: "chemistry", revision, skills, submitted };
}

export function createChemistryDraft(id: string, raw: string | null, pool: number) {
  const key = "rugby:chemistry:" + id;
  const base = raw === "null" ? null : raw;
  const remote = base === null ? null : parseServerDraft(base);
  const pending = localSkills(key, base);
  // Submission freezes the allocation before player balances are cleared. A retry
  // may load a partially or fully depleted pool, which cannot price that allocation.
  const invalid =
    base !== null &&
    (!remote || (!remote.submitted && calculateTeamSkillsPointsSpent(remote.skills) > pool));
  const restoreLocal =
    !invalid && !remote?.submitted && pending && calculateTeamSkillsPointsSpent(pending) <= pool;
  const skills = { ...(restoreLocal ? pending : (remote?.skills ?? INITIAL_TEAM_SKILLS)) };
  // Upgrade unfinished zero-based drafts without changing the revision used for conditional writes.
  if (!remote?.submitted) {
    for (const skill of TeamSkillKeySchema.options) {
      skills[skill] = Math.max(skills[skill], INITIAL_TEAM_SKILLS[skill]);
    }
  }
  let latestRevision: string | undefined;
  const writer = createDraftWriter(id, base, async (profileId, previous, value) => {
    if (value === null) {
      throw new Error("Missing chemistry draft.");
    }
    await updateChemistryProfile(profileId, previous, { onboardingPlayerDraft: value });
    // Another edit may have arrived in flight. Only advance this tab's local copy.
    const cached = readDraft(key, pendingDraft);
    if (cached && cached.revision === latestRevision) {
      const saved = parseServerDraft(value);
      saveDraft(key, cached.revision === saved?.revision ? null : { ...cached, base: value });
    }
  });
  let submitted = remote?.submitted ? base : null;

  function stage(next: TeamChemistryInput) {
    if (invalid || submitted) {
      return;
    }
    const draft = snapshot(next);
    latestRevision = draft.revision;
    saveDraft(key, { base: writer.acknowledged(), revision: draft.revision, skills: next });
    // Save the free starting levels on reset. Clearing the field could revive an older local draft.
    writer.stage(JSON.stringify(draft));
  }

  return {
    skills,
    invalid,
    submitted: Boolean(submitted),
    restoreLocal: Boolean(restoreLocal),
    stage,
    flush: () => writer.flush(),
    async submit(allocation: TeamChemistryInput, timestamps: string) {
      if (invalid) {
        throw new Error("Cannot confirm an invalid chemistry draft.");
      }
      await writer.flush();
      // A retry must reuse the exact frozen revision, including legacy submissions.
      if (submitted) {
        return parseServerDraft(submitted)!.revision;
      }
      const frozen = snapshot(allocation, true);
      const token = JSON.stringify(frozen);
      await updateChemistryProfile(id, writer.acknowledged(), {
        ...allocation,
        lastTrainedSkills: timestamps,
        onboardingPlayerDraft: token,
      });
      submitted = token;
      return frozen.revision;
    },
    clearLocalAfterActivation() {
      saveDraft(key, null);
    },
  };
}
