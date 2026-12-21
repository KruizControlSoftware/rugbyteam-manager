import { DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { LeagueStandingRowSchema } from "@rugbyteam-manager/schemas";
import type { LeagueStandingRow } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/delete-manager-profile";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3Client = new S3Client({});

const CONDITIONAL_PROFILE_UPDATE = `
  mutation ConditionalProfileUpdate(
    $input: UpdateManagerProfileInput!
    $condition: ModelManagerProfileConditionInput
  ) {
    updateManagerProfile(input: $input, condition: $condition) {
      id
      deletionDate
      deletionStartedAt
    }
  }
`;

const CONDITIONAL_DELETION_RUN_UPDATE = `
  mutation ConditionalDeletionRunUpdate(
    $input: UpdateProfileDeletionRunInput!
    $condition: ModelProfileDeletionRunConditionInput
  ) {
    updateProfileDeletionRun(input: $input, condition: $condition) {
      id
      cleanupLeaseToken
      cleanupLeaseUntilEpochSeconds
    }
  }
`;

const CONDITIONAL_PROFILE_REFERENCE_UPDATE = `
  mutation ConditionalProfileReferenceCleanup(
    $input: UpdateManagerProfileInput!
    $condition: ModelManagerProfileConditionInput
  ) {
    updateManagerProfile(input: $input, condition: $condition) {
      id
      dailyChallengeOpponentTeamId
      friendlyMatchClaimsJson
    }
  }
`;

// The lease outlives the cleanup Lambda's 300 second maximum runtime. A new
// invocation can take over only after the previous invocation must have ended.
const CLEANUP_LEASE_SECONDS = 330;

async function acquireCleanupLease(
  run: Schema["ProfileDeletionRun"]["type"],
  token: string,
): Promise<boolean> {
  if (run.cleanupLeaseToken === token) {
    return true;
  }
  const now = Math.floor(Date.now() / 1000);
  const result = await client.graphql({
    query: CONDITIONAL_DELETION_RUN_UPDATE,
    variables: {
      input: {
        id: String(run.id),
        cleanupLeaseToken: token,
        cleanupLeaseUntilEpochSeconds: now + CLEANUP_LEASE_SECONDS,
      },
      condition: {
        or: [
          { cleanupLeaseUntilEpochSeconds: { attributeExists: false } },
          { cleanupLeaseUntilEpochSeconds: { le: now } },
        ],
      },
    },
  });
  if (!("errors" in result) || !result.errors?.length) {
    return true;
  }
  const current = await client.models.ProfileDeletionRun.get({ id: String(run.id) });
  if (current.errors?.length) {
    throw new Error(current.errors[0]?.message ?? "Could not verify the deletion cleanup lease.");
  }
  return current.data?.cleanupLeaseToken === token;
}

async function releaseCleanupLease(runId: string, token: string): Promise<void> {
  const result = await client.graphql({
    query: CONDITIONAL_DELETION_RUN_UPDATE,
    variables: {
      input: {
        id: runId,
        cleanupLeaseToken: null,
        cleanupLeaseUntilEpochSeconds: null,
      },
      condition: { cleanupLeaseToken: { eq: token } },
    },
  });
  if ("errors" in result && result.errors?.length) {
    throw new Error(result.errors[0]?.message ?? "Could not release the deletion cleanup lease.");
  }
}

async function claimDeletionStart(
  managerProfileId: string,
  deletionDate: string,
): Promise<"started" | "busy" | "not-due"> {
  const nowEpochSeconds = Math.floor(Date.now() / 1000);
  const today = new Date().toISOString().slice(0, 10);
  const result = await client.graphql({
    query: CONDITIONAL_PROFILE_UPDATE,
    variables: {
      input: { id: managerProfileId, deletionStartedAt: new Date().toISOString() },
      condition: {
        and: [
          { deletionDate: { eq: deletionDate, le: today } },
          { deletionStartedAt: { attributeExists: false } },
          {
            or: [
              { avatarUpdateLeaseUntilEpochSeconds: { attributeExists: false } },
              { avatarUpdateLeaseUntilEpochSeconds: { eq: null } },
              { avatarUpdateLeaseUntilEpochSeconds: { le: nowEpochSeconds } },
            ],
          },
        ],
      },
    },
  });
  if (!("errors" in result) || !result.errors?.length) {
    return "started";
  }
  const current = await client.models.ManagerProfile.get({ id: managerProfileId });
  if (current.errors?.length) {
    throw new Error(current.errors[0]?.message ?? "Could not recheck the deletion claim.");
  }
  if (current.data?.deletionDate !== deletionDate) {
    return "not-due";
  }
  if (current.data.deletionStartedAt) {
    return "started";
  }
  if (
    typeof current.data.avatarUpdateLeaseUntilEpochSeconds === "number" &&
    current.data.avatarUpdateLeaseUntilEpochSeconds > nowEpochSeconds
  ) {
    return "busy";
  }
  throw new Error(
    result.errors?.[0]?.message ?? "Could not claim the due profile deletion for cleanup.",
  );
}

interface Page<T> {
  data: ReadonlyArray<T>;
  errors?: ReadonlyArray<{ message?: string }> | null;
  nextToken?: string | null;
}

interface FriendlyMatchCleanupClaim {
  slot: number;
  opponentTeamId: string;
  teamName: string;
  ranking: number;
  division: number;
  botControlled: boolean;
  seed: number;
  status: "claimed" | "played";
}

type ProfileReferenceCleanupInput = {
  id: string;
  dailyChallengeGmtDate?: string | null;
  dailyChallengeOpponentTeamId?: string | null;
  dailyChallengeOpponentName?: string | null;
  dailyChallengeOpponentDivision?: number | null;
  dailyChallengeOpponentBotControlled?: boolean | null;
  dailyChallengeOpponentRanking?: number | null;
  dailyChallengeSeed?: number | null;
  dailyChallengeStatus?: string | null;
  friendlyMatchClaimsJson?: string | null;
};

type ProfileReferenceCleanupCondition = {
  and?: Array<ProfileReferenceCleanupCondition>;
  dailyChallengeOpponentTeamId?: { eq?: string };
  friendlyMatchClaimsJson?: { attributeExists?: boolean; eq?: string | null };
};

async function forEachPage<T>(
  fetchPage: (nextToken?: string) => Promise<Page<T>>,
  processItems: (items: ReadonlyArray<T>) => Promise<void>,
  failureMessage: string,
): Promise<void> {
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await fetchPage(nextToken);
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? failureMessage);
    }
    await processItems(page.data);
    nextToken = page.nextToken ?? undefined;
    if (nextToken && seenTokens.has(nextToken)) {
      throw new Error("A deletion query returned a repeated continuation token.");
    }
    if (nextToken) {
      seenTokens.add(nextToken);
    }
  } while (nextToken);
}

