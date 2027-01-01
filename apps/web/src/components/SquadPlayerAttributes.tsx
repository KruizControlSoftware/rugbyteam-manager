import { useId, useLayoutEffect, useRef, useState } from "react";
import { isElement } from "@/lib/utils";
import type { ReactElement } from "react";
import { Popover } from "radix-ui";
import {
  HEIGHT_LABELS,
  PLAYER_ATTRIBUTE_RULES,
  PRIORITY_ATTRIBUTE_KEYS,
  STARTING_POSITIONS,
} from "@rugbyteam-manager/schemas";
import type {
  AttributePreviewBar,
  OpponentRatings,
  PriorityAttributeKey,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import {
  BicepsFlexed,
  Brain,
  Eye,
  Footprints,
  Gauge,
  Hand,
  HeartPulse,
  Info,
  Scale,
  Shield,
  createLucideIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  OpponentSquare,
  playerRatingStyle,
  PriorityLabel,
  RatingValue,
} from "@/components/ui/rating";
import type { PlayerRatingKey } from "@/lib/roster";
import { playerAttributePriority, rosterPositionLabel } from "@/lib/roster";
import { PlayerName } from "./PlayerName";
import { DEFAULT_TOOLTIP_DELAY, TextHint } from "./ui/tooltip";

const Ruck = createLucideIcon("Ruck", [
  ["path", { d: "M2 5h4l4 5-6 4-2 6M22 5h-4l-4 5 6 4 2 6", key: "players" }],
  ["ellipse", { cx: "12", cy: "18", rx: "4", ry: "2.5", key: "ball" }],
]);
const Kick = createLucideIcon("Kick", [
  ["path", { d: "M4 3v18M20 3v18M4 14h16", key: "posts" }],
  ["ellipse", { cx: "12", cy: "7", rx: "2.5", ry: "4", transform: "rotate(30 12 7)", key: "ball" }],
]);

const icons = {
  strength: BicepsFlexed,
  speed: Gauge,
  agility: Footprints,
  stamina: HeartPulse,
  handling: Hand,
  tackling: Shield,
  rucking: Ruck,
  kicking: Kick,
  vision: Eye,
  composure: Brain,
  discipline: Scale,
} satisfies Record<PriorityAttributeKey, LucideIcon>;

const iconColors = {
  "Core Physical": "text-sky-300",
  "Technical Skill": "text-emerald-300",
  "Mental Skill": "text-violet-300",
};

// Allow the pointer to cross the gap between a card and its floating panel.
function useHoverPanel(suspended = false) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  function cancel() {
    window.clearTimeout(timer.current);
  }
  // A native drag can send late hover events to either card. Cancel timers
  // at both boundaries and never carry an open preview across the move.
  useLayoutEffect(() => () => window.clearTimeout(timer.current), [suspended]);
  if (suspended && open) {
    setOpen(false);
  }
  function show(value: boolean, delay = 0) {
    cancel();
    if (suspended) {
      return;
    }
    if (delay) {
      timer.current = window.setTimeout(() => setOpen(value), delay);
    } else {
      setOpen(value);
    }
  }
  return { open, show, cancel, leave: () => show(false, 200) };
}

function legendSide(rect: DOMRect) {
  const room = {
    right: window.innerWidth - rect.right,
    left: rect.left,
    bottom: window.innerHeight - rect.bottom,
    top: rect.top,
  };
  const sides = ["right", "left", "bottom", "top"] as const;
  return sides.reduce((best, side) => (room[side] > room[best] ? side : best));
}

function AttributeIcon({ attribute }: { attribute: PriorityAttributeKey }) {
  const Icon = icons[attribute];
  const { category } = PLAYER_ATTRIBUTE_RULES[attribute];
  return <Icon aria-hidden="true" className={`size-4 shrink-0 ${iconColors[category]}`} />;
}

type TrainingBar = AttributePreviewBar & { key: PriorityAttributeKey };
type OpponentPlayer = { name: string; ratings: OpponentRatings };
type PlayerPreviewProps = {
  player: VirtualPlayer | OpponentPlayer;
  trainingBars?: ReadonlyArray<TrainingBar>;
  drillEffects?: ReadonlySet<PlayerRatingKey>;
};

