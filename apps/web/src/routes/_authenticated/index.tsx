import { fetchAuthSession } from "aws-amplify/auth";
import { localDateTime, matchInstant, seasonWeek } from "@/lib/local-time";
import { fixtureFromClaim, projectPendingKickoff } from "@/lib/fixture-kickoff";
import { WEEKLY_FRIENDLIES } from "@/lib/friendly-slots";
import {
  clubScope,
  invalidateChallengeRanking,
  listManagerRows,
  ManagerAccessError,
  matchHistoryCache,
  ownsProfile,
  rankingCache,
  writeManagerCache,
} from "@/lib/manager-data";
import { mergePublishedSlots, publishedLineup } from "@/lib/published-lineup";
import { byCreationOrder } from "@/lib/roster";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import {
  DashboardRefresh,
  useAnnouncedMatches,
  useDashboardRead,
  useDashboardRevision,
  useFixtureRevision,
} from "@/components/DashboardRefresh";
import { HomeCards } from "@/components/HomeCards";
import { useClubHealth } from "@/lib/club-health";
import { useRecovery } from "@/components/RecoveryProvider";
import { RecoveryDialog } from "@/components/RecoveryDialog";
import { watchDashboardMatches } from "@/lib/dashboard-matches";
import {
  isClubMatchOn,
  projectionMatches,
  readDailyStatus,
  rememberPlayedFixtures,
  updateMatchDay,
} from "@/lib/projection-matches";
import type { MatchDay } from "@/lib/projection-matches";
import { rolloverIssues, seasonChangePending, trainingWeekStatus } from "@/lib/dashboard-rollover";
import { useDayStart } from "@/lib/use-day-start";
import type { RolloverReady } from "@/lib/dashboard-rollover";
import { dashboardDrafts } from "@/lib/dashboard-draft";
import Header from "@/components/Header";
import { TrainingExpansionNotice } from "@/components/TrainingExpansionNotice";
import { DashboardPlaceholder } from "@/components/DashboardPlaceholder";
import { MarkedForDeletionOverlay } from "@/components/MarkedForDeletionOverlay";
import type { checkManagerStep } from "@/routes/-onboarding";
import { getUrl } from "aws-amplify/storage";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

