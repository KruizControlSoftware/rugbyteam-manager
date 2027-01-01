import { getRating, OPPONENT_COLOURS } from "@rugbyteam-manager/schemas";
import type { AttributePriority, OpponentColour, TeamSkillKey } from "@rugbyteam-manager/schemas";
import { playerAttributePriority } from "@/lib/roster";
import type { PlayerRatingKey, PlayerTemplateSelection } from "@/lib/roster";
import { TextHint, Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const palette = [
  { text: "text-rose-200", badge: "border-rose-500/40 bg-rose-950/70" },
  { text: "text-amber-200", badge: "border-amber-500/40 bg-amber-950/70" },
  { text: "text-sky-100", badge: "border-sky-500/40 bg-sky-950/70" },
  { text: "text-emerald-200", badge: "border-emerald-500/40 bg-emerald-950/70" },
] as const;

const oneStarColors = [
  "text-rose-200",
  "text-amber-200",
  "text-sky-200",
  "text-emerald-200",
] as const;
const primaryColors = [
  "text-rose-300",
  "text-amber-300",
  "text-sky-300",
  "text-emerald-300",
] as const;

const priorityLabels = {
  1: { label: "Niche", color: "text-yellow-400" },
  2: { label: "Important", color: "text-orange-400" },
  3: { label: "Crucial", color: "text-red-400" },
} as const;

export function PriorityLabel({
  priority,
  columnWide = false,
}: {
  priority: AttributePriority | undefined;
  columnWide?: boolean;
}) {
  if (!priority) {
    return null;
  }
  const { label, color } = priorityLabels[priority];
  return (
    <span className={`font-tooltip-functional font-semibold ${color}`}>
      {columnWide ? `All ${label}` : label}
    </span>
  );
}

const monochromePalette = [
  { text: "text-neutral-400", badge: "border-neutral-700 bg-neutral-950" },
  { text: "text-neutral-300", badge: "border-neutral-600 bg-neutral-900" },
  { text: "text-neutral-200", badge: "border-neutral-500 bg-neutral-800" },
  { text: "text-neutral-50", badge: "border-neutral-400 bg-neutral-700" },
] as const;

interface RatingProps {
  value: number;
  attribute?: string;
  className?: string;
}

export function ratingColor(value: number, attribute?: TeamSkillKey) {
  return palette[getRating(value, attribute).band].text;
}

export function OpponentSquare({
  colour,
  label,
  priority,
}: {
  colour: OpponentColour;
  label: string;
  priority?: AttributePriority;
}) {
  const band = OPPONENT_COLOURS.indexOf(colour);
  return (
    <span
      role="img"
      aria-label={`${label} — ${colour}`}
      className={`inline-block size-2.5 shrink-0 bg-current ${valueStyle(band, priority)}`}
    />
  );
}

function valueStyle(band: number, priority?: AttributePriority) {
  switch (priority) {
    case 0:
      return "text-neutral-400";
    case 1:
      return oneStarColors[band];
    case 2:
      return primaryColors[band];
    case 3:
      return `${primaryColors[band]} font-bold underline`;
    default:
      return palette[band].text;
  }
}

export function playerRatingStyle(
  player: PlayerTemplateSelection,
  attribute: PlayerRatingKey,
  value: number,
) {
  return valueStyle(getRating(value, attribute).band, playerAttributePriority(player, attribute));
}

// Require the player's template for every player attribute, including editor drafts.
type RatingValueProps = {
  value: number;
  className?: string;
  suffix?: string;
  descriptiveTooltip?: boolean;
} & (
  | { player: PlayerTemplateSelection; attribute: PlayerRatingKey; inTooltip?: boolean }
  | { player?: never; attribute: TeamSkillKey; inTooltip?: never }
);

export function RatingValue({
  value,
  descriptiveTooltip = false,
  attribute,
  player,
  inTooltip,
  className = "",
  suffix = "",
}: RatingValueProps) {
  const { label, band } = getRating(value, attribute);
  const priority = player ? playerAttributePriority(player, attribute) : undefined;
  const style = `${valueStyle(band, priority)} ${className}`;
  // An independent rating (CON, AGG, NRG or MOR) has no template priority.
  // Zero is a separate case for a template attribute with no stars.
  const number = `${value}${suffix}`;
  if (!player || priority === 0) {
    return (
      <TextHint functional={!descriptiveTooltip} text={label}>
        <span className={style} aria-description={label}>
          {number}
        </span>
      </TextHint>
    );
  }
  const rating = <span className={palette[band].text}>{label}</span>;
  // Existing player previews must not open a second tooltip inside the first.
  if (inTooltip) {
    if (attribute === "constitution" || attribute === "energy" || attribute === "morale") {
      return rating;
    }
    return (
      <>
        {priority ? <PriorityLabel priority={priority} /> : rating}{" "}
        <TextHint functional text={priority ? label : undefined}>
          <span className={style} aria-description={priority ? label : undefined}>
            {number}
          </span>
        </TextHint>
      </>
    );
  }
  const description = priority ? `${label}, ${priorityLabels[priority].label}` : label;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={style} aria-label={`${number}, ${description}`}>
          {number}
        </span>
      </TooltipTrigger>
      <TooltipContent
        sideOffset={5}
        collisionPadding={8}
        className={`bg-slate-950 text-slate-100 ${descriptiveTooltip ? "font-tooltip-description" : ""}`}
      >
        {priority ? label : rating}
        {priority ? (
          <>
            {" "}
            · <PriorityLabel priority={priority} />
          </>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}

export function RatingBadge({
  value,
  attribute,
  className = "",
  monochrome = false,
}: RatingProps & { monochrome?: boolean }) {
  const { label, band } = getRating(value, attribute);
  const { text, badge } = (monochrome ? monochromePalette : palette)[band];
  return (
    <span className={`rounded-full px-2 py-0.5 text-2xs font-medium ${text} ${badge} ${className}`}>
      {label}
    </span>
  );
}