export function OpponentName({
  player,
  compact = false,
}: {
  player: OpponentPlayer;
  compact?: boolean;
}) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-baseline gap-1.5">
      <span className={compact ? "truncate" : "min-w-0 wrap-anywhere"}>{player.name}</span>
      <OpponentSquare label="Player Quality" colour={player.ratings.quality} />
    </span>
  );
}

function TrainingAttribute({ player, bar: b }: { player: VirtualPlayer; bar: TrainingBar }) {
  const currentPct = Math.min(100, (b.currentValue / b.max) * 100);
  const bluePct = Math.min(100 - currentPct, (Math.max(0, b.priorUnappliedGain) / b.max) * 100);
  const yellowPct = Math.min(
    100 - currentPct - bluePct,
    (Math.max(0, b.thisExerciseDelta) / b.max) * 100,
  );

  return (
    <div>
      <div className="flex flex-wrap justify-between gap-x-1 text-3xs">
        <span className="flex items-center gap-1">
          <AttributeIcon attribute={b.key} />
          {b.label}
        </span>
        <span className="tabular-nums">
          <RatingValue inTooltip player={player} value={b.currentValue} attribute={b.key} />
          {b.priorUnappliedGain > 0 && (
            <span className="text-sky-400">+{b.priorUnappliedGain}</span>
          )}
          {b.thisExerciseDelta !== 0 && (
            <span className="text-amber-400">
              {b.thisExerciseDelta > 0 ? `+${b.thisExerciseDelta}` : b.thisExerciseDelta}
            </span>
          )}
        </span>
      </div>
      <div className="flex h-1.5 w-full overflow-hidden rounded bg-slate-800">
        <div
          style={{
            width: `${currentPct}%`,
          }}
          className={`bg-current ${playerRatingStyle(player, b.key, b.currentValue)}`}
        />
        <div
          style={{
            width: `${bluePct}%`,
          }}
          className="bg-sky-400"
        />
        <div
          style={{
            width: `${yellowPct}%`,
          }}
          className="bg-amber-400"
        />
      </div>
    </div>
  );
}

