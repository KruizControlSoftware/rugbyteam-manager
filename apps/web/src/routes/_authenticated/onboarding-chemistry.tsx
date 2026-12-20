import { useState } from "react";
import { getCurrentUser } from "aws-amplify/auth";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import {
  TEAM_SKILL_RULES,
  TeamChemistryInputSchema,
  buildInitialPlayerSynergies,
  calculateTeamSkillsPointsSpent,
} from "@rugbyteam-manager/schemas";
import type { TeamChemistryInput, TeamSkillKey } from "@rugbyteam-manager/schemas";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const SKILL_GROUPS: ReadonlyArray<{
  category: "Connection & Chemistry" | "Tactical Routine Mastery";
  keys: ReadonlyArray<TeamSkillKey>;
}> = [
  {
    category: "Connection & Chemistry",
    keys: ["scrumCohesion", "lineoutSynchronisation", "halfbackLink", "defensiveLineChemistry"],
  },
  {
    category: "Tactical Routine Mastery",
    keys: ["setPieceRoutines", "phasePlayStructure"],
  },
];

const INITIAL_TEAM_SKILLS: TeamChemistryInput = {
  scrumCohesion: 0,
  lineoutSynchronisation: 0,
  halfbackLink: 0,
  defensiveLineChemistry: 0,
  setPieceRoutines: 0,
  phasePlayStructure: 0,
};

export const Route = createFileRoute("/_authenticated/onboarding-chemistry")({
  loader: async () => {
    const user = await getCurrentUser();
    const client = await loadAmplifyDataClient();
    const { data: profiles } = await client.models.ManagerProfile.list();
    const rawProfile = profiles.find(
      (p) => p.owner === user.userId || String(p.owner ?? "").startsWith(`${user.userId}::`),
    );

    if (!rawProfile) {
      throw redirect({ to: "/onboarding" });
    }
    if (rawProfile.isSquadInitialized) {
      throw redirect({ to: "/" });
    }
    if (!rawProfile.isPlayersLocked) {
      throw redirect({ to: "/onboarding-squad" });
    }

    const { data: rawPlayers } = await client.models.Player.list();
    const clubPlayers = rawPlayers.filter(
      (p) => String(p.managerProfileId) === String(rawProfile.id),
    );

    const pooledPoints = clubPlayers.reduce(
      (sum, p) => sum + Number(p.availableTrainingPoints ?? 0),
      0,
    );

    return {
      profile: {
        id: String(rawProfile.id),
        teamName: String(rawProfile.teamName),
      },
      playerIds: clubPlayers.map((p) => String(p.id)),
      pooledPoints,
    };
  },
  component: OnboardingChemistryPage,
});

