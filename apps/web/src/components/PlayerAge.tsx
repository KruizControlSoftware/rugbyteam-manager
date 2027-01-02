import { trainingAgeGroup } from "@rugbyteam-manager/schemas";
import { TextHint } from "./ui/tooltip";

const ageHints = {
  Prodigy:
    "The Prodigy (Ages 15–21): High physical training efficiency. Mental attributes are low and volatile. High Morale variance.",
  Prime:
    "The Prime (Ages 22–28): Physical attributes reach their maximum potential caps. Injuries heal faster.",
  Veteran:
    "The Veteran (Ages 29–33): Physical attributes begin a gentle decline, but mental attributes receive massive automated boosts. Unlocks Leadership Traits.",
  Sage: "The Sage (Ages 34+): Severe physical decay (especially Speed and Stamina). However, they possess near-maxed mental attributes and grant passive buffs to teammates.",
};

export function PlayerAge({
  age,
  className,
  tabIndex = 0,
}: {
  age: number;
  className?: string;
  tabIndex?: number;
}) {
  return (
    <TextHint text={ageHints[trainingAgeGroup(age)]}>
      <span
        className={className}
        aria-label={"Age " + age}
        data-player-preview-exclude=""
        tabIndex={tabIndex}
      >
        {age}
      </span>
    </TextHint>
  );
}
