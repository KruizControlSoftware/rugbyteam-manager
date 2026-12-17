import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/daily-match-dispatcher";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();
const sfnClient = new SFNClient({});

const ONLINE_THRESHOLD_MS = 2 * 60 * 1000; // Active heartbeat within last 2 minutes
const LIVE_WINDOW_MAX_MS = 5 * 60 * 1000; // Failsafe sweep for stale live matches

function isManagerOnline(lastActiveAtIso: string | null | undefined, nowMs: number): boolean {
  if (!lastActiveAtIso) {
    return false;
  }
  const lastMs = Date.parse(lastActiveAtIso);
  if (Number.isNaN(lastMs)) {
    return false;
  }
  return nowMs - lastMs <= ONLINE_THRESHOLD_MS;
}

export const handler = async () => {
  const now = new Date();
  const nowMs = now.getTime();
  const todayGmtDate = now.toISOString().slice(0, 10); // 'YYYY-MM-DD'
  const currentHourGmt = `${String(now.getUTCHours()).padStart(2, "0")}:00`;

  const [{ data: allMatches }, { data: allProfiles }] = await Promise.all([
    client.models.Match.list(),
    client.models.ManagerProfile.list(),
  ]);

  const onlineByProfileId = new Map<string, boolean>();
  for (const profile of allProfiles) {
    const rawLastActive = profile.lastActiveAtIso;
    const lastActiveStr = typeof rawLastActive === "string" ? rawLastActive : null;
    onlineByProfileId.set(String(profile.id), isManagerOnline(lastActiveStr, nowMs));
  }

  const batchMatchIds: Array<string> = [];

  for (const m of allMatches) {
    const matchId = String(m.id);

    // 1. Failsafe: finalize any 'live' match whose 4-minute live window has expired
    if (m.status === "live") {
      const startedMs = m.liveStartedAtIso ? Date.parse(String(m.liveStartedAtIso)) : 0;
      if (nowMs - startedMs >= LIVE_WINDOW_MAX_MS) {
        batchMatchIds.push(matchId);
      }
      continue;
    }

    if (m.status !== "scheduled") {
      continue;
    }

    const matchDate = String(m.matchDateGmt ?? "");
    const matchTime = String(m.matchTimeGmt ?? "19:00");

    // Only process matches whose scheduled date/hour has arrived
    if (matchDate > todayGmtDate || (matchDate === todayGmtDate && matchTime > currentHourGmt)) {
      continue;
    }

    const homeIsBot = Boolean(m.homeIsBot);
    const awayIsBot = Boolean(m.awayIsBot);

    // Case 1: Bot vs Bot -> always dispatch to Step Functions parallel batch
    if (homeIsBot && awayIsBot) {
      batchMatchIds.push(matchId);
      continue;
    }

    const homeOnline = !homeIsBot && Boolean(onlineByProfileId.get(String(m.homeTeamId ?? "")));
    const awayOnline = !awayIsBot && Boolean(onlineByProfileId.get(String(m.awayTeamId ?? "")));

    // Case 2: Neither human user is online -> process immediately in background via Step Functions
    if (!homeOnline && !awayOnline) {
      batchMatchIds.push(matchId);
      continue;
    }

    // Case 3: At least one human user is online -> mark 'live' for LiveMatchWindow
    await client.models.Match.update({
      id: matchId,
      status: "live",
      liveStartedAtIso: now.toISOString(),
    });
  }

  // Trigger AWS Step Functions Map state for parallel processing of all background matches
  if (batchMatchIds.length > 0 && env.MATCH_SIMULATOR_STATE_MACHINE_ARN) {
    const items = batchMatchIds.map((id) => ({ matchId: id }));
    await sfnClient.send(
      new StartExecutionCommand({
        stateMachineArn: env.MATCH_SIMULATOR_STATE_MACHINE_ARN,
        input: JSON.stringify({ matches: items }),
      }),
    );
  }

  return {
    dispatchedCount: batchMatchIds.length,
  };
};
