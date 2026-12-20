import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/daily-match-dispatcher";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();
const sfnClient = new SFNClient({});
const lambdaClient = new LambdaClient({});

const ONLINE_THRESHOLD_MS = 2 * 60 * 1000; // Active heartbeat within last 2 minutes
const LIVE_WINDOW_MAX_MS = 5 * 60 * 1000; // Failsafe sweep for stale live matches
type StatusDateQuery = { status: "live" | "scheduled"; matchDateGmt?: { le: string } };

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

async function listAllMatchesByStatus(status: "live" | "scheduled", matchDateGmt?: { le: string }) {
  const query: StatusDateQuery = { status };
  if (matchDateGmt) {
    query.matchDateGmt = matchDateGmt;
  }
  let page = await client.models.Match.listMatchesByStatusAndDate(query);
  if (page.errors?.length) {
    throw new Error(page.errors[0]?.message ?? "Could not load due match fixtures.");
  }
  const matches = [...page.data];
  while (page.nextToken) {
    page = await client.models.Match.listMatchesByStatusAndDate({
      ...query,
      nextToken: page.nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load all due match fixtures.");
    }
    matches.push(...page.data);
  }
  return matches;
}

export const handler = async () => {
  const now = new Date();
  const nowMs = now.getTime();
  const todayGmtDate = now.toISOString().slice(0, 10); // 'YYYY-MM-DD'
  const currentHourGmt = `${String(now.getUTCHours()).padStart(2, "0")}:00`;

  const [liveMatches, scheduledMatches] = await Promise.all([
    listAllMatchesByStatus("live"),
    listAllMatchesByStatus("scheduled", { le: todayGmtDate }),
  ]);
  const candidateMatches = [...liveMatches, ...scheduledMatches];
  const humanIds = [
    ...new Set(
      candidateMatches.flatMap((match) =>
        [
          match.homeIsBot ? "" : String(match.homeTeamId ?? ""),
          match.awayIsBot ? "" : String(match.awayTeamId ?? ""),
        ].filter(Boolean),
      ),
    ),
  ];
  const profiles = await Promise.all(
    humanIds.map((id) => client.models.ManagerProfile.get({ id })),
  );

  const onlineByProfileId = new Map<string, boolean>();
  for (const { data: profile } of profiles) {
    if (!profile) {
      continue;
    }
    const rawLastActive = profile.lastActiveAtIso;
    const lastActiveStr = typeof rawLastActive === "string" ? rawLastActive : null;
    onlineByProfileId.set(String(profile.id), isManagerOnline(lastActiveStr, nowMs));
  }

  const batchMatchIds: Array<string> = [];

  for (const m of candidateMatches) {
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

    // At/after the 16:00 training cutoff, persist this team's daily effects before kickoff.
    if (matchTime >= "16:00") {
      for (const teamId of [
        !homeIsBot ? String(m.homeTeamId ?? "") : "",
        !awayIsBot ? String(m.awayTeamId ?? "") : "",
      ].filter(Boolean)) {
        const settlement = await lambdaClient.send(
          new InvokeCommand({
            FunctionName: env.DAILY_NEGLECT_DECAY_FUNCTION_NAME,
            InvocationType: "RequestResponse",
            Payload: new TextEncoder().encode(
              JSON.stringify({ managerProfileId: teamId, trigger: "pre-match", matchId }),
            ),
          }),
        );
        if (settlement.FunctionError) {
          throw new Error(`Pre-match settlement failed for manager ${teamId}.`);
        }
      }
    }

    // Case 1: Bot vs Bot -> always dispatch to Step Functions parallel batch
    if (homeIsBot && awayIsBot) {
      const updated = await client.models.Match.update({
        id: matchId,
        status: "live",
        liveStartedAtIso: now.toISOString(),
      });
      if (updated.errors?.length) {
        throw new Error(updated.errors[0]?.message ?? "Could not start match.");
      }
      batchMatchIds.push(matchId);
      continue;
    }

    const homeOnline = !homeIsBot && Boolean(onlineByProfileId.get(String(m.homeTeamId ?? "")));
    const awayOnline = !awayIsBot && Boolean(onlineByProfileId.get(String(m.awayTeamId ?? "")));

    // Case 2: Neither human user is online -> process immediately in background via Step Functions
    if (!homeOnline && !awayOnline) {
      const updated = await client.models.Match.update({
        id: matchId,
        status: "live",
        liveStartedAtIso: now.toISOString(),
      });
      if (updated.errors?.length) {
        throw new Error(updated.errors[0]?.message ?? "Could not start match.");
      }
      batchMatchIds.push(matchId);
      continue;
    }

    // Case 3: At least one human user is online -> mark 'live' for LiveMatchWindow
    const updated = await client.models.Match.update({
      id: matchId,
      status: "live",
      liveStartedAtIso: now.toISOString(),
    });
    if (updated.errors?.length) {
      throw new Error(updated.errors[0]?.message ?? "Could not start match.");
    }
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
