import { TeamName } from "./BotAvatar";
import { ChevronLeft, ChevronRight, MoveHorizontal } from "lucide-react";
import { dayStart, useDayStart } from "@/lib/use-day-start";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { localClock, matchInstant } from "@/lib/local-time";
import { isElement } from "@/lib/utils";
import { competitions, cupPhase, MatchTooltip, MatchTypeIcon } from "./MatchIcons";
import { TextHint, Tooltip, TooltipContent, TooltipTrigger, useTooltipDelay } from "./ui/tooltip";
import type { SeasonMatchItem } from "./SeasonScheduleView";

const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

interface Fixture {
  match: SeasonMatchItem;
  kickoff: Date;
}

// Keep the season in GMT, but place each match on its local calendar day.
// A late or early kick-off can fall just outside the month's usual grid.
export function calendarWeeks(
  seasonMonth: string,
  fixtures: ReadonlyArray<SeasonMatchItem>,
  today = dayStart("local"),
) {
  const [year, month] = seasonMonth.split("-").map(Number);
  const last = new Date(year, month, 0).getDate();
  const byDay = new Map<number, Array<Fixture>>();
  for (const match of fixtures) {
    const kickoff = matchInstant(match.matchDateGmt, match.matchTimeGmt);
    const day = kickoff.getDate();
    // Season fixtures can cross just one midnight, including at New Year.
    const index = kickoff.getMonth() === month - 1 ? day : day === 1 ? last + 1 : 0;
    const entries = byDay.get(index) ?? [];
    entries.push({ match, kickoff });
    byDay.set(index, entries);
  }
  const firstDay = byDay.has(0) ? 0 : 1;
  const lastDay = byDay.has(last + 1) ? last + 1 : last;
  const offset = (new Date(year, month - 1, firstDay).getDay() + 6) % 7;
  const start = firstDay - offset;
  return Array.from({ length: Math.ceil((lastDay - start + 1) / 7) }, (_, week) =>
    weekdays.map((_, column) => {
      const index = start + week * 7 + column;
      if (index < firstDay || index > lastDay) {
        return null;
      }
      const date = new Date(year, month - 1, index);
      const games = byDay.get(index) ?? [];
      let prompt: string | undefined;
      if (index >= 1 && index <= last && date.getTime() >= today) {
        if (column === 6 && !games.some(({ match }) => match.competitionType === "cup")) {
          prompt = "Play Challenge or Friendlies";
        } else if (games.length === 0) {
          prompt = "Play Friendlies";
        }
      }
      return {
        prompt,
        isMonthEnd: index === last,
        label:
          index < 1 || index > last
            ? date.toLocaleDateString(undefined, { month: "short", day: "numeric" })
            : String(index),
        fixtures: games,
      };
    }),
  );
}

export function calendarPages(visible: number) {
  return Array.from({ length: Math.ceil(7 / visible) }, (_, i) =>
    Math.min(i * visible, 7 - visible),
  );
}

function CalendarTeamName({ name, mine, bot }: { name: string; mine: boolean; bot: boolean }) {
  const characters = Array.from(name);
  const shortened = characters.length > 20;
  const space = characters.lastIndexOf(" ", 19);
  const label = shortened
    ? characters
        .slice(0, space > 0 ? space : 19)
        .join("")
        .trimEnd() + "…"
    : name;
  if (bot && !mine) {
    return (
      <span>
        <MatchTooltip
          textTrigger
          label={name + ", AI controlled"}
          description={
            <>
              {shortened && <span className="block font-semibold">{name}</span>}
              <span className="font-tooltip-description">AI controlled</span>
            </>
          }
        >
          <TeamName name={label} bot />
        </MatchTooltip>
      </span>
    );
  }
  return (
    <TextHint functional text={shortened ? name : undefined}>
      <span
        className={mine ? "font-bold text-yellow-300" : undefined}
        aria-label={shortened ? name : undefined}
      >
        {label}
      </span>
    </TextHint>
  );
}

