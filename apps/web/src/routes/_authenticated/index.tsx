import { fetchAuthSession } from "aws-amplify/auth";
import { localDateTime, seasonWeek } from "@/lib/local-time";
import { listManagerRows, readManagerCache, writeManagerCache } from "@/lib/manager-data";
import { byCreationOrder } from "@/lib/roster";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import Header from "@/components/Header";
import { MarkedForDeletionOverlay } from "@/components/MarkedForDeletionOverlay";
import type { checkManagerStep } from "@/routes/-onboarding";
import { getUrl } from "aws-amplify/storage";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

import { DEFAULT_AVATAR_128 } from "@/lib/avatar";
import {
  TrainingScheduleEntrySchema,
  BUILTIN_TRAINING_OPTIONS,
  PlayerTrainingBenefitSchema,
  TeamTrainingBenefitSchema,
  TrainingOptionSchema,
  PositionGroupSchema,
  SupportedLanguageSchema,
  TeamChemistryInputSchema,
  VirtualPlayerSchema,
  getInitialTrainingPointsPool,
  normalizeKitColor,
  normalizeAttunementScore,
  normalizePlayerSynergyMap,
  projectDailyDisplay,
} from "@rugbyteam-manager/schemas";
import type {
  TrainingScheduleEntry,
  PlayerTrainingBenefit,
  TeamTrainingBenefit,
  TrainingOption,
  SupportedLanguage,
  TeamChemistryInput,
  VirtualPlayer,
  PlayerProjectionMetadata,
} from "@rugbyteam-manager/schemas";
import { TeamChemistryCard } from "@/components/TeamChemistryCard";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
const UserProfileView = lazy(() =>
  import("@/components/UserProfileView").then((module) => ({ default: module.UserProfileView })),
);
const SquadRosterTable = lazy(() =>
  import("@/components/SquadRosterTable").then((module) => ({ default: module.SquadRosterTable })),
);
const MatchdayLineupPitch = lazy(() =>
  import("@/components/MatchdayLineupPitch").then((module) => ({
    default: module.MatchdayLineupPitch,
  })),
);
const TrainingOptionManager = lazy(() =>
  import("@/components/TrainingOptionManager").then((module) => ({
    default: module.TrainingOptionManager,
  })),
);
const WeeklyTrainingScheduler = lazy(() =>
  import("@/components/WeeklyTrainingScheduler").then((module) => ({
    default: module.WeeklyTrainingScheduler,
  })),
);
const SeasonScheduleView = lazy(() =>
  import("@/components/SeasonScheduleView").then((module) => ({
    default: module.SeasonScheduleView,
  })),
);
const LeaderboardView = lazy(() =>
  import("@/components/LeaderboardView").then((module) => ({
    default: module.LeaderboardView,
  })),
);
const MatchOpponentFlow = lazy(() =>
  import("@/components/MatchOpponentFlow").then((module) => ({
    default: module.MatchOpponentFlow,
  })),
);
const SeasonReviewModal = lazy(() =>
  import("@/components/SeasonReviewModal").then((module) => ({
    default: module.SeasonReviewModal,
  })),
);
const ReviewFixturesModal = lazy(() =>
  import("@/components/ReviewFixturesModal").then((module) => ({
    default: module.ReviewFixturesModal,
  })),
);
import { LiveMatchWindow } from "#/components/LiveMatchWindow";
import type { ArchivedSeasonItem, SeasonMatchItem } from "@/components/SeasonScheduleView";
import type { OpponentPreview } from "@/components/MatchOpponentFlow";

const todayMatchStateSchema = z.array(
  z.object({ status: z.enum(["scheduled", "live", "completed"]) }),
);
const matchMenuAvailabilitySchema = z.object({
  hasOtherHumans: z.boolean(),
  hasHigherRankedHumans: z.boolean(),
  hasChallengeClaimToday: z.boolean(),
  hasChallengePlayedToday: z.boolean(),
  friendlyMatchesRemaining: z.number().int().min(0).max(5),
});
const CHALLENGE_PLAYED_EVENT = "rugbyteam:challenge-match-played";
const challengePlayedInMemory = new Set<string>();

function useChallengePlayedToday(storageKey: string): boolean {
  return useSyncExternalStore(
    (onStoreChange) => {
      window.addEventListener("storage", onStoreChange);
      window.addEventListener(CHALLENGE_PLAYED_EVENT, onStoreChange);
      return () => {
        window.removeEventListener("storage", onStoreChange);
        window.removeEventListener(CHALLENGE_PLAYED_EVENT, onStoreChange);
      };
    },
    () => {
      if (challengePlayedInMemory.has(storageKey)) {
        return true;
      }
      try {
        return localStorage.getItem(storageKey) === "played";
      } catch {
        return false;
      }
    },
    () => false,
  );
}

