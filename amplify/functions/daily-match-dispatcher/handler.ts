import { SFNClient } from "@aws-sdk/client-sfn";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/daily-match-dispatcher";
import type { Schema } from "../../data/resource";
import { admitFixture } from "../shared/match-admission";
import { fixturePreferenceDay, previousSeason } from "../shared/match-index";
import { isEarlyMatch, isHumanParticipant, scheduledKickoff } from "../shared/match-settlement";
import { listAllPages } from "../shared/list-all-pages";
import { read } from "../shared/onboarding-store";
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
  return listAllPages(
    (nextToken) => client.models.Match.listMatchesByStatusAndDate({ ...query, nextToken }),
    "Could not load matches.",
  );
}

type Match = Schema["Match"]["type"];

async function settleBeforeKickoff(matchId: string, managerProfileId: string) {
  const result = await lambdaClient.send(
    new InvokeCommand({
      FunctionName: env.DAILY_NEGLECT_DECAY_FUNCTION_NAME,
      InvocationType: "RequestResponse",
      Payload: new TextEncoder().encode(
        JSON.stringify({ managerProfileId, trigger: "pre-match", matchId }),
      ),
    }),
  );
  if (result.FunctionError || result.StatusCode !== 200) {
    throw new Error("Pre-match settlement failed.");
  }
}

async function startScheduled(match: Match, now: Date) {
  const matchDateGmt = String(match.matchDateGmt);
  const matchTimeGmt = String(match.matchTimeGmt);
  const today = now.toISOString().slice(0, 10);
  const homeTeamId = String(match.homeTeamId);
  const awayTeamId = String(match.awayTeamId);
  const ids = [homeTeamId, awayTeamId];

  if (matchDateGmt.slice(0, 7) < today.slice(0, 7)) {
    // Rollover can fence a scheduled match before the index stops returning
    // it. Check before settling either club. Admission also fences the write.
    const stored = await read("Match", match.id);
    if (
      stored?.status?.S !== "scheduled" ||
      stored.rolloverCleanup?.BOOL ||
      stored.matchDateGmt?.S !== matchDateGmt ||
      stored.matchTimeGmt?.S !== matchTimeGmt ||
      stored.homeTeamId?.S !== homeTeamId ||
      stored.awayTeamId?.S !== awayTeamId
    ) {
      return false;
    }
  }

  // Even a bot-controlled side can be a manager marked for deletion. Look
  // up just this pair so an unavailable profile cannot block other fixtures.
  const results = await Promise.all(ids.map((id) => client.models.ManagerProfile.get({ id })));
  const error = results.find((result) => result.errors?.length)?.errors?.[0];
  if (error) {
    throw new Error("Could not inspect match participants.", { cause: error });
  }
  const profiles = new Map(results.flatMap(({ data }) => (data ? [[data.id, data] as const] : [])));
  for (const id of ids) {
    const profile = profiles.get(id);
    if (
      (!profile && isHumanParticipant(match, id)) ||
      profile?.deletionStartedAt ||
      (profile?.lastMonthlyRolloverMonth ?? "") > matchDateGmt.slice(0, 7)
    ) {
      return false;
    }
    // Monday's preference update and dispatch can race at midnight. The
    // transaction rechecks the marker and exact kick-off before admission.
    if (
      !profile?.deletionDate &&
      profile?.pendingPreferredMatchTimeGmt &&
      profile.preferredMatchTimeEffectiveDateGmt &&
      profile.preferredMatchTimeEffectiveDateGmt <= fixturePreferenceDay(matchDateGmt, now)
    ) {
      return false;
    }
  }
  if (!isEarlyMatch(match)) {
    const settlements = await Promise.allSettled(
      ids.flatMap((id) =>
        isHumanParticipant(match, id) && !profiles.get(id)?.deletionDate
          ? [settleBeforeKickoff(match.id, id)]
          : [],
      ),
    );
    const failure = settlements.find((result) => result.status === "rejected");
    if (failure) {
      throw failure.reason;
    }
  }
  const admitted = await admitFixture(
    { id: match.id, homeTeamId, awayTeamId, matchDateGmt, matchTimeGmt },
    ids.filter((id) => profiles.has(id)),
    now,
  );
  if (!admitted) {
    return false;
  }
  // Start immediately. If delivery fails, the durable live match and its
  // reservations let the next pass resume this exact game.
  await startMatchWorkflow(sfnClient, env.MATCH_SIMULATOR_STATE_MACHINE_ARN, match.id, now);
  return true;
}

