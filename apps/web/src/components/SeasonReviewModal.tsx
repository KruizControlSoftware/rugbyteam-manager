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
        leagueLevel: z.number(),
        standings: z.unknown(),
      }),
    )
    .optional(),
});

interface SeasonReviewModalProps {
  currentMonth: string;
  managerProfileId: string;
  previousLeagueLevel: number;
  onEnterNewSeason: () => void;
  onClose: () => void;
}

function previousMonthOf(month: string): string {
  const [yearText, monthText] = month.split("-");
  const date = new Date(Date.UTC(Number(yearText), Number(monthText) - 2, 1));
  return date.toISOString().slice(0, 7);
}

export function SeasonReviewModal({
  currentMonth,
  managerProfileId,
  previousLeagueLevel,
  onEnterNewSeason,
  onClose,
}: SeasonReviewModalProps) {
  const previousMonth = previousMonthOf(currentMonth);
  const [standings, setStandings] = useState<ReadonlyArray<LeagueStandingRow>>([]);
  const [standingsLeagueLevel, setStandingsLeagueLevel] = useState(previousLeagueLevel);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable" | "error">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void loadAmplifyDataClient()
      .then((client) =>
        client.queries.getManagerSeasonView({
          managerProfileId,
          seasonMonth: currentMonth,
          leagueLevel: previousLeagueLevel,
          archiveSeasonMonth: previousMonth,
        }),
      )
      .then(({ data, errors }) => {
        if (!active) {
          return;
        }
        if (errors?.length || !data) {
          setStatus("error");
          return;
        }
        let payloadValue: unknown = data;
        if (typeof data === "string") {
          try {
            payloadValue = JSON.parse(data) as unknown;
          } catch {
            setStatus("error");
            return;
          }
        }
        const payload = seasonReviewPayloadSchema.safeParse(payloadValue);
        if (!payload.success) {
          setStatus("error");
          return;
        }
        const archive = payload.data.archives?.find((item) => item.seasonMonth === previousMonth);
        if (!archive) {
          setStandings([]);
          setStatus("unavailable");
          return;
        }
        let standingsValue: unknown = archive.standings;
        if (typeof archive.standings === "string") {
          try {
            standingsValue = JSON.parse(archive.standings) as unknown;
          } catch {
            setStatus("error");
            return;
          }
        }
        const parsedRows = z.array(LeagueStandingRowSchema).safeParse(standingsValue);
        if (!parsedRows.success) {
          setStatus("error");
          return;
        }
        setStandingsLeagueLevel(archive.leagueLevel);
        setStandings([...parsedRows.data].sort((left, right) => left.rank - right.rank));
        setStatus("ready");
      })
      .catch(() => {
        if (active) {
          setStatus("error");
        }
      });
    return () => {
      active = false;
    };
  }, [attempt, currentMonth, managerProfileId, previousLeagueLevel, previousMonth]);

  const previousMonthLabel = new Intl.DateTimeFormat("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${previousMonth}-01T00:00:00.000Z`));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-1rem)] max-w-5xl gap-5 overflow-y-auto border-slate-700 bg-slate-950 text-slate-100 sm:w-full sm:max-w-5xl">
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="text-xl sm:text-2xl">Review Last Season</DialogTitle>
          <DialogDescription className="text-slate-400">
            {previousMonthLabel} · Final standings from your previous season in Division{" "}
            {standingsLeagueLevel}.
          </DialogDescription>
        </DialogHeader>

        {status === "loading" ? (
          <div
            className="rounded-lg border border-slate-800 p-6 text-center text-sm text-slate-400"
            role="status"
          >
            Loading the previous season standings…
          </div>
        ) : status === "error" || status === "unavailable" ? (
          <div className="grid gap-3 rounded-lg border border-slate-800 p-5 text-sm text-slate-300">
            <p>
              {status === "error"
                ? "The season standings could not be loaded. Please try again."
                : "The previous season standings are not available yet. The monthly rollover may still be saving the archive."}
            </p>
            <div>
              <Button
                variant="outline"
                onClick={() => {
                  setStatus("loading");
                  setAttempt((value) => value + 1);
                }}
              >
                Try again
              </Button>
            </div>
          </div>
        ) : standings.length === 0 ? (
          <div className="rounded-lg border border-slate-800 p-6 text-center text-sm text-slate-400">
            No standings were recorded for the previous season.
          </div>
        ) : (
          <>
            <div className="grid gap-2 lg:hidden">
              {standings.map((row) => (
                <article
                  key={`${row.rank}-${row.teamName}`}
                  className="rounded-lg border border-slate-800 bg-slate-900/70 p-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="min-w-0 break-words font-semibold">
                      <span className="mr-2 text-slate-400">#{row.rank}</span>
                      {row.teamName}
                      {row.isBot && <span className="ml-2 text-xs text-slate-500">Bot</span>}
                    </h2>
                    <p className="shrink-0 text-right text-sm font-bold">
                      {row.tablePoints} <span className="font-normal text-slate-400">Pts</span>
                    </p>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
                    <div>
                      <dt className="text-slate-400">Played</dt>
                      <dd className="mt-0.5 font-medium">{row.played}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Won · Drawn · Lost</dt>
                      <dd className="mt-0.5 font-medium">
                        {row.won} · {row.drawn} · {row.lost}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Points for · against</dt>
                      <dd className="mt-0.5 font-medium">
                        {row.pointsFor} · {row.pointsAgainst}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Bonus points</dt>
                      <dd className="mt-0.5 font-medium">{row.bonusPoints}</dd>
                    </div>
                  </dl>
                </article>
              ))}
            </div>
            <div className="hidden overflow-x-auto rounded-lg border border-slate-800 lg:block">
              <table className="w-full min-w-[760px] border-collapse text-left text-sm">
                <caption className="sr-only">
                  Final league standings for {previousMonthLabel}
                </caption>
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
                        <span>{row.teamName}</span>
                        {row.isBot && <span className="ml-2 text-xs text-slate-500">Bot</span>}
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
            </div>
          </>
        )}

        <DialogFooter className="sticky bottom-0 z-10 border-t border-slate-800 bg-slate-950 pt-3">
          <Button className="min-h-11" onClick={onEnterNewSeason}>
            Enter New Season
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
