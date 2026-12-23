// Match dates and schedule keys always belong to the GMT competition calendar.
export function matchInstant(day: string, time = "00:00") {
  return new Date(`${day}T${time}:00Z`);
}

export function localDateTime(day: string, time = "00:00") {
  return matchInstant(day, time).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function localClock(date: Date, timeZone?: string) {
  return date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  });
}

export function kickoffOptions(day = new Date().toISOString().slice(0, 10)) {
  return Array.from({ length: 23 }, (_, index) => {
    const value = String(index + 1).padStart(2, "0") + ":00";
    const date = matchInstant(day, value);
    const offset = Math.round(
      (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
        matchInstant(day).getTime()) /
        86_400_000,
    );
    const label =
      localClock(date) + (offset > 0 ? " (+1 day)" : offset < 0 ? " (previous day)" : "");
    return { value, label };
  });
}

export function kickoffChangeDate(now = new Date()) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 8 - now.getUTCDay()),
  )
    .toISOString()
    .slice(0, 10);
}

// Week 1 includes the first day of the month. Subsequent weeks start on Monday.
export function seasonWeek(now: Date) {
  const offset =
    (new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).getUTCDay() + 6) % 7;
  return Math.ceil((now.getUTCDate() + offset) / 7);
}
