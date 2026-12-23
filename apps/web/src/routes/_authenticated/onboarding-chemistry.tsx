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
import { loadOnboardingPlayers } from "@/routes/-onboarding";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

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
  loader: {
    staleReloadMode: "blocking",
    handler: async ({ context: { profile: rawProfile } }) => {
      const clubPlayers = await loadOnboardingPlayers(rawProfile.id);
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
          teamName: String(rawProfile.teamName),
          savedDraft:
            typeof rawProfile.onboardingPlayerDraft === "string"
              ? rawProfile.onboardingPlayerDraft
              : null,
        },
        pooledPoints,
      };
    },
  },
  component: OnboardingChemistryPage,
});

function OnboardingChemistryPage() {
  const { profile, pooledPoints } = Route.useLoaderData();
  const navigate = useNavigate();

  const [draft] = useState(() =>
    createChemistryDraft(profile.id, profile.savedDraft, pooledPoints),
  );
  const [skills, setSkills] = useState(draft.skills);
  const [submitted, setSubmitted] = useState(draft.submitted);
  const [sync, setSync] = useState<
    "idle" | "saving" | "saved" | ReturnType<typeof chemistryDraftFailure>
  >(draft.restoreLocal ? "saving" : "idle");
  const [retrying, setRetrying] = useState(false);
  const [setupStage, setSetupStage] = useState<TeamSetupStage | null>(null);
  const isConfirming = setupStage !== null;
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const blocked = sync === "conflict" || sync === "connection";
  const readOnly = draft.invalid || submitted || isConfirming || blocked;
  const canConfirm = !draft.invalid && !isConfirming && !blocked && sync !== "failed";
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
    if (!parsed.success || (!submitted && spent > pooledPoints)) {
      setErrorMsg("Invalid team skill allocation or budget exceeded.");
      return;
    }

    setSetupStage("team");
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

      const submittedRevision = await draft.submit(
        parsed.data,
        JSON.stringify(initialTeamTimestamps),
      );
      setSubmitted(true);
      setSetupStage("championship");
      // Require the revision-aware API. An older deployment must never receive a
      // request to activate the squad without initializing the players atomically.
      const result = await client.graphql<GraphQLQuery<{ initializeFirstSeason: boolean }>>({
        query: `mutation ResumeSetup($id: ID!, $revision: String!) {
          initializeFirstSeason(managerProfileId:$id, submittedRevision:$revision)
        }`,
        variables: { id: profile.id, revision: submittedRevision },
      });
      if (
        !("data" in result) ||
        result.errors?.length ||
        result.data?.initializeFirstSeason !== true
      ) {
        throw new Error(result.errors?.[0]?.message ?? "Failed to initialize the season.");
      }
      draft.clearLocalAfterActivation();
      setSetupStage("dashboard");
      await navigate({ replace: true, to: "/" });
    } catch (error) {
      if (chemistryDraftFailure(error) === "conflict") {
        setSync("conflict");
      } else {
        setErrorMsg(error instanceof Error ? error.message : "Could not finalize setup.");
      }
    } finally {
      setSetupStage(null);
    }
  }

  return (
    <div className="min-h-screen px-4 py-8 text-slate-100">
      <div className="mx-auto max-w-5xl space-y-6">
        <Card className="border-slate-800 bg-slate-900 text-slate-100">
          <CardHeader className="flex flex-col gap-4 border-b border-slate-800 pb-4 md:flex-row md:items-center md:justify-between">
            <div>
              <CardTitle className="text-2xl font-bold">{profile.teamName} — Team Skills</CardTitle>
              <CardDescription className="text-slate-400">
                Each skill starts at {INITIAL_TEAM_SKILL_VALUE} for free. Spend the points left by
                your 35 players to raise skills above that level. Unused points are lost when you
                lock your skills.
              </CardDescription>
            </div>

            <div className="flex w-full shrink-0 items-center justify-end gap-3 md:w-auto">
              <div className="flex flex-col justify-center self-stretch whitespace-nowrap rounded-lg border border-slate-700 bg-slate-950 px-3 text-right">
                <div className="text-[11px] leading-3 uppercase tracking-wider text-slate-400">
                  Savings Pool
                </div>
                <div className="text-base font-bold leading-5 tabular-nums text-sky-400">
                  {draft.invalid ? "—" : remaining.toLocaleString()}
                </div>
              </div>
              <OnboardingLogout beforeLogout={draft.flush} />
            </div>
          </CardHeader>

          <CardContent className="space-y-6 pt-6">
            {draft.invalid && (
              <p role="alert" className="text-sm text-amber-300">
                The saved draft could not be verified against the current pool. Reload before
                continuing.
              </p>
            )}
            {errorMsg && (
              <div
                role="alert"
                className="rounded-md border border-red-500/40 bg-red-950/50 p-3 text-sm text-red-300"
              >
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
                      const canDecrease = !readOnly && current > rule.initialValue;
                      const canIncrease = !readOnly && canIncreaseTeamSkill(skills, key, remaining);
                      const canIncreaseFive =
                        !readOnly && canIncreaseTeamSkill(skills, key, remaining, 5);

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
                                onClick={() => editSkills({ ...skills, [key]: current - 1 })}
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
                                onClick={() => editSkills({ ...skills, [key]: current + 1 })}
                              >
                                +
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="h-7 px-1.5 text-[11px]"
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
                {!readOnly && sync === "failed" && (
                  <span className="text-amber-300">
                    Draft not synced.{" "}
                    <button type="button" className="underline" onClick={() => setSync("saving")}>
                      Retry
                    </button>
                  </span>
                )}
              </div>

              {submitted ? (
                <Button
                  type="button"
                  disabled={!canConfirm}
                  onClick={() => void handleConfirmAndLock()}
                  className="h-auto whitespace-normal bg-emerald-600 text-white hover:bg-emerald-500 md:justify-self-end"
                >
                  {isConfirming ? "Locking Setup..." : "Retry Setup"}
                </Button>
              ) : (
                !blocked && (
                  <OnboardingLockDialog
                    triggerLabel={isConfirming ? "Locking Setup..." : "Lock Skills & Proceed"}
                    className="h-auto whitespace-normal bg-emerald-600 text-white hover:bg-emerald-500 md:justify-self-end"
                    disabled={!canConfirm}
                    acknowledgement="I am satisfied with my current team skill allocation."
                    onLock={handleConfirmAndLock}
                  >
                    Locking your team skills permanently closes this editor. You will lose any
                    unused points in the Savings Pool.
                    {canSpendTeamPoints(skills, remaining) && (
                      <span className="block my-4 font-medium text-amber-300">
                        Be aware: You have not spent all your points and can still improve your
                        team.
                      </span>
                    )}
                    <span className="mt-4 block">
                      Do you still want to proceed? Select the checkbox to enable the &quot;Lock
                      Permanently&quot; button.
                    </span>
                  </OnboardingLockDialog>
                )
              )}
            </div>
          </CardContent>
        </Card>
      </div>
      {setupStage && <TeamSetupDialog stage={setupStage} />}
      {blocked && (
        <Dialog open>
          <DialogContent
            showCloseButton={false}
            className="max-h-[90dvh] overflow-y-auto border-slate-700 bg-slate-900 p-5 text-slate-100 sm:max-w-md"
            onEscapeKeyDown={(event) => event.preventDefault()}
            onInteractOutside={(event) => event.preventDefault()}
          >
            <DialogHeader className="text-left">
              <DialogTitle>
                {sync === "conflict" ? "Please Reload" : "Connection Error"}
              </DialogTitle>
              <DialogDescription className="whitespace-pre-line leading-relaxed text-slate-300">
                {sync === "conflict"
                  ? "Your window showed incorrect data, because some values had already been updated elsewhere.\n\nBefore making any changes, please refresh the data in this window with the button underneath first."
                  : "Due to a problem with the internet connection, it was not possible to save your data.\n\nPlease retry after the connection appears to be restored by clicking on the button underneath."}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                className="bg-sky-600 text-white hover:bg-sky-600"
                disabled={retrying}
                onClick={
                  sync === "conflict" ? () => window.location.reload() : () => void retryDraft()
                }
              >
                {sync === "conflict" ? "Reload" : "Retry"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
