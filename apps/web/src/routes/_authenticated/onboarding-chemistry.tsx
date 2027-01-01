import { FloatingNotice, ServerConfirmation } from "@/components/ui/notice";
import { clubScope } from "@/lib/manager-data";
import { assertServiceResult } from "@/lib/manager-data";
import { useOnboardingGuard } from "@/lib/use-onboarding-guard";
import { RatingValue } from "@/components/ui/rating";
import { useRecovery } from "@/components/RecoveryProvider";
import type { GraphQLQuery } from "aws-amplify/api";
import { OnboardingLogout } from "@/components/OnboardingLogout";
import { OnboardingLockDialog } from "@/components/OnboardingLockDialog";
import { TeamSetupDialog } from "@/components/TeamSetupDialog";
import type { TeamSetupStage } from "@/components/TeamSetupDialog";
import {
  canIncreaseTeamSkill,
  canSpendTeamPoints,
  createChemistryDraft,
  INITIAL_TEAM_SKILLS,
  chemistryDraftFailure,
} from "@/lib/chemistry-draft";
import { useEffect, useState } from "react";
import { OnboardingLineupProvider } from "@/components/DashboardRefresh";
import { MatchdayLineupPitch } from "@/components/MatchdayLineupPitch";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { loadOnboardingPlayers, onboardingPlayers } from "@/routes/-onboarding";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  TOTAL_INITIAL_SQUAD_SIZE,
  INITIAL_TEAM_SKILL_VALUE,
  TEAM_SKILL_RULES,
  TeamChemistryInputSchema,
  initialPlayerBalance,
  calculateTeamSkillsPointsSpent,
} from "@rugbyteam-manager/schemas";
import type { TeamChemistryInput, TeamSkillKey } from "@rugbyteam-manager/schemas";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { RecoveryDialog } from "@/components/RecoveryDialog";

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

export const Route = createFileRoute("/_authenticated/onboarding-chemistry")({
  gcTime: 0,
  loader: {
    staleReloadMode: "blocking",
    handler: async ({ context: { profile: rawProfile } }) => {
      const clubPlayers = await loadOnboardingPlayers(rawProfile.id, TOTAL_INITIAL_SQUAD_SIZE);
      const pooledPoints = clubPlayers.reduce(
        (sum, p) =>
          sum +
          (p.lastTrainedAttributes !== null &&
          p.lastTrainedAttributes !== undefined &&
          p.availableTrainingPoints === 0
            ? initialPlayerBalance(p)
            : Number(p.availableTrainingPoints ?? 0)),
        0,
      );

      return {
        profile: {
          id: String(rawProfile.id),
          createdAt: rawProfile.createdAt,
          teamName: String(rawProfile.teamName),
          lineupDraft:
            typeof rawProfile.lineupEditDraft === "string" ? rawProfile.lineupEditDraft : null,
          savedDraft:
            typeof rawProfile.onboardingPlayerDraft === "string"
              ? rawProfile.onboardingPlayerDraft
              : null,
        },
        pooledPoints,
        players: onboardingPlayers(clubPlayers),
      };
    },
  },
  component: function ClubEditor() {
    const { profile } = Route.useLoaderData();
    return <OnboardingChemistryPage key={clubScope(profile)} />;
  },
});

