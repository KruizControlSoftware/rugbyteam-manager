import { calculatePlayerQuality, STARTING_POSITIONS } from "@rugbyteam-manager/schemas";
import type { PlayerQualityInput } from "@rugbyteam-manager/schemas";
import { qualityStars, rosterPositionCode } from "@/lib/roster";

// One through five stars have their own palette, independent of attribute ratings.
const qualityFills = ["#000000", "#f59e0b", "#38bdf8", "#10b981", "#ffd700"] as const;

export function PlayerQuality({
  value,
  label = "Player Quality",
  alwaysVisible = false,
}: {
  value: number;
  label?: string;
  alwaysVisible?: boolean;
}) {
  // The first band includes zero. A single SVG keeps the stars on one line.
  const stars = qualityStars(value);
  const graphic = (
    <svg
      role="img"
      aria-label={`${label} ${stars} of 5 stars`}
      viewBox={`0 0 ${stars * 20} 20`}
      fill={qualityFills[stars - 1]}
      stroke={stars === 1 ? "#cbd5e1" : undefined}
      strokeWidth="1.8"
      strokeLinejoin="round"
      paintOrder="stroke fill"
      className="inline-block size-auto h-[clamp(0.5625rem,2.8vw,0.95em)] shrink-0 align-middle"
    >
      {Array.from({ length: stars }, (_, index) => (
        <path
          key={index}
          transform={`translate(${20 * index} 0)`}
          d="M10 1 12.8 6.8 19 7.7 14.5 12.1 15.6 18.5 10 15.5 4.4 18.5 5.5 12.1 1 7.7 7.2 6.8Z"
        />
      ))}
    </svg>
  );
  if (alwaysVisible) {
    return graphic;
  }
  return (
    <span
      className="quality-stars"
      style={{ fontSize: `calc(${stars} * clamp(0.5625rem, 2.8vw, 0.95em) + 0.25rem)` }}
    >
      {graphic}
    </span>
  );
}

function QualityChange({ change, player = false }: { change: number; player?: boolean }) {
  if (change === 0) {
    return player ? "Player unchanged" : "Quality unchanged";
  }
  const gain = player ? "Player wins" : "Quality gain";
  const loss = player ? "Player loses" : "Quality loss";
  return (
    <>
      {change > 0 ? gain : loss}:{" "}
      <span className={change > 0 ? "text-green-400" : "text-red-400"}>{Math.abs(change)}</span>
    </>
  );
}

export function LineupDragPreview({
  player,
  targetSlot,
  occupant,
}: {
  player: PlayerQualityInput & { name: string };
  targetSlot?: number;
  occupant?: PlayerQualityInput;
}) {
  if (targetSlot !== undefined) {
    const current = occupant ? calculatePlayerQuality(occupant, targetSlot) : 0;
    const projected = calculatePlayerQuality(player, targetSlot);
    // A starter may already be playing outside his original template position.
    const template = calculatePlayerQuality(player, null);
    return (
      <span className="font-tooltip-functional text-xs tabular-nums sm:text-sm">
        <QualityChange change={projected - current} /> (
        <QualityChange player change={projected - template} />)
      </span>
    );
  }
  const code =
    STARTING_POSITIONS.find((pos) => pos.number === player.lineupSlot)?.code ??
    rosterPositionCode(player);
  return (
    <>
      <span className="font-name truncate">{player.name}</span>
      <span className="font-name shrink-0 font-mono text-xs text-sky-300">
        ({code ?? "Custom"})
      </span>
      <PlayerQuality value={calculatePlayerQuality(player)} alwaysVisible />
    </>
  );
}

function TemplateCode({ code }: { code: string }) {
  return (
    <span
      data-candidate-code=""
      className="shrink-0 overflow-hidden data-collapsed:invisible data-collapsed:w-0"
    >
      <span className="block w-max font-mono text-xs whitespace-pre text-sky-300"> {code}</span>
    </span>
  );
}