async function deleteIds<T extends { id: string }>(
  items: ReadonlyArray<T>,
  remove: (id: string) => Promise<{ errors?: ReadonlyArray<{ message?: string }> | null }>,
  failureMessage: (id: string) => string,
): Promise<void> {
  for (let offset = 0; offset < items.length; offset += 10) {
    const batch = items.slice(offset, offset + 10);
    const results = await Promise.all(batch.map((item) => remove(String(item.id))));
    const failedIndex = results.findIndex((result) => result.errors?.length);
    if (failedIndex >= 0) {
      const id = String(batch[failedIndex]?.id);
      throw new Error(results[failedIndex]?.errors?.[0]?.message ?? failureMessage(id));
    }
  }
}

function getOwnerSub(owner: unknown): string {
  return String(owner ?? "").split("::", 1)[0] ?? "";
}

function parseArchiveStandings(value: unknown): Array<LeagueStandingRow> {
  let candidate: unknown = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value) as unknown;
    } catch {
      throw new Error("A season archive has malformed standings and cannot be safely cleaned.");
    }
  }
  const parsed = LeagueStandingRowSchema.array().safeParse(candidate);
  if (!parsed.success) {
    throw new Error("A season archive has invalid standings and cannot be safely cleaned.");
  }
  return parsed.data;
}

function isSafeAvatarKey(key: string, userSub: string): boolean {
  const parts = key.split("/");
  if (parts[0] !== "avatars" || !parts[1] || !parts.at(-1)) {
    return false;
  }
  // New uploads bind the object path to the user-pool subject. The exact legacy
  // key shape was only produced by the previous onboarding upload flow.
  return (
    (parts.length === 4 && parts[2] === userSub) ||
    (parts.length === 3 && parts[2] === "avatar-128.jpg")
  );
}

