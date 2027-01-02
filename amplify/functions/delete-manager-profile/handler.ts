import { isClubOwner } from "../shared/club-owner";
import { readDeletionProfile } from "../shared/deletion-profile";
import type { DeletionProfile } from "../shared/deletion-profile";
import { deletionRunFields } from "../shared/deletion-fields";
import { isOwnedAvatarPath } from "../shared/avatar-path";
import { deleteMatchSessionData } from "../shared/match-cleanup";
import { requireScore } from "../shared/competition-job";
import { releaseAlias } from "../shared/manager-alias";
import { isLoginSubject, missingLogin, orphanDeletionDate } from "../shared/missing-login";
import { commit, key as rowKey, read, scan, table, valueOf } from "../shared/onboarding-store";
import {
  AdminDeleteUserCommand,
  CognitoIdentityProviderClient,
} from "@aws-sdk/client-cognito-identity-provider";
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
declare const process: { env: Record<string, string | undefined> };
const cognito = new CognitoIdentityProviderClient({});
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

// A journal can be the sole remaining authority after profile removal. Never
// derive the login to delete from an API username or the manager's alias.
async function readDeletionRun(id: string) {
  const row = await read("ProfileDeletionRun", id, deletionRunFields);
  if (!row) {
    return undefined;
  }
  const owner = row.owner?.S;
  const createdAt = row.createdAt?.S;
  if (
    row.id?.S !== id ||
    row.managerProfileId?.S !== id ||
    row.ownerSub?.S !== id ||
    !isClubOwner(id, owner) ||
    row.status?.S !== "deleting" ||
    !createdAt ||
    !Number.isFinite(Date.parse(createdAt))
  ) {
    throw new Error("Could not verify the deletion journal owner or status.");
  }
  return {
    id,
    owner,
    createdAt,
    deletionDate: row.deletionDate?.S,
    avatarKey: row.avatarKey?.S,
    avatarCleanupKey: row.avatarCleanupKey?.S,
    cleanupLeaseToken: row.cleanupLeaseToken?.S,
  };
}
type DeletionRun = NonNullable<Awaited<ReturnType<typeof readDeletionRun>>>;