import { DEFAULT_AVATAR_128 } from "@/lib/avatar";
import {
  TrainingScheduleEntrySchema,
  AppliedTeamGainsSchema,
  hasStartingXV,
  BUILTIN_TRAINING_OPTIONS,
  reviewedSeed,
  PlayerTrainingBenefitSchema,
  TeamTrainingBenefitSchema,
  TrainingOptionSchema,
  PositionGroupSchema,
  SupportedLanguageSchema,
  TeamChemistryInputSchema,
  VirtualPlayerSchema,
  INITIAL_PLAYER_MORALE,
  getInitialTrainingPointsPool,
  normalizeKitColor,
  normalizeAttunementScore,
  normalizePlayerSynergyMap,
  projectDailyDisplay,
  projectPartialTraining,
  SUNDAY_CUP_BUFFER_MS,
} from "@rugbyteam-manager/schemas";
import type {
  TrainingScheduleEntry,
  PlayerTrainingBenefit,
  TeamTrainingBenefit,
  TrainingOption,
  SupportedLanguage,
  TeamChemistryInput,
  ClubStatus,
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

const matchMenuAvailabilitySchema = z.object({
  hasOtherHumans: z.boolean(),
  hasHigherRankedHumans: z.boolean(),
  hasChallengeClaimToday: z.boolean(),
  hasChallengePlayedToday: z.boolean(),
  friendlyMatchesRemaining: z.int().min(0).max(WEEKLY_FRIENDLIES),
  friendlySlotsInvalid: z.boolean().optional(),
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

function parseAward(raw: unknown) {
  try {
    return AppliedTeamGainsSchema.safeParse(typeof raw === "string" ? JSON.parse(raw) : raw).data;
  } catch {
    return undefined;
  }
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

type DashboardProfile = NonNullable<Awaited<ReturnType<typeof checkManagerStep>>>["profile"];

function dashboardProgress(profile: DashboardProfile) {
  return {
    createdAt: profile.createdAt,
    currentWeek: Number(profile.currentWeek ?? 1),
    lastTrainingWeekStart:
      typeof profile.lastTrainingWeekStart === "string" ? profile.lastTrainingWeekStart : undefined,
    lastDecayCheckedGmtDate:
      typeof profile.lastDecayCheckedGmtDate === "string" ? profile.lastDecayCheckedGmtDate : null,
    lastProcessedGmtDate:
      typeof profile.lastProcessedGmtDate === "string" ? profile.lastProcessedGmtDate : undefined,
    lastMonthlyRolloverMonth:
      typeof profile.lastMonthlyRolloverMonth === "string"
        ? profile.lastMonthlyRolloverMonth
        : undefined,
    preferredMatchTimeEffectiveDateGmt:
      typeof profile.preferredMatchTimeEffectiveDateGmt === "string"
        ? profile.preferredMatchTimeEffectiveDateGmt
        : null,
    deletionDate: typeof profile.deletionDate === "string" ? profile.deletionDate : null,
  };
}

export async function loadDashboardData(rawProfile: DashboardProfile, loadedAt = Date.now()) {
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

  const { currentWeek, ...progress } = dashboardProgress(rawProfile);
  const trainingWeek = trainingWeekStatus(progress, loadedAt);
  const [indexedPlayers, rawTrainingOptions, rawSchedules, lineup] = await Promise.all([
    listManagerRows(String(rawProfile.id), "squad", (nextToken) =>
      client.models.Player.listPlayersByManagerProfileId({
        managerProfileId: String(rawProfile.id),
        nextToken,
      }),
    ),
    listManagerRows(String(rawProfile.id), "training options", (nextToken) =>
      client.models.TrainingOption.listTrainingOptionsByManagerProfileId({
        managerProfileId: String(rawProfile.id),
        nextToken,
      }),
    ),
    trainingWeek === "ready"
      ? listManagerRows(String(rawProfile.id), "weekly training schedule", (nextToken) =>
          client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
            managerProfileId: String(rawProfile.id),
            weekNumber: { eq: currentWeek },
            nextToken,
          }),
        )
      : [],
    publishedLineup(String(rawProfile.id)),
  ]);
  const rawPlayers = mergePublishedSlots(indexedPlayers, lineup.players);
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
      morale: Number(p.morale ?? INITIAL_PLAYER_MORALE),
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

  const trainingOptions: Array<TrainingOption> = rawTrainingOptions.flatMap((item) => {
    const parsedOption = TrainingOptionSchema.safeParse({
      id: String(item.id),
      name: String(item.name),
      description: String(item.description),
      level: item.level,
      eligible: item.eligible,
      tacticalUnits:
        item.tacticalUnits ??
        BUILTIN_TRAINING_OPTIONS.find((drill) => drill.name === item.name)?.tacticalUnits,
      maxParticipants: Number(item.maxParticipants ?? 1),
      durationDays: Number(item.durationDays ?? 1),
      trainingLanes: Number(item.trainingLanes ?? 1),
      teamBenefit: parseTeamBenefit(item.teamBenefit),
      playerBenefit: parsePlayerBenefit(item.playerBenefit),
      isActive: item.isActive ?? true,
    });

    if (!parsedOption.success) {
      return [];
    }
    const option = parsedOption.data;
    const seed = reviewedSeed({ ...option, createdAt: item.createdAt, updatedAt: item.updatedAt });
    return [
      seed ? { ...option, level: seed.level, maxParticipants: seed.maxParticipants } : option,
    ];
  });

  const storedNames = new Set(trainingOptions.map((option) => option.name));
  const plannerOptions = [
    ...trainingOptions.filter((option) => option.isActive),
    ...BUILTIN_TRAINING_OPTIONS.filter((option) => !storedNames.has(option.name)),
  ];

  const scheduleEntries: Array<TrainingScheduleEntry> = rawSchedules.flatMap((item) => {
    if (item.cleanupStartedAt) {
      return [];
    }
    const parsed = TrainingScheduleEntrySchema.safeParse({
      updatedAt: item.updatedAt,
      id: String(item.id),
      managerProfileId: String(rawProfile.id),
      trainingOptionId: String(item.trainingOptionId),
      exerciseName: String(item.exerciseName),
      weekNumber: Number(item.weekNumber ?? 1),
      startDay: Number(item.startDay ?? 1),
      laneIndex: Number(item.laneIndex ?? 0),
      durationDays: Number(item.durationDays ?? 1),
      laneMasks: item.laneMasks ?? undefined,
      originalStartDay: item.originalStartDay ?? undefined,
      originalDurationDays: item.originalDurationDays ?? undefined,
      trainingLanes: Number(item.trainingLanes ?? 1),
      participantIds: parseParticipantIds(item.participantIds),
      daysCompleted: Number(item.daysCompleted ?? 0),
      appliedTeamGains: parseAward(item.appliedTeamGains),
      status: item.status ?? "scheduled",
    });
    return parsed.success ? [parsed.data] : [];
  });

  const seasonMonth = new Date(loadedAt).toISOString().slice(0, 7);
  const currentDivision = Number(rawProfile.division ?? 1);

  const seasonMatches: Array<SeasonMatchItem> = [];
  const seasonArchives: Array<ArchivedSeasonItem> = [];

  return {
    loadedAt,
    profile: {
      id: String(rawProfile.id),
      ...progress,
      deletionRevision: Number(rawProfile.deletionRevision ?? 0),
      deletionStartedAt: rawProfile.deletionStartedAt ?? null,
      lineupRevision: lineup.revision,
      editDrafts: dashboardDrafts({ ...rawProfile, lineupEditDraft: lineup.draft }),
      kickoffRevision: Number(rawProfile.kickoffRevision ?? 0),
      trainingRevision: String(rawProfile.trainingRevision ?? "initial"),
      pendingTrainingCredits:
        typeof rawProfile.pendingTrainingCredits === "string"
          ? rawProfile.pendingTrainingCredits
          : undefined,
      nextTrainingPlan:
        typeof rawProfile.nextTrainingPlan === "string" ? rawProfile.nextTrainingPlan : undefined,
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
      division: Number(rawProfile.division ?? 1),
      previousDivision: Number(rawProfile.previousDivision ?? rawProfile.division ?? 1),
      budget: Number(rawProfile.budget ?? 500_000),
      avatarUrl,
      lastTrainedSkills: rawProfile.lastTrainedSkills,
    },
    players,
    playerProjectionMetadata,
    teamSkills,
    trainingOptions,
    plannerOptions,
    currentWeek,
    scheduleEntries,
    trainingWeek,
    seasonMonth,
    currentDivision,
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
        "squad",
        "planning",
        "leaderboard",
        "account",
        "profile",
        "preferences",
        "wiki",
        "support",
        "messages",
        "challenge",
        "friendly",
      ])
      .optional(),
  }),
  gcTime: 0,
  loader: {
    staleReloadMode: "blocking",
    handler: ({ context }) => loadDashboardData(context.profile),
  },
  component: DashboardLayout,
});