async function deleteMatchAndSimulation(matchId: string): Promise<void> {
  const { data: match, errors: matchErrors } = await client.models.Match.get({ id: matchId });
  if (matchErrors?.length) {
    throw new Error(matchErrors[0]?.message ?? `Could not inspect match ${matchId}.`);
  }
  if (match?.status === "live") {
    throw new Error(
      `Match ${matchId} is still live; profile cleanup must retry after it finishes.`,
    );
  }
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

  const { data: simulation, errors: simulationErrors } = await client.models.MatchSimulation.get({
    id: matchId,
  });
  if (simulationErrors?.length) {
    throw new Error(simulationErrors[0]?.message ?? `Could not read match simulation ${matchId}.`);
  }
  if (simulation) {
    const deletedSimulation = await client.models.MatchSimulation.delete({ id: matchId });
    if (deletedSimulation.errors?.length) {
      throw new Error(
        deletedSimulation.errors[0]?.message ?? `Could not delete match simulation ${matchId}.`,
      );
    }
  }
  const deletedMatch = await client.models.Match.delete({ id: matchId });
  if (deletedMatch.errors?.length) {
    throw new Error(deletedMatch.errors[0]?.message ?? `Could not delete match ${matchId}.`);
  }
}

async function deleteMatchesBySide(
  fetchPage: (nextToken?: string) => Promise<Page<Schema["Match"]["type"]>>,
  side: "home" | "away",
): Promise<void> {
  await forEachPage(
    fetchPage,
    async (matches) => {
      for (const match of matches) {
        await deleteMatchAndSimulation(String(match.id));
      }
    },
    `Could not load ${side}-side matches for the manager profile.`,
  );
}

async function deleteTeamMatches(managerProfileId: string): Promise<void> {
  await deleteMatchesBySide(
    (nextToken) =>
      client.models.Match.listMatchesByHomeTeamAndDate({ homeTeamId: managerProfileId, nextToken }),
    "home",
  );
  await deleteMatchesBySide(
    (nextToken) =>
      client.models.Match.listMatchesByAwayTeamAndDate({ awayTeamId: managerProfileId, nextToken }),
    "away",
  );
}

async function deleteProfileRows(managerProfileId: string): Promise<void> {
  await forEachPage(
    (nextToken) =>
      client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
        managerProfileId,
        nextToken,
      }),
    (rows) =>
      deleteIds(
        rows,
        (id) => client.models.TrainingSchedule.delete({ id }),
        (id) => `Could not delete training schedule ${id}.`,
      ),
    "Could not load the manager's training schedules.",
  );
  await forEachPage(
    (nextToken) =>
      client.models.TrainingOption.listTrainingOptionsByManagerProfileId({
        managerProfileId,
        nextToken,
      }),
    (rows) =>
      deleteIds(
        rows,
        (id) => client.models.TrainingOption.delete({ id }),
        (id) => `Could not delete training option ${id}.`,
      ),
    "Could not load the manager's training options.",
  );
  for (const status of ["planned", "completed"] as const) {
    await forEachPage(
      (nextToken) =>
        client.models.DailySettlement.listDailySettlementsByManagerAndStatus({
          managerProfileId,
          status,
          nextToken,
        }),
      (rows) =>
        deleteIds(
          rows,
          (id) => client.models.DailySettlement.delete({ id }),
          (id) => `Could not delete daily settlement ${id}.`,
        ),
      `Could not load ${status} daily settlements for the manager.`,
    );
    await forEachPage(
      (nextToken) =>
        client.models.WeeklyCycleRun.listWeeklyCycleRunsByManagerAndStatus({
          managerProfileId,
          status,
          nextToken,
        }),
      (rows) =>
        deleteIds(
          rows,
          (id) => client.models.WeeklyCycleRun.delete({ id }),
          (id) => `Could not delete weekly cycle journal ${id}.`,
        ),
      `Could not load ${status} weekly cycle journals for the manager.`,
    );
  }
  await forEachPage(
    (nextToken) =>
      client.models.Player.listPlayersByManagerProfileId({ managerProfileId, nextToken }),
    (rows) =>
      deleteIds(
        rows,
        (id) => client.models.Player.delete({ id }),
        (id) => `Could not delete player ${id}.`,
      ),
    "Could not load the manager's players.",
  );
  await forEachPage(
    (nextToken) =>
      client.models.MatchHistory.listMatchHistoryByManagerAndDate({ managerProfileId, nextToken }),
    (rows) =>
      deleteIds(
        rows,
        (id) => client.models.MatchHistory.delete({ id }),
        (id) => `Could not delete archived match history ${id}.`,
      ),
    "Could not load the manager's archived match history.",
  );
}