async function dispatch(match: Match, now: Date) {
  if (match.status !== "live") {
    return startScheduled(match, now);
  }
  // Preserve the original workflow name across an hour boundary during
  // the engine lease. A later hourly pass can restart an abandoned session.
  const started = Date.parse(String(match.liveStartedAtIso ?? ""));
  const attempt = now.getTime() - started < 420_000 ? new Date(started) : now;
  await startMatchWorkflow(sfnClient, env.MATCH_SIMULATOR_STATE_MACHINE_ARN, match.id, attempt);
  return true;
}

// Keep Lambda invocations and profile reads bounded during a backlog.
const MAX_PARALLEL_MATCHES = 8;

// Rollover can request a pass for the immediately preceding month only.
// The hourly schedule has no such fields and keeps its normal behaviour.
type Recovery = { recoveryMonth?: string; closeSessions?: Array<string> };

async function closeFinished(id: string, month: string, now: Date) {
  const saved = await read("Match", id);
  if (
    saved?.seasonMonth?.S !== month ||
    saved.status?.S !== "completed" ||
    !saved.homeScore?.N ||
    !saved.awayScore?.N
  ) {
    throw new Error("Cannot verify a previous-season result.");
  }
  // The simulator recognizes a committed result and only repairs full time.
  await startMatchWorkflow(sfnClient, env.MATCH_SIMULATOR_STATE_MACHINE_ARN, id, now, "finalize");
  return true;
}

export const handler = async (event: Recovery = {}) => {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const { recoveryMonth, closeSessions = [] } = event;
  if (
    (recoveryMonth !== undefined && recoveryMonth !== previousSeason(today.slice(0, 7))) ||
    !Array.isArray(closeSessions) ||
    closeSessions.length > 100 ||
    (closeSessions.length && !recoveryMonth) ||
    closeSessions.some((id) => typeof id !== "string" || !id)
  ) {
    throw new Error("Invalid monthly recovery request.");
  }
  const inScope = (match: Match) =>
    !recoveryMonth ||
    (match.seasonMonth === recoveryMonth &&
      String(match.matchDateGmt).slice(0, 7) === recoveryMonth);
  if (!env.MATCH_SIMULATOR_STATE_MACHINE_ARN) {
    throw new Error("Match workflow is not configured.");
  }
  const [live, scheduled] = await Promise.allSettled([
    listAllMatchesByStatus("live"),
    listAllMatchesByStatus("scheduled", { le: today }),
  ]);
  if (live.status === "rejected") {
    // Without the busy-team list we cannot safely start a new fixture.
    throw new Error("Could not check live matches.", { cause: live.reason });
  }
  const jobs = new Map<string, Match>();
  const busyTeams = new Set<string>();
  for (const match of live.value) {
    if (match.status === "live") {
      if (inScope(match)) {
        jobs.set(match.id, match);
      }
      busyTeams.add(String(match.homeTeamId));
      busyTeams.add(String(match.awayTeamId));
    }
  }

  if (scheduled.status === "fulfilled") {
    // The index orders by date only. Reserve the earliest due slot in this
    // pass before any async work, including when its settlement later fails.
    const due = scheduled.value.flatMap((match) => {
      const kickoff = scheduledKickoff(match);
      return kickoff && kickoff <= now && inScope(match) ? [{ match, kickoff }] : [];
    });
    due.sort(
      (a, b) => a.kickoff.getTime() - b.kickoff.getTime() || a.match.id.localeCompare(b.match.id),
    );
    for (const { match } of due) {
      const home = String(match.homeTeamId);
      const away = String(match.awayTeamId);
      if (jobs.has(match.id) || busyTeams.has(home) || busyTeams.has(away)) {
        continue;
      }
      jobs.set(match.id, match);
      busyTeams.add(home);
      busyTeams.add(away);
    }
  }

  // Drain independent jobs even after a failure. The invocation still fails
  // at the end so monitoring and automatic retries see any unfinished work.
  const work = Array.from(jobs.values(), (match) => () => dispatch(match, now));
  if (recoveryMonth) {
    for (const id of new Set(closeSessions)) {
      work.push(() => closeFinished(id, recoveryMonth, now));
    }
  }
  const queue = work.values();
  let dispatchedCount = 0;
  let failed = 0;
  let firstError: unknown;
  async function run() {
    for (const task of queue) {
      try {
        if (await task()) {
          dispatchedCount++;
        }
      } catch (error) {
        failed++;
        firstError ??= error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL_MATCHES, work.length) }, run));
  if (scheduled.status === "rejected") {
    throw new Error("Could not load scheduled fixtures.", { cause: scheduled.reason });
  }
  if (failed) {
    throw new Error(
      `Match dispatch failed for ${failed} fixture(s) after starting ${dispatchedCount}.`,
      {
        cause: firstError,
      },
    );
  }
  return { dispatchedCount };
};
