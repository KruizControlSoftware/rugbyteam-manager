import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { createFileRoute, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import { signOut } from "aws-amplify/auth";
import { getCurrentUser } from "aws-amplify/auth";
import { getUrl } from "aws-amplify/storage";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { DEFAULT_AVATAR_128 } from "@/lib/avatar";
import {
  TrainingScheduleEntrySchema,
  PlayerTrainingBenefitSchema,
  TeamTrainingBenefitSchema,
  TrainingOptionSchema,
  PositionGroupSchema,
  SupportedLanguageSchema,
  TeamChemistryInputSchema,
  VirtualPlayerSchema,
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
import { LiveMatchWindow } from "#/components/LiveMatchWindow";
import type { ArchivedSeasonItem, SeasonMatchItem } from "@/components/SeasonScheduleView";

const LANGUAGE_OPTIONS: ReadonlyArray<{ code: SupportedLanguage; label: string }> = [
  { code: "en", label: "English" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "es", label: "Español" },
  { code: "it", label: "Italiano" },
  { code: "nl", label: "Nederlands" },
];
const todayMatchStateSchema = z.array(
  z.object({ status: z.enum(["scheduled", "live", "completed"]) }),
);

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

export async function loadDashboardData() {
  const user = await getCurrentUser();
  const client = await loadAmplifyDataClient();
  const { data: profiles } = await client.models.ManagerProfile.list();
  const rawProfile = profiles.find(
    (p) => p.owner === user.userId || String(p.owner ?? "").startsWith(`${user.userId}::`),
  );

  if (!rawProfile) {
    throw redirect({ to: "/onboarding" });
  }
  if (!rawProfile.isSquadInitialized) {
    throw redirect({
      to: rawProfile.isPlayersLocked ? "/onboarding-chemistry" : "/onboarding-squad",
    });
  }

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

  const { data: rawPlayers } = await client.models.Player.listPlayersByManagerProfileId({
    managerProfileId: String(rawProfile.id),
  });
  const players: Array<VirtualPlayer> = rawPlayers.map((p) => {
    const parsedGroup = PositionGroupSchema.safeParse(p.positionGroup);
    const parsedAttunement = normalizeAttunementScore(p.managerAttunement);
    const parsedSynergies = normalizePlayerSynergyMap(p.playerSynergies);

    return VirtualPlayerSchema.parse({
      id: String(p.id),
      name: String(p.name),
      age: Number(p.age ?? 15),
      status: p.status === "youth" ? "youth" : "active",
      positionGroup: parsedGroup.success ? parsedGroup.data : "Front Row",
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
      availableTrainingPoints: Number(p.availableTrainingPoints ?? 5000),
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

  const { data: rawTrainingOptions } =
    await client.models.TrainingOption.listTrainingOptionsByManagerProfileId({
      managerProfileId: String(rawProfile.id),
    });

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

  const currentWeek = Number(rawProfile.currentWeek ?? 1);
  const { data: rawSchedules } =
    await client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
      managerProfileId: String(rawProfile.id),
      weekNumber: currentWeek,
    });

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
      nationality: String(rawProfile.nationality),
      preferredLanguage: language,
      preferredMatchTimeGmt: String(rawProfile.preferredMatchTimeGmt ?? "19:00"),
      leagueLevel: Number(rawProfile.leagueLevel ?? 1),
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
    currentWeek,
    scheduleEntries,
    seasonMonth,
    currentLeagueLevel,
    seasonMatches,
    seasonArchives,
  };
}

export const Route = createFileRoute("/_authenticated/")({
  loader: loadDashboardData,
  component: ManagerDashboard,
});

function ManagerDashboard() {
  const {
    profile,
    players,
    playerProjectionMetadata,
    teamSkills,
    trainingOptions,
    currentWeek,
    scheduleEntries,
    seasonMonth,
    currentLeagueLevel,
    seasonMatches,
    seasonArchives,
  } = Route.useLoaderData();
  const navigate = useNavigate();
  const router = useRouter();
  const [seasonViewMatches, setSeasonViewMatches] =
    useState<ReadonlyArray<SeasonMatchItem>>(seasonMatches);
  const [now, setNow] = useState(() => new Date());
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
  const gmtDate = now.toISOString().slice(0, 10);
  const [matchState, setMatchState] = useState<
    Array<{ status: "scheduled" | "live" | "completed" }>
  >(() => {
    if (typeof window === "undefined") {
      return [];
    }
    const cached = localStorage.getItem(`rugbyteam:today-match:${profile.id}:${gmtDate}`);
    if (!cached) {
      return [];
    }
    try {
      const parsed = todayMatchStateSchema.safeParse(JSON.parse(cached));
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    const key = `rugbyteam:today-match:${profile.id}:${gmtDate}`;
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
    const cached = localStorage.getItem(key);
    if (cached) {
      try {
        if (todayMatchStateSchema.safeParse(JSON.parse(cached)).success) {
          return;
        }
      } catch {
        localStorage.removeItem(key);
      }
    }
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
        setMatchState(state);
        localStorage.setItem(key, JSON.stringify(state));
      })
      .catch(() => undefined);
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
        trainingOptions,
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
      trainingOptions,
    ],
  );
  const projectionAsOfDescription = effectiveDailyState.isProjected
    ? `Projected at ${effectiveDailyState.gmtTime} GMT for ${effectiveDailyState.gmtDate}. ${effectiveDailyState.effectsNote}`
    : `Persisted values as of ${effectiveDailyState.gmtTime} GMT. ${effectiveDailyState.effectsNote}`;

  const [language, setLanguage] = useState<SupportedLanguage>(profile.preferredLanguage);
  const [isSavingLang, setIsSavingLang] = useState(false);

  async function handleLanguageChange(nextVal: string) {
    const parsed = SupportedLanguageSchema.safeParse(nextVal);
    if (!parsed.success || parsed.data === language) {
      return;
    }

    const nextLanguage = parsed.data;
    const previous = language;
    setLanguage(nextLanguage);
    setIsSavingLang(true);

    try {
      const client = await loadAmplifyDataClient();
      const { errors } = await client.models.ManagerProfile.update({
        id: profile.id,
        preferredLanguage: nextLanguage,
      });

      if (errors?.length) {
        setLanguage(previous);
      }
    } catch {
      setLanguage(previous);
    } finally {
      setIsSavingLang(false);
    }
  }

  async function handleSignOut() {
    await signOut();
    await navigate({ to: "/auth" });
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <LiveMatchWindow
        myTeamId={profile.id}
        matches={seasonViewMatches}
        onMatchCompleted={() => {
          void router.invalidate();
        }}
      />{" "}
      <header className="border-b border-slate-800 bg-slate-900/80 px-4 py-4 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 sm:gap-4">
          {/* Club Identity + 128x128 Avatar */}
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <img
              src={profile.avatarUrl}
              alt={`${profile.alias} avatar`}
              width={128}
              height={128}
              className="hidden h-16 w-16 rounded-xl border border-slate-700 object-cover sm:block"
            />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="max-w-[52vw] truncate text-xl font-bold tracking-tight sm:max-w-none">
                  {profile.teamName}
                </h1>
                <span className="rounded-md bg-slate-800 px-2 py-0.5 text-xs font-medium text-sky-400">
                  @{profile.alias}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Nation: {profile.nationality} • Division {profile.leagueLevel} • Budget: €
                {profile.budget.toLocaleString()}
              </p>
            </div>
          </div>

          {/* Language Setting + Sign Out */}
          <div className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:flex-none sm:gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none">
              <span className="text-xs text-slate-400">
                {isSavingLang ? "Saving..." : "Language:"}
              </span>
              <Select
                value={language}
                disabled={isSavingLang}
                onValueChange={(val) => {
                  void handleLanguageChange(val);
                }}
              >
                <SelectTrigger className="h-8 w-full min-w-0 border-slate-700 bg-slate-800 text-xs sm:w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LANGUAGE_OPTIONS.map((lang) => (
                    <SelectItem key={lang.code} value={lang.code} className="text-xs">
                      {lang.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void handleSignOut();
              }}
            >
              Sign Out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl p-4 sm:p-6">
        <Tabs defaultValue="overview" className="gap-6">
          <TabsList className="grid h-auto w-full grid-cols-2 sm:w-fit sm:grid-cols-4">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="squad">Squad</TabsTrigger>
            <TabsTrigger value="training">Training</TabsTrigger>
            <TabsTrigger value="fixtures">Fixtures</TabsTrigger>
          </TabsList>
          <TabsContent value="overview" className="grid gap-6">
            <TeamChemistryCard
              skills={effectiveDailyState.teamSkills}
              asOfDescription={projectionAsOfDescription}
            />
            <Card className="border-slate-800 bg-slate-900 text-slate-100">
              <CardHeader>
                <CardTitle>Club dashboard</CardTitle>
                <CardDescription className="text-slate-400">
                  Your squad, weekly training plan, and season fixtures are available in the tabs
                  above.
                </CardDescription>
              </CardHeader>
              <CardContent className="text-sm text-slate-300">
                {effectiveDailyState.players.length} players · Week {currentWeek} · Division{" "}
                {currentLeagueLevel}
              </CardContent>
            </Card>
          </TabsContent>
          <TabsContent value="squad" className="grid gap-6">
            <Suspense fallback={<SectionLoading label="Squad" />}>
              <SquadRosterTable
                players={effectiveDailyState.players}
                asOfDescription={projectionAsOfDescription}
                possibleBoundaryHits={effectiveDailyState.possibleBoundaryHits}
              />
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
                players={players}
                trainingOptions={trainingOptions}
                scheduleEntries={scheduleEntries}
                onRefresh={() => void router.invalidate()}
              />
              <TrainingOptionManager
                managerProfileId={profile.id}
                options={trainingOptions}
                onRefresh={() => void router.invalidate()}
              />
            </Suspense>
          </TabsContent>
          <TabsContent value="fixtures" className="grid gap-6">
            <Suspense fallback={<SectionLoading label="Fixtures" />}>
              <SeasonScheduleView
                myTeamId={profile.id}
                currentLeagueLevel={currentLeagueLevel}
                seasonMonth={seasonMonth}
                preferredMatchTimeGmt={profile.preferredMatchTimeGmt}
                matches={seasonMatches}
                archives={seasonArchives}
                onMatchesLoaded={setSeasonViewMatches}
                onRefresh={() => void router.invalidate()}
              />
            </Suspense>
          </TabsContent>
        </Tabs>
      </main>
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
