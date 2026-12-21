import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { MatchTimeGmtSchema } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/update-preferred-match-time";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

export const handler: Schema["updatePreferredMatchTime"]["functionHandler"] = async (event) => {
  const rawId = event.arguments.managerProfileId;
  if (typeof rawId !== "string" || rawId.length === 0) {
    throw new Error("managerProfileId is required.");
  }
  const managerProfileId = rawId;
  const callerSub = getCallerSub(event);
  const { data: targetProfile } = await client.models.ManagerProfile.get({ id: managerProfileId });
  if (
    !callerSub ||
    !(
      targetProfile?.owner === callerSub ||
      String(targetProfile?.owner ?? "").startsWith(`${callerSub}::`)
    )
  ) {
    throw new Error("Not authorized to update this manager profile.");
  }
  if (targetProfile?.deletionDate) {
    throw new Error("A profile scheduled for deletion is managed as a bot.");
  }

  const parsedTime = MatchTimeGmtSchema.safeParse(event.arguments.preferredMatchTimeGmt);
  if (!parsedTime.success) {
    throw new Error("preferredMatchTimeGmt must be a valid 24-hour GMT string (HH:mm).");
  }
  const nextTimeGmt = parsedTime.data;

  const now = new Date();
  const weekdayGmt = now.getUTCDay();
  // Monday through Saturday edits take effect on the next Monday. Sunday edits
  // wait through the Monday-Sunday week that is about to begin, so they take
  // effect on the Monday after that week has finished.
  const daysUntilEffective = weekdayGmt === 0 ? 8 : 8 - weekdayGmt;
  const effectiveDateGmt = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + daysUntilEffective),
  )
    .toISOString()
    .slice(0, 10);

  // Keep the active preference and scheduled fixtures unchanged until the
  // Monday job applies this pending preference.
  const profileUpdate = await client.models.ManagerProfile.update({
    id: managerProfileId,
    pendingPreferredMatchTimeGmt: nextTimeGmt,
    preferredMatchTimeEffectiveDateGmt: effectiveDateGmt,
  });
  if (profileUpdate.errors?.length) {
    throw new Error(profileUpdate.errors[0]?.message ?? "Could not save the kickoff preference.");
  }

  return nextTimeGmt;
};

function getCallerSub(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("identity" in value)) {
    return undefined;
  }
  const identity = value.identity;
  if (typeof identity !== "object" || identity === null || !("sub" in identity)) {
    return undefined;
  }
  return typeof identity.sub === "string" ? identity.sub : undefined;
}
