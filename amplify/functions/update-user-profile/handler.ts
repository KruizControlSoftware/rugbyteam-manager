import { CopyObjectCommand, DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  KitColorSchema,
  normalizeKitColor,
  SupportedLanguageSchema,
  TeamOnboardingSchema,
} from "@rugbyteam-manager/schemas";
import type { TeamOnboardingInput } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/update-user-profile";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const s3Client = new S3Client({});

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
};

interface ProfileAvatarVersion {
  avatarKey: string | null;
  avatarCleanupKey: string | null;
}

type ProfileCondition = {
  and?: Array<ProfileCondition>;
  or?: Array<ProfileCondition>;
  deletionDate?: { attributeExists?: boolean };
  deletionStartedAt?: { attributeExists?: boolean };
  avatarKey?: { attributeExists?: boolean; eq?: string | null };
  avatarCleanupKey?: { attributeExists?: boolean; eq?: string | null };
  avatarUpdateLeaseToken?: { attributeExists?: boolean; eq?: string | null };
  avatarUpdateLeaseUntilEpochSeconds?: {
    attributeExists?: boolean;
    eq?: number | null;
    le?: number;
  };
};

async function updateProfile(
  input: ConditionalProfileUpdateInput,
  condition: ProfileCondition,
): Promise<void> {
  const result = await client.graphql({
    query: CONDITIONAL_PROFILE_UPDATE,
    variables: { input, condition },
  });
  if ("errors" in result && result.errors?.length) {
    throw new Error(result.errors[0]?.message ?? "Could not save the manager profile.");
  }
}

function versionCondition(version: ProfileAvatarVersion): ProfileCondition {
  return {
    and: [
      version.avatarKey === null
        ? { or: [{ avatarKey: { attributeExists: false } }, { avatarKey: { eq: null } }] }
        : { avatarKey: { eq: version.avatarKey } },
      version.avatarCleanupKey === null
        ? {
            or: [
              { avatarCleanupKey: { attributeExists: false } },
              { avatarCleanupKey: { eq: null } },
            ],
          }
        : { avatarCleanupKey: { eq: version.avatarCleanupKey } },
    ],
  };
}

function isOwnedAvatarPath(
  key: string,
  userSub: string,
  prefix: "avatars" | "avatar-staging",
): boolean {
  const parts = key.split("/");
  return (
    parts.length === 4 &&
    parts[0] === prefix &&
    parts[1] !== "" &&
    parts[2] === userSub &&
    /^avatar-[A-Za-z0-9-]+\.jpg$/.test(parts[3] ?? "")
  );
}

interface ProfileAliasAvatar {
  id: string;
  alias: string;
  avatarKey?: string | null;
}

async function getAllProfiles(): Promise<ReadonlyArray<ProfileAliasAvatar>> {
  const result: Array<ProfileAliasAvatar> = [];
  let nextToken: string | undefined;
  const seenTokens = new Set<string>();
  do {
    const page = await client.models.ManagerProfile.list({ nextToken });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not verify profile details.");
    }
    for (const item of page.data) {
      result.push({
        id: String(item.id),
        alias: String(item.alias),
        avatarKey: typeof item.avatarKey === "string" ? item.avatarKey : null,
      });
    }
    nextToken = page.nextToken ?? undefined;
    if (nextToken && seenTokens.has(nextToken)) {
      throw new Error("Manager profile query returned a repeated continuation token.");
    }
    if (nextToken) {
      seenTokens.add(nextToken);
    }
  } while (nextToken);
  return result;
}

