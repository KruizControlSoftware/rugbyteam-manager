import { SFNClient } from "@aws-sdk/client-sfn";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/daily-match-dispatcher";
import type { Schema } from "../../data/resource";
import { startMatchWorkflow } from "../shared/start-ad-hoc-match";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const sfnClient = new SFNClient({});
const lambdaClient = new LambdaClient({});

type StatusDateQuery = { status: "live" | "scheduled"; matchDateGmt?: { le: string } };

async function listAllMatchesByStatus(status: "live" | "scheduled", matchDateGmt?: { le: string }) {
  const query: StatusDateQuery = { status };
  if (matchDateGmt) {
    query.matchDateGmt = matchDateGmt;
  }
  let page = await client.models.Match.listMatchesByStatusAndDate(query);
  if (page.errors?.length) {
    throw new Error(page.errors[0]?.message ?? "Could not load matches.");
  }
  const matches = [...page.data];
  while (page.nextToken) {
    page = await client.models.Match.listMatchesByStatusAndDate({
      ...query,
      nextToken: page.nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load all matches.");
    }
    matches.push(...page.data);
  }
  return matches;
}

export const handler = async () => {
  const now = new Date();
  const todayGmtDate = now.toISOString().slice(0, 10);
  const currentHourGmt = `${String(now.getUTCHours()).padStart(2, "0")}:00`;
  const [liveMatches, scheduledMatches] = await Promise.all([
    listAllMatchesByStatus("live"),
    listAllMatchesByStatus("scheduled", { le: todayGmtDate }),
  ]);
  const candidates = [...liveMatches, ...scheduledMatches];
  const profileIds = [
    ...new Set(
      candidates.flatMap((m) =>
        [
          m.homeIsBot ? "" : String(m.homeTeamId ?? ""),
          m.awayIsBot ? "" : String(m.awayTeamId ?? ""),
        ].filter(Boolean),
      ),
    ),
  ];
  const profiles = await Promise.all(
    profileIds.map((id) => client.models.ManagerProfile.get({ id })),
  );
  const profileError = profiles.find((result) => result.errors?.length)?.errors?.[0];
  if (profileError) {
    throw new Error(profileError.message ?? "Could not inspect match participants.");
  }
  const profileById = new Map(
    profiles.flatMap((result) =>
      result.data ? [[String(result.data.id), result.data] as const] : [],
    ),
  );

  const toStart: Array<string> = [];
  for (const match of candidates) {
    const matchId = String(match.id);
    if (match.status === "live") {
      // Reinvoke unfinished sessions so Step Functions retries can resume them.
      toStart.push(matchId);
      continue;
    }
    if (match.status !== "scheduled") {
      continue;
    }
    const homeProfile = profileById.get(String(match.homeTeamId));
    const awayProfile = profileById.get(String(match.awayTeamId));
    // A due profile deletion has already fenced new challenge claims. Do not
    // turn its scheduled fixtures live while the cleanup transaction is
    // removing them. Existing live matches still resume above and can finish.
    if (homeProfile?.deletionStartedAt || awayProfile?.deletionStartedAt) {
      continue;
    }
    // The Monday weekly workflow and this hourly dispatcher can start at
    // 00:00 UTC. Hold a fixture while either human manager has a due pending
    // kickoff preference. The weekly workflow updates all scheduled fixtures
    // before it clears that pending marker, so the next dispatcher pass will
    // see the new time without racing the rollover. This check only defers
    // dispatch; preference activation remains exclusively in weekly rollover.
    const hasDueKickoffPreference = [homeProfile, awayProfile].some(
      (profile) =>
        profile?.pendingPreferredMatchTimeGmt &&
        profile.preferredMatchTimeEffectiveDateGmt &&
        profile.preferredMatchTimeEffectiveDateGmt <= todayGmtDate,
    );
    if (hasDueKickoffPreference) {
      continue;
    }
    const matchDate = String(match.matchDateGmt ?? "");
    const matchTime = String(match.matchTimeGmt ?? "19:00");
    if (matchDate > todayGmtDate || (matchDate === todayGmtDate && matchTime > currentHourGmt)) {
      continue;
    }

    const humanIds = [
      !match.homeIsBot && !profileById.get(String(match.homeTeamId))?.deletionDate
        ? String(match.homeTeamId)
        : "",
      !match.awayIsBot && !profileById.get(String(match.awayTeamId))?.deletionDate
        ? String(match.awayTeamId)
        : "",
    ].filter(Boolean);
    if (matchTime >= "16:00") {
      for (const managerProfileId of humanIds) {
        const settlement = await lambdaClient.send(
          new InvokeCommand({
            FunctionName: env.DAILY_NEGLECT_DECAY_FUNCTION_NAME,
            InvocationType: "RequestResponse",
            Payload: new TextEncoder().encode(
              JSON.stringify({ managerProfileId, trigger: "pre-match", matchId }),
            ),
          }),
        );
        if (settlement.FunctionError) {
          throw new Error(`Pre-match settlement failed for ${managerProfileId}.`);
        }
      }
    }
    const updated = await client.models.Match.update({
      id: matchId,
      status: "live",
      liveStartedAtIso: now.toISOString(),
    });
    if (updated.errors?.length) {
      throw new Error(updated.errors[0]?.message ?? "Could not start match.");
    }
    toStart.push(matchId);
  }

  // Presence only controls event delivery; every due match runs on the server.
  // The worker/session are idempotent, so an hourly retry safely resumes live matches.
  if (toStart.length > 0 && env.MATCH_SIMULATOR_STATE_MACHINE_ARN) {
    await Promise.all(
      [...new Set(toStart)].map((matchId) =>
        startMatchWorkflow(sfnClient, env.MATCH_SIMULATOR_STATE_MACHINE_ARN, matchId, now),
      ),
    );
  }
  return { dispatchedCount: toStart.length };
};
