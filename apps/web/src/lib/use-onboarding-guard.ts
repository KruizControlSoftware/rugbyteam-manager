import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, MouseEvent } from "react";
import { createProgressCheck } from "./onboarding-progress";
import type { OnboardingStep } from "./onboarding-progress";
import { isElement } from "./utils";

export function useOnboardingGuard(
  id: string,
  step: OnboardingStep,
  paused: boolean,
  loadedPlayers?: number,
) {
  const [stale, setStale] = useState(false);
  const check = useMemo(
    () => createProgressCheck(id, step, () => setStale(true), loadedPlayers),
    [id, step, loadedPlayers],
  );
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const disabled = paused || stale;
  const inspect = useCallback(() => {
    clearTimeout(timer.current);
    // Focus and input checks are advisory. Leave offline drafts intact and
    // let the actual save or submit handle connection errors and retries.
    void check().catch(() => undefined);
  }, [check]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    function resume() {
      if (!document.hidden) {
        void check(true).catch(() => undefined);
      }
    }
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [disabled, check]);

  // React capture also covers keyboard clicks and confirmation dialogs in portals.
  const events = disabled
    ? {}
    : {
        onClickCapture(event: MouseEvent) {
          if (
            isElement(event.target) &&
            event.target.closest(
              "button, [role=button], [role=option], [role=combobox], [role=checkbox]",
            )
          ) {
            inspect();
          }
        },
        onChangeCapture(event: ChangeEvent) {
          if ("type" in event.target && event.target.type === "text") {
            clearTimeout(timer.current);
            timer.current = setTimeout(inspect, 180);
          } else {
            inspect();
          }
        },
        onSubmitCapture: inspect,
      };
  return { stale, check, events };
}
