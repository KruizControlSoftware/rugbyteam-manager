import { useDashboardRevision } from "./DashboardRefresh";
import { BotAvatar, TeamName } from "./BotAvatar";
import { TableContainer } from "./ui/table";
import { useEffect, useState } from "react";
import { z } from "zod";
import { LeagueStandingRowSchema } from "@rugbyteam-manager/schemas";
import type { LeagueStandingRow } from "@rugbyteam-manager/schemas";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "#/components/ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog.tsx";

const seasonReviewPayloadSchema = z.object({
  archives: z
    .array(
      z.object({
        seasonMonth: z.string(),
        division: z.number(),
        standings: z.unknown(),
      }),
    )
    .optional(),
});

interface SeasonReviewModalProps {
  currentMonth: string;
  managerProfileId: string;
  previousDivision: number;
  currentDivision: number;
  onEnterNewSeason: () => void;
  onClose: () => void;
}

function previousMonthOf(month: string): string {
  const [yearText, monthText] = month.split("-");
  const date = new Date(Date.UTC(Number(yearText), Number(monthText) - 2, 1));
  return date.toISOString().slice(0, 7);
}

export function hasSeasonResults(
  rows: ReadonlyArray<Pick<LeagueStandingRow, "teamId" | "played">>,
  managerProfileId: string,
) {
  return rows.some((row) => row.teamId === managerProfileId && row.played > 0);
}

export function SeasonReviewModal({
  currentMonth,
  managerProfileId,
  previousDivision,
  currentDivision,
  onEnterNewSeason,
  onClose,
}: SeasonReviewModalProps) {
  const revision = useDashboardRevision();
  const previousMonth = previousMonthOf(currentMonth);
  const [standings, setStandings] = useState<ReadonlyArray<LeagueStandingRow>>([]);
  const [standingsDivision, setStandingsDivision] = useState(previousDivision);
  useEffect(() => {
    let active = true;
    async function loadReview() {
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.queries.getManagerSeasonView({
        managerProfileId,
        seasonMonth: currentMonth,
        division: currentDivision,
        archiveSeasonMonth: previousMonth,
      });
      if (!active || errors?.length || !data) {
        return;
      }
      const payload = seasonReviewPayloadSchema.parse(
        typeof data === "string" ? JSON.parse(data) : data,
      );
      const archive = payload.archives?.find((item) => item.seasonMonth === previousMonth);
      if (!archive) {
        setStandings([]);
        return;
      }
      const rows = z
        .array(LeagueStandingRowSchema)
        .parse(
          typeof archive.standings === "string" ? JSON.parse(archive.standings) : archive.standings,
        );
      if (!hasSeasonResults(rows, managerProfileId)) {
        setStandings([]);
        return;
      }
      setStandingsDivision(archive.division);
      setStandings(rows.sort((a, b) => a.rank - b.rank));
    }
    // A background archive lookup should never interrupt the current season.
    void loadReview().catch(() => undefined);
    return () => {
      active = false;
    };
  }, [currentMonth, managerProfileId, currentDivision, previousMonth, revision]);

  if (!standings.length) {
    return null;
  }

  const previousMonthLabel = new Intl.DateTimeFormat("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${previousMonth}-01T00:00:00.000Z`));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-1rem)] max-w-5xl overflow-y-auto border-slate-700 bg-slate-950 text-slate-100 sm:w-full sm:max-w-5xl">
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="text-xl sm:text-2xl">Review Last Season</DialogTitle>
          <DialogDescription className="text-slate-400">
            {previousMonthLabel} · Final standings from your previous season in Division{" "}
            {standingsDivision}.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-2 lg:hidden">
          {standings.map((row) => (
            <article
              key={`${row.rank}-${row.teamName}`}
              className="rounded-lg border border-slate-800 bg-card p-3"
            >
              <div className="flex items-start justify-between gap-3">
                <h2 className="min-w-0 break-words font-semibold">
                  <span className="mr-2 text-slate-400">#{row.rank}</span>
                  <TeamName name={row.teamName} bot={row.isBot} />
                  {row.isBot && <BotAvatar />}
                </h2>
                <p className="shrink-0 text-right text-sm font-bold">
                  {row.tablePoints}{" "}
                  <span className="font-name font-normal text-slate-400">Pts</span>
                </p>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
                <div>
                  <dt className="font-name text-slate-400">Played</dt>
                  <dd className="mt-0.5 font-medium">{row.played}</dd>
                </div>
                <div>
                  <dt className="font-name text-slate-400">Won · Drawn · Lost</dt>
                  <dd className="mt-0.5 font-medium">
                    {row.won} · {row.drawn} · {row.lost}
                  </dd>
                </div>
                <div>
                  <dt className="font-name text-slate-400">Points for · against</dt>
                  <dd className="mt-0.5 font-medium">
                    {row.pointsFor} · {row.pointsAgainst}
                  </dd>
                </div>
                <div>
                  <dt className="font-name text-slate-400">Bonus points</dt>
                  <dd className="mt-0.5 font-medium">{row.bonusPoints}</dd>
                </div>
              </dl>
            </article>
          ))}
        </div>
        <TableContainer className="hidden rounded-lg border border-slate-800 lg:block">
          <table className="w-full min-w-[760px] border-collapse text-left text-sm">
            <caption className="sr-only">Final league standings for {previousMonthLabel}</caption>
            <thead className="sticky top-0 bg-slate-900 text-xs uppercase tracking-wide text-slate-400">
              <tr>
                <th scope="col" className="px-3 py-3">
                  Rank
                </th>
                <th scope="col" className="min-w-40 px-3 py-3">
                  Team
                </th>
                <th scope="col" className="px-3 py-3">
                  P
                </th>
                <th scope="col" className="px-3 py-3">
                  W
                </th>
                <th scope="col" className="px-3 py-3">
                  D
                </th>
                <th scope="col" className="px-3 py-3">
                  L
                </th>
                <th scope="col" className="px-3 py-3">
                  PF
                </th>
                <th scope="col" className="px-3 py-3">
                  PA
                </th>
                <th scope="col" className="px-3 py-3">
                  BP
                </th>
                <th scope="col" className="px-3 py-3 font-bold text-slate-100">
                  Pts
                </th>
              </tr>
            </thead>
            <tbody>
              {standings.map((row) => (
                <tr
                  key={`${row.rank}-${row.teamName}`}
                  className="border-t border-slate-800 even:bg-slate-900/50"
                >
                  <td className="px-3 py-3 font-semibold">{row.rank}</td>
                  <th scope="row" className="px-3 py-3 font-medium">
                    <span>
                      <TeamName name={row.teamName} bot={row.isBot} />
                    </span>
                    {row.isBot && <BotAvatar />}
                  </th>
                  <td className="px-3 py-3">{row.played}</td>
                  <td className="px-3 py-3">{row.won}</td>
                  <td className="px-3 py-3">{row.drawn}</td>
                  <td className="px-3 py-3">{row.lost}</td>
                  <td className="px-3 py-3">{row.pointsFor}</td>
                  <td className="px-3 py-3">{row.pointsAgainst}</td>
                  <td className="px-3 py-3">{row.bonusPoints}</td>
                  <td className="px-3 py-3 font-bold">{row.tablePoints}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableContainer>

        <DialogFooter className="sticky bottom-0 z-10 border-t border-slate-800 bg-slate-950 pt-3">
          <Button
            aria-description="Close last season’s review and see your fixtures for the new season."
            className="min-h-11"
            onClick={onEnterNewSeason}
          >
            Enter New Season
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
