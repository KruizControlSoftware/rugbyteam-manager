import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from "react";
import type { ClubIdentity } from "@/lib/manager-data";
import { ManagerAccessError } from "@/lib/manager-data";
import { classifyFailure } from "@/lib/recovery";
import type { CachedDraft } from "@/lib/dashboard-draft";
import type { TrainingPreview } from "@/lib/training-planner";
import type { ReactNode } from "react";
import { createDashboardResume } from "@/lib/dashboard-resume";
import { createDashboardSave } from "@/lib/dashboard-save";
import { createLineupPublication } from "@/lib/lineup-publication";
import { createAnnouncedMatches } from "@/lib/announced-matches";
import { createDashboardRollover } from "@/lib/dashboard-rollover";
import type { DashboardSnapshot, RolloverReady } from "@/lib/dashboard-rollover";
import { useRecovery, useRecoveryPending } from "./RecoveryProvider";
import { RecoveryDialog } from "./RecoveryDialog";
import { SessionVerification } from "./ManagerSession";
import { ServerConfirmation } from "./ui/notice";

export const DashboardClub = createContext<ClubIdentity | null>(null);
export function useDashboardClub() {
  const club = useContext(DashboardClub);
  if (!club) {
    throw new Error("Please reload to verify the current club.");
  }
  return club;
}

const Revision = createContext(0);
const Refreshing = createContext(false);
export function useDashboardRefreshing() {
  return useContext(Refreshing);
}
const FixtureRevision = createContext(0);
const Announcements = createContext<ReturnType<typeof createAnnouncedMatches> | null>(null);
const Drafts = createContext<{
  fields: Map<string, CachedDraft>;
  version: symbol;
  recover: ReturnType<typeof useRecovery>;
} | null>(null);

export function useDashboardEditors() {
  const drafts = useContext(Drafts);
  if (!drafts) {
    throw new Error("Please reload to verify the current drafts.");
  }
  return drafts;
}
const DashboardAccess = createContext<
  Pick<ReturnType<typeof createDashboardResume>, "beginRead" | "beginWrite">
>({
  beginRead: (active = () => true) => active,
  beginWrite: (): (() => void) => () => {},
});

export function useDashboardRead() {
  return useContext(DashboardAccess).beginRead;
}

const LineupSave = createContext<{
  publication: ReturnType<typeof createLineupPublication>;
  isSaving: boolean;
} | null>(null);

export function useLineupSave() {
  const save = useContext(LineupSave);
  if (!save) {
    throw new Error("Please reload to verify the current lineup.");
  }
  return save;
}

function useSaveOwner<Preview extends object = never>() {
  const beginWrite = useDashboardWrite();
  const recover = useRecovery();
  const [pending, setPending] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const [confirmation, setConfirmation] = useState<string>();
  const [owner] = useState(() =>
    createDashboardSave<Preview>(beginWrite, recover, setPending, setPreview, setConfirmation),
  );
  useLayoutEffect(() => owner.mount(), [owner]);
  return useMemo(
    () => ({ ...owner, pending, preview, confirmation }),
    [owner, pending, preview, confirmation],
  );
}

type SavePreviews = {
  profile: never;
  training: TrainingPreview;
  kickoff: { time: string };
  match: never;
};
const Saves = createContext<
  | {
      [K in keyof SavePreviews]: ReturnType<typeof useSaveOwner<SavePreviews[K]>>;
    }
  | null
>(null);

export function useDashboardSave<K extends keyof SavePreviews>(group: K) {
  const saves = useContext(Saves);
  if (!saves) {
    throw new Error("Please reload to verify the current club.");
  }
  return saves[group];
}

