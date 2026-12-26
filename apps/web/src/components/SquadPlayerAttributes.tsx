import {
  HEIGHT_LABELS,
  PLAYER_ATTRIBUTE_RULES,
  PLAYER_STATUS_LABELS,
  getRating,
} from "@rugbyteam-manager/schemas";
import type { TrainableAttributeKey, VirtualPlayer } from "@rugbyteam-manager/schemas";
import {
  BadgePlus,
  BicepsFlexed,
  Brain,
  CalendarDays,
  Eye,
  Footprints,
  Gauge,
  Hand,
  HeartPulse,
  Ruler,
  Scale,
  Shield,
  ShieldPlus,
  Shirt,
  UserRound,
  createLucideIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { playerRatingStyle, PriorityLabel } from "@/components/ui/rating";
import { playerAttributePriority } from "@/lib/roster";

type Attribute = TrainableAttributeKey | "name" | "status" | "age" | "availableTrainingPoints";

const Ruck = createLucideIcon("Ruck", [
  ["path", { d: "M2 5h4l4 5-6 4-2 6M22 5h-4l-4 5 6 4 2 6", key: "players" }],
  ["ellipse", { cx: "12", cy: "18", rx: "4", ry: "2.5", key: "ball" }],
]);
const Kick = createLucideIcon("Kick", [
  ["path", { d: "M4 3v18M20 3v18M4 14h16", key: "posts" }],
  ["ellipse", { cx: "12", cy: "7", rx: "2.5", ry: "4", transform: "rotate(30 12 7)", key: "ball" }],
]);

const icons = {
  name: UserRound,
  status: Shirt,
  age: CalendarDays,
  height: Ruler,
  constitution: ShieldPlus,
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
  availableTrainingPoints: BadgePlus,
} satisfies Record<Attribute, LucideIcon>;

const iconColors = {
  Static: "text-slate-400",
  "Core Physical": "text-sky-300",
  "Technical Skill": "text-emerald-300",
  "Mental Skill": "text-violet-300",
  "Skill Improve": "text-amber-300",
};

export function SquadPlayerAttributes({ player }: { player: VirtualPlayer }) {
  function attribute(key: Attribute) {
    const Icon = icons[key];
    const { label, category } = PLAYER_ATTRIBUTE_RULES[key];
    let value = player[key];
    if (key === "status") {
      value = PLAYER_STATUS_LABELS[player.status];
    } else if (key === "height") {
      value = HEIGHT_LABELS[player.height];
    }

    const ratingKey =
      key === "name" ||
      key === "status" ||
      key === "age" ||
      key === "height" ||
      key === "availableTrainingPoints"
        ? null
        : key;
    const color = ratingKey
      ? playerRatingStyle(player, ratingKey, player[ratingKey])
      : "font-semibold";
    const priority = ratingKey ? playerAttributePriority(player, ratingKey) : undefined;
    return (
      <span className="flex min-w-0 flex-col" title={label}>
        <span className="flex min-w-0 items-center gap-1">
          <Icon aria-hidden="true" className={`size-4 shrink-0 ${iconColors[category]}`} />
          <span className="sr-only">{label} </span>
          <span className={`wrap-anywhere ${color}`}>{value}</span>
        </span>
        {ratingKey && priority === undefined ? (
          <span className={`text-[10px] leading-tight ${color}`}>
            {getRating(player[ratingKey], ratingKey).label}
          </span>
        ) : priority ? (
          <span className="text-[10px] leading-tight">
            <PriorityLabel priority={priority} />
          </span>
        ) : null}
      </span>
    );
  }

  return (
    <div className="space-y-1.5 font-normal tabular-nums">
      <div className="flex items-center justify-between gap-2 border-b border-slate-700 pb-1.5">
        {attribute("name")}
        <span className="shrink-0">{attribute("status")}</span>
      </div>
      <div className="grid grid-cols-3 gap-1">
        {attribute("age")}
        {attribute("height")}
        {attribute("constitution")}
      </div>
      <div className="grid grid-cols-4 gap-x-1 gap-y-1.5">
        {attribute("strength")}
        {attribute("speed")}
        {attribute("agility")}
        {attribute("stamina")}
        {attribute("handling")}
        {attribute("tackling")}
        {attribute("rucking")}
        {attribute("kicking")}
        {attribute("vision")}
        {attribute("composure")}
        {attribute("discipline")}
        {attribute("availableTrainingPoints")}
      </div>
    </div>
  );
}