async function deleteTeamStandings(managerProfileId: string): Promise<void> {
  await forEachPage(
    (nextToken) =>
      client.models.LeagueStanding.listStandingsByTeamId({ teamId: managerProfileId, nextToken }),
    (rows) =>
      deleteIds(
        rows,
        (id) => client.models.LeagueStanding.delete({ id }),
        (id) => `Could not delete league standing ${id}.`,
      ),
    "Could not load the manager's league standings.",
  );
}

async function scrubChallengeReferences(deletedTeamId: string): Promise<void> {
  // These references are stored on other profiles rather than indexed as
  // separate records. Read and update one page at a time to keep cleanup
  // memory bounded, and fence each update on the exact claim values read.
  await forEachPage(
    (nextToken) => client.models.ManagerProfile.list({ nextToken }),
    async (profiles) => {
      for (const profile of profiles) {
        const profileId = String(profile.id);
        if (profileId === deletedTeamId) {
          continue;
        }
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const currentResult = await client.models.ManagerProfile.get({ id: profileId });
          if (currentResult.errors?.length) {
            throw new Error(
              currentResult.errors[0]?.message ?? "Could not inspect challenge references.",
            );
          }
          const current = currentResult.data;
          if (!current) {
            break;
          }

          const oldClaims =
            typeof current.friendlyMatchClaimsJson === "string"
              ? current.friendlyMatchClaimsJson
              : null;
          let nextClaims = oldClaims;
          if (oldClaims) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(oldClaims) as unknown;
            } catch {
              throw new Error("A friendly-match claim is malformed and cannot be safely cleaned.");
            }
            if (!Array.isArray(parsed)) {
              throw new Error("A friendly-match claim is invalid and cannot be safely cleaned.");
            }
            let changed = false;
            const sanitized: Array<FriendlyMatchCleanupClaim> = [];
            for (const item of parsed as Array<unknown>) {
              if (
                typeof item !== "object" ||
                item === null ||
                !("slot" in item) ||
                !("opponentTeamId" in item) ||
                !("teamName" in item) ||
                !("ranking" in item) ||
                !("division" in item) ||
                !("botControlled" in item) ||
                !("seed" in item) ||
                !("status" in item) ||
                typeof item.slot !== "number" ||
                typeof item.opponentTeamId !== "string" ||
                typeof item.teamName !== "string" ||
                typeof item.ranking !== "number" ||
                typeof item.division !== "number" ||
                typeof item.botControlled !== "boolean" ||
                typeof item.seed !== "number" ||
                (item.status !== "claimed" && item.status !== "played")
              ) {
                throw new Error("A friendly-match claim is invalid and cannot be safely cleaned.");
              }
              if (item.opponentTeamId !== deletedTeamId) {
                sanitized.push({
                  slot: item.slot,
                  opponentTeamId: item.opponentTeamId,
                  teamName: item.teamName,
                  ranking: item.ranking,
                  division: item.division,
                  botControlled: item.botControlled,
                  seed: item.seed,
                  status: item.status,
                });
                continue;
              }
              changed = true;
              sanitized.push({
                slot: item.slot,
                opponentTeamId: "__deleted_team__",
                teamName: "Unavailable team",
                ranking: item.ranking,
                division: item.division,
                botControlled: true,
                seed: item.seed,
                // Preserve the consumed weekly slot, but prevent a stale,
                // claimed opponent snapshot from starting another match.
                status: "played",
              });
            }
            if (changed) {
              nextClaims = JSON.stringify(sanitized);
            }
          }

          const hasDailyReference = current.dailyChallengeOpponentTeamId === deletedTeamId;
          if (!hasDailyReference && nextClaims === oldClaims) {
            break;
          }

          const input: ProfileReferenceCleanupInput = { id: profileId };
          const conditions: Array<ProfileReferenceCleanupCondition> = [];
          if (hasDailyReference) {
            Object.assign(input, {
              dailyChallengeGmtDate: null,
              dailyChallengeOpponentTeamId: null,
              dailyChallengeOpponentName: null,
              dailyChallengeOpponentDivision: null,
              dailyChallengeOpponentBotControlled: null,
              dailyChallengeOpponentRanking: null,
              dailyChallengeSeed: null,
              dailyChallengeStatus: null,
            });
            conditions.push({ dailyChallengeOpponentTeamId: { eq: deletedTeamId } });
          }
          if (nextClaims !== oldClaims) {
            input.friendlyMatchClaimsJson = nextClaims;
            conditions.push({ friendlyMatchClaimsJson: { eq: oldClaims } });
          }
          const result = await client.graphql({
            query: CONDITIONAL_PROFILE_REFERENCE_UPDATE,
            variables: {
              input,
              condition: { and: conditions },
            },
          });
          if (!("errors" in result) || !result.errors?.length) {
            break;
          }
          if (attempt === 3) {
            throw new Error(
              result.errors[0]?.message ?? "Could not remove a deleted team challenge reference.",
            );
          }
        }
      }
    },
    "Could not load challenge references for cleanup.",
  );
}

