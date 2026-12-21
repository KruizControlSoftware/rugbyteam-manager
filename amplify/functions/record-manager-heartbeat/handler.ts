import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/record-manager-heartbeat";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

export const handler: Schema["recordManagerHeartbeat"]["functionHandler"] = async (event) => {
  const rawId = event.arguments.managerProfileId;
  if (typeof rawId !== "string" || rawId.length === 0) {
    throw new Error("managerProfileId is required.");
  }
  const callerSub = getCallerSub(event);
  const { data: profile } = await client.models.ManagerProfile.get({ id: rawId });
  if (
    !callerSub ||
    !(profile?.owner === callerSub || String(profile?.owner ?? "").startsWith(`${callerSub}::`))
  ) {
    throw new Error("Not authorized to update this manager profile.");
  }
  if (profile?.deletionDate) {
    throw new Error("A profile scheduled for deletion is managed as a bot.");
  }

  const nowIso = new Date().toISOString();
  const updated = await client.models.ManagerProfile.update({
    id: rawId,
    lastActiveAtIso: nowIso,
  });
  if (updated.errors?.length) {
    throw new Error(updated.errors[0]?.message ?? "Could not record manager activity.");
  }

  return nowIso;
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
