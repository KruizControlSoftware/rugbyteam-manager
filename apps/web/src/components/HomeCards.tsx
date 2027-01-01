import { TextHint } from "@/components/ui/tooltip";
import type { ReactNode } from "react";
import { Button } from "./ui/button";
import { useDashboardRefreshing } from "./DashboardRefresh";
import {
  cupSignals,
  DataHint,
  DepartingPlayer,
  HomeHints,
  matchSignals,
  positionSignals,
} from "./HomeDetails";
import { MAX_ACTIVE_PLAYERS } from "@rugbyteam-manager/schemas";
import type { ClubStatus, VirtualPlayer } from "@rugbyteam-manager/schemas";
import type { SeasonMatchItem } from "./SeasonScheduleView";
import { competitions, cupPhase, CompetitionIcon } from "./MatchIcons";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { localClock, matchInstant } from "@/lib/local-time";
import { WEEKLY_FRIENDLIES } from "@/lib/friendly-slots";
import { healthDetails } from "@/lib/club-health";
import type { HealthLog, Signal } from "@/lib/club-health";

export function departures<T extends Pick<VirtualPlayer, "id" | "age" | "status">>(
  players: ReadonlyArray<T>,
) {
  const active = players.filter((p) => p.status === "active");
  const retired = active.filter((p) => p.age >= 36);
  // Rollover fills newly vacant places before releasing over-age youth.
  const spaces = Math.max(0, MAX_ACTIVE_PLAYERS - active.length + retired.length);
  const released = players
    .filter((p) => p.status === "youth" && p.age === 19)
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(spaces);
  return { retired, released };
}

export function cupProgress(matches: ReadonlyArray<SeasonMatchItem>, club: string) {
  const rounds = matches
    .filter((m) => m.competitionType === "cup" && (m.homeTeamId === club || m.awayTeamId === club))
    .sort((a, b) => (b.cupRound ?? 0) - (a.cupRound ?? 0));
  const next = rounds.find((m) => m.status !== "completed");
  const last = rounds.find((m) => m.status === "completed");
  const phase = next && cupPhase(next);
  if (
    !last ||
    last.homeScore === null ||
    last.awayScore === null ||
    last.homeScore === last.awayScore
  ) {
    return { phase };
  }
  const won =
    last.homeTeamId === club ? last.homeScore > last.awayScore : last.awayScore > last.homeScore;
  if (last.cupRound === 4) {
    return { outcome: won ? "Finished as Cup-winner" : "Out of the Cup", winner: won };
  }
  if (!won) {
    return { outcome: "Out of the Cup" };
  }
  const advancedTo = last.cupRound ? cupPhase({ ...last, cupRound: last.cupRound + 1 }) : undefined;
  return {
    phase: phase ?? advancedTo,
    awaitingDraw: !next,
    advancedTo,
    outcome: advancedTo ? "Through to the " + advancedTo : undefined,
  };
}

// Settlement follows the GMT competition day, including the last Sunday
// of a month. Use the same snapshot for its label and all four counts.
function pendingSettlements(status: ClubStatus) {
  const day = new Date(status.day);
  const tomorrow = new Date(day.getTime() + 86_400_000);
  const period = tomorrow.getUTCDate() === 1 ? "season" : day.getUTCDay() === 0 ? "week" : "today";
  const { league, cup, challenge, friendly } = status[period];
  const pending = [league, cup, challenge, friendly].reduce(
    (total, { received, expected }) => total + Math.max(0, expected - received),
    0,
  );
  return {
    label: { today: "Today", week: "Week", season: "Season" }[period],
    text:
      pending === 0
        ? "All matches processed"
        : pending === 1
          ? "1 match pending"
          : pending + " matches pending",
  };
}

function PositionChange({ delta }: { delta: number }) {
  const color = delta > 0 ? "text-green-400" : delta < 0 ? "text-red-400" : "text-sky-200";
  return (
    <span className={"font-semibold tabular-nums " + color}>
      {delta > 0 ? "+" + delta : String(delta)}
    </span>
  );
}

type HomeProps = {
  status?: ClubStatus;
  club: string;
  division: number;
  matches: ReadonlyArray<SeasonMatchItem>;
  projectedKickoffs?: ReadonlyArray<SeasonMatchItem>;
  players: ReadonlyArray<VirtualPlayer>;
  now: Date;
  log: HealthLog;
  refresh: () => void;
  canChallenge: boolean;
  availability?: { hasOtherHumans: boolean; friendlyMatchesRemaining: number } | null;
  cupReserved: boolean;
  openMatch: (view: "challenge" | "friendly") => void;
};

