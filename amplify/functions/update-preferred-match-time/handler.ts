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

  // 1. Update ManagerProfile preference
  const profileUpdate = await client.models.ManagerProfile.update({
    id: managerProfileId,
    preferredMatchTimeGmt: nextTimeGmt,
  });
  if (profileUpdate.errors?.length) {
    throw new Error(profileUpdate.errors[0]?.message ?? "Could not save the kickoff preference.");
  }

  // 2. Update matchTimeGmt on all future scheduled matches (starting tomorrow at 0:00 GMT)
  const todayGmtDate = new Date().toISOString().slice(0, 10); // 'YYYY-MM-DD'
  const [homeResult, awayResult] = await Promise.all([
    client.models.Match.listMatchesByHomeTeamAndDate({
      homeTeamId: managerProfileId,
      matchDateGmt: { gt: todayGmtDate },
    }),
    client.models.Match.listMatchesByAwayTeamAndDate({
      awayTeamId: managerProfileId,
      matchDateGmt: { gt: todayGmtDate },
    }),
  ]);
  const errors = [...(homeResult.errors ?? []), ...(awayResult.errors ?? [])];
  if (errors.length) {
    throw new Error(errors[0]?.message ?? "Could not load upcoming club fixtures.");
  }
  const allMatches = [...homeResult.data, ...awayResult.data];

  for (const m of allMatches) {
    if (m.status !== "scheduled") {
      continue;
    }

    const matchDate = String(m.matchDateGmt ?? "");
    if (matchDate <= todayGmtDate) {
      continue;
    }

    const isHomeHuman = String(m.homeTeamId ?? "") === managerProfileId;
    const isAwayAgainstBot =
      Boolean(m.homeIsBot) && String(m.awayTeamId ?? "") === managerProfileId;

    if (!isHomeHuman && !isAwayAgainstBot) {
      continue;
    }

    const updated = await client.models.Match.update({
      id: String(m.id),
      matchTimeGmt: nextTimeGmt,
    });
    if (updated.errors?.length) {
      throw new Error(updated.errors[0]?.message ?? `Could not update fixture ${String(m.id)}.`);
    }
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