async function scrubSeasonArchives(managerProfileId: string): Promise<void> {
  await forEachPage(
    (nextToken) => client.models.SeasonArchive.list({ nextToken }),
    async (archives) => {
      for (const archive of archives) {
        const standings = parseArchiveStandings(archive.standings);
        const filtered = standings.filter((row) => row.teamId !== managerProfileId);
        if (filtered.length === standings.length) {
          continue;
        }
        const rerankedStandings = filtered.map((row, index) => ({ ...row, rank: index + 1 }));
        const updated = await client.models.SeasonArchive.update({
          id: String(archive.id),
          standings: JSON.stringify(rerankedStandings),
        });
        if (updated.errors?.length) {
          throw new Error(
            updated.errors[0]?.message ?? `Could not clean season archive ${String(archive.id)}.`,
          );
        }
      }
    },
    "Could not load season archives for cleanup.",
  );
}

export const handler = async (event: unknown): Promise<"completed" | "busy" | "not-due"> => {
  if (
    !event ||
    typeof event !== "object" ||
    !("internalCleanup" in event) ||
    event.internalCleanup !== true
  ) {
    throw new Error("This cleanup operation is internal to the monthly rollover.");
  }
  const rawId = "managerProfileId" in event ? event.managerProfileId : undefined;
  if (typeof rawId !== "string" || !rawId) {
    throw new Error("A manager profile id is required.");
  }
  const managerProfileId = rawId;
  const { data: profile, errors: profileErrors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (profileErrors?.length) {
    throw new Error(profileErrors[0]?.message ?? "Could not load the manager profile.");
  }
  const { data: existingRun, errors: runErrors } = await client.models.ProfileDeletionRun.get({
    id: managerProfileId,
  });
  if (runErrors?.length) {
    throw new Error(runErrors[0]?.message ?? "Could not load the profile deletion journal.");
  }
  if (existingRun && String(existingRun.managerProfileId) !== managerProfileId) {
    throw new Error("The profile deletion journal does not match this manager profile.");
  }

  const today = new Date().toISOString().slice(0, 10);
  if (profile) {
    if (!existingRun) {
      if (typeof profile.deletionDate !== "string" || profile.deletionDate > today) {
        return "not-due";
      }
      const start = await claimDeletionStart(managerProfileId, profile.deletionDate);
      if (start === "busy") {
        return "busy";
      }
      if (start === "not-due") {
        return "not-due";
      }
    }
  } else if (!existingRun) {
    return "not-due";
  }

  const owner = profile?.owner ?? existingRun?.owner;
  const ownerSub = getOwnerSub(owner);
  if (!ownerSub) {
    throw new Error("Could not verify the manager profile owner.");
  }
  let deletionRun = existingRun;
  const cleanupLeaseToken = crypto.randomUUID();
  if (!deletionRun) {
    const created = await client.models.ProfileDeletionRun.create({
      id: managerProfileId,
      owner: String(owner),
      ownerSub,
      managerProfileId,
      avatarKey: typeof profile?.avatarKey === "string" ? profile.avatarKey : null,
      avatarCleanupKey:
        typeof profile?.avatarCleanupKey === "string" ? profile.avatarCleanupKey : null,
      deletionDate: profile?.deletionDate ?? null,
      status: "deleting",
      cleanupLeaseToken,
      cleanupLeaseUntilEpochSeconds: Math.floor(Date.now() / 1000) + CLEANUP_LEASE_SECONDS,
    });
    if (created.errors?.length || !created.data) {
      const { data: recovered, errors: recoveredErrors } =
        await client.models.ProfileDeletionRun.get({ id: managerProfileId });
      if (recoveredErrors?.length || !recovered) {
        throw new Error(
          created.errors?.[0]?.message ?? "Could not start the profile deletion transaction.",
        );
      }
      deletionRun = recovered;
    } else {
      deletionRun = created.data;
    }
  }
  if (
    deletionRun.ownerSub !== ownerSub ||
    String(deletionRun.managerProfileId) !== managerProfileId ||
    getOwnerSub(deletionRun.owner) !== ownerSub
  ) {
    throw new Error("The profile deletion journal does not match this manager profile.");
  }

  if (!(await acquireCleanupLease(deletionRun, cleanupLeaseToken))) {
    return "busy";
  }

  try {
    const avatarKey = typeof deletionRun.avatarKey === "string" ? deletionRun.avatarKey : undefined;
    const avatarCleanupKey =
      typeof deletionRun.avatarCleanupKey === "string" ? deletionRun.avatarCleanupKey : undefined;
    const avatarKeysToDelete = [avatarKey, avatarCleanupKey].filter(
      (key): key is string => typeof key === "string",
    );
    for (const key of avatarKeysToDelete) {
      if (!isSafeAvatarKey(key, ownerSub)) {
        throw new Error("A saved avatar key is not owned by this manager and was not deleted.");
      }
    }

    // Remove the profile's matches while the profile row still exists. This
    // checks for live matches first and leaves the profile available to the
    // running match engine if cleanup must retry after that match completes.
    await deleteTeamMatches(managerProfileId);

    // The deletionStartedAt marker already fences ad-hoc challenge mutations.
    // The journal preserves retry authorization after this write barrier.
    // The daily challenge idempotency claim is stored on ManagerProfile, so this
    // deletion also removes that claim without a separate challenge-table sweep.
    if (profile) {
      const deletedProfile = await client.models.ManagerProfile.delete({ id: managerProfileId });
      if (deletedProfile.errors?.length) {
        throw new Error(
          deletedProfile.errors[0]?.message ?? "Could not delete the manager profile.",
        );
      }
    }

    await deleteProfileRows(managerProfileId);
    await deleteTeamStandings(managerProfileId);
    const deletedRanking = await client.models.GlobalRanking.delete({ id: managerProfileId });
    if (deletedRanking.errors?.length) {
      throw new Error(
        deletedRanking.errors[0]?.message ?? "Could not remove the team's global ranking.",
      );
    }
    await scrubChallengeReferences(managerProfileId);

    for (const key of new Set(avatarKeysToDelete)) {
      await s3Client.send(new DeleteObjectCommand({ Bucket: env.AVATAR_BUCKET_NAME, Key: key }));
    }

    // Remove archive references after the profile is gone so any archive written
    // by a rollover already in progress is included in this cleanup pass.
    await scrubSeasonArchives(managerProfileId);
    const deletedRun = await client.models.ProfileDeletionRun.delete({ id: managerProfileId });
    if (deletedRun.errors?.length) {
      throw new Error(
        deletedRun.errors[0]?.message ?? "Could not finish the profile deletion journal.",
      );
    }
    return "completed";
  } catch (error) {
    try {
      await releaseCleanupLease(managerProfileId, cleanupLeaseToken);
    } catch {
      // If the process cannot release the lease, it expires after the maximum
      // possible Lambda runtime and a later invocation can resume the journal.
    }
    throw error;
  }
};