function parseTeamBenefit(raw: unknown): TeamTrainingBenefit {
  if (typeof raw === "string") {
    try {
      const parsed = TeamTrainingBenefitSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }
  const parsed = TeamTrainingBenefitSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

function parsePlayerBenefit(raw: unknown): PlayerTrainingBenefit {
  if (typeof raw === "string") {
    try {
      const parsed = PlayerTrainingBenefitSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }
  const parsed = PlayerTrainingBenefitSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

export async function loadDashboardData(
  rawProfile: NonNullable<Awaited<ReturnType<typeof checkManagerStep>>>["profile"],
) {
  const client = await loadAmplifyDataClient();

  const groups = await fetchAuthSession()
    .then((session) => session.tokens?.accessToken.payload["cognito:groups"])
    .catch(() => undefined);
  const parsedLang = SupportedLanguageSchema.safeParse(rawProfile.preferredLanguage);
  const language: SupportedLanguage = parsedLang.success ? parsedLang.data : "en";

  let avatarUrl = DEFAULT_AVATAR_128;
  if (typeof rawProfile.avatarKey === "string" && rawProfile.avatarKey.length > 0) {
    try {
      const { url } = await getUrl({ path: rawProfile.avatarKey });
      avatarUrl = url.toString();
    } catch {
      avatarUrl = DEFAULT_AVATAR_128;
    }
  }

  const ParticipantArraySchema = z.array(z.string());

  function parseParticipantIds(raw: unknown): Array<string> {
    if (typeof raw === "string") {
      try {
        const parsed = ParticipantArraySchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : [];
      } catch {
        return [];
      }
    }
    const parsed = ParticipantArraySchema.safeParse(raw);
    return parsed.success ? parsed.data : [];
  }

  const rawPlayers = await listManagerRows(String(rawProfile.id), "squad", (nextToken) =>
    client.models.Player.listPlayersByManagerProfileId({
      managerProfileId: String(rawProfile.id),
      nextToken,
    }),
  );
  rawPlayers.sort(byCreationOrder);
  const players: Array<VirtualPlayer> = rawPlayers.map((p) => {
    const age = Number(p.age ?? 15);
    const status = p.status === "youth" ? "youth" : "active";
    const parsedGroup = PositionGroupSchema.safeParse(p.positionGroup);
    const parsedAttunement = normalizeAttunementScore(p.managerAttunement);
    const parsedSynergies = normalizePlayerSynergyMap(p.playerSynergies);

    return VirtualPlayerSchema.parse({
      id: String(p.id),
      name: String(p.name),
      age,
      status,
      positionGroup: parsedGroup.success ? parsedGroup.data : "Front Row",
      templatePosition: p.templatePosition,
      templateApplied: p.templateApplied,
      lineupSlot: typeof p.lineupSlot === "number" ? p.lineupSlot : null,
      constitution: Number(p.constitution ?? 60),
      height: Number(p.height ?? 0),
      strength: Number(p.strength ?? 40),
      speed: Number(p.speed ?? 40),
      agility: Number(p.agility ?? 40),
      stamina: Number(p.stamina ?? 50),
      handling: Number(p.handling ?? 30),
      tackling: Number(p.tackling ?? 30),
      rucking: Number(p.rucking ?? 30),
      kicking: Number(p.kicking ?? 20),
      vision: Number(p.vision ?? 20),
      composure: Number(p.composure ?? 20),
      discipline: Number(p.discipline ?? 20),
      aggression: Number(p.aggression ?? 75),
      energy: Number(p.energy ?? 100),
      morale: Number(p.morale ?? 0),
      managerAttunement: parsedAttunement,
      playerSynergies: parsedSynergies,
      availableTrainingPoints: Number(
        p.availableTrainingPoints ?? getInitialTrainingPointsPool(status, age),
      ),
    });
  });

  const playerProjectionMetadata: Array<PlayerProjectionMetadata> = rawPlayers.map((player) => ({
    playerId: String(player.id),
    lastTrainedAttributes: player.lastTrainedAttributes,
    lastTrainedSynergies: player.lastTrainedSynergies,
  }));

  const teamSkills: TeamChemistryInput = TeamChemistryInputSchema.parse({
    scrumCohesion: Number(rawProfile.scrumCohesion ?? 0),
    lineoutSynchronisation: Number(rawProfile.lineoutSynchronisation ?? 0),
    halfbackLink: Number(rawProfile.halfbackLink ?? 0),
    defensiveLineChemistry: Number(rawProfile.defensiveLineChemistry ?? 0),
    setPieceRoutines: Number(rawProfile.setPieceRoutines ?? 0),
    phasePlayStructure: Number(rawProfile.phasePlayStructure ?? 0),
  });

  const rawTrainingOptions = await listManagerRows(
    String(rawProfile.id),
    "training options",
    (nextToken) =>
      client.models.TrainingOption.listTrainingOptionsByManagerProfileId({
        managerProfileId: String(rawProfile.id),
        nextToken,
      }),
  );

  const trainingOptions: Array<TrainingOption> = rawTrainingOptions.flatMap((item) => {
    const parsedOption = TrainingOptionSchema.safeParse({
      id: String(item.id),
      name: String(item.name),
      description: String(item.description),
      level: item.level,
      eligible: item.eligible,
      maxParticipants: Number(item.maxParticipants ?? 1),
      durationDays: Number(item.durationDays ?? 1),
      trainingLanes: Number(item.trainingLanes ?? 1),
      teamBenefit: parseTeamBenefit(item.teamBenefit),
      playerBenefit: parsePlayerBenefit(item.playerBenefit),
      isActive: item.isActive ?? true,
    });

    return parsedOption.success ? [parsedOption.data] : [];
  });

  const storedNames = new Set(trainingOptions.map((option) => option.name));
  const plannerOptions = [
    ...trainingOptions.filter((option) => option.isActive),
    ...BUILTIN_TRAINING_OPTIONS.filter((option) => !storedNames.has(option.name)),
  ];
  const currentWeek = Number(rawProfile.currentWeek ?? 1);
  const rawSchedules = await listManagerRows(
    String(rawProfile.id),
    "weekly training schedule",
    (nextToken) =>
      client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
        managerProfileId: String(rawProfile.id),
        weekNumber: { eq: currentWeek },
        nextToken,
      }),
  );

  const scheduleEntries: Array<TrainingScheduleEntry> = rawSchedules.flatMap((item) => {
    const parsed = TrainingScheduleEntrySchema.safeParse({
      id: String(item.id),
      managerProfileId: String(rawProfile.id),
      trainingOptionId: String(item.trainingOptionId),
      exerciseName: String(item.exerciseName),
      weekNumber: Number(item.weekNumber ?? 1),
      startDay: Number(item.startDay ?? 1),
      laneIndex: Number(item.laneIndex ?? 0),
      durationDays: Number(item.durationDays ?? 1),
      trainingLanes: Number(item.trainingLanes ?? 1),
      participantIds: parseParticipantIds(item.participantIds),
      daysCompleted: Number(item.daysCompleted ?? 0),
      status: item.status ?? "scheduled",
    });
    return parsed.success ? [parsed.data] : [];
  });

  const seasonMonth = new Date().toISOString().slice(0, 7);
  const currentLeagueLevel = Number(rawProfile.leagueLevel ?? 1);

  const seasonMatches: Array<SeasonMatchItem> = [];
  const seasonArchives: Array<ArchivedSeasonItem> = [];

  return {
    profile: {
      id: String(rawProfile.id),
      alias: String(rawProfile.alias),
      teamName: String(rawProfile.teamName),
      canManageTraining: Array.isArray(groups) && groups.includes("Admin"),
      joinedMonth: rawProfile.createdAt?.slice(0, 7),
      jerseyColor: normalizeKitColor(rawProfile.jerseyColor),
      shortsColor: normalizeKitColor(rawProfile.shortsColor),
      nationality: String(rawProfile.nationality),
      preferredLanguage: language,
      avatarKey: typeof rawProfile.avatarKey === "string" ? rawProfile.avatarKey : undefined,
      preferredMatchTimeGmt: String(rawProfile.preferredMatchTimeGmt ?? "19:00"),
      pendingPreferredMatchTimeGmt:
        typeof rawProfile.pendingPreferredMatchTimeGmt === "string"
          ? rawProfile.pendingPreferredMatchTimeGmt
          : null,
      preferredMatchTimeEffectiveDateGmt:
        typeof rawProfile.preferredMatchTimeEffectiveDateGmt === "string"
          ? rawProfile.preferredMatchTimeEffectiveDateGmt
          : null,
      deletionDate: typeof rawProfile.deletionDate === "string" ? rawProfile.deletionDate : null,
      leagueLevel: Number(rawProfile.leagueLevel ?? 1),
      previousLeagueLevel: Number(rawProfile.previousLeagueLevel ?? rawProfile.leagueLevel ?? 1),
      budget: Number(rawProfile.budget ?? 500_000),
      avatarUrl,
      lastProcessedGmtDate:
        typeof rawProfile.lastProcessedGmtDate === "string"
          ? rawProfile.lastProcessedGmtDate
          : undefined,
      lastTrainedSkills: rawProfile.lastTrainedSkills,
    },
    players,
    playerProjectionMetadata,
    teamSkills,
    trainingOptions,
    plannerOptions,
    currentWeek,
    scheduleEntries,
    seasonMonth,
    currentLeagueLevel,
    seasonMatches,
    seasonArchives,
  };
}

export const Route = createFileRoute("/_authenticated/")({
  validateSearch: z.object({
    view: z
      .enum([
        "home",
        "schedule",
        "planning",
        "leaderboard",
        "account",
        "profile",
        "messages",
        "challenge",
        "friendly",
      ])
      .optional(),
  }),
  loader: ({ context }) => loadDashboardData(context.profile),
  component: DashboardLayout,
});

const DevelopmentDevtools = lazy(() => import("@/components/DevelopmentDevtools"));

function DashboardLayout() {
  return (
    <>
      <Header />
      <ManagerDashboard />
      <MarkedForDeletionOverlay />
      {import.meta.env.DEV && (
        <Suspense fallback={null}>
          <DevelopmentDevtools />
        </Suspense>
      )}
    </>
  );
}

function ManagerDashboard() {
  const {
    profile,
    players,
    playerProjectionMetadata,
    teamSkills,
    trainingOptions,
    plannerOptions,
    currentWeek,
    scheduleEntries,
    seasonMonth,
    currentLeagueLevel,
    seasonMatches,
    seasonArchives,
  } = Route.useLoaderData();
  const { view = "home" } = Route.useSearch();
  const navigate = useNavigate();
  const router = useRouter();
  const [matchEventVersion, setMatchEventVersion] = useState(0);
  const [manualMatch, setManualMatch] = useState<SeasonMatchItem | null>(null);
  const [seasonViewMatches, setSeasonViewMatches] =
    useState<ReadonlyArray<SeasonMatchItem>>(seasonMatches);
  const [now, setNow] = useState(() => new Date());
  const [seasonReviewMonth, setSeasonReviewMonth] = useState<string | null>(null);
  const [reviewFixturesMonth, setReviewFixturesMonth] = useState<string | null>(null);
  const dismissedSeasonReviewMonth = useRef<string | null>(null);
  useEffect(() => {
    let interval: number | undefined;
    const resyncClock = () => {
      if (interval !== undefined) {
        window.clearInterval(interval);
        interval = undefined;
      }
      setNow(new Date());
      if (document.visibilityState === "visible") {
        interval = window.setInterval(() => setNow(new Date()), 30_000);
      }
    };

    resyncClock();
    document.addEventListener("visibilitychange", resyncClock);
    window.addEventListener("pageshow", resyncClock);
    return () => {
      if (interval !== undefined) {
        window.clearInterval(interval);
      }
      document.removeEventListener("visibilitychange", resyncClock);
      window.removeEventListener("pageshow", resyncClock);
    };
  }, []);
  useEffect(() => {
    let timer: number;
    function refreshSeasonReviewDueState() {
      const current = new Date();
      const reviewMonth = current.toISOString().slice(0, 7);
      const monthStartAtTwoGmt = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 1, 2);
      const isDue = current.getTime() >= monthStartAtTwoGmt;
      const dismissedKey = `rugbyteam:season-review:${profile.id}:${reviewMonth}:closed`;
      let isDismissed = dismissedSeasonReviewMonth.current === reviewMonth;
      try {
        isDismissed ||= window.localStorage.getItem(dismissedKey) === "true";
      } catch {
        // If browser storage is unavailable, show the review for this session.
      }
      setSeasonReviewMonth(isDue && !isDismissed && !reviewFixturesMonth ? reviewMonth : null);

      const nextBoundary = isDue
        ? Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 1, 2)
        : monthStartAtTwoGmt;
      timer = window.setTimeout(
        refreshSeasonReviewDueState,
        Math.min(2_147_483_647, Math.max(1, nextBoundary - current.getTime())),
      );
    }

    refreshSeasonReviewDueState();
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") {
        window.clearTimeout(timer);
        refreshSeasonReviewDueState();
      }
    };
    window.addEventListener("pageshow", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [profile.id, reviewFixturesMonth]);
  const gmtDate = now.toISOString().slice(0, 10);
  const isSundayGmt = now.getUTCDay() === 0;
  const currentChallengePlayedStorageKey = `rugbyteam:challenge-match:${profile.id}:${gmtDate}`;
  const hasPlayedChallengeToday = useChallengePlayedToday(currentChallengePlayedStorageKey);
  const [loadedMatchMenuAvailability, setLoadedMatchMenuAvailability] = useState<{
    gmtDate: string;
    value: z.infer<typeof matchMenuAvailabilitySchema>;
  } | null>(null);
  const matchMenuAvailability =
    loadedMatchMenuAvailability?.gmtDate === gmtDate ? loadedMatchMenuAvailability.value : null;
  useEffect(() => {
    if (!isSundayGmt) {
      return;
    }
    let active = true;
    let latestRequest = 0;
    async function refreshAvailability() {
      const requestId = ++latestRequest;
      try {
        const client = await loadAmplifyDataClient();
        const { data, errors } = await client.queries.getMatchMenuAvailability({
          managerProfileId: profile.id,
        });
        if (errors?.length || !data || !active || requestId !== latestRequest) {
          return;
        }
        const parsed = matchMenuAvailabilitySchema.safeParse(data);
        if (parsed.success) {
          setLoadedMatchMenuAvailability({ gmtDate, value: parsed.data });
        }
      } catch {
        // The dashboard will keep challenge options hidden until the server confirms availability.
      }
    }
    function refreshWhenVisible() {
      if (document.visibilityState === "visible") {
        void refreshAvailability();
      }
    }
    void refreshAvailability();
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("pageshow", refreshWhenVisible);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("pageshow", refreshWhenVisible);
    };
  }, [gmtDate, isSundayGmt, matchEventVersion, profile.id]);

  // Owner-scoped AppSync realtime events are delivered over WebSockets. The
  // first event for a match refreshes the schedule so either participant sees
  // the same server-created Match; the live window then subscribes by match ID.
  useEffect(() => {
    let active = true;
    let subscription: { unsubscribe: () => void } | undefined;
    void loadAmplifyDataClient().then((client) => {
      if (!active) {
        return;
      }
      subscription = client.models.MatchLiveEvent.onCreate().subscribe({
        next: (event) => {
          if (event.eventType === "started") {
            void router.invalidate();
          }
          if (event.eventType === "completed") {
            setMatchEventVersion((version) => version + 1);
            void router.invalidate();
          }
        },
      });
    });
    return () => {
      active = false;
      subscription?.unsubscribe();
    };
  }, [router]);
  const [matchState, setMatchState] = useState<
    Array<{ status: "scheduled" | "live" | "completed" }>
  >(() => {
    if (typeof window === "undefined") {
      return [];
    }
    return (
      readManagerCache(`rugbyteam:today-match:${profile.id}:${gmtDate}`, todayMatchStateSchema) ??
      []
    );
  });
  useEffect(() => {
    const key = `rugbyteam:today-match:${profile.id}:${gmtDate}`;
    try {
      for (let index = localStorage.length - 1; index >= 0; index -= 1) {
        const cachedKey = localStorage.key(index);
        const isOldDailyMatchCache =
          cachedKey?.startsWith("rugbyteam:today-match:") && cachedKey !== key;
        const isOldSeasonViewCache =
          cachedKey?.startsWith("rugbyteam:season-view:") && !cachedKey.endsWith(`:${gmtDate}`);
        if (cachedKey !== null && (isOldDailyMatchCache || isOldSeasonViewCache)) {
          localStorage.removeItem(cachedKey);
        }
      }
    } catch {
      // Continue without a persistent cache.
    }
    if (readManagerCache(key, todayMatchStateSchema)) {
      return;
    }
    let current = true;
    void loadAmplifyDataClient()
      .then((client) =>
        client.queries.getTodayMatchState({ managerProfileId: profile.id, gmtDate }),
      )
      .then(({ data, errors }) => {
        if (errors?.length || !data) {
          return;
        }
        const parsed = todayMatchStateSchema.safeParse(data);
        if (!parsed.success) {
          return;
        }
        const state = parsed.data;
        if (current) {
          setMatchState(state);
          writeManagerCache(key, state);
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [gmtDate, profile.id]);
  const effectiveDailyState = useMemo(
    () =>
      projectDailyDisplay({
        players,
        playerMetadata: playerProjectionMetadata,
        teamSkills,
        lastTrainedSkills: profile.lastTrainedSkills,
        lastProcessedGmtDate: profile.lastProcessedGmtDate,
        currentWeek,
        scheduleEntries,
        trainingOptions: plannerOptions,
        todayMatches: matchState,
        now,
      }),
    [
      currentWeek,
      now,
      playerProjectionMetadata,
      players,
      profile.lastProcessedGmtDate,
      profile.lastTrainedSkills,
      scheduleEntries,
      teamSkills,
      matchState,
      plannerOptions,
    ],
  );
  const projectionAsOfDescription = effectiveDailyState.isProjected
    ? `Projected at ${localDateTime(effectiveDailyState.gmtDate, effectiveDailyState.gmtTime)}. ${effectiveDailyState.effectsNote}`
    : `Persisted values as of ${localDateTime(effectiveDailyState.gmtDate, effectiveDailyState.gmtTime)}. ${effectiveDailyState.effectsNote}`;

  return (
    <div className="min-h-screen bg-slate-950/45 text-slate-100">
      {seasonReviewMonth && (!profile.joinedMonth || profile.joinedMonth < seasonReviewMonth) && (
        <Suspense fallback={null}>
          <SeasonReviewModal
            key={seasonReviewMonth}
            currentMonth={seasonReviewMonth}
            managerProfileId={profile.id}
            previousLeagueLevel={profile.previousLeagueLevel}
            onEnterNewSeason={() => {
              dismissedSeasonReviewMonth.current = seasonReviewMonth;
              try {
                window.localStorage.setItem(
                  `rugbyteam:season-review:${profile.id}:${seasonReviewMonth}:closed`,
                  "true",
                );
              } catch {
                // Continue into the fixture review even when browser storage is blocked.
              }
              setReviewFixturesMonth(seasonReviewMonth);
              setSeasonReviewMonth(null);
            }}
            onClose={() => {
              dismissedSeasonReviewMonth.current = seasonReviewMonth;
              try {
                window.localStorage.setItem(
                  `rugbyteam:season-review:${profile.id}:${seasonReviewMonth}:closed`,
                  "true",
                );
              } catch {
                // Closing the modal must work even when browser storage is blocked.
              }
              setSeasonReviewMonth(null);
            }}
          />
        </Suspense>
      )}
      {reviewFixturesMonth && (
        <Suspense fallback={<SectionLoading label="Review Fixtures" />}>
          <ReviewFixturesModal
            key={reviewFixturesMonth}
            managerProfileId={profile.id}
            currentLeagueLevel={currentLeagueLevel}
            seasonMonth={reviewFixturesMonth}
            preferredMatchTimeGmt={profile.preferredMatchTimeGmt}
            pendingPreferredMatchTimeGmt={profile.pendingPreferredMatchTimeGmt}
            preferredMatchTimeEffectiveDateGmt={profile.preferredMatchTimeEffectiveDateGmt}
            matches={seasonMatches}
            archives={seasonArchives}
            onMatchesLoaded={setSeasonViewMatches}
            onRefresh={() => void router.invalidate()}
            onClose={() => setReviewFixturesMonth(null)}
          />
        </Suspense>
      )}
      <LiveMatchWindow
        myTeamId={profile.id}
        matches={seasonViewMatches}
        manualMatch={manualMatch}
        onManualMatchClosed={() => setManualMatch(null)}
        onMatchCompleted={() => void router.invalidate()}
      />
      {view === "home" ? (
        <>
          <main className="mx-auto grid max-w-6xl gap-6 p-4 sm:p-6">
            {isSundayGmt && matchMenuAvailability?.hasOtherHumans && (
              <Card className="sticky top-14 z-40 self-start border-slate-800 bg-slate-900 text-slate-100">
                <CardHeader className="flex flex-row items-center justify-between gap-4">
                  <div className="min-w-0">
                    <CardTitle>Match options</CardTitle>
                    <CardDescription className="mt-1 text-slate-400">
                      Choose a match type to continue.
                    </CardDescription>
                  </div>
                  <details className="relative shrink-0">
                    <summary className="min-h-11 cursor-pointer list-none rounded-md border border-slate-700 px-4 py-2.5 text-sm font-medium hover:bg-slate-800">
                      New match <span aria-hidden="true">▾</span>
                    </summary>
                    <div className="absolute right-0 z-30 mt-2 grid min-w-36 gap-1 rounded-md border border-slate-700 bg-slate-950 p-1 shadow-xl">
                      {(matchMenuAvailability.hasHigherRankedHumans ||
                        matchMenuAvailability.hasChallengeClaimToday) &&
                        !matchMenuAvailability.hasChallengePlayedToday &&
                        !hasPlayedChallengeToday && (
                          <Link
                            to="/"
                            search={{ view: "challenge" }}
                            className="rounded px-3 py-2 text-sm hover:bg-slate-800"
                          >
                            {matchMenuAvailability.hasChallengeClaimToday
                              ? "Resume Challenge Match"
                              : "Challenge Match"}
                          </Link>
                        )}
                      {matchMenuAvailability.friendlyMatchesRemaining > 0 && (
                        <Link
                          to="/"
                          search={{ view: "friendly" }}
                          className="rounded px-3 py-2 text-sm hover:bg-slate-800"
                        >
                          Friendly Match {matchMenuAvailability.friendlyMatchesRemaining}
                        </Link>
                      )}
                    </div>
                  </details>
                </CardHeader>
              </Card>
            )}
            <Card className="border-slate-800 bg-slate-900 text-slate-100">
              <CardHeader className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="min-w-0 wrap-anywhere text-xl">{profile.teamName}</CardTitle>
                <CardDescription className="shrink-0 text-slate-400">
                  {players.length} players · Division {profile.leagueLevel}
                </CardDescription>
              </CardHeader>
            </Card>
            <Card className="border-slate-800 bg-slate-900 text-slate-100">
              <CardHeader>
                <CardTitle>Club dashboard</CardTitle>
                <CardDescription className="text-slate-400">
                  Your team overview and current season progress.
                </CardDescription>
              </CardHeader>
              <CardContent className="text-sm text-slate-300">
                <Suspense fallback={<SectionLoading label="Match results" />}>
                  <SeasonScheduleView
                    key={matchEventVersion}
                    displayMode="home"
                    myTeamId={profile.id}
                    currentLeagueLevel={currentLeagueLevel}
                    seasonMonth={now.toISOString().slice(0, 7)}
                    matches={seasonMatches}
                    archives={seasonArchives}
                    onMatchesLoaded={setSeasonViewMatches}
                  />
                </Suspense>
              </CardContent>
            </Card>
          </main>
        </>
      ) : view === "planning" ? (
        <main className="mx-auto min-h-[calc(100vh-3.5rem)] max-w-7xl p-4 sm:p-6">
          <h1 className="mb-5 text-2xl font-bold">Planning</h1>
          <Tabs defaultValue="squad" className="gap-6">
            <TabsList className="grid w-full grid-cols-2 sm:w-fit sm:grid-cols-4">
              <TabsTrigger value="squad" className="min-h-11 px-2 text-xs sm:min-h-9 sm:text-sm">
                Squad
              </TabsTrigger>
              <TabsTrigger value="lineup" className="min-h-11 px-2 text-xs sm:min-h-9 sm:text-sm">
                Lineup
              </TabsTrigger>
              <TabsTrigger value="training" className="min-h-11 px-2 text-xs sm:min-h-9 sm:text-sm">
                Training
              </TabsTrigger>
              <TabsTrigger value="triggers" className="min-h-11 px-2 text-xs sm:min-h-9 sm:text-sm">
                Triggers
              </TabsTrigger>
            </TabsList>
            <TabsContent value="squad" className="grid gap-6">
              <Suspense fallback={<SectionLoading label="Squad" />}>
                <SquadRosterTable
                  players={effectiveDailyState.players}
                  asOfDescription={projectionAsOfDescription}
                  possibleBoundaryHits={effectiveDailyState.possibleBoundaryHits}
                />
              </Suspense>
            </TabsContent>
            <TabsContent value="lineup">
              <Suspense fallback={<SectionLoading label="Matchday Lineup" />}>
                <MatchdayLineupPitch
                  managerProfileId={profile.id}
                  players={effectiveDailyState.players}
                  onSaved={() => void router.invalidate()}
                />
              </Suspense>
            </TabsContent>
            <TabsContent value="training" className="grid gap-6">
              <Suspense fallback={<SectionLoading label="Training" />}>
                <WeeklyTrainingScheduler
                  managerProfileId={profile.id}
                  currentWeek={currentWeek}
                  displayWeek={seasonWeek(now)}
                  players={players}
                  trainingOptions={plannerOptions}
                  scheduleEntries={scheduleEntries}
                  onRefresh={() => void router.invalidate()}
                />
                <TeamChemistryCard
                  skills={effectiveDailyState.teamSkills}
                  asOfDescription={projectionAsOfDescription}
                />
                {profile.canManageTraining && (
                  <TrainingOptionManager
                    managerProfileId={profile.id}
                    options={trainingOptions}
                    onRefresh={() => void router.invalidate()}
                  />
                )}
              </Suspense>
            </TabsContent>
            <TabsContent value="triggers">
              <section className="rounded-xl border border-slate-800 bg-slate-900 p-6">
                <h2 className="text-lg font-semibold">Match Triggers</h2>
                <p className="mt-2 text-sm text-slate-400">
                  Match trigger definitions are still to be discussed.
                </p>
              </section>
            </TabsContent>
          </Tabs>
        </main>
      ) : view === "schedule" || view === "leaderboard" ? (
        <main className="mx-auto min-h-[calc(100vh-3.5rem)] max-w-7xl p-4 sm:p-6">
          {view === "schedule" ? (
            <Suspense fallback={<SectionLoading label="Schedule" />}>
              <SeasonScheduleView
                key="schedule"
                displayMode="schedule"
                myTeamId={profile.id}
                currentLeagueLevel={currentLeagueLevel}
                seasonMonth={now.toISOString().slice(0, 7)}
                preferredMatchTimeGmt={profile.preferredMatchTimeGmt}
                pendingPreferredMatchTimeGmt={profile.pendingPreferredMatchTimeGmt}
                preferredMatchTimeEffectiveDateGmt={profile.preferredMatchTimeEffectiveDateGmt}
                matches={seasonMatches}
                archives={seasonArchives}
                onMatchesLoaded={setSeasonViewMatches}
                onRefresh={() => void router.invalidate()}
              />
            </Suspense>
          ) : (
            <Suspense fallback={<SectionLoading label="Leaderboard" />}>
              <LeaderboardView
                myTeamId={profile.id}
                currentLeagueLevel={currentLeagueLevel}
                seasonMonth={seasonMonth}
                matches={seasonMatches}
                archives={seasonArchives}
                onMatchesLoaded={setSeasonViewMatches}
              />
            </Suspense>
          )}
        </main>
      ) : view === "profile" ? (
        <Suspense fallback={null}>
          <UserProfileView
            profile={profile}
            onClose={() => {
              void navigate({ to: "/", search: { view: "home" } });
              void router.invalidate();
            }}
            onDeletionScheduled={() => {
              void navigate({ to: "/", search: { view: "home" } });
              void router.invalidate();
            }}
          />
        </Suspense>
      ) : view === "friendly" || view === "challenge" ? (
        <Suspense
          fallback={
            <SectionLoading label={view === "challenge" ? "Challenge match" : "Friendly match"} />
          }
        >
          <MatchOpponentFlow
            managerProfileId={profile.id}
            mode={view}
            onCancel={() => void navigate({ to: "/", search: { view: "home" } })}
            onChallenge={(team: OpponentPreview) => {
              const kickoff = new Date();
              const utcHour = String(kickoff.getUTCHours()).padStart(2, "0");
              const challengeDate = team.challengeDateGmt ?? kickoff.toISOString().slice(0, 10);
              const friendlyWeek = new Date(
                Date.UTC(kickoff.getUTCFullYear(), kickoff.getUTCMonth(), kickoff.getUTCDate()),
              );
              friendlyWeek.setUTCDate(
                friendlyWeek.getUTCDate() - ((friendlyWeek.getUTCDay() + 6) % 7),
              );
              // Claim slot and seed identify the same placeholder match across devices.
              // Game-engine migration: create/recover the authoritative Match using
              // profile + GMT week + slot as its idempotency key and persist its result there.
              setManualMatch({
                id:
                  team.matchId ??
                  (view === "challenge"
                    ? `challenge-${profile.id}-${challengeDate}`
                    : `friendly-${profile.id}-${friendlyWeek.toISOString().slice(0, 10)}-${team.friendlyMatchSlot}`),
                seasonMonth: challengeDate.slice(0, 7),
                competitionType: view,
                matchDateGmt: challengeDate,
                matchTimeGmt: `${utcHour}:00`,
                homeTeamId: profile.id,
                homeTeamName: profile.teamName,
                homeIsBot: false,
                awayTeamId: team.opponentTeamId ?? `${view}-opponent-${team.ranking}`,
                awayTeamName: team.teamName,
                awayIsBot: Boolean(team.botControlled),
                initiatedByHomeTeam: true,
                initiatorTeamId: profile.id,
                initiatorFriendlySlot: view === "friendly" ? team.friendlyMatchSlot : undefined,
                initiatorFriendlyWeek:
                  view === "friendly" ? friendlyWeek.toISOString().slice(0, 10) : undefined,
                homeScore: null,
                awayScore: null,
                liveStartedAtIso: kickoff.toISOString(),
                status: "live",
              });
              if (view === "friendly" && typeof team.friendlyMatchesRemaining === "number") {
                const friendlyMatchesRemaining = team.friendlyMatchesRemaining;
                setLoadedMatchMenuAvailability((current) =>
                  current?.gmtDate === gmtDate
                    ? {
                        gmtDate: current.gmtDate,
                        value: {
                          ...current.value,
                          friendlyMatchesRemaining,
                        },
                      }
                    : current,
                );
              }
              void navigate({ to: "/", search: { view: "home" } });
            }}
          />
        </Suspense>
      ) : (
        <main className="mx-auto flex min-h-[calc(100vh-3.5rem)] max-w-7xl items-start p-4 sm:p-6">
          <section className="w-full rounded-xl border border-slate-800 bg-slate-900 p-6">
            <h1 className="text-2xl font-bold">
              {view === "messages" ? "Message Center" : "Account"}
            </h1>
            <p className="mt-3 text-sm text-slate-400">
              {view === "messages"
                ? "Mail and message features are still to be discussed."
                : "Account settings are still to be discussed."}
            </p>
          </section>
        </main>
      )}
    </div>
  );
}

function SectionLoading({ label }: { label: string }) {
  return (
    <div
      className="rounded-xl border border-slate-800 bg-slate-900 p-6 text-sm text-slate-400"
      role="status"
    >
      Loading {label.toLowerCase()}…
    </div>
  );
}