const eventRows =
  "grid grid-cols-[minmax(0,min(40%,8.5rem))_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5";

function EventRow({
  label,
  children,
  spacing = "",
  signals,
  note,
}: {
  label: string;
  children: ReactNode;
  spacing?: string;
  signals?: ReadonlyArray<Signal>;
  note?: string;
}) {
  return (
    <div className={"col-span-2 grid grid-cols-subgrid items-baseline " + spacing}>
      <dt className="font-medium text-slate-300">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">
        {signals ? (
          <DataHint field={label} signals={signals} note={note}>
            {children}
          </DataHint>
        ) : (
          children
        )}
      </dd>
    </div>
  );
}

function Departures({ label, players }: { label: string; players: ReadonlyArray<VirtualPlayer> }) {
  const signals = ["offline", "monthly", "seasonChange"] as const;
  return (
    <EventRow label={label}>
      {!players.length ? (
        <>
          <DataHint field={label} signals={signals}>
            None
          </DataHint>
        </>
      ) : (
        <ul className="grid gap-1">
          {players.map((player) => (
            <li key={player.id}>
              <DataHint field={label + " · " + player.name} signals={signals}>
                <DepartingPlayer player={player} />
              </DataHint>
            </li>
          ))}
        </ul>
      )}
    </EventRow>
  );
}

const menuSignals = [...matchSignals, "menu", "own"] as const;
const settlementSignals = [...cupSignals, "league", "own"] as const;

function fixtureSignals(match?: SeasonMatchItem): ReadonlyArray<Signal> {
  if (!match) {
    return [...matchSignals, "own", "draw"];
  }
  return match.status === "completed" ? matchSignals : [...matchSignals, "own", "weekly"];
}

