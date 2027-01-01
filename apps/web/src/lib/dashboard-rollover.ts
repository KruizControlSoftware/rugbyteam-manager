import { trainingWeekOutdated } from "@rugbyteam-manager/schemas";
import type { TrainingScheduleEntry } from "@rugbyteam-manager/schemas";
import { dayStart } from "./use-day-start";

export type DashboardSnapshot = { loadedAt: number; currentWeek: number; profile: Progress };
type Progress = {
  createdAt: string;
  lastProcessedGmtDate?: string | null;
  lastDecayCheckedGmtDate?: string | null;
  lastMonthlyRolloverMonth?: string | null;
  lastTrainingWeekStart?: string | null;
  currentWeek?: number | null;
  preferredMatchTimeEffectiveDateGmt?: string | null;
  deletionDate?: string | null;
};

const minute = 60_000;
const limit = 120 * minute;
// Absolute offsets from midnight. A suspended tab skips missed checks.
const checks = [5, 15, 30, 60, 120, 240, 480, 900, 1800, 3600];

// A freshly opened tab has no Sunday week number to compare against. Only
// the weekly transaction advances this date, even if kick-off changed earlier.
export function trainingWeekStatus(
  profile: Progress,
  at: number,
  entries?: ReadonlyArray<Pick<TrainingScheduleEntry, "updatedAt">>,
) {
  const now = new Date(at);
  const date = now.toISOString().slice(0, 10);
  if (profile.deletionDate || profile.createdAt.slice(0, 10) >= date) {
    return "ready";
  }
  const outdated = trainingWeekOutdated(
    now,
    profile.lastTrainingWeekStart,
    profile.lastProcessedGmtDate,
    entries,
  );
  if (now.getUTCDay() !== 1) {
    return outdated ? "delayed" : "ready";
  }
  if (profile.lastTrainingWeekStart === date) {
    return "ready";
  }
  if (at < dayStart("GMT", 0, at) + limit) {
    return "pending";
  }
  // An older registration may only have finished onboarding after the job.
  return outdated || profile.lastProcessedGmtDate ? "delayed" : "ready";
}

function nextCheck(now: number) {
  const start = dayStart("GMT", 0, now);
  const offset = checks.find((seconds) => start + seconds * 1000 > now);
  return offset ? start + offset * 1000 : Math.max(now, start + limit);
}

// Keep the clock with the dashboard across router reloads. A timer only requests
// a read through the normal save and recovery guards. It never runs a job.
export function createDashboardRollover(initial: DashboardSnapshot, request: () => void) {
  let day = dayStart("GMT", 0, initial.loadedAt);
  let timer: number | undefined;
  // A new tab can open just after midnight while the scheduled jobs are running.
  let waiting = !ready(initial.profile, initial.loadedAt);
  let due = waiting
    ? nextCheck(initial.loadedAt)
    : initial.loadedAt < day + 2 * minute
      ? day + 2 * minute
      : dayStart("GMT", 1, day);

  function arm() {
    window.clearTimeout(timer);
    timer = window.setTimeout(request, Math.max(0, due - Date.now()));
  }

  function watch() {
    arm();
    return () => window.clearTimeout(timer);
  }

  // Check only the owner's profile while a job is pending. Never treat a
  // missing rollover marker as a reason to block a club for the entire day.
  function ready(profile: Progress, at: number) {
    const today = dayStart("GMT", 0, at);
    const date = new Date(at).toISOString().slice(0, 10);
    if (profile.deletionDate || profile.createdAt.slice(0, 10) >= date || at >= today + limit) {
      return true;
    }

    const month = date.slice(0, 7);
    const previousDay = new Date(today - 1).toISOString().slice(0, 10);
    // The monthly reset supersedes any missing settlement for the old season.
    const newMonth = previousDay.slice(0, 7) < month;
    const monthChanged = newMonth || new Date(day).toISOString().slice(0, 7) < month;
    // A club that just finished onboarding may have no prior daily settlement.
    const noHistory = day === today && !profile.lastProcessedGmtDate;
    return (
      (newMonth || noHistory || (profile.lastProcessedGmtDate ?? "") >= previousDay) &&
      (noHistory ||
        profile.lastDecayCheckedGmtDate === undefined ||
        (profile.lastDecayCheckedGmtDate ?? "") >= previousDay) &&
      (!monthChanged || profile.lastMonthlyRolloverMonth === month) &&
      trainingWeekStatus(profile, at) === "ready" &&
      (!profile.preferredMatchTimeEffectiveDateGmt ||
        profile.preferredMatchTimeEffectiveDateGmt > date)
    );
  }

  // Only an accepted response can advance the clock. A late reply invalidated
  // by a save or a different club must never consume the pending rollover.
  function checked(snapshot: DashboardSnapshot | null) {
    const now = Date.now();
    if (!snapshot) {
      waiting = true;
      due = nextCheck(now);
    } else {
      const loaded = dayStart("GMT", 0, snapshot.loadedAt);
      if ((waiting || loaded > day) && now < loaded + limit) {
        // Standings and the Monday Cup draw may finish after the profile update.
        due = Math.max(loaded + 2 * minute, now + minute);
      } else if (loaded > day || snapshot.loadedAt >= due) {
        due = dayStart("GMT", 1, loaded);
      }
      day = loaded;
      waiting = false;
    }
    arm();
  }

  return { watch, ready, checked };
}

export type RolloverReady = ReturnType<typeof createDashboardRollover>["ready"];

// Do not present last month's dashboard snapshot as the confirmed new draw
// while the existing rollover checks are waiting for the club's checkpoint.
export function seasonChangePending(profile: Progress, seasonMonth: string, at: Date) {
  const month = at.toISOString().slice(0, 7);
  return (
    seasonMonth !== month ||
    (at.getUTCDate() === 1 &&
      at.getTime() < dayStart("GMT", 0, at.getTime()) + limit &&
      profile.createdAt.slice(0, 7) < month &&
      profile.lastMonthlyRolloverMonth !== month)
  );
}

// Apply the same two-hour catch-up window as the automatic dashboard read.
// A blank marker on a newly created club is not evidence that a job failed.
export function rolloverIssues(profile: Progress, at: Date) {
  const day = at.toISOString().slice(0, 10);
  const yesterday = new Date(at.getTime() - 86_400_000).toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const check =
    !profile.deletionDate && at.getUTCHours() >= 2 && profile.createdAt.slice(0, 10) < day;
  return {
    daily: Boolean(
      check &&
      yesterday.startsWith(month) &&
      profile.lastProcessedGmtDate &&
      (profile.lastProcessedGmtDate < yesterday ||
        (profile.lastDecayCheckedGmtDate !== undefined &&
          (profile.lastDecayCheckedGmtDate ?? "") < yesterday)),
    ),
    weekly: Boolean(check && trainingWeekStatus(profile, at.getTime()) === "delayed"),
    monthly: Boolean(
      check &&
      profile.createdAt.slice(0, 7) < month &&
      profile.lastMonthlyRolloverMonth &&
      profile.lastMonthlyRolloverMonth < month,
    ),
  };
}