function FixtureDetails({
  fixture,
  myTeamId,
  extendedDate,
}: {
  fixture: Fixture;
  myTeamId: string;
  extendedDate: boolean;
}) {
  const { match, kickoff } = fixture;
  const phase = cupPhase(match);
  const completed =
    match.status === "completed" && match.homeScore !== null && match.awayScore !== null;
  return (
    <article className="px-1 @[10.5rem]:px-1.5 text-slate-100">
      <div
        className={`flex h-8 items-end justify-end text-xs font-medium tabular-nums ${extendedDate ? "pl-10" : "pl-5"} [&>button]:items-end [&>button]:pb-1.5 [&>button]:w-6`}
      >
        <MatchTypeIcon match={match} />
        <span aria-hidden="true" className="shrink-0">
          &nbsp;
        </span>
        {phase && (
          <span className="mr-1 mb-1.5 text-center text-[0.625rem] leading-none tracking-tight text-white @[12rem]:text-xs @[12rem]:leading-none">
            {phase}
          </span>
        )}
        <time
          className={`mb-1.5 shrink-0 leading-none ${competitions[match.competitionType].color}`}
          dateTime={kickoff.toISOString()}
        >
          {localClock(kickoff)}
        </time>
      </div>
      <p className="grid h-4 grid-cols-[1fr_auto_1fr] items-center gap-0.5 text-center text-xs leading-4 font-semibold tabular-nums">
        {completed ? (
          <>
            <span className="text-right text-emerald-300">{match.homeScore}</span>
            <span className="text-emerald-300">–</span>
            <span className="text-left text-emerald-300">{match.awayScore}</span>
          </>
        ) : match.status === "live" ? (
          <span className="col-span-full text-slate-300">In progress</span>
        ) : (
          <span className="col-span-full text-[0.625rem] leading-4 font-normal text-gray-300 italic">
            Scheduled
          </span>
        )}
      </p>
      <div className="-mx-0.5 mt-0.5 grid grid-cols-[1fr_auto_1fr] items-start gap-0.5 text-[clamp(0.625rem,5.5cqi,0.6875rem)] leading-[1.125] font-medium tracking-tight [overflow-wrap:anywhere] [&>span:first-child]:text-right">
        <CalendarTeamName
          name={match.homeTeamName}
          bot={match.homeIsBot}
          mine={match.homeTeamId === myTeamId}
        />
        <span className="text-slate-400">-</span>
        <CalendarTeamName
          name={match.awayTeamName}
          bot={match.awayIsBot}
          mine={match.awayTeamId === myTeamId}
        />
      </div>
    </article>
  );
}

export function DayMatchList({ fixtures }: { fixtures: ReadonlyArray<Fixture> }) {
  return (
    <ul className="grid gap-y-1.5 text-xs leading-snug [overflow-wrap:anywhere]">
      {fixtures.map(({ match }) => (
        <li key={match.id} className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          <span className="text-right">{match.homeTeamName}</span>{" "}
          <span className="font-semibold whitespace-nowrap text-sky-200 tabular-nums">
            {match.status === "completed" &&
            typeof match.homeScore === "number" &&
            typeof match.awayScore === "number"
              ? `${match.homeScore} - ${match.awayScore}`
              : match.status === "live"
                ? "In progress"
                : "Scheduled"}
          </span>{" "}
          <span>{match.awayTeamName}</span>
        </li>
      ))}
    </ul>
  );
}

