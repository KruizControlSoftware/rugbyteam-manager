import { isClubOwner } from "../shared/club-owner";
import { isOwnedAvatarPath } from "../shared/avatar-path";
import { commitWithAlias, staleProfile } from "../shared/manager-alias";
import {
  fieldsForUpdate,
  key,
  notDeleting,
  read,
  scan,
  table,
  valueOf,
} from "../shared/onboarding-store";
import {
  GetObjectCommand,
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { maxAvatarBytes, normalizeAvatar } from "./avatar";
import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  KitColorSchema,
  normalizeKitColor,
  SupportedLanguageSchema,
  TeamOnboardingSchema,
} from "@rugbyteam-manager/schemas";
import {
  DashboardFieldSchema,
  draftColumn,
  draftConflict,
  parseDashboardDraft,
  ProfileDraftFields,
  publishedDraft,
} from "@rugbyteam-manager/schemas/dashboard-drafts";
import type { TeamOnboardingInput } from "@rugbyteam-manager/schemas";
import type { DraftColumn } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { env } from "$amplify/env/update-user-profile";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3Client = new S3Client({});

async function profileForEdit(id: string) {
  // AppSync can return just the username for an owner stored as sub::username.
  // Authenticate and condition every write on the exact value in DynamoDB.
  const [{ data, errors }, stored] = await Promise.all([
    client.models.ManagerProfile.get({ id }),
    read("ManagerProfile", id, ["id", "owner"]),
  ]);
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load the manager profile.");
  }
  if (!data || data.id !== id || stored?.id?.S !== id || !stored.owner?.S) {
    return;
  }
  return { ...data, owner: stored.owner.S };
}

const CONDITIONAL_PROFILE_UPDATE = `
  mutation ConditionalUserProfileUpdate(
    $input: UpdateManagerProfileInput!
    $condition: ModelManagerProfileConditionInput
  ) {
    updateManagerProfile(input: $input, condition: $condition) {
      id
      avatarKey
      avatarCleanupKey
      avatarUpdateLeaseToken
    }
  }
`;

type ConditionalProfileUpdateInput = {
  id: string;
  alias?: string;
  teamName?: string;
  nationality?: string;
  preferredLanguage?: string;
  jerseyColor?: string;
  shortsColor?: string;
  avatarCleanupKey?: string | null;
  avatarKey?: string;
  avatarUpdateLeaseToken?: string | null;
  avatarUpdateLeaseUntilEpochSeconds?: number | null;
} & Partial<Record<DraftColumn, string>>;

interface ProfileAvatarVersion {
  avatarKey: string | null;
  avatarCleanupKey: string | null;
}

const detailFields = [
  "teamName",
  "nationality",
  "preferredLanguage",
  "jerseyColor",
  "shortsColor",
] as const;
type DetailField = (typeof detailFields)[number];
type OriginalValue = { field: DetailField | DraftColumn; value: string | null };
type UpdateProfileHandler = Schema["updateUserProfile"]["functionHandler"];
type ProfileArguments = Parameters<UpdateProfileHandler>[0]["arguments"];
type DraftArguments = Parameters<Schema["saveDashboardDraft"]["functionHandler"]>[0]["arguments"];

// Check what the editor actually saw. Keep the raw stored value for the atomic
// condition, even when an older profile renders a missing kit colour as white.
function originalValues(
  args: ProfileArguments,
  updates: ConditionalProfileUpdateInput,
  profile: Pick<Schema["ManagerProfile"]["type"], "id" | DetailField | DraftColumn | "alias">,
) {
  const expected = {
    teamName: args.expectedTeamName,
    nationality: args.expectedNationality,
    preferredLanguage: args.expectedPreferredLanguage,
    jerseyColor: args.expectedJerseyColor,
    shortsColor: args.expectedShortsColor,
  };
  const originals: Array<OriginalValue> = [];
  for (const field of detailFields) {
    if (updates[field] === undefined) {
      continue;
    }
    const value = profile[field] ?? null;
    if (value !== null && typeof value !== "string") {
      throw new Error(staleProfile);
    }
    const displayed =
      field === "jerseyColor" || field === "shortsColor" ? normalizeKitColor(value) : value;
    // An acknowledged write whose response was lost can be repeated safely.
    // A client without a baseline may only submit the already stored value.
    if (
      displayed !== updates[field] &&
      (typeof expected[field] !== "string" || expected[field] !== displayed)
    ) {
      throw new Error(staleProfile);
    }
    originals.push({ field, value });
  }
  // Consume only the submitted fields, in the same write as their final values.
  const drafts = z
    .record(z.string(), z.string().max(16_384).nullable())
    .parse(typeof args.expectedDrafts === "string" ? JSON.parse(args.expectedDrafts) : {});
  for (const field of ProfileDraftFields) {
    if (updates[field] === undefined) {
      continue;
    }
    const column = draftColumn(field);
    const prior = drafts[field] ?? null;
    const marker = prior && publishedDraft(field, prior);
    const current = profile[column] ?? null;
    // A lost reply can leave the consumed marker and the requested value.
    if (current !== prior && !(current === marker && profile[field] === updates[field])) {
      throw new Error(draftConflict);
    }
    if (marker) {
      updates[column] = marker;
    }
    originals.push({ field: column, value: current });
  }
  return originals;
}