// Keep the full code measurable when collapsed so both the position dropdown
// and confirmation can restore it as soon as the name and stars leave room.
function fitCandidate(row: HTMLSpanElement | null) {
  if (!row?.isConnected) {
    return;
  }
  const name = row.querySelector("[data-candidate-name]")!;
  const rating = row.lastElementChild!;
  const code = row.querySelector("[data-candidate-code]");
  const original = row.querySelector("[data-candidate-original]");
  const update = () => {
    // The responsive star strip reserves one em, even when it has shrunk.
    const ratingWidth = rating.classList.contains("quality-stars")
      ? Number.parseFloat(getComputedStyle(rating).fontSize)
      : rating.getBoundingClientRect().width;
    const spare =
      row.getBoundingClientRect().width - name.getBoundingClientRect().width - ratingWidth;
    const starsWidth = original?.firstElementChild?.getBoundingClientRect().width ?? 0;
    const codeWidth = code?.firstElementChild?.getBoundingClientRect().width ?? 0;
    original?.toggleAttribute("data-collapsed", spare + 0.5 < starsWidth);
    code?.toggleAttribute("data-collapsed", spare + 0.5 < starsWidth + codeWidth);
  };
  update();
  const observer = new ResizeObserver(update);
  for (const element of [row, name, rating, code?.firstElementChild, original?.firstElementChild]) {
    if (element) {
      observer.observe(element);
    }
  }
  return () => observer.disconnect();
}

export function LineupCandidate({
  player,
  lineupSlot,
}: {
  player: PlayerQualityInput & { name: string };
  lineupSlot: number;
}) {
  const original = calculatePlayerQuality(player, null);
  const projected = calculatePlayerQuality(player, lineupSlot);
  const compare = qualityStars(original) !== qualityStars(projected);
  const code = rosterPositionCode(player);

  return (
    <span ref={fitCandidate} className="flex w-full min-w-0 items-center">
      <span className="flex min-w-0 items-center">
        <span data-candidate-name="" className="max-w-full shrink-0 wrap-anywhere">
          {player.name}
        </span>
        {code && <TemplateCode code={code} />}
        {compare && (
          <span
            data-candidate-original=""
            className="shrink-0 overflow-hidden data-collapsed:invisible data-collapsed:w-0"
          >
            <span className="flex w-max pl-1">
              <PlayerQuality value={original} label="Original Quality" alwaysVisible />
            </span>
          </span>
        )}
      </span>
      <span className={`flex shrink-0 items-center ${compare ? "" : "pl-1"}`}>
        {compare && (
          <span className="whitespace-pre" aria-hidden="true">
            {" => "}
          </span>
        )}
        <PlayerQuality
          value={projected}
          label={compare ? "Position Quality" : "Original Quality"}
          alwaysVisible
        />
      </span>
    </span>
  );
}

// The name gets first use of the row. Tooltips always keep the full rating.
export function PlayerName({
  player,
  compact = false,
  inTooltip = false,
  showTemplateCode = false,
}: {
  player: PlayerQualityInput & { name: string };
  compact?: boolean;
  inTooltip?: boolean;
  showTemplateCode?: boolean;
}) {
  const code = showTemplateCode ? rosterPositionCode(player) : undefined;
  return (
    <span
      ref={code ? fitCandidate : undefined}
      className={`inline-flex min-w-0 max-w-full items-center align-middle ${inTooltip ? "gap-1" : ""} ${code ? "w-full" : ""}`}
    >
      <span
        data-candidate-name={code ? "" : undefined}
        className={`${inTooltip ? "min-w-0" : "max-w-full shrink-0"} ${compact ? "truncate" : "wrap-anywhere"}`}
      >
        {player.name}
      </span>
      {code && <TemplateCode code={code} />}
      <PlayerQuality value={calculatePlayerQuality(player)} alwaysVisible={inTooltip} />
    </span>
  );
}