function PlayerDetailsRow({
  player,
  drillEffects,
}: Pick<PlayerPreviewProps, "player" | "drillEffects">) {
  return (
    <dl className="flex flex-wrap justify-between gap-x-1 gap-y-1 border-b border-slate-700 pb-1.5 text-2xs leading-4">
      {(["constitution", "energy", "morale"] as const).map((attribute) => (
        <div
          key={attribute}
          className={drillEffects && !drillEffects.has(attribute) ? "opacity-60" : undefined}
        >
          <dt className="text-slate-300">{PLAYER_ATTRIBUTE_RULES[attribute].label}</dt>
          <dd className="whitespace-nowrap font-medium">
            {"ratings" in player ? (
              <OpponentSquare
                label={PLAYER_ATTRIBUTE_RULES[attribute].label}
                colour={player.ratings[attribute]}
              />
            ) : (
              <RatingValue
                player={player}
                attribute={attribute}
                value={player[attribute]}
                inTooltip
              />
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// The attribute list describes the original template. Quality follows the field role.
export function SquadPlayerAttributes({ player, trainingBars, drillEffects }: PlayerPreviewProps) {
  const preview = useRef<HTMLDivElement>(null);
  const legend = useHoverPanel();
  const [side, setSide] = useState<ReturnType<typeof legendSide>>("right");
  const [pinned, setPinned] = useState(false);
  function showLegend(open: boolean, pin = false, delay = 0) {
    if (open && preview.current) {
      setSide(legendSide(preview.current.getBoundingClientRect()));
    }
    setPinned(open && pin);
    legend.show(open, delay);
  }
  const selection =
    "ratings" in player
      ? {
          templatePosition: STARTING_POSITIONS.find((item) => item.code === player.ratings.template)
            ?.number,
        }
      : player;
  const attributes = PRIORITY_ATTRIBUTE_KEYS.filter(
    (key) =>
      playerAttributePriority(selection, key) &&
      (!("ratings" in player) || player.ratings.skills[key]),
  );
  return (
    <Popover.Root open={legend.open} onOpenChange={showLegend}>
      <Popover.Anchor asChild>
        <div ref={preview} className="font-tooltip-functional space-y-1.5 font-normal tabular-nums">
          <div className="flex items-start justify-between gap-1 border-b border-slate-700 pb-1.5">
            <div
              className="min-w-0"
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse" && !pinned) {
                  showLegend(true, false, legend.open ? 0 : DEFAULT_TOOLTIP_DELAY);
                }
              }}
              onPointerLeave={pinned ? undefined : legend.leave}
            >
              <strong className="block wrap-anywhere text-slate-100">
                {"ratings" in player ? (
                  <OpponentName player={player} />
                ) : (
                  <PlayerName player={player} inTooltip />
                )}
              </strong>
              <div className="flex flex-wrap gap-x-2 text-2xs text-slate-300">
                <span className="text-sky-200">{rosterPositionLabel(selection)}</span>
                <span className={drillEffects ? "opacity-60" : undefined}>
                  Age {"ratings" in player ? player.ratings.age : player.age}
                </span>
                <span className={drillEffects ? "opacity-60" : undefined}>
                  Height{" "}
                  {"ratings" in player ? player.ratings.height : HEIGHT_LABELS[player.height]}
                </span>
              </div>
            </div>
            <Popover.Trigger
              aria-label="Attribute legend"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded text-yellow-300 hover:bg-yellow-400/10 focus-visible:outline-2 focus-visible:outline-yellow-300"
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse" && !pinned) {
                  showLegend(true);
                }
              }}
              onPointerLeave={pinned ? undefined : legend.leave}
              onClick={(event) => {
                // Clicking an already hovered icon keeps the key visible.
                event.preventDefault();
                showLegend(!pinned, true);
              }}
            >
              <Info aria-hidden="true" className="size-4" />
            </Popover.Trigger>
          </div>
          <PlayerDetailsRow player={player} drillEffects={drillEffects} />
          <div
            className={trainingBars?.length ? "space-y-1" : "grid grid-cols-4 gap-x-1 gap-y-1.5"}
          >
            {attributes.map((key) => {
              const bar = trainingBars?.find((item) => item.key === key);
              if (bar && !("ratings" in player)) {
                return <TrainingAttribute key={key} player={player} bar={bar} />;
              }
              const { label } = PLAYER_ATTRIBUTE_RULES[key];
              const priority = playerAttributePriority(selection, key);
              const colour = "ratings" in player ? player.ratings.skills[key] : undefined;
              return (
                <TextHint functional key={key} text={label}>
                  <span
                    aria-description={label}
                    className={`flex min-w-0 flex-col ${drillEffects && !drillEffects.has(key) ? "opacity-60" : ""}`}
                  >
                    <span className="flex items-center gap-1">
                      <AttributeIcon attribute={key} />
                      {"ratings" in player ? (
                        colour && (
                          <OpponentSquare label={label} colour={colour} priority={priority} />
                        )
                      ) : (
                        <>
                          <span className="sr-only">{label} </span>
                          <span className={playerRatingStyle(player, key, player[key])}>
                            {player[key]}
                          </span>
                        </>
                      )}
                    </span>
                    <span className="text-3xs leading-tight">
                      <PriorityLabel priority={priority} />
                    </span>
                  </span>
                </TextHint>
              );
            })}
          </div>
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          aria-label="Attribute legend"
          side={side}
          sideOffset={18}
          collisionPadding={8}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onPointerEnter={legend.cancel}
          onPointerLeave={pinned ? undefined : legend.leave}
          className="font-tooltip-functional z-[120] grid max-h-[var(--radix-popover-content-available-height)] w-max max-w-[calc(100vw-1rem)] gap-1.5 overflow-y-auto rounded-md border border-slate-600 bg-slate-950 p-2.5 text-xs text-slate-100 shadow-xl"
        >
          {attributes.map((key) => (
            <span key={key} className="flex items-center gap-2">
              <AttributeIcon attribute={key} />
              {PLAYER_ATTRIBUTE_RULES[key].label}
            </span>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// The preview contains an interactive legend. Use a non-modal popover so opening
// it does not steal focus or override the card's click, drag or select actions.
export function PlayerTooltip({
  player,
  children,
  suspended,
  trainingBars,
  drillEffects,
  hint,
}: Partial<PlayerPreviewProps> & {
  children: ReactElement;
  suspended?: boolean;
  hint?: string | ReactElement;
}) {
  const id = useId();
  const panel = useHoverPanel(suspended);
  const pointerChoice = useRef(false);
  const hasContent = !!player || !!hint;
  const action = 'button[aria-description]:not([role="combobox"]), [data-player-preview-exclude]';
  const dismiss = () => panel.show(false);
  return (
    <Popover.Root open={hasContent && panel.open} onOpenChange={panel.show}>
      <Popover.Anchor
        asChild
        data-player-preview={id}
        aria-describedby={hasContent && panel.open ? id : undefined}
        onPointerDownCapture={(event) => {
          // Radix restores focus to the combobox after a mouse or touch choice.
          pointerChoice.current =
            isElement(event.target) && !!event.target.closest('[role="option"]');
        }}
        onPointerOver={(event) => {
          // Select options are portalled but their React events still reach the card.
          if (!isElement(event.target) || !event.currentTarget.contains(event.target)) {
            return;
          }
          // A nested action such as removing a starter has its own hint.
          if (event.target.closest(action)) {
            dismiss();
            return;
          }
          if (
            event.relatedTarget &&
            isElement(event.relatedTarget) &&
            event.currentTarget.contains(event.relatedTarget) &&
            !event.relatedTarget.closest(action)
          ) {
            return;
          }
          if (hasContent && event.pointerType === "mouse" && !event.buttons) {
            panel.show(true, panel.open ? 0 : DEFAULT_TOOLTIP_DELAY);
          }
        }}
        onPointerLeave={panel.leave}
        onFocus={(event) => {
          if (!event.currentTarget.contains(event.target) || event.target.matches(action)) {
            dismiss();
            return;
          }
          if (pointerChoice.current) {
            pointerChoice.current = false;
            return;
          }
          if (event.target.matches(":focus-visible")) {
            panel.show(true);
          }
        }}
        onBlur={panel.leave}
        onPointerDown={player && "ratings" in player ? undefined : dismiss}
        onPointerCancel={dismiss}
        onClick={player && "ratings" in player ? () => panel.show(true) : undefined}
        onDragStart={dismiss}
      >
        {children}
      </Popover.Anchor>
      {hasContent && (
        <Popover.Portal>
          <Popover.Content
            id={id}
            aria-label={
              player
                ? player.name + " — position and attributes"
                : typeof hint === "string"
                  ? hint
                  : undefined
            }
            side="top"
            sideOffset={6}
            collisionPadding={8}
            hideWhenDetached
            onFocusOutside={(event) => {
              // The anchor is outside the portal. Its own Tab focus opened this preview.
              const target = event.target;
              if (
                target &&
                isElement(target) &&
                target.closest("[data-player-preview]")?.getAttribute("data-player-preview") === id
              ) {
                event.preventDefault();
              }
            }}
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onPointerEnter={panel.cancel}
            onPointerLeave={panel.leave}
            onFocusCapture={panel.cancel}
            className="font-tooltip-functional z-[110] max-h-[var(--radix-popover-content-available-height)] w-[min(18rem,calc(100vw-1rem))] overflow-y-auto rounded-md border border-slate-600 bg-slate-950 p-2.5 text-left text-xs text-slate-100 shadow-xl select-none"
          >
            {hint && (
              <p className={player ? "mb-2 border-b border-slate-700 pb-2" : undefined}>
                {typeof hint === "string" ? (
                  <span className="font-tooltip-description">{hint}</span>
                ) : (
                  hint
                )}
              </p>
            )}
            {player && (
              <SquadPlayerAttributes
                player={player}
                trainingBars={trainingBars}
                drillEffects={drillEffects}
              />
            )}
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}