export const handler: Schema["updateUserProfile"]["functionHandler"] = async (event) => {
  const identity = event.identity;
  if (!identity || !("sub" in identity) || typeof identity.sub !== "string") {
    throw new Error("Unauthorized");
  }
  const userSub = identity.sub;
  const managerProfileId = String(event.arguments.managerProfileId);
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
    detailsInput.teamName = event.arguments.teamName;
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

  const { data: initialProfile, errors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load the manager profile.");
  }
  if (
    !initialProfile ||
    !(
      initialProfile.owner === userSub ||
      String(initialProfile.owner ?? "").startsWith(`${userSub}::`)
    )
  ) {
    throw new Error("Not authorized to update this manager profile.");
  }
  if (initialProfile.deletionDate) {
    throw new Error("A profile scheduled for deletion cannot be updated.");
  }
  if (initialProfile.deletionStartedAt) {
    throw new Error("A profile whose deletion has started cannot be updated.");
  }

  // Serialize profile edits. The lease is longer than this Lambda timeout, so a timed-out
  // invocation becomes retryable after expiry. Every write below is fenced by this token.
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
        { deletionDate: { attributeExists: false } },
        { deletionStartedAt: { attributeExists: false } },
        {
          or: [
            { avatarUpdateLeaseUntilEpochSeconds: { attributeExists: false } },
            { avatarUpdateLeaseUntilEpochSeconds: { eq: null } },
            { avatarUpdateLeaseUntilEpochSeconds: { le: now } },
          ],
        },
      ],
    },
  );

  try {
    const { data: profile, errors: rereadErrors } = await client.models.ManagerProfile.get({
      id: managerProfileId,
    });
    if (rereadErrors?.length) {
      throw new Error(rereadErrors[0]?.message ?? "Could not reload the manager profile.");
    }
    if (
      !profile ||
      profile.avatarUpdateLeaseToken !== leaseToken ||
      profile.deletionDate ||
      profile.deletionStartedAt
    ) {
      throw new Error("The manager profile changed while it was being updated.");
    }

    const permanentAvatarKey = stagedAvatarKey?.replace(/^avatar-staging\//, "avatars/");
    const currentAvatarKey = typeof profile.avatarKey === "string" ? profile.avatarKey : null;
    const currentCleanupKey =
      typeof profile.avatarCleanupKey === "string" ? profile.avatarCleanupKey : null;
    const profiles =
      stagedAvatarKey || details.alias || currentCleanupKey ? await getAllProfiles() : [];
    if (details.alias) {
      const normalizedAlias = details.alias.trim().toLowerCase();
      if (
        profiles.some(
          (candidate) =>
            candidate.id !== managerProfileId &&
            candidate.alias.trim().toLowerCase() === normalizedAlias,
        )
      ) {
        throw new Error("That manager alias is already taken. Please choose another.");
      }
    }

    const isReferencedByAnotherProfile = (key: string) =>
      profiles.some(
        (candidate) => candidate.id !== managerProfileId && candidate.avatarKey === key,
      );
    const deleteIfUnreferenced = async (key: string) => {
      if (!isOwnedAvatarPath(key, userSub, "avatars")) {
        throw new Error("A saved avatar cleanup path does not belong to this manager.");
      }
      if (!isReferencedByAnotherProfile(key)) {
        await s3Client.send(new DeleteObjectCommand({ Bucket: env.AVATAR_BUCKET_NAME, Key: key }));
      }
    };
    const leaseCondition: ProfileCondition = {
      and: [
        { avatarUpdateLeaseToken: { eq: leaseToken } },
        { deletionDate: { attributeExists: false } },
        { deletionStartedAt: { attributeExists: false } },
      ],
    };

    // Resume a previous deletion first. Keep its marker until S3 deletion has succeeded.
    if (currentCleanupKey) {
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

    if (stagedAvatarKey && permanentAvatarKey && permanentAvatarKey !== currentAvatarKey) {
      // Record the destination as cleanup work before copying. A retry or account deletion can
      // then remove it even if the pointer swap fails after the S3 copy succeeds.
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
        new CopyObjectCommand({
          Bucket: env.AVATAR_BUCKET_NAME,
          Key: permanentAvatarKey,
          CopySource: `${env.AVATAR_BUCKET_NAME}/${stagedAvatarKey.split("/").map(encodeURIComponent).join("/")}`,
          MetadataDirective: "COPY",
        }),
      );
      updates.avatarKey = permanentAvatarKey;
      updates.avatarCleanupKey = currentAvatarKey;
      await updateProfile(updates, {
        and: [
          leaseCondition,
          versionCondition({ avatarKey: currentAvatarKey, avatarCleanupKey: permanentAvatarKey }),
        ],
      });
      try {
        await s3Client.send(
          new DeleteObjectCommand({ Bucket: env.AVATAR_BUCKET_NAME, Key: stagedAvatarKey }),
        );
      } catch {
        // S3 lifecycle expires unclaimed staging uploads after one day.
      }
      if (currentAvatarKey && !isReferencedByAnotherProfile(currentAvatarKey)) {
        await s3Client.send(
          new DeleteObjectCommand({ Bucket: env.AVATAR_BUCKET_NAME, Key: currentAvatarKey }),
        );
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
      await updateProfile(updates, {
        and: [leaseCondition, { deletionDate: { attributeExists: false } }],
      });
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
        { avatarUpdateLeaseToken: { eq: leaseToken } },
      );
    } catch {
      // Lease expires automatically; never mask the original update error.
    }
  }
};