function Fixtures({
  today,
  club,
  checked,
  projectedKickoffs,
}: {
  today: ReadonlyArray<SeasonMatchItem>;
  club: string;
  checked: boolean;
  projectedKickoffs?: ReadonlyArray<SeasonMatchItem>;
}) {
  if (!today.length) {
    return (
      <>
        <DataHint field="Today's Fixtures" signals={fixtureSignals()}>
          {checked ? "None" : "Checking fixtures…"}
        </DataHint>
      </>
    );
  }
  return (
    <ul className="grid gap-1.5">
      {today.map((m) => {
        const home = m.homeTeamId === club;
        const opponent = home ? m.awayTeamName : m.homeTeamName;
        const time = matchInstant(m.matchDateGmt, m.matchTimeGmt);
        const label = competitions[m.competitionType].label;
        return (
          <li key={m.id} className="flex items-start gap-1.5">
            <TextHint functional text={label}>
              <span className="mt-0.5 w-5 shrink-0">
                <CompetitionIcon type={m.competitionType} />
                <span className="sr-only">{label}</span>
              </span>
            </TextHint>
            <span className="min-w-0">
              <DataHint
                field={label + " · " + opponent}
                note={
                  projectedKickoffs?.includes(m)
                    ? "This time reflects your pending kick-off preference. Please wait for the weekly schedule to confirm it."
                    : undefined
                }
                signals={fixtureSignals(m)}
              >
                <time className="font-semibold tabular-nums" dateTime={time.toISOString()}>
                  {localClock(time)}
                </time>
                {" · "}
                {opponent} ({home ? "Home" : "Away"})
                {m.status === "live" ? " · Live" : m.status === "completed" ? " · Played" : ""}
              </DataHint>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function upcomingEvents({
  club,
  matches,
  now,
  canChallenge,
  availability,
  cupReserved,
}: HomeProps) {
  const cup = cupProgress(matches, club);
  const day = now.toISOString().slice(0, 10);
  const today = matches
    .filter((m) => m.matchDateGmt === day)
    .sort((a, b) => a.matchTimeGmt.localeCompare(b.matchTimeGmt));
  const initiated = today.filter(
    (m) =>
      m.competitionType === "friendly" &&
      (m.initiatorTeamId
        ? m.initiatorTeamId === club
        : m.initiatedByHomeTeam !== undefined && m.initiatedByHomeTeam === (m.homeTeamId === club)),
  );
  const remaining = availability?.friendlyMatchesRemaining ?? 0;
  const possible = Math.min(WEEKLY_FRIENDLIES, remaining + initiated.length);
  const canPlay =
    !cupReserved && availability?.hasOtherHumans && !today.some((m) => m.status === "live");
  return {
    cup,
    currentCup: cup.winner ? "Cup Winner 🏆" : cup.phase,
    today,
    remaining,
    possible,
    showChallenge: canPlay && canChallenge,
    showFriendlies: canPlay && remaining > 0,
  };
}

function UpcomingEvents({
  status,
  club,
  division,
  projectedKickoffs,
  players,
  now,
  openMatch,
  events,
}: HomeProps & { events: ReturnType<typeof upcomingEvents> }) {
  const { cup, currentCup, today, remaining, possible, showChallenge, showFriendlies } = events;
  const friendlyAllowance = `You have ${remaining} left out of the ${possible} you had at the start of today (GMT).`;
  // Rollover draws the new Championship and opening Cup fixtures together.
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const drawDate = (
    <time dateTime={next.toISOString()}>
      {next.toLocaleDateString(undefined, { dateStyle: "medium" })}
    </time>
  );
  const closing = next.getTime() - now.getTime() <= 48 * 3_600_000;
  const { retired, released } = departures(players);
  const matchButton =
    "h-8 cursor-pointer border border-sky-400/60 bg-sky-800 px-2.5 text-xs font-semibold text-sky-50 hover:bg-sky-700";
  return (
    <Card className="h-auto min-w-0 border-slate-800">
      <CardHeader>
        <CardTitle>Upcoming Events</CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 grid-cols-1 gap-y-2.5 px-4 text-left text-sm text-slate-100 sm:px-6">
        <dl className={eventRows}>
          <EventRow label="Division" signals={["offline", "monthly", "seasonChange"]}>
            {division}
          </EventRow>
          <EventRow
            label="Position"
            signals={positionSignals}
            note={
              status && !status.position
                ? "The division list is incomplete. A position cannot be confirmed yet."
                : undefined
            }
          >
            {status?.position ?? "Pending"}
          </EventRow>
          {closing && (
            <EventRow label="Next season" signals={["monthly"]}>
              {drawDate}
            </EventRow>
          )}
          {currentCup ? (
            <EventRow
              label="Cup"
              spacing="pt-2"
              signals={cupSignals}
              note={
                cup.awaitingDraw && !status?.drawPending
                  ? "Your place is confirmed. Please wait for the remaining results before the next draw."
                  : undefined
              }
            >
              <span className="font-semibold text-cyan-200">{currentCup}</span>
            </EventRow>
          ) : (
            status && (
              <EventRow label="Next Cup" spacing="pt-2" signals={cupSignals}>
                {drawDate}
              </EventRow>
            )
          )}
        </dl>
        <hr className="border-slate-600/70" />
        <dl className={eventRows}>
          <EventRow label="Today's Fixtures" spacing="pb-2">
            <Fixtures
              today={today}
              club={club}
              checked={Boolean(status)}
              projectedKickoffs={projectedKickoffs}
            />
          </EventRow>
          {showChallenge && (
            <EventRow label="Challenge" signals={menuSignals}>
              <Button
                aria-description="Choose from up to five available teams ranked just above yours and review their lineups before starting a Challenge."
                size="sm"
                className={matchButton}
                onClick={() => openMatch("challenge")}
              >
                Challenge
              </Button>
            </EventRow>
          )}
          {showFriendlies && (
            <EventRow label="Friendlies" signals={menuSignals}>
              <Button
                data-hint-value={friendlyAllowance}
                aria-description={`Choose an opponent for a Friendly. ${friendlyAllowance} Your five weekly slots reset every Monday at 00:00 GMT. Only matches you start count.`}
                size="sm"
                className={matchButton}
                onClick={() => openMatch("friendly")}
                aria-label={"Challenge (" + remaining + "/" + possible + ") · Friendlies"}
              >
                Challenge ({remaining}/{possible})
              </Button>
            </EventRow>
          )}
        </dl>
        <hr className="border-slate-600/70" />
        <dl className={eventRows}>
          <Departures label="Retiring" players={retired} />
          <Departures label="Transferring" players={released} />
        </dl>
      </CardContent>
    </Card>
  );
}

function SeasonDetails({
  status,
  cup,
  matches,
  club,
}: {
  status: ClubStatus;
  cup: ReturnType<typeof cupProgress>;
  matches: HomeProps["matches"];
  club: string;
}) {
  const settlement = pendingSettlements(status);
  const ranking = status.challengeMovement;
  const hasChallenge = status.season.challenge.received > 0;
  const championship = status.championshipMovement ?? null;
  const awaitingTable =
    championship === null &&
    matches.some(
      (m) =>
        m.competitionType === "league" &&
        m.status === "completed" &&
        (m.homeTeamId === club || m.awayTeamId === club),
    );
  const heading = "font-semibold text-sky-200";
  return (
    <>
      <h3 className={heading}>Pending Settlements</h3>
      <dl className={eventRows}>
        <EventRow label={settlement.label} signals={settlementSignals}>
          {settlement.text}
        </EventRow>
      </dl>
      <hr className="border-slate-600/70" />
      <h3 className={heading}>Changes</h3>
      <dl className={eventRows}>
        <EventRow
          label="Championship"
          signals={positionSignals}
          note={
            awaitingTable && !status.standingsPending
              ? "The current position or the position before the last Championship kick-off could not be verified."
              : undefined
          }
        >
          {championship !== null ? (
            <PositionChange delta={championship} />
          ) : awaitingTable ? (
            "Pending"
          ) : (
            "No result yet"
          )}
        </EventRow>
        <EventRow label="Cup Result" signals={cupSignals}>
          {cup.outcome ? (
            <span
              className={
                cup.winner ? "text-emerald-400" : cup.advancedTo ? "text-white" : "text-amber-300"
              }
            >
              {cup.outcome}
            </span>
          ) : (
            "No result yet"
          )}
        </EventRow>
        <EventRow
          label="Global Ranking"
          signals={[...matchSignals, "own"]}
          note={
            hasChallenge && ranking === null
              ? "The ranking change for the latest Challenge could not be verified."
              : undefined
          }
        >
          {!hasChallenge ? (
            "No result yet"
          ) : ranking === null ? (
            "Unconfirmed"
          ) : (
            <PositionChange delta={ranking} />
          )}
        </EventRow>
      </dl>
    </>
  );
}

export function HomeCards(props: HomeProps) {
  const refreshing = useDashboardRefreshing();
  const { status, club, matches, now, log, refresh } = props;
  const events = upcomingEvents(props);
  const { cup, currentCup, today, showChallenge, showFriendlies } = events;
  // Count only hints on visible rows. An unavailable match menu, for example,
  // needs a warning here when both action rows are hidden.
  const explained = new Set<Signal>([
    ...positionSignals,
    ...(status ? settlementSignals : currentCup ? cupSignals : []),
    ...(today.length ? today.flatMap(fixtureSignals) : fixtureSignals()),
    ...(showChallenge || showFriendlies ? menuSignals : []),
  ]);
  const {
    active,
    resolved,
    refresh: canRefresh,
    hasExplained,
  } = healthDetails(log, now.getTime(), explained);
  return (
    <HomeHints.Provider value={{ log, refresh }}>
      <div className="grid min-w-0 gap-section lg:grid-cols-2">
        <UpcomingEvents {...props} events={events} />
        <Card className="min-w-0 border-slate-800">
          <CardHeader>
            <CardTitle>Season Status</CardTitle>
          </CardHeader>
          <CardContent className="grid min-w-0 grid-cols-1 gap-y-2.5 px-4 text-left text-sm text-slate-100 sm:px-6">
            {status ? (
              <SeasonDetails status={status} cup={cup} matches={matches} club={club} />
            ) : (
              <p>
                <DataHint field="Season data" signals={matchSignals}>
                  {log.fixtures?.resolvedAt === null
                    ? "Season data unavailable."
                    : "Checking results…"}
                </DataHint>
              </p>
            )}
          </CardContent>
        </Card>
      </div>
      <Card className="min-w-0 border-slate-800">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>System Status</CardTitle>
          {canRefresh && (
            <button
              aria-description="Check the server for updates and refresh the information on your dashboard."
              type="button"
              className="min-h-11 rounded-md border border-sky-400 bg-sky-900 px-4 text-sm hover:border-sky-200"
              onClick={refresh}
              disabled={refreshing}
              aria-busy={refreshing}
            >
              {refreshing ? "Refreshing…" : "Refresh Data"}
            </button>
          )}
        </CardHeader>
        <CardContent className="space-y-2 text-sm" role="status">
          {!active.length && (
            <p className={hasExplained ? "text-slate-300" : "text-emerald-200"}>
              {hasExplained
                ? "No additional issues to report."
                : status
                  ? "No issues detected for this club."
                  : "Checking club data…"}
            </p>
          )}
          {active.map(({ key, message }) => (
            <p className="text-amber-200" key={key}>
              <DataHint field="System Status" signals={[key]}>
                {message}
              </DataHint>
            </p>
          ))}
          {resolved.length > 0 && (
            <h3 className="font-medium">Cleared in this window within the last hour</h3>
          )}
          {resolved.map(({ message, at }) => (
            <p key={message} className="text-slate-300">
              {localClock(new Date(at))} · {message}
            </p>
          ))}
        </CardContent>
      </Card>
    </HomeHints.Provider>
  );
}