export function DashboardSaveProvider({ children }: { children: ReactNode }) {
  const beginWrite = useDashboardWrite();
  const recover = useRecovery();
  const [isSaving, setSaving] = useState(false);
  const [lineupConfirmation, setLineupConfirmation] = useState<string>();
  const [publication] = useState(() =>
    createLineupPublication(beginWrite, recover, setSaving, setLineupConfirmation),
  );
  useLayoutEffect(() => publication.mount(), [publication]);
  const value = useMemo(() => ({ publication, isSaving }), [publication, isSaving]);
  const profile = useSaveOwner();
  const training = useSaveOwner<TrainingPreview>();
  const kickoff = useSaveOwner<{ time: string }>();
  const match = useSaveOwner();
  const saves = useMemo(
    () => ({ profile, training, kickoff, match }),
    [profile, training, kickoff, match],
  );
  return (
    <Saves.Provider value={saves}>
      <ServerConfirmation
        action={[
          lineupConfirmation,
          profile.confirmation,
          match.confirmation,
          training.confirmation,
          kickoff.confirmation,
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      <LineupSave.Provider value={value}>{children}</LineupSave.Provider>
    </Saves.Provider>
  );
}

// Independent reads should include this value in their effect dependencies.
export function useDashboardRevision() {
  return useContext(Revision);
}

export function useFixtureRevision() {
  return useDashboardRevision() + useContext(FixtureRevision);
}

export function useAnnouncedMatches() {
  const announcements = useContext(Announcements);
  if (!announcements) {
    throw new Error("Please reload to verify the current club.");
  }
  return announcements;
}

// Use busy for pending edits. For an async save, hold the returned guard
// through its finally block even when the initiating panel unmounts.
export function useDashboardWrite(busy = false) {
  const { beginWrite } = useContext(DashboardAccess);
  useLayoutEffect(() => (busy ? beginWrite() : undefined), [busy, beginWrite]);
  return beginWrite;
}

// The final onboarding modal needs the private editor and publication guards,
// without starting dashboard refreshes, match listeners or rollover timers.
export function OnboardingLineupProvider({
  club,
  children,
}: {
  club: ClubIdentity;
  children: ReactNode;
}) {
  const recover = useRecovery();
  const [editors] = useState(() => ({
    fields: new Map<string, CachedDraft>(),
    version: Symbol(),
    recover,
  }));
  return (
    <DashboardClub.Provider value={club}>
      <Drafts.Provider value={editors}>
        <DashboardSaveProvider>{children}</DashboardSaveProvider>
      </Drafts.Provider>
    </DashboardClub.Provider>
  );
}

export function DashboardRefresh<T extends DashboardSnapshot & { profile: ClubIdentity }>({
  baseline,
  read,
  children,
}: {
  baseline: T;
  read: (ready: RolloverReady) => Promise<T | null>;
  children: (data: T, requestRefresh: () => void) => ReactNode;
}) {
  const [resume] = useState(() => createDashboardResume<T | null>());
  const recover = useRecovery({ refreshAfterSession: resume.request });
  const recoverDraft = useRecovery();
  const session = useContext(SessionVerification);
  const [accessLost, setAccessLost] = useState(false);
  const [snapshot, setSnapshot] = useState<{ baseline: T; value: T }>();
  const [revision, setRevision] = useState(0);
  // The dashboard is keyed by club. Keep at most one writer per field until
  // switching clubs, including when a different save refreshes the loader.
  const [fields] = useState(() => new Map<string, CachedDraft>());
  const editors = useMemo(
    () => ({
      active: snapshot && snapshot.baseline === baseline ? snapshot.value : baseline,
      fields,
      version: Symbol(),
      recover: recoverDraft,
    }),
    [snapshot, baseline, fields, recoverDraft],
  );
  const [refreshing, setRefreshing] = useState(false);
  const requestRefresh = useCallback(() => {
    setRefreshing(true);
    resume.request();
  }, [resume]);
  const [fixtureRevision, setFixtureRevision] = useState(0);
  const [announcements] = useState(() =>
    createAnnouncedMatches(baseline.profile.id, resume.requestFixtures, () => {
      setFixtureRevision((version) => version + 1);
    }),
  );
  useLayoutEffect(() => announcements.clear, [announcements]);
  const [rollover] = useState(() => createDashboardRollover(baseline, resume.request));
  useLayoutEffect(() => rollover.watch(), [rollover]);
  const pending = useRecoveryPending();
  useLayoutEffect(() => {
    resume.setBlocked(pending || accessLost);
  }, [pending, accessLost, resume]);

  useLayoutEffect(() => {
    return resume.watch({
      session,
      read: () => read(rollover.ready),
      apply(value) {
        setRefreshing(false);
        rollover.checked(value);
        if (!value) {
          // A pending rollover skips the full read. A live match can still start.
          announcements.schedulePending();
          return;
        }
        setSnapshot({ baseline, value });
        setRevision((value) => value + 1);
      },
      failure(error, retry) {
        setRefreshing(false);
        // A denied profile read can precede a cross-tab sign-out signal.
        // Drop the private view even if the cached local identity still matches.
        if (error instanceof ManagerAccessError && classifyFailure(error) !== "connection") {
          setAccessLost(true);
          return;
        }
        if (!recover(error, retry)) {
          recover(new Error("Please reload to verify the latest club data.", { cause: error }));
        }
      },
    });
  }, [announcements, baseline, read, recover, resume, rollover, session]);
  if (accessLost) {
    return (
      <RecoveryDialog sync="reload" message="Reload this window to verify the current manager." />
    );
  }
  return (
    <DashboardAccess.Provider value={resume}>
      <Revision.Provider value={revision}>
        <DashboardClub.Provider value={editors.active.profile}>
          <Drafts.Provider value={editors}>
            <Announcements.Provider value={announcements}>
              <FixtureRevision.Provider value={fixtureRevision}>
                <DashboardSaveProvider>
                  <Refreshing.Provider value={refreshing}>
                    {children(editors.active, requestRefresh)}
                  </Refreshing.Provider>
                </DashboardSaveProvider>
              </FixtureRevision.Provider>
            </Announcements.Provider>
          </Drafts.Provider>
        </DashboardClub.Provider>
      </Revision.Provider>
    </DashboardAccess.Provider>
  );
}
