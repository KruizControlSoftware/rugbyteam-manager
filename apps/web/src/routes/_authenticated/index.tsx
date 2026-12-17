import { useState } from "react";
import { z } from "zod";
import { createFileRoute, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import { signOut } from "aws-amplify/auth";
import { getUrl } from "aws-amplify/storage";
import { client } from "@/lib/amplify";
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
  LeagueStandingRowSchema,
  ScheduledMatchFixtureSchema,
  TrainingScheduleEntrySchema,
  PlayerTrainingBenefitSchema,
  TeamTrainingBenefitSchema,
  TrainingOptionSchema,
  PositionGroupSchema,
  SupportedLanguageSchema,
  TeamChemistryInputSchema,
  PlayerSynergyMapSchema,
  VirtualPlayerSchema,
} from "@rugbyteam-manager/schemas";
import type {
  LeagueStandingRow,
  TrainingScheduleEntry,
  PlayerTrainingBenefit,
  TeamTrainingBenefit,
  TrainingOption,
  SupportedLanguage,
  TeamChemistryInput,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import { TeamChemistryCard } from "@/components/TeamChemistryCard";
import { SquadRosterTable } from "@/components/SquadRosterTable";
import { MatchdayLineupPitch } from "@/components/MatchdayLineupPitch";
import { TrainingOptionManager } from "@/components/TrainingOptionManager";
import { WeeklyTrainingScheduler } from "@/components/WeeklyTrainingScheduler";
import { SeasonScheduleView } from "@/components/SeasonScheduleView";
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

const StandingRowArraySchema = z.array(LeagueStandingRowSchema);

function parseArchiveStandings(raw: unknown): Array<LeagueStandingRow> {
  if (typeof raw === "string") {
    try {
      const parsed = StandingRowArraySchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  }
  const parsed = StandingRowArraySchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

export const Route = createFileRoute("/_authenticated/")({
  loader: async () => {
    const { data: profiles } = await client.models.ManagerProfile.list();
    const rawProfile = profiles[0];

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

    const { data: rawPlayers } = await client.models.Player.list();
    const players: Array<VirtualPlayer> = rawPlayers
      .filter((p) => String(p.managerProfileId) === String(rawProfile.id))
      .map((p) => {
        const parsedGroup = PositionGroupSchema.safeParse(p.positionGroup);
        const parsedAttunement =
          p.managerAttunement === 0 || p.managerAttunement === 2 || p.managerAttunement === 3
            ? p.managerAttunement
            : 1;

        let parsedSynergies: Record<string, 0 | 1 | 2 | 3> = {};
        if (typeof p.playerSynergies === "string") {
          try {
            const rawJson: unknown = JSON.parse(p.playerSynergies);
            const validated = PlayerSynergyMapSchema.safeParse(rawJson);
            if (validated.success) {
              parsedSynergies = validated.data;
            }
          } catch {
            parsedSynergies = {};
          }
        }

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

    const teamSkills: TeamChemistryInput = TeamChemistryInputSchema.parse({
      scrumCohesion: Number(rawProfile.scrumCohesion ?? 0),
      lineoutSynchronisation: Number(rawProfile.lineoutSynchronisation ?? 0),
      halfbackLink: Number(rawProfile.halfbackLink ?? 0),
      defensiveLineChemistry: Number(rawProfile.defensiveLineChemistry ?? 0),
      setPieceRoutines: Number(rawProfile.setPieceRoutines ?? 0),
      phasePlayStructure: Number(rawProfile.phasePlayStructure ?? 0),
    });

    const { data: rawTrainingOptions } = await client.models.TrainingOption.list();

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
    const { data: rawSchedules } = await client.models.TrainingSchedule.list();

    const scheduleEntries: Array<TrainingScheduleEntry> = rawSchedules.flatMap((item) => {
      if (String(item.managerProfileId) !== String(rawProfile.id)) {
        return [];
      }
      if (Number(item.weekNumber ?? 1) !== currentWeek) {
        return [];
      }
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

    const [{ data: rawMatches }, { data: rawArchives }] = await Promise.all([
      client.models.Match.list(),
      client.models.SeasonArchive.list(),
    ]);

    const seasonMatches: Array<SeasonMatchItem> = rawMatches.flatMap((item) => {
      if (String(item.seasonMonth ?? "") !== seasonMonth) {
        return [];
      }

      const parsed = ScheduledMatchFixtureSchema.safeParse({
        seasonMonth: String(item.seasonMonth),
        competitionType: item.competitionType,
        leagueLevel: typeof item.leagueLevel === "number" ? item.leagueLevel : undefined,
        cupLevel: typeof item.cupLevel === "number" ? item.cupLevel : undefined,
        cupRound: typeof item.cupRound === "number" ? item.cupRound : undefined,
        matchDateGmt: String(item.matchDateGmt),
        matchTimeGmt: String(item.matchTimeGmt ?? "19:00"),
        homeTeamId: String(item.homeTeamId),
        homeTeamName: String(item.homeTeamName),
        homeIsBot: Boolean(item.homeIsBot),
        awayTeamId: String(item.awayTeamId),
        awayTeamName: String(item.awayTeamName),
        awayIsBot: Boolean(item.awayIsBot),
        homeScore: typeof item.homeScore === "number" ? item.homeScore : null,
        awayScore: typeof item.awayScore === "number" ? item.awayScore : null,
        status:
          item.status === "completed" ? "completed" : item.status === "live" ? "live" : "scheduled",
      });

      return parsed.success ? [{ id: String(item.id), ...parsed.data }] : [];
    });

    const seasonArchives: Array<ArchivedSeasonItem> = rawArchives
      .map((arch) => ({
        id: String(arch.id),
        seasonMonth: String(arch.seasonMonth),
        leagueLevel: Number(arch.leagueLevel ?? 1),
        standings: parseArchiveStandings(arch.standings),
      }))
      .sort((a, b) => {
        if (a.seasonMonth !== b.seasonMonth) {
          return b.seasonMonth.localeCompare(a.seasonMonth);
        }
        return a.leagueLevel - b.leagueLevel;
      });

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
      },
      players,
      teamSkills,
      trainingOptions,
      currentWeek,
      scheduleEntries,
      seasonMonth,
      currentLeagueLevel,
      seasonMatches,
      seasonArchives,
    };
  },
  component: ManagerDashboard,
});

function ManagerDashboard() {
  const {
    profile,
    players,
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
        matches={seasonMatches}
        onMatchCompleted={() => {
          void router.invalidate();
        }}
      />{" "}
      <header className="border-b border-slate-800 bg-slate-900/80 px-6 py-4">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4">
          {/* Club Identity + 128x128 Avatar */}
          <div className="flex items-center gap-4">
            <img
              src={profile.avatarUrl}
              alt={`${profile.alias} avatar`}
              width={128}
              height={128}
              className="h-16 w-16 rounded-xl border border-slate-700 object-cover"
            />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight">{profile.teamName}</h1>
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
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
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
                <SelectTrigger className="h-8 w-36 border-slate-700 bg-slate-800 text-xs">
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
      <main className="mx-auto grid max-w-6xl gap-6 p-6 md:grid-cols-3">
        <Card className="border-slate-800 bg-slate-900 text-slate-100">
          <CardHeader>
            <CardTitle>Squad &amp; Attributes</CardTitle>
            <CardDescription className="text-slate-400">
              Manage your 15 starters, 8 replacements, and player skills
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-slate-300">
            Ready for TanStack Table + TanStack DB roster grid.
          </CardContent>
        </Card>

        <Card className="border-slate-800 bg-slate-900 text-slate-100">
          <CardHeader>
            <CardTitle>Training Regimen</CardTitle>
            <CardDescription className="text-slate-400">
              Improve player skills and spatial team awareness
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-slate-300">
            Configure weekly focus drills and fatigue recovery.
          </CardContent>
        </Card>

        <Card className="border-slate-800 bg-slate-900 text-slate-100">
          <CardHeader>
            <CardTitle>Next Fixture</CardTitle>
            <CardDescription className="text-slate-400">
              Turn-based / 4-minute RTS match simulation
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-slate-300">
            Ready to connect to `@rugbyteam-manager/sim-engine`.
          </CardContent>
        </Card>
        <TeamChemistryCard skills={teamSkills} />
        <SquadRosterTable players={players} />
        <MatchdayLineupPitch
          players={players}
          onSaved={() => {
            void router.invalidate();
          }}
        />

        <WeeklyTrainingScheduler
          managerProfileId={profile.id}
          currentWeek={currentWeek}
          players={players}
          trainingOptions={trainingOptions}
          scheduleEntries={scheduleEntries}
          onRefresh={() => {
            void router.invalidate();
          }}
        />

        <TrainingOptionManager
          options={trainingOptions}
          onRefresh={() => {
            void router.invalidate();
          }}
        />
        <SeasonScheduleView
          myTeamId={profile.id}
          currentLeagueLevel={currentLeagueLevel}
          seasonMonth={seasonMonth}
          preferredMatchTimeGmt={profile.preferredMatchTimeGmt}
          matches={seasonMatches}
          archives={seasonArchives}
          onRefresh={() => {
            void router.invalidate();
          }}
        />

        <WeeklyTrainingScheduler
          managerProfileId={profile.id}
          currentWeek={currentWeek}
          players={players}
          trainingOptions={trainingOptions}
          scheduleEntries={scheduleEntries}
          onRefresh={() => {
            void router.invalidate();
          }}
        />

        <TrainingOptionManager
          options={trainingOptions}
          onRefresh={() => {
            void router.invalidate();
          }}
        />
      </main>
    </div>
  );
}
