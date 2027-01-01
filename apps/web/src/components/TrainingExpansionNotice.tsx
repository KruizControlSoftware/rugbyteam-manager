import { useEffect, useMemo, useState } from "react";
import {
  releasedTrainingDay,
  nextTrainingLayout,
  nextTrainingWeekStart,
  readTrainingPlan,
  trainingLaneMask,
} from "@rugbyteam-manager/schemas";
import type { TrainingScheduleEntry } from "@rugbyteam-manager/schemas";
import { trainingDays } from "@/lib/training-planner";
import { FloatingNotice } from "./ui/notice";

interface Props {
  now: Date;
  plan?: string;
  processedDate?: string | null;
  entries: ReadonlyArray<TrainingScheduleEntry>;
}

// Only show confirmed displacements. Hidden tabs wait until they are visible.
// Keep one message for a multi-lane booking and combine simultaneous changes.
export function TrainingExpansionNotice({ now, plan, processedDate, entries }: Props) {
  const [message, setMessage] = useState("");
  const monday = nextTrainingWeekStart(now);
  const through = releasedTrainingDay(now, processedDate, entries);
  const events = useMemo(() => {
    const week = readTrainingPlan(plan);
    if (!week || week.weekStart !== monday) {
      return [];
    }
    const affected = week.expandingIds?.length
      ? nextTrainingLayout(entries, week, through).displacements
      : [];
    const changes = [
      ...(week.lastDisplacements ?? []),
      ...affected.map(({ day, source, remaining, by }) => ({
        source: source.id,
        name: source.exerciseName,
        day,
        endDay: source.startDay + source.durationDays - 1,
        by: by.exerciseName,
        revision: by.id,
        mask: remaining ? trainingLaneMask(remaining, day) : 0,
      })),
    ];
    return changes.map(({ day, endDay, source, name, mask, by, revision }) => {
      const period =
        endDay && endDay > day
          ? " from " + trainingDays[day - 1] + " through " + trainingDays[endDay - 1]
          : " on " + trainingDays[day - 1];
      const lanes = [1, 2, 3].filter((lane) => mask & (1 << (lane - 1)));
      const action = lanes.length
        ? " moved to " + (lanes.length === 1 ? "lane " : "lanes ") + lanes.join(" and ") + period
        : " was removed because the required lanes were unavailable" + period;
      return {
        source,
        key: ["training-expansion", week.weekStart, revision, source, day].join("/"),
        text: name + action + " after scheduling " + by + ".",
      };
    });
  }, [entries, monday, plan, through]);
  useEffect(() => {
    if (!events.length) {
      return;
    }
    const show = () => {
      if (document.visibilityState !== "visible") {
        return;
      }
      // Combine multiple days and report an entire removal only once.
      const fresh = new Set<string>();
      for (const event of events) {
        if (!alreadyShown(event.key)) {
          fresh.add(event.text);
        }
      }
      if (fresh.size) {
        setMessage("Next week’s training · " + [...fresh.values()].join(" "));
      }
    };
    document.addEventListener("visibilitychange", show);
    const timer = window.setTimeout(show, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", show);
    };
  }, [events]);
  return message ? (
    <FloatingNotice info message={message} durationMs={8000} onDismiss={() => setMessage("")} />
  ) : null;
}

const seen = new Set<string>();
function alreadyShown(key: string) {
  if (seen.has(key)) {
    return true;
  }
  seen.add(key);
  try {
    if (window.sessionStorage.getItem(key)) {
      return true;
    }
    window.sessionStorage.setItem(key, "1");
  } catch {
    // When storage is blocked, the in-memory set still covers this page.
  }
  return false;
}