function OnboardingChemistryPage() {
  const { profile, playerIds, pooledPoints } = Route.useLoaderData();
  const navigate = useNavigate();

  const [skills, setSkills] = useState<TeamChemistryInput>(INITIAL_TEAM_SKILLS);
  const [isConfirming, setIsConfirming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const spent = calculateTeamSkillsPointsSpent(skills);
  const remaining = pooledPoints - spent;

  async function handleConfirmAndLock() {
    setErrorMsg(null);
    const parsed = TeamChemistryInputSchema.safeParse(skills);
    if (!parsed.success || spent > pooledPoints) {
      setErrorMsg("Invalid team skill allocation or budget exceeded.");
      return;
    }

    setIsConfirming(true);
    try {
      const client = await loadAmplifyDataClient();
      const nowIso = new Date().toISOString();

      const initialTeamTimestamps = {
        scrumCohesion: nowIso,
        lineoutSynchronisation: nowIso,
        halfbackLink: nowIso,
        defensiveLineChemistry: nowIso,
        setPieceRoutines: nowIso,
        phasePlayStructure: nowIso,
      };

      const initialPlayerTimestamps = {
        constitution: nowIso,
        strength: nowIso,
        speed: nowIso,
        agility: nowIso,
        stamina: nowIso,
        handling: nowIso,
        tackling: nowIso,
        rucking: nowIso,
        kicking: nowIso,
        vision: nowIso,
        composure: nowIso,
        discipline: nowIso,
        aggression: nowIso,
      };

      // 1. Mark the manager's squad as initialized
      const { errors } = await client.models.ManagerProfile.update({
        id: profile.id,
        ...parsed.data,
        lastTrainedSkills: JSON.stringify(initialTeamTimestamps),
      });
      if (errors?.length) {
        throw new Error(errors[0]?.message ?? "Failed to save team chemistry.");
      }

      // 2. Initialize the first season (10 bots, League Div 1 fixtures, and Cup bracket)
      //    if this is the very first registered manager in the active month
      const responseFromFirstInit = await client.mutations.initializeFirstSeason({
        managerProfileId: profile.id,
      });
      if (responseFromFirstInit?.errors?.length) {
        throw new Error(
          responseFromFirstInit.errors[0]?.message ?? "Failed to initialize the season.",
        );
      }

      const playerUpdates = await Promise.all(
        playerIds.map((playerId) =>
          client.models.Player.update({
            id: playerId,
            availableTrainingPoints: 0,
            managerAttunement: 50,
            playerSynergies: JSON.stringify(buildInitialPlayerSynergies(playerId, playerIds)),
            lastTrainedAttributes: JSON.stringify(initialPlayerTimestamps),
            lastTrainedSynergies: JSON.stringify({}),
          }),
        ),
      );
      const failedPlayerUpdate = playerUpdates.find((result) => result.errors?.length);
      if (failedPlayerUpdate?.errors?.length) {
        throw new Error(
          failedPlayerUpdate.errors[0]?.message ?? "Could not initialize player chemistry.",
        );
      }

      const { errors: readyErrors } = await client.models.ManagerProfile.update({
        id: profile.id,
        isSquadInitialized: true,
        squadState: "active",
      });
      if (readyErrors?.length) {
        throw new Error(readyErrors[0]?.message ?? "Could not finish onboarding.");
      }

      // 3. Navigate to the Manager Dashboard
      await navigate({ to: "/" });
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Could not finalize setup.");
    } finally {
      setIsConfirming(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100">
      <div className="mx-auto max-w-5xl space-y-6">
        <Card className="border-slate-800 bg-slate-900 text-slate-100">
          <CardHeader className="flex flex-col gap-4 border-b border-slate-800 pb-4 md:flex-row md:items-center md:justify-between">
            <div>
              <CardTitle className="text-2xl font-bold">
                {profile.teamName} — Team Chemistry &amp; Tactics
              </CardTitle>
              <CardDescription className="text-slate-400">
                Allocate the pooled remainder training points from your 35 players. Any unspent
                points will be set to 0 once confirmed.
              </CardDescription>
            </div>

            <div className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-right">
              <div className="text-xs uppercase tracking-wider text-slate-400">
                Pooled Training Points
              </div>
              <div className="text-xl font-bold tabular-nums text-sky-400">
                {remaining.toLocaleString()} / {pooledPoints.toLocaleString()}
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-6 pt-6">
            {errorMsg && (
              <div className="rounded-md border border-red-500/40 bg-red-950/50 p-3 text-sm text-red-300">
                {errorMsg}
              </div>
            )}

            <div className="grid gap-6 md:grid-cols-2">
              {SKILL_GROUPS.map((group) => (
                <div
                  key={group.category}
                  className="space-y-4 rounded-lg border border-slate-800 bg-slate-950/40 p-4"
                >
                  <h3 className="text-sm font-semibold uppercase tracking-wider text-sky-400">
                    {group.category}
                  </h3>

                  <div className="space-y-4">
                    {group.keys.map((key) => {
                      const rule = TEAM_SKILL_RULES[key];
                      const current = skills[key];
                      const canDecrease = current > 0;
                      const canIncrease = current < rule.max && remaining >= rule.pointCost;
                      const canIncreaseFive =
                        current + 5 <= rule.max && remaining >= rule.pointCost * 5;

                      return (
                        <div
                          key={key}
                          className="space-y-1.5 border-b border-slate-800/70 pb-3 last:border-none last:pb-0"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <div className="text-sm font-medium text-slate-100">{rule.label}</div>
                              <div className="text-[11px] text-amber-400">
                                Cost: {rule.pointCost} pts / point
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 w-7 p-0"
                                disabled={!canDecrease}
                                onClick={() =>
                                  setSkills((prev) => ({
                                    ...prev,
                                    [key]: current - 1,
                                  }))
                                }
                              >
                                -
                              </Button>
                              <span className="w-8 text-center text-sm font-bold tabular-nums">
                                {current}
                              </span>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 w-7 p-0"
                                disabled={!canIncrease}
                                onClick={() =>
                                  setSkills((prev) => ({
                                    ...prev,
                                    [key]: current + 1,
                                  }))
                                }
                              >
                                +
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="h-7 px-1.5 text-[11px]"
                                disabled={!canIncreaseFive}
                                onClick={() =>
                                  setSkills((prev) => ({
                                    ...prev,
                                    [key]: current + 5,
                                  }))
                                }
                              >
                                +5
                              </Button>
                            </div>
                          </div>

                          <p className="text-xs text-slate-400">{rule.description}</p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
              <Button
                type="button"
                variant="outline"
                onClick={() => setSkills(INITIAL_TEAM_SKILLS)}
              >
                Reset Team Skills
              </Button>

              <Button
                type="button"
                disabled={isConfirming}
                onClick={() => {
                  void handleConfirmAndLock();
                }}
                className="bg-emerald-600 text-white hover:bg-emerald-500"
              >
                {isConfirming
                  ? "Locking Setup..."
                  : remaining > 0
                    ? `Confirm & Forfeit ${remaining.toLocaleString()} Unused Pts`
                    : "Confirm & Lock Team Chemistry"}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
