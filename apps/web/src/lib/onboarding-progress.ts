import { loadAmplifyDataClient } from "./load-amplify-data-client";

type Progress = {
  isSquadInitialized?: unknown;
  isPlayersLocked?: unknown;
};

export function onboardingPath(profile: Progress | null) {
  if (!profile) {
    return "/onboarding";
  }
  if (profile.isSquadInitialized === true) {
    return "/";
  }
  return profile.isPlayersLocked === true ? "/onboarding-chemistry" : "/onboarding-squad";
}

export type OnboardingStep = Exclude<ReturnType<typeof onboardingPath>, "/">;

// Use the same step rules as route entry. A failed read is never evidence
// that the manager has moved on or that a club does not exist.
export function createProgressCheck(
  id: string,
  step: OnboardingStep,
  onStale: () => void,
  loadedPlayers?: number,
) {
  let pending: { resume: boolean; request: Promise<boolean> } | undefined;
  let stale = false;

  async function read() {
    const client = await loadAmplifyDataClient();
    const result = await client.models.ManagerProfile.get(
      { id },
      { selectionSet: ["isPlayersLocked", "isSquadInitialized", "rosterCount"] },
    );
    if (result.errors?.length || result.data === undefined) {
      throw new Error("Unable to verify onboarding progress. Please reload.", { cause: result });
    }
    // A squad can grow from zero to 35 without changing the route. An older
    // read with fewer players cannot prove progress, and legacy counts can be absent.
    const count = result.data?.rosterCount;
    const advanced =
      loadedPlayers !== undefined && typeof count === "number" && count > loadedPlayers;
    return !advanced && onboardingPath(result.data) === step;
  }

  return (resume = false) => {
    if (stale) {
      return Promise.resolve(false);
    }
    // Focusing a tab can start a read before the click reaches the control.
    // The interaction must not rely on that earlier snapshot.
    if (!pending || (pending.resume && !resume)) {
      const request = read()
        .then((current) => {
          if (pending?.request === request && !current) {
            stale = true;
            onStale();
          }
          return current && !stale;
        })
        .finally(() => {
          if (pending?.request === request) {
            pending = undefined;
          }
        });
      pending = { resume, request };
    }
    return pending.request;
  };
}