async function acquireCleanupLease(run: DeletionRun, token: string): Promise<boolean> {
  if (run.cleanupLeaseToken === token) {
    return true;
  }
  const now = Math.floor(Date.now() / 1000);
  const result = await client.graphql({
    query: CONDITIONAL_DELETION_RUN_UPDATE,
    variables: {
      input: {
        id: run.id,
        cleanupLeaseToken: token,
        cleanupLeaseUntilEpochSeconds: now + CLEANUP_LEASE_SECONDS,
      },
      condition: {
        and: [
          { owner: { eq: run.owner } },
          { ownerSub: { eq: run.id } },
          { managerProfileId: { eq: run.id } },
          { createdAt: { eq: run.createdAt } },
          { status: { eq: "deleting" } },
          {
            or: [
              { cleanupLeaseUntilEpochSeconds: { attributeExists: false } },
              { cleanupLeaseUntilEpochSeconds: { attributeType: "_null" } },
              { cleanupLeaseUntilEpochSeconds: { le: now } },
            ],
          },
        ],
      },
    },
  });
  // A stale journal or an ambiguous reply must never authorize cleanup.
  const current = await readDeletionRun(run.id);
  if (
    current?.cleanupLeaseToken === token &&
    current.owner === run.owner &&
    current.createdAt === run.createdAt
  ) {
    return true;
  }
  if (
    "errors" in result &&
    result.errors?.some(
      (e) => !/ConditionalCheckFailed|conditional request failed/i.test(e.message),
    )
  ) {
    throw new Error("Could not verify the deletion cleanup lease.", { cause: result });
  }
  return false;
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
  profile: DeletionProfile,
): Promise<"started" | "busy" | "not-due"> {
  if (profile.deletionStartedAt) {
    // Resuming an irreversible claim must never create a new grace period.
    return "started";
  }
  // The caller has verified that the club key is the original owner's sub.
  const missing = await missingLogin(
    cognito,
    process.env.MANAGER_USER_POOL_ID ?? "",
    managerProfileId,
  );
  const now = new Date();
  const nowEpochSeconds = Math.floor(now.getTime() / 1000);
  const today = now.toISOString().slice(0, 10);
  if (profile.orphanedAt) {
    if (!missing) {
      throw new Error("Cannot verify orphaned club retirement. Cleanup paused.");
    }
    const confirmed = new Date(profile.orphanedAt);
    if (!Number.isFinite(confirmed.getTime()) || deletionDate < orphanDeletionDate(confirmed)) {
      throw new Error("Cannot verify the login removal date. Cleanup paused.");
    }
  }
  // A voluntary date can fall between external removal and the next daily
  // check. Mark the newly discovered orphan instead of claiming the club.
  const defer = missing && !profile.orphanedAt;
  const input = defer
    ? {
        id: managerProfileId,
        orphanedAt: now.toISOString(),
        deletionDate: orphanDeletionDate(now),
        deletionRevision: (profile.deletionRevision ?? 0) + 1,
      }
    : { id: managerProfileId, deletionStartedAt: now.toISOString() };
  const result = await client.graphql({
    query: CONDITIONAL_PROFILE_UPDATE,
    variables: {
      input,
      condition: {
        and: [
          { deletionDate: { eq: deletionDate, le: today } },
          { owner: { eq: profile.owner } },
          { createdAt: { eq: profile.createdAt } },
          profile.orphanedAt
            ? { orphanedAt: { eq: profile.orphanedAt } }
            : { orphanedAt: { attributeExists: false } },
          typeof profile.deletionRevision === "number"
            ? { deletionRevision: { eq: profile.deletionRevision } }
            : {
                or: [
                  { deletionRevision: { attributeExists: false } },
                  { deletionRevision: { attributeType: "_null" } },
                ],
              },
          { deletionStartedAt: { attributeExists: false } },
          {
            or: [
              { avatarUpdateLeaseUntilEpochSeconds: { attributeExists: false } },
              { avatarUpdateLeaseUntilEpochSeconds: { attributeType: "_null" } },
              { avatarUpdateLeaseUntilEpochSeconds: { le: nowEpochSeconds } },
            ],
          },
        ],
      },
    },
  });
  if (!("errors" in result) || !result.errors?.length) {
    return defer ? "not-due" : "started";
  }
  const current = await readDeletionProfile(managerProfileId, true);
  if (
    current?.deletionDate !== deletionDate ||
    current.createdAt !== profile.createdAt ||
    current.deletionRevision !== profile.deletionRevision
  ) {
    return "not-due";
  }
  if (current.deletionStartedAt) {
    return "started";
  }
  if (current.avatarUpdateLeaseUntilEpochSeconds > nowEpochSeconds) {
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
  // A side index can expose a fixture that the month index missed. Future
  // bookings can be cancelled, but a prior-season result must be preserved.
  const cancellable =
    match?.status === "scheduled" &&
    (match.seasonMonth ?? "") >= new Date().toISOString().slice(0, 7);
  if (match && !cancellable) {
    requireScore(match);
  }
  await deleteMatchSessionData(client, matchId, Boolean(match));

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
          status: { eq: status },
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
          status: { eq: status },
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

// Check references to files and challenges in one consistent, projected pass.
async function scrubProfileReferences(deletedTeamId: string, disposable: Set<string>) {
  for await (const profile of scan("ManagerProfile", [
    "id",
    "avatarKey",
    "avatarCleanupKey",
    "dailyChallengeOpponentTeamId",
    "friendlyMatchClaimsJson",
  ])) {
    const profileId = profile.id?.S;
    if (!profileId) {
      throw new Error("Cannot verify a manager reference.");
    }
    if (profileId === deletedTeamId) {
      continue;
    }
    for (const file of [profile.avatarKey?.S, profile.avatarCleanupKey?.S]) {
      if (file) {
        disposable.delete(file);
      }
    }
    if (
      profile.dailyChallengeOpponentTeamId?.S !== deletedTeamId &&
      !profile.friendlyMatchClaimsJson?.S
    ) {
      continue;
    }
    // A changed claim must be read again before conditionally editing it.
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
}

async function scrubSeasonArchives(managerProfileId: string) {
  // A consistent read includes archives just published by this rollover.
  // AWSJSON may be stored as JSON text or a native DynamoDB list.
  for await (const archive of scan("SeasonArchive", ["id", "standings"])) {
    const original = archive.standings;
    if (!archive.id?.S || !original) {
      throw new Error("Cannot verify season archive.");
    }
    const standings = parseArchiveStandings(
      original.S ??
        original.L?.map((row) =>
          Object.fromEntries(
            Object.entries(row.M ?? {}).map(([name, value]) => [
              name,
              value.S ?? value.BOOL ?? Number(value.N),
            ]),
          ),
        ),
    );
    let changed = false;
    const retained = standings.map((row) => {
      if (row.teamId === managerProfileId) {
        changed = true;
        return { ...row, teamId: "former-club-" + row.rank, teamName: "Former club", isBot: false };
      }
      if (
        row.isBot &&
        row.teamId.startsWith("initial-") &&
        row.teamId.includes("-" + managerProfileId + "-bot-")
      ) {
        changed = true;
        return { ...row, teamId: "archived-bot-" + row.rank };
      }
      return row;
    });
    if (!changed) {
      continue;
    }
    const replacement = original.L
      ? {
          L: retained.map((row) => ({
            M: Object.fromEntries(
              Object.entries(row).map(([field, value]) => [field, valueOf(value)]),
            ),
          })),
        }
      : valueOf(JSON.stringify(retained));
    // A concurrent cleanup must never restore a previously removed name.
    await commit([
      {
        Update: {
          TableName: table("SeasonArchive"),
          Key: rowKey(archive.id.S),
          UpdateExpression: "SET #rows = :next, updatedAt = :now",
          ConditionExpression: "#rows = :previous",
          ExpressionAttributeNames: { "#rows": "standings" },
          ExpressionAttributeValues: {
            ":previous": original,
            ":next": replacement,
            ":now": valueOf(new Date().toISOString()),
          },
        },
      },
    ]);
  }
}

function claimedRun(run: DeletionRun, token: string) {
  const { id, owner, createdAt } = run;
  return {
    TableName: table("ProfileDeletionRun"),
    Key: rowKey(id),
    ConditionExpression:
      "cleanupLeaseToken = :token AND managerProfileId = :id AND ownerSub = :sub AND #owner = :owner AND createdAt = :created AND #status = :deleting",
    ExpressionAttributeNames: { "#owner": "owner", "#status": "status" },
    ExpressionAttributeValues: {
      ":token": valueOf(token),
      ":id": valueOf(id),
      ":sub": valueOf(id),
      ":owner": valueOf(owner),
      ":created": valueOf(createdAt),
      ":deleting": valueOf("deleting"),
    },
  };
}

async function finishAccountDeletion(run: DeletionRun, token: string, pool: string) {
  const { id } = run;
  // A retry can follow a lost reply or a failed journal transaction. The old
  // subject is immutable, even if someone has already registered the email again.
  try {
    await cognito.send(new AdminDeleteUserCommand({ UserPoolId: pool, Username: id }));
  } catch (error) {
    if (!(error instanceof Error && error.name === "UserNotFoundException")) {
      throw error;
    }
  }

  // Registration and setup saves check both rows in their own transaction.
  // Exchange the journal for a draft-free marker without a gap. Its lifetime
  // exceeds the maximum lifetime of any previously issued user pool JWT.
  await commit([
    { Delete: claimedRun(run, token) },
    {
      Put: {
        TableName: table("ClubDraft"),
        Item: {
          ...rowKey(id),
          retired: valueOf(true),
          expiresAt: valueOf(Math.floor(Date.now() / 1000) + 48 * 60 * 60),
        },
      },
    },
  ]);
}

async function removeProfileAndAlias(profile: DeletionProfile, run: DeletionRun, token: string) {
  const { id, owner, alias, deletionStartedAt: started, createdAt, deletionRevision } = profile;
  if (!alias || !started || !profile.deletionDate) {
    throw new Error("Cannot verify the claimed manager profile.");
  }
  await commit([
    { ConditionCheck: claimedRun(run, token) },
    {
      Delete: {
        TableName: table("ManagerProfile"),
        Key: rowKey(id),
        ConditionExpression:
          "#owner = :owner AND #alias = :alias AND deletionStartedAt = :started AND createdAt = :created AND deletionDate = :date AND " +
          (deletionRevision === undefined
            ? "(attribute_not_exists(deletionRevision) OR attribute_type(deletionRevision, :nullType))"
            : "deletionRevision = :revision"),
        ExpressionAttributeNames: { "#owner": "owner", "#alias": "alias" },
        ExpressionAttributeValues: {
          ":owner": valueOf(owner),
          ":alias": valueOf(alias),
          ":started": valueOf(started),
          ":created": valueOf(createdAt),
          ":date": valueOf(profile.deletionDate),
          ...(deletionRevision === undefined
            ? { ":nullType": valueOf("NULL") }
            : { ":revision": valueOf(deletionRevision) }),
        },
      },
    },
    releaseAlias(id, alias),
  ]);
}

async function cleanUpClaimedProfile(deletionRun: DeletionRun, cleanupLeaseToken: string) {
  const managerProfileId = deletionRun.id;
  // Registration is fenced by this journal. Before touching any matches,
  // confirm the profile still carries the irreversible claim for this run.
  const profile = await readDeletionProfile(managerProfileId, true);
  if (
    profile &&
    (!profile.alias ||
      !profile.deletionStartedAt ||
      !profile.deletionDate ||
      profile.deletionDate > new Date().toISOString().slice(0, 10) ||
      (deletionRun.deletionDate && profile.deletionDate !== deletionRun.deletionDate) ||
      !(Date.parse(profile.createdAt) <= Date.parse(deletionRun.createdAt)) ||
      !(Date.parse(profile.deletionStartedAt) <= Date.parse(deletionRun.createdAt)))
  ) {
    throw new Error("Cannot verify the claimed manager profile.");
  }
  const pool = process.env.MANAGER_USER_POOL_ID;
  if (!pool) {
    throw new Error("The manager user pool is not configured.");
  }
  const { avatarKey, avatarCleanupKey } = deletionRun;
  const avatarKeysToDelete = [avatarKey, avatarCleanupKey].filter(
    (key): key is string => typeof key === "string",
  );
  for (const key of avatarKeysToDelete) {
    if (!isOwnedAvatarPath(key, managerProfileId, "avatars")) {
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
    await removeProfileAndAlias(profile, deletionRun, cleanupLeaseToken);
  }

  await deleteProfileRows(managerProfileId);
  await deleteTeamStandings(managerProfileId);
  const deletedRanking = await client.models.GlobalRanking.delete({ id: managerProfileId });
  if (deletedRanking.errors?.length) {
    throw new Error(
      deletedRanking.errors[0]?.message ?? "Could not remove the team's global ranking.",
    );
  }
  const disposable = new Set(avatarKeysToDelete);
  await scrubProfileReferences(managerProfileId, disposable);

  for (const key of disposable) {
    await s3Client.send(new DeleteObjectCommand({ Bucket: env.AVATAR_BUCKET_NAME, Key: key }));
  }

  // Remove archive references after the profile is gone so any archive written
  // by a rollover already in progress is included in this cleanup pass.
  await scrubSeasonArchives(managerProfileId);
  await finishAccountDeletion(deletionRun, cleanupLeaseToken, pool);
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
  if (!isLoginSubject(managerProfileId)) {
    throw new Error("Could not verify the manager profile owner.");
  }
  let deletionRun = await readDeletionRun(managerProfileId);
  const cleanupLeaseToken = crypto.randomUUID();
  if (!deletionRun) {
    const profile = await readDeletionProfile(managerProfileId, true);
    const today = new Date().toISOString().slice(0, 10);
    if (!profile?.deletionDate || profile.deletionDate > today) {
      return "not-due";
    }
    const start = await claimDeletionStart(managerProfileId, profile.deletionDate, profile);
    if (start !== "started") {
      return start;
    }
    // Avatar changes may finish just before the claim. Capture the latest
    // values only after the claim has fenced further changes.
    const claimed = await readDeletionProfile(managerProfileId, true);
    if (
      !claimed?.deletionStartedAt ||
      claimed.createdAt !== profile.createdAt ||
      claimed.deletionDate !== profile.deletionDate ||
      claimed.deletionRevision !== profile.deletionRevision
    ) {
      throw new Error("Could not verify the claimed manager profile.");
    }
    const created = await client.models.ProfileDeletionRun.create({
      id: managerProfileId,
      owner: claimed.owner,
      ownerSub: managerProfileId,
      managerProfileId,
      avatarKey: claimed.avatarKey ?? null,
      avatarCleanupKey: claimed.avatarCleanupKey ?? null,
      deletionDate: claimed.deletionDate,
      status: "deleting",
      cleanupLeaseToken,
      cleanupLeaseUntilEpochSeconds: Math.floor(Date.now() / 1000) + CLEANUP_LEASE_SECONDS,
    });
    deletionRun = await readDeletionRun(managerProfileId);
    if (!deletionRun) {
      throw new Error(
        created.errors?.[0]?.message ?? "Could not start the profile deletion transaction.",
      );
    }
  }

  if (!(await acquireCleanupLease(deletionRun, cleanupLeaseToken))) {
    return "busy";
  }

  try {
    await cleanUpClaimedProfile(deletionRun, cleanupLeaseToken);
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
