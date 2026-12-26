import { useEffect, useState } from "react";

type Zone = "local" | "GMT";

export function dayStart(zone: Zone, offset = 0, timestamp = Date.now()) {
  const now = new Date(timestamp);
  return zone === "GMT"
    ? now.setUTCHours(24 * offset, 0, 0, 0)
    : now.setHours(24 * offset, 0, 0, 0);
}

export function useDayStart(zone: Zone, enabled = true) {
  const [today, setToday] = useState(() => dayStart(zone));
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let timer: number;
    function sync() {
      window.clearTimeout(timer);
      const now = Date.now();
      setToday(dayStart(zone, 0, now));
      const next = dayStart(zone, 1, now);
      timer = window.setTimeout(sync, next - Date.now());
    }
    sync();
    window.addEventListener("pageshow", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [zone, enabled]);
  return today;
}