type ProfileCondition = {
  and?: Array<ProfileCondition>;
  or?: Array<ProfileCondition>;
  owner?: { eq: string };
  createdAt?: { eq: string };
  isSquadInitialized?: { eq: boolean };
  isPlayersLocked?: { eq: boolean };
  onboardingPlayerDraft?: { eq: string };
  lineupRevision?: { eq?: number; attributeExists?: boolean; attributeType?: "_null" };
  deletionDate?: { attributeExists?: boolean };
  deletionStartedAt?: { attributeExists?: boolean };
  avatarKey?: { attributeExists?: boolean; attributeType?: "_null"; eq?: string };
  avatarCleanupKey?: { attributeExists?: boolean; attributeType?: "_null"; eq?: string };
  avatarUpdateLeaseToken?: { attributeExists?: boolean; attributeType?: "_null"; eq?: string };
  avatarUpdateLeaseUntilEpochSeconds?: {
    attributeExists?: boolean;
    attributeType?: "_null";
    eq?: number;
    le?: number;
  };
} & Partial<
  Record<
    DetailField | DraftColumn | "alias",
    { attributeExists?: boolean; attributeType?: "_null"; eq?: string }
  >
>;

function fieldCondition(
  field: OriginalValue["field"] | "alias",
  value: string | null,
): ProfileCondition {
  return value === null
    ? {
        or: [{ [field]: { attributeExists: false } }, { [field]: { attributeType: "_null" } }],
      }
    : { [field]: { eq: value } };
}

async function saveDraft(
  args: {
    field: string;
    expectedCreatedAt: string;
    nextDraft: string;
    expectedDraft?: string | null;
    submittedSkills?: string;
  },
  profile: Pick<Schema["ManagerProfile"]["type"], "id" | DetailField | DraftColumn | "alias">,
  owner: string,
) {
  const field = DashboardFieldSchema.parse(args.field);
  const column = draftColumn(field);
  const expected = args.expectedDraft ?? null;
  const next = parseDashboardDraft(field, args.nextDraft);
  const conditions: Array<ProfileCondition> = [
    { owner: { eq: owner } },
    { createdAt: { eq: args.expectedCreatedAt } },
    { isSquadInitialized: { eq: !args.submittedSkills } },
    { deletionDate: { attributeExists: false } },
    { deletionStartedAt: { attributeExists: false } },
    // Repeating the identical operation after a lost reply is harmless.
    { or: [fieldCondition(column, expected), fieldCondition(column, args.nextDraft)] },
  ];
  if (args.submittedSkills) {
    conditions.push(
      { isPlayersLocked: { eq: true } },
      { onboardingPlayerDraft: { eq: args.submittedSkills } },
    );
  }
  if ("value" in next) {
    if (field === "lineup") {
      const version = Number(next.base);
      conditions.push(
        version === 0
          ? {
              or: [
                { lineupRevision: { eq: 0 } },
                { lineupRevision: { attributeExists: false } },
                { lineupRevision: { attributeType: "_null" } },
              ],
            }
          : { lineupRevision: { eq: version } },
      );
    } else {
      const previous = profile[field] ?? null;
      if (typeof previous !== "string" && previous !== null) {
        throw new Error(draftConflict);
      }
      const displayed =
        field === "jerseyColor" || field === "shortsColor" ? normalizeKitColor(previous) : previous;
      if (next.base !== displayed) {
        throw new Error(draftConflict);
      }
      conditions.push(fieldCondition(field, previous));
    }
  }
  await updateProfile({ id: profile.id, [column]: args.nextDraft }, { and: conditions });
  return true;
}

