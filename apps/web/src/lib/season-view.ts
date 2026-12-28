import { z } from "zod";
import { ScheduledMatchFixtureSchema, clubStatusSchema } from "@rugbyteam-manager/schemas";
import { loadAmplifyDataClient } from "./load-amplify-data-client";

export const seasonViewCacheSchema = z.object({
  matches: z.array(
    z.object({
      id: z.unknown(),
      seasonMonth: z.unknown(),
      competitionType: z.unknown(),
      division: z.unknown().optional(),
      cupLevel: z.unknown().optional(),
      cupRound: z.unknown().optional(),
      matchDateGmt: z.unknown(),
      matchTimeGmt: z.unknown(),
      homeTeamId: z.unknown(),
      homeTeamName: z.unknown(),
      homeIsBot: z.unknown(),
      awayTeamId: z.unknown(),
      awayTeamName: z.unknown(),
      awayIsBot: z.unknown(),
      initiatedByHomeTeam: z.unknown().optional(),
      initiatorTeamId: z.unknown().optional(),
      initiatorFriendlySlot: z.unknown().optional(),
      initiatorFriendlyWeek: z.unknown().optional(),
      liveStartedAtIso: z.unknown().optional(),
      homeScore: z.unknown().optional(),
      awayScore: z.unknown().optional(),
      status: z.unknown(),
    }),
  ),
  standings: z.array(z.unknown()),
  status: clubStatusSchema.nullish(),
  archives: z.array(
    z.object({
      id: z.unknown(),
      seasonMonth: z.unknown(),
      division: z.unknown(),
      standings: z.unknown(),
    }),
  ),
});

export async function readSeasonView(
  managerProfileId: string,
  seasonMonth: string,
  division: number,
  purpose?: "home" | "standings" | "fixtures",
) {
  const client = await loadAmplifyDataClient();
  const { data, errors } = await client.queries.getManagerSeasonView({
    managerProfileId,
    purpose,
    seasonMonth,
    division,
  });
  if (errors?.length || !data) {
    throw new Error(errors?.[0]?.message ?? "Could not load season data.", { cause: { errors } });
  }
  const parsed = seasonViewCacheSchema.safeParse(
    typeof data === "string" ? JSON.parse(data) : data,
  );
  if (!parsed.success) {
    throw new Error("Season data was invalid.");
  }
  return parsed.data;
}

export function seasonFixtures(record: z.infer<typeof seasonViewCacheSchema>) {
  return (record.matches ?? []).flatMap((item) => {
    const parsed = ScheduledMatchFixtureSchema.safeParse({
      seasonMonth: item.seasonMonth,
      competitionType: item.competitionType,
      division: item.division ?? undefined,
      cupLevel: item.cupLevel ?? undefined,
      cupRound: item.cupRound ?? undefined,
      matchDateGmt: item.matchDateGmt,
      matchTimeGmt: item.matchTimeGmt ?? "19:00",
      homeTeamId: item.homeTeamId,
      homeTeamName: item.homeTeamName,
      homeIsBot: item.homeIsBot,
      awayTeamId: item.awayTeamId,
      awayTeamName: item.awayTeamName,
      awayIsBot: item.awayIsBot,
      initiatedByHomeTeam:
        typeof item.initiatedByHomeTeam === "boolean" ? item.initiatedByHomeTeam : undefined,
      initiatorTeamId: typeof item.initiatorTeamId === "string" ? item.initiatorTeamId : undefined,
      initiatorFriendlySlot:
        typeof item.initiatorFriendlySlot === "number" ? item.initiatorFriendlySlot : undefined,
      initiatorFriendlyWeek:
        typeof item.initiatorFriendlyWeek === "string" ? item.initiatorFriendlyWeek : undefined,
      liveStartedAtIso:
        typeof item.liveStartedAtIso === "string" ? item.liveStartedAtIso : undefined,
      homeScore: item.homeScore ?? null,
      awayScore: item.awayScore ?? null,
      status: item.status,
    });
    return parsed.success && typeof item.id === "string" ? [{ id: item.id, ...parsed.data }] : [];
  });
}

// Full time reaches the browser independently of the two season indexes.
// Poll briefly only while this club's Championship result is missing.
export function standingsRefreshDelay(
  matches: ReadonlyArray<{
    id: string;
    competitionType: string;
    status?: string;
    homeTeamId: string;
    awayTeamId: string;
    division?: number;
  }>,
  rows: ReadonlyArray<{ teamId: string; played: number; rank: number }>,
  club: string,
  division: number,
  completedId: string | undefined,
  attempt: number,
) {
  const league = matches.filter(
    (m) =>
      m.competitionType === "league" &&
      m.division === division &&
      (m.homeTeamId === club || m.awayTeamId === club),
  );
  const resultPending = league.some((m) => m.id === completedId && m.status !== "completed");
  const played = league.filter((m) => m.status === "completed").length;
  const standingsPending = (rows.find((row) => row.teamId === club)?.played ?? 0) < played;
  const mixedRanks = new Set(rows.map((row) => row.rank)).size !== rows.length;
  if (resultPending || standingsPending || mixedRanks) {
    return [400, 800, 1600, 3200, 6400, 12_000, 30_000, 30_000][attempt];
  }
}