export async function readDashboardRefresh(id: string, createdAt: string, ready: RolloverReady) {
  const client = await loadAmplifyDataClient();
  const loadedAt = Date.now();
  const result = await client.models.ManagerProfile.get({ id }).catch((error: unknown) => {
    throw new ManagerAccessError(error);
  });
  if (
    result.errors?.length ||
    !result.data ||
    !ownsProfile(id, result.data) ||
    result.data.createdAt !== createdAt ||
    !result.data.isSquadInitialized
  ) {
    throw new ManagerAccessError(result);
  }
  return ready(dashboardProgress(result.data), loadedAt)
    ? loadDashboardData(result.data, loadedAt)
    : null;
}

function DashboardLayout() {
  const { user } = Route.useRouteContext();
  const baseline = Route.useLoaderData();
  const id = baseline.profile.id;
  const createdAt = baseline.profile.createdAt;
  const read = useCallback(
    (ready: RolloverReady) => readDashboardRefresh(id, createdAt, ready),
    [id, createdAt],
  );
  if (id !== user.userId) {
    return <RecoveryDialog sync="reload" />;
  }
  return (
    <DashboardRefresh key={clubScope(baseline.profile)} baseline={baseline} read={read}>
      {(data, requestRefresh) => (
        <ManagerDashboard
          key={data.profile.createdAt}
          data={data}
          requestRefresh={requestRefresh}
        />
      )}
    </DashboardRefresh>
  );
}

function useDashboardFixtures(
  managerProfileId: string,
  gmtDate: string,
  initial: ReadonlyArray<SeasonMatchItem>,
  manualMatch: SeasonMatchItem | null,
  report: ReturnType<typeof useClubHealth>["report"],
) {
  const revision = useDashboardRevision();
  const beginRead = useDashboardRead();
  const [checked, setChecked] = useState<MatchDay>();
  const announcements = useAnnouncedMatches();
  const [loaded, setLoaded] = useState<{ gmtDate: string; rows: ReadonlyArray<SeasonMatchItem> }>();
  const onMatchesLoaded = useCallback(
    (rows: ReadonlyArray<SeasonMatchItem>) => {
      announcements.observed(rows);
      report("syncing", announcements.checking());
      report("waiting", announcements.behind());
      setLoaded((previous) => {
        const next = new Map(rows.map((row) => [row.id, row]));
        for (const row of previous?.rows ?? []) {
          if (
            row.seasonMonth === gmtDate.slice(0, 7) &&
            row.status === "completed" &&
            row.homeScore !== null &&
            row.awayScore !== null &&
            next.get(row.id)?.status !== "completed"
          ) {
            next.set(row.id, row);
          }
        }
        return { gmtDate, rows: [...next.values()] };
      });
      setChecked((previous) => rememberPlayedFixtures(previous, managerProfileId, gmtDate, rows));
    },
    [announcements, managerProfileId, gmtDate, report],
  );
  // Full time can reach the live viewer before the fixture indexes catch up.
  const recordCompletion = useCallback(
    (match: SeasonMatchItem) => {
      if (isClubMatchOn(match, managerProfileId, gmtDate)) {
        setChecked((previous) => updateMatchDay(previous, gmtDate, "completed"));
        if (match.status === "completed" && match.homeScore !== null && match.awayScore !== null) {
          setLoaded((previous) => ({
            gmtDate,
            rows: [...(previous?.rows ?? []).filter((row) => row.id !== match.id), match],
          }));
        }
      }
    },
    [managerProfileId, gmtDate],
  );
  useEffect(() => {
    let active = true;
    const current = beginRead();
    void loadAmplifyDataClient()
      .then((client) => client.queries.getTodayMatchState({ managerProfileId, gmtDate }))
      .then(({ data, errors }) => {
        if (!active || !current()) {
          return;
        }
        if (errors?.length || data === null || data === undefined) {
          report("projection", true);
          return;
        }
        const status = readDailyStatus(data);
        report("projection", false);
        setChecked((previous) => updateMatchDay(previous, gmtDate, status));
      })
      .catch(() => {
        if (active && current()) {
          report("projection", true);
        }
      });
    return () => {
      active = false;
    };
  }, [gmtDate, managerProfileId, revision, report, beginRead]);
  const fixtures = loaded?.gmtDate.slice(0, 7) === gmtDate.slice(0, 7) ? loaded.rows : initial;
  const matchState = projectionMatches(managerProfileId, gmtDate, fixtures, manualMatch, checked);
  const matchDayKnown =
    matchState.length > 0 || checked?.gmtDate === gmtDate || loaded?.gmtDate === gmtDate;
  return {
    fixtures,
    fixturesLoaded: loaded?.gmtDate.slice(0, 7) === gmtDate.slice(0, 7),
    onMatchesLoaded,
    matchState,
    matchDayKnown,
    recordCompletion,
  };
}

