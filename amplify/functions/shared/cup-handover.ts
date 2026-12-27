import { requireScore } from "./competition-job";
import type { CompetitionFixture } from "./competition-job";

export function cupHomeWon(match: Pick<CompetitionFixture, "status" | "homeScore" | "awayScore">) {
  const { homeScore, awayScore } = requireScore({ ...match, competitionType: "cup" });
  return homeScore > awayScore;
}

export function cupFixtureId(
  round: { seasonMonth: string; cupLevel: number; cupRound: number },
  index: number,
) {
  return `${round.seasonMonth}-cup-${round.cupLevel}-round-${round.cupRound}-${index}`;
}

export function cupHandoverId(month: string, matchId: string) {
  return `cup-handover:${month}:${matchId}`;
}