function CalendarDay({
  label,
  fixtures,
  prompt,
  myTeamId,
}: {
  label: string;
  fixtures: ReadonlyArray<Fixture>;
  prompt?: string;
  myTeamId: string;
}) {
  const [selected, setSelected] = useState(0);
  const [showList, setShowList] = useState(false);
  const current = selected < fixtures.length ? selected : 0;
  const multiple = fixtures.length > 1;
  const hover = useTooltipDelay(multiple && !showList);
  function changeList(open: boolean) {
    hover.cancel();
    setShowList(open);
  }
  return (
    <div
      className="@container relative h-[var(--day-height)] overflow-y-auto"
      onPointerOver={
        multiple
          ? (event) => {
              const { target } = event;
              if (event.pointerType === "touch" || !isElement(target)) {
                return;
              }
              // The match type and team names have their own tooltips.
              if (target.closest("article button, article [data-slot=tooltip-trigger]")) {
                changeList(false);
              } else {
                hover.schedule(() => setShowList(true));
              }
            }
          : undefined
      }
      onPointerLeave={multiple ? () => changeList(false) : undefined}
    >
      <div className="absolute top-0 left-2 flex h-8 items-center gap-1 text-2xs font-medium text-slate-400 tabular-nums">
        {label}
        {multiple && (
          <Tooltip open={showList} onOpenChange={changeList} disableHoverableContent>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`Match ${current + 1} of ${fixtures.length}. Show next match`}
                className={`flex w-max items-center rounded border border-sky-700 whitespace-nowrap bg-sky-950 pl-1 text-sky-100 hover:border-sky-300 ${fixtures.some(({ match }) => match.competitionType === "cup") ? "absolute top-7 -left-1 h-5" : "h-6"}`}
                onClick={() => {
                  changeList(false);
                  setSelected((current + 1) % fixtures.length);
                }}
              >
                {current + 1}/{fixtures.length}
                <ChevronRight size={12} aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent
              sideOffset={5}
              collisionPadding={8}
              className="pointer-events-none max-w-[min(30rem,90vw)] bg-slate-950 text-slate-100 shadow-lg"
            >
              <DayMatchList fixtures={fixtures} />
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      {fixtures.length > 0 && (
        <div aria-live={fixtures.length > 1 ? "polite" : undefined}>
          <FixtureDetails
            fixture={fixtures[current]}
            myTeamId={myTeamId}
            extendedDate={label.length > 2}
          />
        </div>
      )}
      {prompt && (
        <span
          className={`grid place-items-center px-1 text-center text-2xs leading-tight text-gray-300 italic ${fixtures.length ? "mt-1" : "h-full"}`}
        >
          {prompt}
        </span>
      )}
    </div>
  );
}

export function MatchCalendar({
  seasonMonth,
  fixtures,
  myTeamId,
}: {
  myTeamId: string;
  seasonMonth: string;
  fixtures: ReadonlyArray<SeasonMatchItem>;
}) {
  const today = useDayStart("local");
  const weeks = useMemo(
    () => calendarWeeks(seasonMonth, fixtures, today),
    [seasonMonth, fixtures, today],
  );
  // A Sunday can already have an ad hoc game and still show its prompt.
  const sharedPrompt = weeks.some((week) => week.some((day) => day?.prompt && day.fixtures.length));
  const viewport = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(7);
  const [first, setFirst] = useState(0);
  const pages = calendarPages(visible);
  const page = pages.reduce(
    (best, start, i) => (Math.abs(start - first) < Math.abs(pages[best] - first) ? i : best),
    0,
  );
  const paged = visible < 7;

  useLayoutEffect(() => {
    const element = viewport.current!;
    const measure = () => {
      // A day needs space for the kick-off time and two readable team names.
      const minWidth = 9.5 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      setVisible(Math.max(1, Math.min(7, Math.floor(element.clientWidth / minWidth))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function goTo(index: number) {
    const element = viewport.current;
    if (!element || pages[index] === undefined) {
      return;
    }
    element.scrollTo({ left: (pages[index] * element.clientWidth) / visible });
  }

  return (
    <div className="min-w-0">
      {paged && (
        <div className="mb-2 flex items-center justify-between gap-1 text-sky-100">
          <button
            aria-description="Show earlier days of this season in the calendar"
            type="button"
            className="grid size-10 shrink-0 place-items-center rounded-md border border-blue-500 bg-blue-950 hover:border-sky-300 disabled:opacity-30"
            aria-label="Previous days"
            disabled={page === 0}
            onClick={() => goTo(page - 1)}
          >
            <ChevronLeft aria-hidden="true" size={20} />
          </button>
          <div className="text-center text-xs">
            <p className="flex items-center justify-center gap-1 text-slate-300">
              <MoveHorizontal aria-hidden="true" size={16} /> Scroll sideways
            </p>
            <p aria-live="polite" className="font-semibold">
              {weekdays[pages[page]].slice(0, 3)}
              {visible > 1 && " – " + weekdays[pages[page] + visible - 1].slice(0, 3)}
            </p>
          </div>
          <button
            aria-description="Show later days of this season in the calendar"
            type="button"
            className="grid size-10 shrink-0 place-items-center rounded-md border border-blue-500 bg-blue-950 hover:border-sky-300 disabled:opacity-30"
            aria-label="Next days"
            disabled={page === pages.length - 1}
            onClick={() => goTo(page + 1)}
          >
            <ChevronRight aria-hidden="true" size={20} />
          </button>
        </div>
      )}
      <div
        ref={viewport}
        role="region"
        aria-label="Match calendar"
        tabIndex={paged ? 0 : undefined}
        className="snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-lg ring-1 ring-slate-700 focus-visible:outline-sky-300 motion-safe:scroll-smooth"
        onScroll={({ currentTarget }) =>
          setFirst(Math.round((currentTarget.scrollLeft * visible) / currentTarget.clientWidth))
        }
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            goTo(page + (event.key === "ArrowLeft" ? -1 : 1));
          }
        }}
      >
        <table
          className={`table-fixed border-separate border-spacing-0 ${sharedPrompt ? "[--day-height:7.5rem]" : "[--day-height:6rem]"}`}
          style={{ width: `${700 / visible}%` }}
          aria-label={`Season ${seasonMonth} fixtures`}
        >
          <thead>
            <tr>
              {weekdays.map((day, i) => (
                <th
                  scope="col"
                  key={day}
                  className={`border-r border-slate-700 bg-blue-950 py-2.5 text-center text-sm font-semibold text-sky-100 last:border-r-0 ${pages.includes(i) ? "snap-start" : ""}`}
                >
                  {day}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week, i) => (
              <tr key={i}>
                {week.map((day, column) => (
                  <td
                    key={weekdays[column]}
                    className={`border-t border-r border-slate-700 p-0 align-top last:border-r-0 ${day?.fixtures.length ? "bg-card-raised" : day ? "bg-slate-900" : "bg-slate-950"}`}
                  >
                    {day && (
                      <CalendarDay
                        key={day.label}
                        label={day.label}
                        fixtures={day.fixtures}
                        prompt={day.prompt}
                        myTeamId={myTeamId}
                      />
                    )}
                    {!day && week[column - 1]?.isMonthEnd && (
                      <span className="grid h-[var(--day-height)] place-items-center text-2xs text-gray-300 italic">
                        Next Season
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
