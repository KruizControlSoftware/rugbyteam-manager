import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  DEFAULT_MATCH_TIME_GMT,
  generateFakeMatchResult,
  resolveFixtureKickoffTimeGmt,
} from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/simulate-single-match";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);

Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

interface StepFunctionMatchEvent {
  matchId?: unknown;
  arguments?: {
    matchId?: unknown;
  };
}

function extractMatchId(event: StepFunctionMatchEvent): string {
  if (typeof event.matchId === "string" && event.matchId.length > 0) {
    return event.matchId;
  }
  if (
    event.arguments &&
    typeof event.arguments.matchId === "string" &&
    event.arguments.matchId.length > 0
  ) {
    return event.arguments.matchId;
  }
  throw new Error("matchId is required.");
}

function getNextSaturdayIso(currentDateIso: string): string {
  const base = new Date(`${currentDateIso}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + 7);
  return base.toISOString().slice(0, 10);
}

export const handler = async (event: StepFunctionMatchEvent) => {
  const matchId = extractMatchId(event);
  const { data: match } = await client.models.Match.get({ id: matchId });

  if (!match || match.status === "completed") {
    return {
      matchId,
      status: "already_completed",
    };
  }

  const [{ data: allProfiles }, { data: allMatches }] = await Promise.all([
    client.models.ManagerProfile.list(),
    client.models.Match.list(),
  ]);

  const preferredTimeById = new Map<string, string>();
  for (const p of allProfiles) {
    preferredTimeById.set(String(p.id), String(p.preferredMatchTimeGmt ?? DEFAULT_MATCH_TIME_GMT));
  }

  const homeTeamId = String(match.homeTeamId ?? "");
  const awayTeamId = String(match.awayTeamId ?? "");
  const homeIsBot = Boolean(match.homeIsBot);
  const awayIsBot = Boolean(match.awayIsBot);

  const result = generateFakeMatchResult({
    homeTeamId,
    homeTeamName: String(match.homeTeamName ?? "Home"),
    homeIsBot,
    homePreferredTimeGmt: preferredTimeById.get(homeTeamId),
    awayTeamId,
    awayTeamName: String(match.awayTeamName ?? "Away"),
    awayIsBot,
    awayPreferredTimeGmt: preferredTimeById.get(awayTeamId),
  });

  await client.models.Match.update({
    id: matchId,
    homeScore: result.homeScore,
    awayScore: result.awayScore,
    status: "completed",
  });

  // Post-match knockout Cup advancement when all matches in this round are completed
  if (match.competitionType === "cup" && typeof match.cupRound === "number" && match.cupRound < 4) {
    const seasonMonth = String(match.seasonMonth ?? "");
    const cupLevel = Number(match.cupLevel ?? 1);
    const cupRound = match.cupRound;

    const roundMatches = allMatches.filter(
      (m) =>
        String(m.seasonMonth ?? "") === seasonMonth &&
        m.competitionType === "cup" &&
        Number(m.cupLevel ?? 1) === cupLevel &&
        Number(m.cupRound ?? 0) === cupRound,
    );

    const allCompleted = roundMatches.every((m) =>
      String(m.id) === matchId ? true : m.status === "completed",
    );

    if (allCompleted && roundMatches.length >= 2) {
      const nextRound = cupRound + 1;
      const nextSaturday = getNextSaturdayIso(String(match.matchDateGmt));

      const alreadyScheduledNext = allMatches.some(
        (m) =>
          String(m.seasonMonth ?? "") === seasonMonth &&
          m.competitionType === "cup" &&
          Number(m.cupLevel ?? 1) === cupLevel &&
          Number(m.cupRound ?? 0) === nextRound,
      );

      if (!alreadyScheduledNext) {
        const winners = roundMatches.map((m) => {
          if (String(m.id) === matchId) {
            return {
              id: result.winnerTeamId,
              name: result.winnerTeamName,
              isBot: result.winnerIsBot,
            };
          }
          const hScore = Number(m.homeScore ?? 0);
          const aScore = Number(m.awayScore ?? 0);
          const homeWon = hScore >= aScore;
          return homeWon
            ? {
                id: String(m.homeTeamId ?? ""),
                name: String(m.homeTeamName ?? "Home"),
                isBot: Boolean(m.homeIsBot),
              }
            : {
                id: String(m.awayTeamId ?? ""),
                name: String(m.awayTeamName ?? "Away"),
                isBot: Boolean(m.awayIsBot),
              };
        });

        for (let i = 0; i < winners.length; i += 2) {
          const w1 = winners[i];
          const w2 = winners[i + 1];
          if (!w1 || !w2) {
            break;
          }

          await client.models.Match.create({
            seasonMonth,
            competitionType: "cup",
            cupLevel,
            cupRound: nextRound,
            matchDateGmt: nextSaturday,
            matchTimeGmt: resolveFixtureKickoffTimeGmt({
              homeIsBot: w1.isBot,
              homePreferredTimeGmt: preferredTimeById.get(w1.id),
              awayIsBot: w2.isBot,
              awayPreferredTimeGmt: preferredTimeById.get(w2.id),
            }),
            homeTeamId: w1.id,
            homeTeamName: w1.name,
            homeIsBot: w1.isBot,
            awayTeamId: w2.id,
            awayTeamName: w2.name,
            awayIsBot: w2.isBot,
            homeScore: null,
            awayScore: null,
            status: "scheduled",
          });
        }
      }
    }
  }

  return {
    matchId,
    homeScore: result.homeScore,
    awayScore: result.awayScore,
  };
};