// Amplify can reject with a GraphQL response or return errors in the response.
function profileFailure(error: unknown): never {
  if (error && typeof error === "object" && "errors" in error && Array.isArray(error.errors)) {
    const failure = z
      .object({ errorType: z.string().nullish(), message: z.string().nullish() })
      .safeParse(error.errors[0]).data;
    if (
      /ConditionalCheckFailed|conditional request failed/i.test(
        `${failure?.errorType} ${failure?.message}`,
      )
    ) {
      throw new Error(staleProfile, { cause: error });
    }
    throw new Error(failure?.message ?? "Could not save the manager profile.", { cause: error });
  }
  throw error;
}

async function updateProfile(
  input: ConditionalProfileUpdateInput,
  condition: ProfileCondition,
): Promise<void> {
  let result;
  try {
    result = await client.graphql({
      query: CONDITIONAL_PROFILE_UPDATE,
      variables: { input, condition },
    });
  } catch (error) {
    profileFailure(error);
  }
  if ("errors" in result && result.errors?.length) {
    profileFailure(result);
  }
}

function versionCondition(version: ProfileAvatarVersion): ProfileCondition {
  return {
    and: [
      version.avatarKey === null
        ? {
            or: [
              { avatarKey: { attributeExists: false } },
              { avatarKey: { attributeType: "_null" } },
            ],
          }
        : { avatarKey: { eq: version.avatarKey } },
      version.avatarCleanupKey === null
        ? {
            or: [
              { avatarCleanupKey: { attributeExists: false } },
              { avatarCleanupKey: { attributeType: "_null" } },
            ],
          }
        : { avatarCleanupKey: { eq: version.avatarCleanupKey } },
    ],
  };
}

async function otherAvatarReferences(id: string, keys: Array<string | null>) {
  const result = new Set<string>();
  for await (const row of scan("ManagerProfile", ["id", "avatarKey", "avatarCleanupKey"])) {
    if (row.id?.S === id) {
      continue;
    }
    for (const avatar of [row.avatarKey?.S, row.avatarCleanupKey?.S]) {
      if (avatar && keys.includes(avatar)) {
        result.add(avatar);
      }
    }
  }
  return result;
}

// Commit all submitted fields together, including the avatar pointer if this
// request also copied a staged upload. On failure its cleanup marker survives.
async function saveDetails(
  updates: ConditionalProfileUpdateInput,
  originals: Array<OriginalValue>,
  leaseToken: string | undefined,
  previousAlias: string,
  owner: string,
  avatar?: ProfileAvatarVersion,
) {
  const { id, ...changes } = updates;
  if (changes.alias === undefined) {
    const conditions: Array<ProfileCondition> = [
      { owner: { eq: owner } },
      { deletionDate: { attributeExists: false } },
      { deletionStartedAt: { attributeExists: false } },
    ];
    if (leaseToken) {
      conditions.push({ avatarUpdateLeaseToken: { eq: leaseToken } });
    }
    for (const { field, value } of originals) {
      conditions.push(fieldCondition(field, value));
    }
    if (avatar) {
      conditions.push(versionCondition(avatar));
    }
    return updateProfile(updates, { and: conditions });
  }
  if (!leaseToken) {
    throw new Error(staleProfile);
  }
  const fields = Object.fromEntries(
    Object.entries(changes).map(([field, value]) => [field, valueOf(value)]),
  );
  const update = fieldsForUpdate({ ...fields, updatedAt: valueOf(new Date().toISOString()) });
  const conditions = [
    "#owner = :owner",
    "#alias = :previous",
    "avatarUpdateLeaseToken = :lease",
    notDeleting,
    "(attribute_not_exists(deletionStartedAt) OR attribute_type(deletionStartedAt, :nullType))",
  ];
  for (const { field, value } of originals) {
    // Only the fixed detailFields allowlist can contribute attribute names.
    const name = "#original_" + field;
    update.ExpressionAttributeNames[name] = field;
    if (value === null) {
      conditions.push(`(attribute_not_exists(${name}) OR attribute_type(${name}, :nullType))`);
    } else {
      const token = ":original_" + field;
      conditions.push(`${name} = ${token}`);
      update.ExpressionAttributeValues[token] = valueOf(value);
    }
  }
  if (avatar) {
    conditions.push("avatarCleanupKey = :pending");
    update.ExpressionAttributeValues[":pending"] = valueOf(avatar.avatarCleanupKey);
    if (avatar.avatarKey === null) {
      conditions.push("(attribute_not_exists(avatarKey) OR attribute_type(avatarKey, :nullType))");
    } else {
      conditions.push("avatarKey = :current");
      update.ExpressionAttributeValues[":current"] = valueOf(avatar.avatarKey);
    }
  }
  await commitWithAlias(
    [
      {
        Update: {
          TableName: table("ManagerProfile"),
          Key: key(id),
          UpdateExpression: update.UpdateExpression,
          ConditionExpression: conditions.join(" AND "),
          ExpressionAttributeNames: {
            ...update.ExpressionAttributeNames,
            "#owner": "owner",
            "#alias": "alias",
          },
          ExpressionAttributeValues: {
            ...update.ExpressionAttributeValues,
            ":owner": valueOf(owner),
            ":previous": valueOf(previousAlias),
            ":lease": valueOf(leaseToken),
            ":nullType": valueOf("NULL"),
          },
        },
      },
    ],
    id,
    changes.alias,
    previousAlias,
  );
}

