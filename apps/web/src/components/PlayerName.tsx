import { calculatePlayerQuality } from "@rugbyteam-manager/schemas";
import type { PlayerQualityInput } from "@rugbyteam-manager/schemas";

// One through five stars have their own palette, independent of attribute ratings.
const qualityFills = ["#000000", "#f59e0b", "#38bdf8", "#10b981", "#ffd700"] as const;

export function PlayerQuality({
  value,
  inTooltip = false,
}: {
  value: number;
  inTooltip?: boolean;
}) {
  // The first band includes zero. A single SVG keeps the stars on one line.
  const stars = Math.max(1, Math.ceil(value / 20));
  const graphic = (
    <svg
      role="img"
      aria-label={`Player Quality ${stars} of 5 stars`}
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
  if (inTooltip) {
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

// The name gets first use of the row. Tooltips always keep the full rating.
export function PlayerName({
  player,
  compact = false,
  inTooltip = false,
}: {
  player: PlayerQualityInput & { name: string };
  compact?: boolean;
  inTooltip?: boolean;
}) {
  return (
    <span
      className={`inline-flex min-w-0 max-w-full items-center align-middle ${inTooltip ? "gap-1" : ""}`}
    >
      <span
        className={`${inTooltip ? "min-w-0" : "max-w-full shrink-0"} ${compact ? "truncate" : "wrap-anywhere"}`}
      >
        {player.name}
      </span>
      <PlayerQuality value={calculatePlayerQuality(player)} inTooltip={inTooltip} />
    </span>
  );
}