function ManagerDashboard({
  data,
  requestRefresh,
}: {
  data: Awaited<ReturnType<typeof loadDashboardData>>;
  requestRefresh: () => void;
}) {
  const revision = useDashboardRevision();
  const beginRead = useDashboardRead();
  const scope = clubScope(data.profile);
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
    currentDivision,
    seasonMatches,
    seasonArchives,
  } = data;
  const { view = "home" } = Route.useSearch();
  const navigate = useNavigate();
  const router = useRouter();
  const refreshKickoff = useCallback(() => router.invalidate(), [router]);
  // A just-acknowledged action can precede the refreshed loader. Never pair a
  // stale date with a newer revision or hide a newer request for the same day.
  const [acknowledgedDeletion, setAcknowledgedDeletion] = useState<{
    deletionDate: string | null;
    deletionRevision: number;
  }>();
  const deletion =
    acknowledgedDeletion && acknowledgedDeletion.deletionRevision > profile.deletionRevision
      ? acknowledgedDeletion
      : profile;
  const recover = useRecovery();
  const [completedId, setCompletedId] = useState<string>();
  const announcements = useAnnouncedMatches();
  const fixtureRevision = useFixtureRevision();
  const { id, createdAt } = profile;
  const refreshMatches = useCallback(
    (reason: "started" | "completed" | "reconnected") => {
      const day = new Date();
      if (reason !== "started") {
        writeManagerCache(matchHistoryCache({ id, createdAt }, day).key, null);
      }
      if (reason === "reconnected") {
        // A challenge could have finished even if both notifications were missed.
        writeManagerCache(rankingCache(scope, day).key, null);
      }
      requestRefresh();
    },
    [createdAt, id, requestRefresh, scope],
  );
  const refreshAfterMatch = useCallback(
    (match: { id: string }) => {
      if (!announcements.announce(match.id, "completed")) {
        return;
      }
      invalidateChallengeRanking(scope, match.id);
      setCompletedId(match.id);
      refreshMatches("completed");
    },
    [announcements, refreshMatches, scope],
  );
  const [manualMatch, setManualMatch] = useState<SeasonMatchItem | null>(null);
  const [clock, setNow] = useState(() => new Date());
  // A midnight snapshot can arrive before the next 30-second clock tick.
  const now = useMemo(
    () => new Date(Math.max(clock.getTime(), data.loadedAt)),
    [clock, data.loadedAt],
  );
  // Refresh the planner at the cutoff without waiting for the ordinary clock tick.
  useEffect(() => {
    if (view !== "planning" || now.getUTCHours() >= 16) {
      return;
    }
    const at = new Date(now);
    at.setUTCHours(16, 0, 0, 0);
    const timer = window.setTimeout(
      () => setNow(new Date()),
      Math.max(0, at.getTime() - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [now, view]);
  // Close the dated training editor at midnight without waiting for a
  // dashboard read or synchronising all clubs' regular clock ticks.
  const trainingMidnight = useDayStart("GMT", view === "planning");
  const trainingNow = trainingMidnight > now.getTime() ? new Date(trainingMidnight) : now;
  // An open Sunday's snapshot must not turn into an editable Monday while
  // the dashboard waits for the weekly transaction and a fresh schedule.
  const trainingWeek =
    data.trainingWeek === "ready"
      ? trainingWeekStatus(profile, trainingNow.getTime(), scheduleEntries)
      : data.trainingWeek;
  const gmtDate = now.toISOString().slice(0, 10);
  const [lastStatus, setHomeStatus] = useState<ClubStatus>();
  const homeStatus = lastStatus?.day === gmtDate ? lastStatus : undefined;
  const { report, log } = useClubHealth(homeStatus, rolloverIssues(profile, now));
  const {
    fixtures: storedMatches,
    fixturesLoaded,
    onMatchesLoaded,
    matchState,
    matchDayKnown,
    recordCompletion,
  } = useDashboardFixtures(profile.id, gmtDate, seasonMatches, manualMatch, report);
  const seasonViewMatches = useMemo(
    () =>
      storedMatches.map((match) =>
        projectPendingKickoff(
          match,
          profile.id,
          profile.pendingPreferredMatchTimeGmt,
          profile.preferredMatchTimeEffectiveDateGmt,
        ),
      ),
    [
      storedMatches,
      profile.id,
      profile.pendingPreferredMatchTimeGmt,
      profile.preferredMatchTimeEffectiveDateGmt,
    ],
  );
  const [seasonReviewMonth, setSeasonReviewMonth] = useState<string | null>(null);
  const [reviewFixturesMonth, setReviewFixturesMonth] = useState<string | null>(null);
  const [leaderboardTab, setLeaderboardTab] = useState("results");
  if (view !== "leaderboard" && leaderboardTab !== "results") {
    setLeaderboardTab("results");
  }
  // The match countdown is also present on screens without a calendar or standings.
  // Reuse visible season reads when possible to avoid a second copy of the same query.
  const showingFixtures =
    view === "schedule" ||
    (view === "leaderboard" && leaderboardTab === "standings") ||
    reviewFixturesMonth === seasonMonth;
  const recoverFixtures = useRecovery();
  const purpose = view === "home" ? "home" : "fixtures";
  const resultsOpen = view === "leaderboard" && leaderboardTab === "results";
  useEffect(() => {
    if (showingFixtures) {
      return;
    }
    let active = true;
    async function readFixtures(retrying = false) {
      const relevant = beginRead(() => active, retrying);
      try {
        const { readSeasonView, seasonFixtures } = await import("@/lib/season-view");
        if (!relevant()) {
          return;
        }
        const record = await readSeasonView(profile.id, seasonMonth, currentDivision, purpose);
        if (relevant()) {
          onMatchesLoaded(seasonFixtures(record));
          if (purpose === "home") {
            setHomeStatus(record.status ?? undefined);
          }
          report("fixtures", purpose === "home" && !record.status);
        }
      } catch (error) {
        // A failed catch-up must not leave the header stale until the next tab switch.
        if (!relevant()) {
          return;
        }
        report("fixtures", true);
        if (fixtureRevision > 0 || purpose === "home" || resultsOpen) {
          recoverFixtures(error, () => readFixtures(true));
        }
      }
    }
    void readFixtures();
    return () => {
      active = false;
    };
  }, [
    fixtureRevision,
    beginRead,
    report,
    resultsOpen,
    purpose,
    showingFixtures,
    profile.id,
    seasonMonth,
    currentDivision,
    recoverFixtures,
    onMatchesLoaded,
  ]);
  // Other clubs' scores are private. Refresh only the aggregate, through
  // the existing write and visibility guards, when their results are due.
  useEffect(() => {
    if (view !== "home" || showingFixtures || !homeStatus) {
      return;
    }
    if (!homeStatus.nextCheckAt) {
      return;
    }
    const delay = Math.max(10_000, homeStatus.nextCheckAt - Date.now());
    const timer = window.setTimeout(announcements.refresh, delay + Math.random() * 4000);
    return () => window.clearTimeout(timer);
  }, [homeStatus, view, showingFixtures, announcements, fixtureRevision]);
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
      const dismissedKey = `${scope}season-review:${reviewMonth}:closed`;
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
  }, [scope, reviewFixturesMonth]);
  const isSundayGmt = now.getUTCDay() === 0;
  const currentChallengePlayedStorageKey = `${scope}challenge-match:${gmtDate}`;
  const hasPlayedChallengeToday = useChallengePlayedToday(currentChallengePlayedStorageKey);
  const [loadedMatchMenuAvailability, setLoadedMatchMenuAvailability] = useState<{
    gmtDate: string;
    value: z.infer<typeof matchMenuAvailabilitySchema>;
  } | null>(null);
  const updateFriendlyRemaining = useCallback(
    (friendlyMatchesRemaining: number) => {
      setLoadedMatchMenuAvailability((current) =>
        current?.gmtDate === gmtDate &&
        current.value.friendlyMatchesRemaining !== friendlyMatchesRemaining
          ? { gmtDate, value: { ...current.value, friendlyMatchesRemaining } }
          : current,
      );
    },
    [gmtDate],
  );
  const cupReserved = seasonViewMatches.some((match) => {
    if (
      match.competitionType !== "cup" ||
      match.status === "completed" ||
      match.matchDateGmt < gmtDate
    ) {
      return false;
    }
    const kickoff = matchInstant(match.matchDateGmt, match.matchTimeGmt);
    return kickoff.getUTCDay() === 0 && kickoff.getTime() <= now.getTime() + SUNDAY_CUP_BUFFER_MS;
  });
  const matchMenuAvailability =
    !cupReserved && loadedMatchMenuAvailability?.gmtDate === gmtDate
      ? loadedMatchMenuAvailability.value
      : null;
  useEffect(() => {
    if (view !== "home") {
      return;
    }
    let active = true;
    const current = beginRead();
    async function refreshAvailability() {
      try {
        const client = await loadAmplifyDataClient();
        const { data, errors } = await client.queries.getMatchMenuAvailability({
          managerProfileId: profile.id,
        });
        if (!active || !current()) {
          return;
        }
        if (errors?.length || !data) {
          setLoadedMatchMenuAvailability(null);
          report("menu", true);
          return;
        }
        const parsed = matchMenuAvailabilitySchema.safeParse(
          typeof data === "string" ? JSON.parse(data) : data,
        );
        report("menu", !parsed.success);
        if (parsed.success) {
          report("friendlySlots", Boolean(parsed.data.friendlySlotsInvalid));
        }
        setLoadedMatchMenuAvailability(parsed.success ? { gmtDate, value: parsed.data } : null);
      } catch {
        if (active && current()) {
          setLoadedMatchMenuAvailability(null);
          report("menu", true);
        }
      }
    }
    void refreshAvailability();
    return () => {
      active = false;
    };
  }, [gmtDate, view, profile.id, revision, report, beginRead]);

  const showChallenge =
    isSundayGmt &&
    matchMenuAvailability &&
    (matchMenuAvailability.hasHigherRankedHumans || matchMenuAvailability.hasChallengeClaimToday) &&
    !matchMenuAvailability.hasChallengePlayedToday &&
    !hasPlayedChallengeToday;

  // A missed start can be a new fixture we don't know the ID of yet. Re-read
  // the club's saved data through the same guards as a returning private tab.
  useEffect(() => {
    return watchDashboardMatches(
      (event) => {
        report("notifications", false);
        if (!event) {
          refreshMatches("reconnected");
        } else if (event.eventType === "completed") {
          refreshAfterMatch({ id: event.matchId });
        } else if (announcements.announce(event.matchId, "started")) {
          refreshMatches("started");
        }
      },
      recover,
      () => report("notifications", true),
    );
  }, [announcements, recover, refreshAfterMatch, refreshMatches, report]);
  // The planner already accounts for scheduled earlier drills. Add only
  // stopped drills that no longer appear on the calendar.
  const plannerPlayers = useMemo(() => {
    if (!profile.pendingTrainingCredits || profile.pendingTrainingCredits === "[]") {
      return players;
    }
    const roster = new Map(players.map((player) => [player.id, player]));
    return projectPartialTraining(roster, profile.pendingTrainingCredits, plannerOptions, now)
      ? [...roster.values()]
      : players;
  }, [players, profile.pendingTrainingCredits, plannerOptions, now]);
  const effectiveDailyState = useMemo(
    () =>
      projectDailyDisplay({
        players,
        playerMetadata: playerProjectionMetadata,
        teamSkills,
        pendingTrainingCredits: profile.pendingTrainingCredits,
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
      profile.pendingTrainingCredits,
      scheduleEntries,
      teamSkills,
      matchState,
      plannerOptions,
    ],
  );
  // Missing fixtures or an unconfirmed training schedule cannot establish a rest day.
  const projectPlayers = matchDayKnown && trainingWeek === "ready";
  const displayPlayers = projectPlayers ? effectiveDailyState.players : players;
  const projectionAsOfDescription = effectiveDailyState.isProjected
    ? `Projected at ${localDateTime(effectiveDailyState.gmtDate, effectiveDailyState.gmtTime)}. ${effectiveDailyState.effectsNote}`
    : `Persisted values as of ${localDateTime(effectiveDailyState.gmtDate, effectiveDailyState.gmtTime)}. ${effectiveDailyState.effectsNote}`;

  return (
    <div className="min-h-screen bg-slate-950/45 text-slate-100">
      {deletion.deletionDate && (
        <MarkedForDeletionOverlay
          key={deletion.deletionRevision}
          profileId={profile.id}
          createdAt={profile.createdAt}
          deletionDate={deletion.deletionDate}
          deletionRevision={deletion.deletionRevision}
          started={Boolean(profile.deletionStartedAt)}
          onCancelled={() =>
            setAcknowledgedDeletion({
              deletionDate: null,
              deletionRevision: deletion.deletionRevision + 1,
            })
          }
        />
      )}
      <Header avatarUrl={profile.avatarUrl}>
        <LiveMatchWindow
          myTeamId={profile.id}
          incompleteLineup={!hasStartingXV(players)}
          matches={seasonViewMatches}
          manualMatch={manualMatch}
          onPresenceIssue={(unconfirmed) => report("presence", unconfirmed)}
          onInstructionIssue={(unconfirmed) => report("instruction", unconfirmed)}
          onManualMatchClosed={() => setManualMatch(null)}
          onMatchCompleted={(match) => {
            recordCompletion(match);
            refreshAfterMatch(match);
          }}
        />
      </Header>
      {trainingWeek === "ready" && profile.nextTrainingPlan && (
        <TrainingExpansionNotice
          now={now}
          processedDate={profile.lastProcessedGmtDate}
          entries={scheduleEntries}
          plan={profile.nextTrainingPlan}
        />
      )}
      {seasonReviewMonth && (!profile.joinedMonth || profile.joinedMonth < seasonReviewMonth) && (
        <Suspense fallback={null}>
          <SeasonReviewModal
            key={seasonReviewMonth}
            currentMonth={seasonReviewMonth}
            managerProfileId={profile.id}
            currentDivision={currentDivision}
            previousDivision={profile.previousDivision}
            onEnterNewSeason={() => {
              dismissedSeasonReviewMonth.current = seasonReviewMonth;
              try {
                window.localStorage.setItem(
                  `${scope}season-review:${seasonReviewMonth}:closed`,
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
                  `${scope}season-review:${seasonReviewMonth}:closed`,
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
            currentDivision={currentDivision}
            seasonMonth={reviewFixturesMonth}
            preferredMatchTimeGmt={profile.preferredMatchTimeGmt}
            pendingPreferredMatchTimeGmt={profile.pendingPreferredMatchTimeGmt}
            preferredMatchTimeEffectiveDateGmt={profile.preferredMatchTimeEffectiveDateGmt}
            matches={seasonMatches}
            archives={seasonArchives}
            onMatchesLoaded={onMatchesLoaded}
            onRefresh={refreshKickoff}
            onClose={() => setReviewFixturesMonth(null)}
          />
        </Suspense>
      )}
      {view === "home" ? (
        <>
          <main className="mx-auto grid max-w-6xl gap-section p-4 sm:p-6">
            <HomeCards
              status={homeStatus}
              club={profile.id}
              division={currentDivision}
              players={players}
              matches={seasonViewMatches}
              projectedKickoffs={seasonViewMatches.filter((m, i) => m !== storedMatches[i])}
              now={now}
              log={
                seasonChangePending(profile, seasonMonth, now)
                  ? { ...log, seasonChange: { resolvedAt: null } }
                  : log
              }
              refresh={requestRefresh}
              canChallenge={Boolean(showChallenge)}
              availability={matchMenuAvailability}
              cupReserved={cupReserved}
              openMatch={(view) => void navigate({ to: "/", search: { view } })}
            />
          </main>
        </>
      ) : view === "squad" ? (
        <main className="mx-auto min-h-[calc(100vh-3.5rem)] max-w-7xl p-4 sm:p-6">
          <Tabs key="squad" defaultValue="players">
            <TabsList aria-label="Squad">
              <TabsTrigger
                value="players"
                aria-description="View your club roster, player attributes and teammate synergy."
              >
                Players
              </TabsTrigger>
              <TabsTrigger
                value="team"
                aria-description="Review your team’s chemistry and tactical mastery."
              >
                Team
              </TabsTrigger>
            </TabsList>
            <TabsContent value="players">
              <Suspense fallback={<SectionLoading label="Squad" />}>
                <SquadRosterTable
                  players={displayPlayers}
                  possibleBoundaryHits={
                    projectPlayers ? effectiveDailyState.possibleBoundaryHits : undefined
                  }
                />
              </Suspense>
            </TabsContent>
            <TabsContent value="team">
              <TeamChemistryCard
                skills={trainingWeek === "ready" ? effectiveDailyState.teamSkills : teamSkills}
                asOfDescription={
                  trainingWeek === "ready"
                    ? projectionAsOfDescription
                    : "Showing saved team skills until the training schedule is ready."
                }
              />
            </TabsContent>
          </Tabs>
        </main>
      ) : view === "planning" ? (
        <main className="mx-auto min-h-[calc(100vh-3.5rem)] max-w-7xl p-4 sm:p-6">
          <Tabs key="planning" defaultValue="lineup">
            <TabsList aria-label="Planning">
              <TabsTrigger
                aria-description="Choose your starting XV and manage your replacements for upcoming matches."
                value="lineup"
              >
                Lineup
              </TabsTrigger>
              <TabsTrigger
                aria-description="Plan your weekly training sessions and assign players to drills."
                value="training"
              >
                Training
              </TabsTrigger>
              <TabsTrigger
                aria-description="This is where you’ll be able to set automatically triggered behaviour for your players during attended and unattended matches."
                value="triggers"
              >
                Triggers
              </TabsTrigger>
            </TabsList>
            <TabsContent value="lineup">
              <Suspense fallback={<SectionLoading label="Matchday Lineup" />}>
                <MatchdayLineupPitch
                  lineupDraft={profile.editDrafts.lineupEditDraft}
                  lineupRevision={profile.lineupRevision}
                  managerProfileId={profile.id}
                  players={displayPlayers}
                  onSaved={() => router.invalidate()}
                />
              </Suspense>
            </TabsContent>
            <TabsContent value="training" className="grid gap-6">
              <Suspense fallback={<SectionLoading label="Training" />}>
                {trainingWeek === "ready" ? (
                  <WeeklyTrainingScheduler
                    key={currentWeek}
                    trainingRevision={profile.trainingRevision}
                    nextTrainingPlan={profile.nextTrainingPlan}
                    processedDate={profile.lastProcessedGmtDate}
                    requestRefresh={requestRefresh}
                    now={trainingNow}
                    managerProfileId={profile.id}
                    currentWeek={currentWeek}
                    displayWeek={seasonWeek(new Date(data.loadedAt))}
                    players={plannerPlayers}
                    teamSkills={effectiveDailyState.teamSkills}
                    trainingOptions={plannerOptions}
                    scheduleEntries={scheduleEntries}
                    onRefresh={() => router.invalidate()}
                  />
                ) : (
                  <Card role="status">
                    <CardHeader>
                      <CardTitle>Weekly Training Planner</CardTitle>
                      <CardDescription>
                        {trainingWeek === "pending"
                          ? "Preparing this week’s training schedule. It will appear automatically."
                          : "This week’s training schedule is delayed. Return to this tab later to check again."}
                      </CardDescription>
                    </CardHeader>
                  </Card>
                )}
                {profile.canManageTraining && (
                  <TrainingOptionManager
                    managerProfileId={profile.id}
                    options={trainingOptions}
                    onRefresh={() => router.invalidate()}
                  />
                )}
              </Suspense>
            </TabsContent>
            <TabsContent value="triggers">
              <section className="rounded-xl border border-slate-800 bg-card p-6">
                <h2 className="font-heading text-lg font-semibold">Match Triggers</h2>
                <p className="mt-2 text-sm text-slate-400">
                  Match trigger definitions are still to be discussed.
                </p>
              </section>
            </TabsContent>
          </Tabs>
        </main>
      ) : view === "schedule" || view === "leaderboard" ? (
        <main
          className={`mx-auto min-h-[calc(100vh-3.5rem)] p-4 sm:p-6 ${view === "schedule" ? "max-w-[112rem]" : "max-w-7xl"}`}
        >
          {view === "schedule" ? (
            <Suspense fallback={<SectionLoading label="Schedule" />}>
              <SeasonScheduleView
                key="schedule"
                displayMode="schedule"
                kickoffRevision={profile.kickoffRevision}
                myTeamId={profile.id}
                currentDivision={currentDivision}
                seasonMonth={seasonMonth}
                preferredMatchTimeGmt={profile.preferredMatchTimeGmt}
                pendingPreferredMatchTimeGmt={profile.pendingPreferredMatchTimeGmt}
                preferredMatchTimeEffectiveDateGmt={profile.preferredMatchTimeEffectiveDateGmt}
                matches={seasonMatches}
                archives={seasonArchives}
                onMatchesLoaded={onMatchesLoaded}
                onRefresh={refreshKickoff}
              />
            </Suspense>
          ) : (
            <Suspense fallback={<SectionLoading label="Leaderboard" />}>
              <LeaderboardView
                completedId={completedId}
                myAvatarUrl={profile.avatarUrl}
                resultsState={
                  log.fixtures?.resolvedAt === null || log.waiting?.resolvedAt === null
                    ? "stale"
                    : fixturesLoaded
                      ? "ready"
                      : "loading"
                }
                tab={leaderboardTab}
                setTab={setLeaderboardTab}
                myTeamId={profile.id}
                currentDivision={currentDivision}
                seasonMonth={seasonMonth}
                matches={seasonViewMatches}
                archives={seasonArchives}
                onMatchesLoaded={onMatchesLoaded}
              />
            </Suspense>
          )}
        </main>
      ) : view === "profile" ? (
        <main className="mx-auto min-h-[calc(100vh-3.5rem)] max-w-7xl p-4 sm:p-6">
          <Suspense fallback={<SectionLoading label="User Profile" />}>
            <UserProfileView
              profile={profile}
              deletionRevision={deletion.deletionRevision}
              deletionPending={Boolean(deletion.deletionDate)}
              onRefresh={() => router.invalidate()}
              onClose={() => void navigate({ to: "/", search: { view: "home" } })}
              onDeletionScheduled={(deletionDate, deletionRevision) => {
                setAcknowledgedDeletion({ deletionDate, deletionRevision });
              }}
            />
          </Suspense>
        </main>
      ) : view === "friendly" || view === "challenge" ? (
        <Suspense
          fallback={
            <SectionLoading label={view === "challenge" ? "Challenge match" : "Friendly match"} />
          }
        >
          <MatchOpponentFlow
            key={view}
            onRefresh={requestRefresh}
            onFriendlyRemaining={updateFriendlyRemaining}
            managerProfileId={profile.id}
            mode={view}
            onCancel={() => void navigate({ to: "/", search: { view: "home" } })}
            onChallenge={(claim) => {
              setManualMatch(fixtureFromClaim(view, profile, claim));
              void navigate({ to: "/", search: { view: "home" } });
            }}
          />
        </Suspense>
      ) : (
        <DashboardPlaceholder view={view} />
      )}
    </div>
  );
}

function SectionLoading({ label }: { label: string }) {
  return (
    <div
      className="rounded-xl border border-slate-800 bg-card p-6 text-sm text-slate-400"
      role="status"
    >
      Loading {label.toLowerCase()}…
    </div>
  );
}