export const handler = (async (event: {
  identity?: unknown;
  arguments: ProfileArguments & Partial<DraftArguments>;
}) => {
  const identity = event.identity;
  if (
    !identity ||
    typeof identity !== "object" ||
    !("sub" in identity) ||
    typeof identity.sub !== "string" ||
    !identity.sub
  ) {
    throw new Error("Unauthorized");
  }
  const userSub = identity.sub;
  const managerProfileId = event.arguments.managerProfileId;
  if (managerProfileId !== userSub) {
    throw new Error("Not authorized to update this manager profile.");
  }
  const stagedAvatarKey = event.arguments.avatarKey ? String(event.arguments.avatarKey) : undefined;
  if (stagedAvatarKey && !isOwnedAvatarPath(stagedAvatarKey, userSub, "avatar-staging")) {
    throw new Error("The selected avatar does not belong to the signed-in user.");
  }

  const detailsInput: Partial<
    Pick<TeamOnboardingInput, "alias" | "teamName" | "nationality" | "preferredLanguage">
  > = {};
  if (typeof event.arguments.alias === "string") {
    detailsInput.alias = event.arguments.alias;
  }
  if (typeof event.arguments.teamName === "string") {
    detailsInput.teamName = event.arguments.teamName.trim();
  }
  if (typeof event.arguments.nationality === "string") {
    detailsInput.nationality = event.arguments.nationality.toUpperCase();
  }
  if (typeof event.arguments.preferredLanguage === "string") {
    const parsedLanguage = SupportedLanguageSchema.safeParse(event.arguments.preferredLanguage);
    if (!parsedLanguage.success) {
      throw new Error("Select a supported profile language.");
    }
    detailsInput.preferredLanguage = parsedLanguage.data;
  }
  const jerseyColor =
    typeof event.arguments.jerseyColor === "string"
      ? normalizeKitColor(KitColorSchema.parse(event.arguments.jerseyColor))
      : undefined;
  const shortsColor =
    typeof event.arguments.shortsColor === "string"
      ? normalizeKitColor(KitColorSchema.parse(event.arguments.shortsColor))
      : undefined;
  const details = TeamOnboardingSchema.partial().parse(detailsInput);

  const initialProfile = await profileForEdit(managerProfileId);
  if (
    !initialProfile ||
    typeof initialProfile.alias !== "string" ||
    !isClubOwner(userSub, initialProfile.owner)
  ) {
    throw new Error("Not authorized to update this manager profile.");
  }
  if (initialProfile.deletionDate) {
    throw new Error("A profile scheduled for deletion cannot be updated.");
  }
  if (initialProfile.deletionStartedAt) {
    throw new Error("A profile whose deletion has started cannot be updated.");
  }
  if (typeof event.arguments.nextDraft === "string" && typeof event.arguments.field === "string") {
    let submittedSkills: string | undefined;
    if (!initialProfile.isSquadInitialized) {
      const raw = initialProfile.onboardingPlayerDraft;
      if (
        event.arguments.field !== "lineup" ||
        !initialProfile.isPlayersLocked ||
        typeof raw !== "string" ||
        !z
          .object({ kind: z.literal("chemistry"), submitted: z.literal(true) })
          .safeParse(JSON.parse(raw)).success
      ) {
        throw new Error("Please reload to check the squad.");
      }
      submittedSkills = raw;
    }
    const { expectedCreatedAt } = event.arguments;
    if (!expectedCreatedAt || expectedCreatedAt !== initialProfile.createdAt) {
      throw new Error(draftConflict);
    }
    return saveDraft(
      {
        expectedCreatedAt,
        submittedSkills,
        field: event.arguments.field,
        expectedDraft: z.string().max(16_384).nullish().parse(event.arguments.expectedDraft),
        nextDraft: event.arguments.nextDraft,
      },
      initialProfile,
      initialProfile.owner,
    );
  }

  const updates: ConditionalProfileUpdateInput = { id: managerProfileId };
  if (details.alias !== undefined) {
    updates.alias = details.alias.trim();
  }
  if (details.teamName !== undefined) {
    updates.teamName = details.teamName.trim();
  }
  if (details.nationality !== undefined) {
    updates.nationality = details.nationality.toUpperCase();
  }
  if (details.preferredLanguage !== undefined) {
    updates.preferredLanguage = details.preferredLanguage;
  }
  if (jerseyColor !== undefined) {
    updates.jerseyColor = jerseyColor;
  }
  if (shortsColor !== undefined) {
    updates.shortsColor = shortsColor;
  }

  // Independent detail edits need only a single conditional update. A pending
  // cleanup still goes through the lease so it can be resumed safely.
  if (!stagedAvatarKey && !updates.alias && !initialProfile.avatarCleanupKey) {
    const originals = originalValues(event.arguments, updates, initialProfile);
    if (originals.length) {
      await saveDetails(updates, originals, undefined, initialProfile.alias, initialProfile.owner);
    }
    return true;
  }

  // Serialize alias and avatar work. The lease is longer than this Lambda timeout.
  const leaseToken = crypto.randomUUID();
  const leaseUntil = Math.floor(Date.now() / 1000) + 120;
  const now = Math.floor(Date.now() / 1000);
  await updateProfile(
    {
      id: managerProfileId,
      avatarUpdateLeaseToken: leaseToken,
      avatarUpdateLeaseUntilEpochSeconds: leaseUntil,
    },
    {
      and: [
        { owner: { eq: initialProfile.owner } },
        { deletionDate: { attributeExists: false } },
        { deletionStartedAt: { attributeExists: false } },
        {
          or: [
            { avatarUpdateLeaseUntilEpochSeconds: { attributeExists: false } },
            { avatarUpdateLeaseUntilEpochSeconds: { attributeType: "_null" } },
            { avatarUpdateLeaseUntilEpochSeconds: { le: now } },
          ],
        },
      ],
    },
  );

  try {
    const profile = await profileForEdit(managerProfileId);
    if (
      !profile ||
      profile.avatarUpdateLeaseToken !== leaseToken ||
      typeof profile.alias !== "string" ||
      profile.owner !== initialProfile.owner ||
      profile.deletionDate ||
      profile.deletionStartedAt
    ) {
      throw new Error("The manager profile changed while it was being updated.");
    }

    const originals = originalValues(event.arguments, updates, profile);
    // A retry can find the requested alias already saved.
    if (
      details.alias !== undefined &&
      details.alias !== profile.alias &&
      event.arguments.expectedAlias !== profile.alias
    ) {
      throw new Error(staleProfile);
    }
    const permanentAvatarKey = stagedAvatarKey?.replace(/^avatar-staging\//, "avatars/");
    const currentAvatarKey = typeof profile.avatarKey === "string" ? profile.avatarKey : null;
    // The browser's previous pointer must match before any copy or cleanup.
    // A first upload, including onboarding, expects an empty pointer.
    if (
      permanentAvatarKey &&
      permanentAvatarKey !== currentAvatarKey &&
      (event.arguments.expectedAvatarKey ?? "") !== (currentAvatarKey ?? "")
    ) {
      throw new Error(staleProfile);
    }
    const currentCleanupKey =
      typeof profile.avatarCleanupKey === "string" ? profile.avatarCleanupKey : null;
    let references: Set<string> | undefined;
    const deleteIfUnreferenced = async (key: string) => {
      if (!isOwnedAvatarPath(key, userSub, "avatars")) {
        throw new Error("A saved avatar cleanup path does not belong to this manager.");
      }
      // Check for shared legacy files only when removing a permanent object.
      references ??= await otherAvatarReferences(managerProfileId, [
        currentCleanupKey,
        currentAvatarKey,
      ]);
      if (!references.has(key)) {
        await s3Client.send(new DeleteObjectCommand({ Bucket: env.AVATAR_BUCKET_NAME, Key: key }));
      }
    };
    const leaseCondition: ProfileCondition = {
      and: [
        { owner: { eq: profile.owner } },
        { avatarUpdateLeaseToken: { eq: leaseToken } },
        { deletionDate: { attributeExists: false } },
        { deletionStartedAt: { attributeExists: false } },
      ],
    };

    // Resume a previous deletion first. Keep its marker until S3 deletion has succeeded.
    if (currentCleanupKey && currentCleanupKey !== currentAvatarKey) {
      await deleteIfUnreferenced(currentCleanupKey);
      await updateProfile(
        { id: managerProfileId, avatarCleanupKey: null },
        {
          and: [
            leaseCondition,
            versionCondition({ avatarKey: currentAvatarKey, avatarCleanupKey: currentCleanupKey }),
          ],
        },
      );
    }

    if (stagedAvatarKey && permanentAvatarKey && permanentAvatarKey !== currentAvatarKey) {
      const source = await s3Client.send(
        new GetObjectCommand({
          Bucket: env.AVATAR_BUCKET_NAME,
          Key: stagedAvatarKey,
          // Inclusive end. One byte over the limit distinguishes large uploads.
          Range: "bytes=0-" + maxAvatarBytes,
        }),
      );
      if (!source.Body) {
        throw new Error("Please upload a valid small JPEG avatar.");
      }
      const jpeg = normalizeAvatar(await source.Body.transformToByteArray(), source.ContentType);
      // Record cleanup before writing so a failed pointer swap remains recoverable.
      await updateProfile(
        { id: managerProfileId, avatarCleanupKey: permanentAvatarKey },
        {
          and: [
            leaseCondition,
            versionCondition({ avatarKey: currentAvatarKey, avatarCleanupKey: null }),
          ],
        },
      );
      await s3Client.send(
        new PutObjectCommand({
          Bucket: env.AVATAR_BUCKET_NAME,
          Key: permanentAvatarKey,
          Body: jpeg,
          ContentType: "image/jpeg",
        }),
      );
      updates.avatarKey = permanentAvatarKey;
      updates.avatarCleanupKey = currentAvatarKey;
      await saveDetails(updates, originals, leaseToken, profile.alias, profile.owner, {
        avatarKey: currentAvatarKey,
        avatarCleanupKey: permanentAvatarKey,
      });
      try {
        await s3Client.send(
          new DeleteObjectCommand({ Bucket: env.AVATAR_BUCKET_NAME, Key: stagedAvatarKey }),
        );
      } catch {
        // S3 lifecycle expires unclaimed staging uploads after one day.
      }
      if (currentAvatarKey) {
        await deleteIfUnreferenced(currentAvatarKey);
      }
      await updateProfile(
        { id: managerProfileId, avatarCleanupKey: null },
        {
          and: [
            leaseCondition,
            versionCondition({ avatarKey: permanentAvatarKey, avatarCleanupKey: currentAvatarKey }),
          ],
        },
      );
    } else if (Object.keys(updates).length > 1) {
      await saveDetails(updates, originals, leaseToken, profile.alias, profile.owner);
    }
    return true;
  } finally {
    try {
      await updateProfile(
        {
          id: managerProfileId,
          avatarUpdateLeaseToken: null,
          avatarUpdateLeaseUntilEpochSeconds: null,
        },
        {
          and: [
            { owner: { eq: initialProfile.owner } },
            { avatarUpdateLeaseToken: { eq: leaseToken } },
          ],
        },
      );
    } catch {
      // Lease expires automatically; never mask the original update error.
    }
  }
}) satisfies UpdateProfileHandler;
