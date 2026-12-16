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

  const parsedTime = MatchTimeGmtSchema.safeParse(event.arguments.preferredMatchTimeGmt);
  if (!parsedTime.success) {
    throw new Error("preferredMatchTimeGmt must be a valid 24-hour GMT string (HH:mm).");
  }
  const nextTimeGmt = parsedTime.data;

  // 1. Update ManagerProfile preference
  await client.models.ManagerProfile.update({
    id: managerProfileId,
    preferredMatchTimeGmt: nextTimeGmt,
  });

  // 2. Update matchTimeGmt on all future scheduled matches (starting tomorrow at 0:00 GMT)
  const todayGmtDate = new Date().toISOString().slice(0, 10); // 'YYYY-MM-DD'
  const { data: allMatches } = await client.models.Match.list();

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

    await client.models.Match.update({
      id: String(m.id),
      matchTimeGmt: nextTimeGmt,
    });
  }

  return nextTimeGmt;
};
