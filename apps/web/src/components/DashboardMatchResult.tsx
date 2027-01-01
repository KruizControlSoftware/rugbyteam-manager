import { TextHint } from "@/components/ui/tooltip";
import { TeamName } from "./BotAvatar";
import { useEffect, useRef, useState } from "react";
import type { ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { DEFAULT_AVATAR_128 } from "@/lib/avatar";
import { localClock, matchInstant } from "@/lib/local-time";
import { MatchTypeIcon, MatchTooltip, TeamIcon } from "./MatchIcons";

function ResultTeam({
  name,
  bot,
  avatar,
  away,
  compact,
}: {
  name: string;
  bot: boolean;
  avatar?: string;
  away: boolean;
  compact: boolean;
}) {
  return (
    <td className="py-2">
      <div
        data-team=""
        className={`relative flex items-center gap-1 overflow-hidden font-semibold @sm:gap-2 ${away ? "flex-row-reverse" : ""} ${compact ? "justify-center" : "justify-between"}`}
      >
        <MatchTooltip label={`${away ? "Away" : "Home"} team, ${name}`} description={name}>
          <TeamIcon bot={bot} name={name} avatar={avatar} />
        </MatchTooltip>
        <span
          aria-hidden="true"
          className={`w-max shrink-0 ${compact ? "invisible absolute" : ""}`}
        >
          <TeamName name={name} bot={bot} />
        </span>
      </div>
    </td>
  );
}

export function DashboardMatchResult({
  match,
  myTeamId,
  myAvatarUrl,
}: {
  match: ScheduledMatchFixture;
  myTeamId: string;
  myAvatarUrl?: string;
}) {
  const kickoff = matchInstant(match.matchDateGmt, match.matchTimeGmt);
  const avatar = myAvatarUrl || DEFAULT_AVATAR_128;
  const row = useRef<HTMLTableRowElement>(null);
  const [compact, setCompact] = useState(true);
  useEffect(() => {
    // Measure both complete names, including when hidden. The size of the
    // measuring spans stays intrinsic, so hiding them cannot toggle the layout.
    const cells = Array.from(row.current?.querySelectorAll<HTMLElement>("[data-team]") ?? []);
    const measure = () =>
      setCompact(
        cells.some((cell) => {
          const icon = cell.firstElementChild;
          const name = cell.lastElementChild;
          return (
            !icon ||
            !name ||
            icon.getBoundingClientRect().width +
              name.getBoundingClientRect().width +
              Number.parseFloat(getComputedStyle(cell).columnGap) >
              cell.getBoundingClientRect().width
          );
        }),
      );
    const resize = new ResizeObserver(measure);
    for (const cell of cells) {
      resize.observe(cell);
      for (const child of cell.children) {
        resize.observe(child);
      }
    }
    measure();
    return () => resize.disconnect();
  }, [match.homeTeamName, match.awayTeamName]);

  const date = kickoff.toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  const time = localClock(kickoff);
  return (
    <tr ref={row} className="border-t border-slate-700 text-slate-100">
      <td className="text-left text-slate-300 tabular-nums">
        <TextHint functional text={date + " " + time}>
          <time dateTime={kickoff.toISOString()}>
            <span className="hidden @sm:inline">{date}</span>
            <span className="@sm:hidden">
              {kickoff.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit" })}
            </span>{" "}
            {time}
          </time>
        </TextHint>
      </td>
      <td>
        <div className="flex justify-center">
          <MatchTypeIcon match={match} />
        </div>
      </td>
      <ResultTeam
        away={false}
        bot={match.homeIsBot}
        name={match.homeTeamName}
        avatar={match.homeTeamId === myTeamId ? avatar : undefined}
        compact={compact}
      />
      <td className="text-center">
        <strong className="inline-grid grid-cols-[1fr_auto_1fr] items-center gap-0.5 rounded-md bg-slate-800 px-1 py-1 text-center text-white tabular-nums @xs:gap-1 @sm:px-1.5">
          <span>{match.homeScore}</span>–<span>{match.awayScore}</span>
        </strong>
      </td>
      <ResultTeam
        away
        bot={match.awayIsBot}
        name={match.awayTeamName}
        avatar={match.awayTeamId === myTeamId ? avatar : undefined}
        compact={compact}
      />
    </tr>
  );
}