function OnboardingChemistryPage() {
  const { profile, pooledPoints, players } = Route.useLoaderData();
  const navigate = useNavigate();

  const [draft] = useState(() => createChemistryDraft(profile, profile.savedDraft, pooledPoints));
  const recover = useRecovery();
  const [skills, setSkills] = useState(draft.skills);
  const [submittedRevision, setSubmittedRevision] = useState(draft.submittedRevision);
  const [locking, setLocking] = useState(false);
  const [sync, setSync] = useState<
    "idle" | "saving" | "saved" | ReturnType<typeof chemistryDraftFailure>
  >(draft.restoreLocal ? "saving" : "idle");
  const [retrying, setRetrying] = useState(false);
  const [setupStage, setSetupStage] = useState<TeamSetupStage | null>(null);
  const isConfirming = locking || setupStage !== null;
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const blocked =
    sync === "conflict" || sync === "connection" || sync === "reload" || sync === "failed";
  const guard = useOnboardingGuard(
    profile.id,
    "/onboarding-chemistry",
    blocked || isConfirming || draft.invalid,
  );
  const readOnly =
    guard.stale || draft.invalid || Boolean(submittedRevision) || isConfirming || blocked;
  const canConfirm = !draft.invalid && !isConfirming && !blocked;
  useEffect(() => {
    if (sync !== "saving" || readOnly) {
      return;
    }
    draft.stage(skills);
    let active = true;
    function flush() {
      void draft.flush().then(
        () => {
          if (active) {
            setSync("saved");
          }
        },
        (error: unknown) => {
          if (active) {
            setSync(chemistryDraftFailure(error));
          }
        },
      );
    }
    const timer = setTimeout(flush, 400);
    function onVisibilityChange() {
      if (document.hidden) {
        flush();
      }
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", flush);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flush);
    };
  }, [draft, skills, sync, readOnly]);

  async function retryDraft() {
    setRetrying(true);
    try {
      await draft.flush();
      setSync("saved");
    } catch (error) {
      setSync(chemistryDraftFailure(error));
    } finally {
      setRetrying(false);
    }
  }

  function editSkills(next: TeamChemistryInput) {
    if (readOnly) {
      return;
    }
    setSkills(next);
    setSync("saving");
  }

  const spent = calculateTeamSkillsPointsSpent(skills);
  const remaining = Math.max(0, pooledPoints - spent);

  async function handleConfirmAndLock() {
    if (!canConfirm) {
      return;
    }
    setErrorMsg(null);
    const parsed = TeamChemistryInputSchema.safeParse(skills);
    if (!parsed.success || spent > pooledPoints) {
      setErrorMsg("Invalid team skill allocation or budget exceeded.");
      return;
    }

    setLocking(true);
    try {
      if (!(await guard.check())) {
        return;
      }
      setSubmittedRevision(await draft.submit(parsed.data));
      setSync("saved");
    } catch (error) {
      if (!recover(error)) {
        setErrorMsg(error instanceof Error ? error.message : "Could not lock team skills.");
      }
    } finally {
      setLocking(false);
    }
  }

  async function finishOnboarding(expectedLineupDraft: string) {
    setSetupStage("team");
    let initialized = false;
    try {
      if (!submittedRevision || !(await guard.check())) {
        throw new Error("Please reload to verify the current onboarding step.");
      }
      const client = await loadAmplifyDataClient();
      setSetupStage("championship");
      const result = await client.graphql<GraphQLQuery<{ initializeFirstSeason: boolean }>>({
        query: `mutation ResumeSetup($id: ID!, $revision: String!, $lineup: String!) {
          initializeFirstSeason(managerProfileId:$id, submittedRevision:$revision, expectedLineupDraft:$lineup)
        }`,
        variables: { id: profile.id, revision: submittedRevision, lineup: expectedLineupDraft },
      });
      assertServiceResult(
        result.errors,
        "Failed to initialize the season.",
        "data" in result && (result.data?.initializeFirstSeason ?? false),
      );
      initialized = true;
    } finally {
      setSetupStage(initialized ? "dashboard" : null);
    }
  }

  async function openDashboard() {
    draft.clearLocalAfterActivation();
    try {
      await navigate({ replace: true, to: "/" });
    } finally {
      setSetupStage(null);
    }
  }

  if (guard.stale) {
    return <RecoveryDialog sync="conflict" />;
  }
  if (submittedRevision && !draft.invalid) {
    return (
      <div {...guard.events}>
        <Dialog open>
          <DialogContent
            showCloseButton={false}
            onEscapeKeyDown={(e) => e.preventDefault()}
            onInteractOutside={(e) => e.preventDefault()}
            className="max-h-[96dvh] w-[calc(100%-1rem)] max-w-7xl grid-cols-[minmax(0,1fr)] gap-0 overflow-y-auto border-slate-700 bg-slate-950 p-0 text-slate-100 sm:max-w-7xl"
          >
            <DialogTitle className="sr-only">Matchday Lineup</DialogTitle>
            <DialogDescription className="sr-only">
              Assign all 15 starting positions to finish onboarding.
            </DialogDescription>
            <OnboardingLineupProvider club={profile}>
              <MatchdayLineupPitch
                managerProfileId={profile.id}
                players={players}
                lineupRevision={0}
                lineupDraft={profile.lineupDraft}
                finishOnboarding={finishOnboarding}
                onSaved={openDashboard}
              />
            </OnboardingLineupProvider>
          </DialogContent>
        </Dialog>
        {setupStage && <TeamSetupDialog stage={setupStage} />}
      </div>
    );
  }
  return (
    <div {...guard.events} className="min-h-screen px-4 py-8 text-slate-100">
      <ServerConfirmation action={locking ? "Locking team skills" : undefined} />
      <div className="mx-auto max-w-5xl space-y-6">
        <Card className="border-slate-800">
          <CardHeader className="flex flex-col gap-4 border-b border-slate-800 md:flex-row md:items-center md:justify-between">
            <div>
              <CardTitle className="wrap-anywhere text-2xl font-bold">
                {profile.teamName} — Team Skills
              </CardTitle>
              <CardDescription className="text-slate-400">
                Each skill starts at {INITIAL_TEAM_SKILL_VALUE} for free. Spend the points left by
                your 35 players to raise skills above that level. Unused points are lost when you
                lock your skills.
              </CardDescription>
            </div>

            <div className="flex w-full shrink-0 items-center justify-end gap-3 md:w-auto">
              <div className="flex flex-col justify-center self-stretch whitespace-nowrap rounded-lg border border-slate-700 bg-card-deep px-3 text-right">
                <div className="text-2xs leading-3 uppercase tracking-wider text-slate-400">
                  Savings Pool
                </div>
                <div className="text-base font-bold leading-5 tabular-nums text-sky-400">
                  {draft.invalid ? "—" : remaining.toLocaleString()}
                </div>
              </div>
              <OnboardingLogout beforeLogout={draft.flush} />
            </div>
          </CardHeader>

          <CardContent className="space-y-6 px-3 sm:px-6">
            {draft.invalid && (
              <RecoveryDialog
                sync="reload"
                message="The saved draft could not be verified against the current pool. Please reload this window before continuing."
              />
            )}
            {errorMsg && <FloatingNotice message={errorMsg} onDismiss={() => setErrorMsg(null)} />}

            <div className="grid gap-6 md:grid-cols-2">
              {SKILL_GROUPS.map((group) => (
                <div
                  key={group.category}
                  className="min-w-0 space-y-4 rounded-lg border border-slate-800 bg-card-deep p-4"
                >
                  <h3 className="text-sm font-semibold uppercase tracking-wider text-sky-400">
                    {group.category}
                  </h3>

                  <div className="space-y-4">
                    {group.keys.map((key) => {
                      const rule = TEAM_SKILL_RULES[key];
                      const current = skills[key];
                      const canDecrease = !readOnly && current > rule.initialValue;
                      const canIncrease = !readOnly && canIncreaseTeamSkill(skills, key, remaining);
                      const canIncreaseFive =
                        !readOnly && canIncreaseTeamSkill(skills, key, remaining, 5);

                      return (
                        <div
                          key={key}
                          className="space-y-1.5 border-b border-slate-800/70 pb-3 last:border-none last:pb-0"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="text-sm font-medium text-slate-100">{rule.label}</div>
                              <div className="text-2xs text-amber-400">
                                Cost: {rule.pointCost} pts / point
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <Button
                                aria-description="Decrease this skill by 1 and return the training points to your Savings Pool. The number of points refunded is shown underneath the skill name."
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 w-7 p-0"
                                disabled={!canDecrease}
                                onClick={() => editSkills({ ...skills, [key]: current - 1 })}
                              >
                                -
                              </Button>
                              <RatingValue
                                value={current}
                                attribute={key}
                                className="w-8 text-center text-sm font-bold tabular-nums"
                              />
                              <Button
                                aria-description="Increase this skill by 1 using training points from your Savings Pool. The number of points required is shown underneath the skill name."
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 w-7 p-0"
                                disabled={!canIncrease}
                                onClick={() => editSkills({ ...skills, [key]: current + 1 })}
                              >
                                +
                              </Button>
                              <Button
                                aria-description="Increase this skill by 5 using training points from your Savings Pool. This costs five times the amount shown underneath the skill name."
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="h-7 px-1.5 text-2xs"
                                disabled={!canIncreaseFive}
                                onClick={() => editSkills({ ...skills, [key]: current + 5 })}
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

            <div className="grid items-center gap-3 border-t border-slate-800 pt-4 md:grid-cols-[1fr_auto_1fr]">
              <Button
                aria-description="Reset all six team skills to 40 and refund all training points spent on them to your Savings Pool."
                type="button"
                variant="outline"
                className="md:justify-self-start"
                disabled={readOnly}
                onClick={() => editSkills(INITIAL_TEAM_SKILLS)}
              >
                Reset Team Skills
              </Button>

              <div role="status" className="min-h-5 text-center text-sm text-slate-400 md:max-w-44">
                {!readOnly && sync === "saving" && (
                  <span className="text-sky-300 italic">Saving draft…</span>
                )}
                {!readOnly && sync === "saved" && (
                  <span className="draft-status-message font-semibold text-green-400">
                    Draft saved
                  </span>
                )}
              </div>

              {!blocked && (
                <OnboardingLockDialog
                  hints={{
                    trigger:
                      "Opens the confirmation dialog asking whether you want to lock your team skills and proceed to the last phase of the onboarding process: Your Matchday Lineup. You can still cancel and adjust your skills. Once you lock them, you lose any training points left in your Savings Pool.",
                    acknowledgement:
                      "Tick this checkbox to enable the ‘Lock Permanently’ button. This is a precaution, because lok permanently will lock your team skills for manual editing and any unspent trainings points will be lost.",
                    cancel:
                      "Close this dialog without locking your team skills. Your current allocations stay in place so you can adjust them or spend any remaining training points.",
                    confirm:
                      "Permanently lock your team skills and proceed to the final step of onboarding: Your Matchday Lineup. You’ll lose any unspent training points and can no longer edit these skills manually. Your team skills will now only increase by assigning training drills and playing matches.",
                  }}
                  triggerLabel={isConfirming ? "Locking Skills…" : "Lock Skills & Proceed"}
                  className="h-auto whitespace-normal bg-emerald-600 text-white hover:bg-emerald-500 md:justify-self-end"
                  disabled={!canConfirm}
                  acknowledgement="I am satisfied with my current team skill allocation."
                  onLock={handleConfirmAndLock}
                >
                  Locking your team skills permanently closes this editor. You will lose any unused
                  points in the Savings Pool. Next, choose your matchday lineup.
                  {canSpendTeamPoints(skills, remaining) && (
                    <span className="block my-4 font-medium text-amber-300">
                      Be aware: You have not spent all your points and can still improve your team.
                    </span>
                  )}
                  <span className="mt-4 block">
                    Do you still want to proceed? Select the checkbox to enable the &quot;Lock
                    Permanently&quot; button.
                  </span>
                </OnboardingLockDialog>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
      {blocked && (
        <RecoveryDialog
          sync={sync === "failed" ? "reload" : sync}
          retrying={retrying}
          onRetry={retryDraft}
        />
      )}
    </div>
  );
}
