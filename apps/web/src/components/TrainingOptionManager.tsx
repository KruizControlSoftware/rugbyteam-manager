import { FloatingNotice } from "@/components/ui/notice";
import { assertServiceResult } from "@/lib/manager-data";
import { useDashboardSave } from "./DashboardRefresh";
import { useRecovery } from "@/components/RecoveryProvider";
import { ValidatedField } from "@/components/ui/validated-field";
import { useEffect, useState } from "react";
import {
  DEFAULT_TRAINING_OPTIONS,
  TEAM_SKILL_RULES,
  TRAINING_ELIGIBILITY_LABELS,
  TrainingEligibilitySchema,
  TrainingLevelSchema,
  tacticalUnitNames,
  TrainingOptionInputSchema,
} from "@rugbyteam-manager/schemas";
import type {
  PlayerTrainingBenefit,
  TeamTrainingBenefit,
  TrainingEligibility,
  TrainingLevel,
  TacticalUnit,
  TrainingOption,
} from "@rugbyteam-manager/schemas";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface TrainingOptionManagerProps {
  managerProfileId: string;
  options: ReadonlyArray<TrainingOption>;
  onRefresh: () => Promise<void> | void;
}

const TEAM_BENEFIT_KEYS: ReadonlyArray<keyof TeamTrainingBenefit> = [
  "scrumCohesion",
  "lineoutSynchronisation",
  "halfbackLink",
  "defensiveLineChemistry",
  "setPieceRoutines",
  "phasePlayStructure",
];

const NUMERIC_PLAYER_BENEFIT_KEYS: ReadonlyArray<{
  key: Exclude<keyof PlayerTrainingBenefit, "managerAttunement" | "playerSynergy">;
  label: string;
  max: number;
}> = [
  { key: "constitution", label: "Constitution (1–10)", max: 10 },
  { key: "strength", label: "Strength (1–10)", max: 10 },
  { key: "speed", label: "Speed (1–10)", max: 10 },
  { key: "agility", label: "Agility (1–10)", max: 10 },
  { key: "stamina", label: "Stamina (1–10)", max: 10 },
  { key: "handling", label: "Handling (1–10)", max: 10 },
  { key: "tackling", label: "Tackling (1–10)", max: 10 },
  { key: "rucking", label: "Rucking (1–10)", max: 10 },
  { key: "kicking", label: "Kicking (1–10)", max: 10 },
  { key: "vision", label: "Vision (1–10)", max: 10 },
  { key: "composure", label: "Composure (1–10)", max: 10 },
  { key: "discipline", label: "Discipline (1–10)", max: 10 },
  { key: "aggression", label: "Aggression (-5 to +10)", max: 10 },
  { key: "moraleBoost", label: "Morale Boost (1–10)", max: 10 },
  { key: "energyCost", label: "Energy Cost (1–100)", max: 100 },
];

export function TrainingOptionManager({
  managerProfileId,
  options,
  onRefresh,
}: TrainingOptionManagerProps) {
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [level, setLevel] = useState<TrainingLevel>("Team");
  const [eligible, setEligible] = useState<TrainingEligibility>("active");
  const [tacticalUnits, setTacticalUnits] = useState<Array<TacticalUnit>>(["All"]);
  const [maxParticipants, setMaxParticipants] = useState(25);
  const [durationDays, setDurationDays] = useState(1);
  const [trainingLanes, setTrainingLanes] = useState(1);
  const [teamBenefit, setTeamBenefit] = useState<TeamTrainingBenefit>({});
  const [playerBenefit, setPlayerBenefit] = useState<PlayerTrainingBenefit>({});

  const recover = useRecovery();
  const training = useDashboardSave("training");
  const isSaving = training.pending === "option";
  const isSeeding = training.pending === "seed";
  const busy = training.pending !== null;
  const [feedback, setFeedback] = useState<string | null>(null);

  const [editingVersion, setEditingVersion] = useState<string>();
  const currentVersion = JSON.stringify(options.find((option) => option.id === editingId));
  useEffect(() => {
    if (isDialogOpen && editingId && !isSaving && editingVersion !== currentVersion) {
      recover(new Error("The exercise was updated elsewhere."));
    }
  }, [isDialogOpen, editingId, isSaving, editingVersion, currentVersion, recover]);

  function openCreateDialog() {
    setEditingId(null);
    setName("");
    setDescription("");
    setLevel("Team");
    setEligible("active");
    setTacticalUnits(["All"]);
    setMaxParticipants(25);
    setDurationDays(1);
    setTrainingLanes(1);
    setTeamBenefit({});
    setPlayerBenefit({});
    setFeedback(null);
    setAttempt(0);
    setIsDialogOpen(true);
  }

  function openEditDialog(opt: TrainingOption) {
    setEditingId(opt.id);
    setEditingVersion(JSON.stringify(opt));
    setName(opt.name);
    setDescription(opt.description);
    setLevel(opt.level);
    setEligible(opt.eligible);
    setTacticalUnits(opt.tacticalUnits ?? ["All"]);
    setMaxParticipants(opt.maxParticipants);
    setDurationDays(opt.durationDays);
    setTrainingLanes(opt.trainingLanes);
    setTeamBenefit({ ...opt.teamBenefit });
    setPlayerBenefit({ ...opt.playerBenefit });
    setFeedback(null);
    setAttempt(0);
    setIsDialogOpen(true);
  }

  function handleSeedDefaults() {
    setFeedback(null);
    const existingNames = new Set(options.map((o) => o.name.trim().toLowerCase()));
    const missing = DEFAULT_TRAINING_OPTIONS.filter(
      (d) => !existingNames.has(d.name.trim().toLowerCase()),
    );

    if (missing.length === 0) {
      setFeedback("All default training drills already exist in the database.");
      return;
    }

    return training.run({
      key: "seed",
      confirmation: "Adding default drills",
      policy: "reload",
      async write(active) {
        const client = await loadAmplifyDataClient();
        if (!active()) {
          return;
        }
        // One failed request must not release the refresh while other drills are still saving.
        const created = await Promise.allSettled(
          missing.map(async (drill) => {
            const result = await client.mutations.createTrainingOptionForManager({
              managerProfileId,
              name: drill.name,
              description: drill.description,
              level: drill.level,
              eligible: drill.eligible,
              tacticalUnits: drill.tacticalUnits ?? ["All"],
              maxParticipants: drill.maxParticipants,
              durationDays: drill.durationDays,
              trainingLanes: drill.trainingLanes,
              teamBenefit: JSON.stringify(drill.teamBenefit),
              playerBenefit: JSON.stringify(drill.playerBenefit),
            });
            assertServiceResult(
              result.errors,
              "Failed to create every default drill.",
              result.data === true,
            );
          }),
        );
        const failure = created.find((result) => result.status === "rejected");

        if (failure) {
          throw new Error("Please reload to check which drills were saved.", {
            cause: failure.reason,
          });
        }
        setFeedback(`Seeded ${missing.length} default training drills to DynamoDB.`);
      },
      refresh: onRefresh,
    });
  }

  const [attempt, setAttempt] = useState(0);
  const parsed = TrainingOptionInputSchema.safeParse({
    name,
    description,
    level,
    eligible,
    tacticalUnits,
    maxParticipants,
    durationDays,
    trainingLanes,
    teamBenefit,
    playerBenefit,
  });

  function fieldError(path: string) {
    return attempt
      ? parsed.error?.issues.find((issue) => issue.path.join(".") === path)?.message
      : undefined;
  }

  async function handleSaveOption() {
    setFeedback(null);

    setAttempt((count) => count + 1);
    if (!parsed.success) {
      return;
    }
    return training.run({
      key: "option",
      confirmation: "Saving training drill",
      policy: "reload",
      async write(active) {
        const client = await loadAmplifyDataClient();
        if (!active()) {
          return;
        }
        const payload = {
          managerProfileId,
          name: parsed.data.name,
          description: parsed.data.description,
          level: parsed.data.level,
          eligible: parsed.data.eligible,
          tacticalUnits,
          maxParticipants: parsed.data.maxParticipants,
          durationDays: parsed.data.durationDays,
          trainingLanes: parsed.data.trainingLanes,
          teamBenefit: JSON.stringify(parsed.data.teamBenefit),
          playerBenefit: JSON.stringify(parsed.data.playerBenefit),
        };

        const { errors, data } = await client.mutations.createTrainingOptionForManager({
          ...payload,
          optionId: editingId ?? undefined,
        });
        assertServiceResult(errors, "Please reload to verify the training option.", data === true);
        setIsDialogOpen(false);
      },
      refresh: onRefresh,
      failure(error) {
        setFeedback(
          error instanceof Error ? error.message : "Could not save your training option.",
        );
      },
    });
  }

  return (
    <Card className="border-slate-800">
      <CardHeader className="flex flex-col gap-4 border-b border-slate-800 md:flex-row md:items-center md:justify-between">
        <div>
          <CardTitle className="text-xl font-bold">
            Training Exercise Catalog ({options.length})
          </CardTitle>
          <CardDescription className="text-slate-400">
            Server-stored drills configurable without code redeploys. Max 3 training lanes per day.
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            aria-description="Add any missing default drills to the catalog. Existing drills with the same name stay unchanged."
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              void handleSeedDefaults();
            }}
          >
            {isSeeding ? "Seeding..." : "Seed Default Drills"}
          </Button>
          <Button
            aria-description="Open the form to create a new training drill for the catalog."
            type="button"
            size="sm"
            disabled={busy}
            onClick={openCreateDialog}
            className="bg-sky-600 text-white hover:bg-sky-500"
          >
            + New Training Option
          </Button>
        </div>
      </CardHeader>

      <CardContent>
        {feedback && !isDialogOpen && (
          <FloatingNotice message={feedback} onDismiss={() => setFeedback(null)} />
        )}

        {options.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 py-10 text-center text-sm text-slate-400">
            No training options found in DynamoDB. Click{" "}
            <strong className="text-slate-200">Seed Default Drills</strong> or{" "}
            <strong className="text-slate-200">+ New Training Option</strong> to populate the
            catalog.
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {options.map((opt) => {
              const teamEntries = Object.entries(opt.teamBenefit).filter(
                ([, val]) => typeof val === "number" && val > 0,
              );
              const playerEntries = Object.entries(opt.playerBenefit).filter(
                ([, val]) => typeof val === "number" && val !== 0,
              );

              return (
                <div
                  key={opt.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-800 bg-card-deep p-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-bold text-slate-100">{opt.name}</h3>
                      <span className="shrink-0 rounded bg-slate-800 px-2 py-0.5 text-3xs font-semibold text-sky-300">
                        {opt.level}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5 text-2xs text-slate-300">
                      <span className="rounded border border-slate-800 bg-slate-900 px-2 py-0.5">
                        {opt.durationDays}d
                      </span>
                      <span className="rounded border border-slate-800 bg-slate-900 px-2 py-0.5">
                        {opt.trainingLanes} lane{opt.trainingLanes > 1 ? "s" : ""}
                      </span>
                      <span className="rounded border border-slate-800 bg-slate-900 px-2 py-0.5">
                        Max {opt.maxParticipants} ({TRAINING_ELIGIBILITY_LABELS[opt.eligible]}) ·{" "}
                        {opt.tacticalUnits?.join(", ") ?? "All"}
                      </span>
                    </div>

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className="mt-3 text-xs text-sky-300 underline decoration-dotted underline-offset-2"
                        >
                          Description and benefits
                        </button>
                      </TooltipTrigger>
                      <TooltipContent className="max-h-72 max-w-sm overflow-y-auto space-y-2 border-slate-700 bg-slate-950 p-3 text-xs text-slate-200">
                        <p className="font-tooltip-description leading-relaxed text-slate-300">
                          {opt.description}
                        </p>
                        {teamEntries.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {teamEntries.map(([k, v]) => (
                              <span
                                key={k}
                                className="rounded bg-emerald-950/80 px-1.5 py-0.5 text-3xs font-medium text-emerald-300"
                              >
                                {k}: +{v}
                              </span>
                            ))}
                          </div>
                        )}

                        {playerEntries.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {playerEntries.map(([k, v]) => (
                              <span
                                key={k}
                                className={`rounded px-1.5 py-0.5 text-3xs ${k === "energyCost" ? "font-bold" : "font-medium"} ${
                                  k === "energyCost"
                                    ? "bg-rose-950/80 text-rose-300"
                                    : v < 0
                                      ? "bg-sky-950/80 text-sky-300"
                                      : "bg-amber-950/80 text-amber-300"
                                }`}
                              >
                                {k === "energyCost"
                                  ? `energy: -${v}`
                                  : `${k}: ${v > 0 ? `+${v}` : v}`}
                              </span>
                            ))}
                          </div>
                        )}
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  <div className="mt-4 flex justify-end border-t border-slate-800/80 pt-3">
                    <Button
                      aria-description="Open the form to review or change this training drill’s settings."
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs"
                      disabled={busy}
                      onClick={() => openEditDialog(opt)}
                    >
                      Edit Drill
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>

      {/* Create / Edit Training Option Dialog */}
      <Dialog
        open={isDialogOpen}
        onOpenChange={(open) => {
          if (!busy) {
            setIsDialogOpen(open);
          }
        }}
      >
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto border-slate-800 bg-slate-900 text-slate-100">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">
              {editingId ? "Edit Training Option" : "Create Training Option"}
            </DialogTitle>
            <DialogDescription className="text-slate-400">
              Changes save directly to DynamoDB and take effect immediately.
            </DialogDescription>
          </DialogHeader>

          {feedback && <FloatingNotice message={feedback} onDismiss={() => setFeedback(null)} />}

          <form
            inert={busy}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void handleSaveOption();
            }}
            className="space-y-5"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="drill-name">Drill Name (Max 30 chars)</Label>
                <ValidatedField message={fieldError("name")} attempt={attempt}>
                  <Input
                    aria-description="Enter a name of up to 30 characters to identify this drill in the catalog and training planner."
                    id="drill-name"
                    maxLength={30}
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </ValidatedField>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="drill-level">Training Level</Label>
                <Select
                  value={level}
                  onValueChange={(val) => {
                    const parsed = TrainingLevelSchema.safeParse(val);
                    if (parsed.success) {
                      setLevel(parsed.data);
                      if (parsed.data === "Individual") {
                        setMaxParticipants(1);
                      }
                    }
                  }}
                >
                  <ValidatedField message={fieldError("level")} attempt={attempt}>
                    <SelectTrigger
                      aria-description="Choose whether this drill is for a team, a group or an individual. Selecting Individual sets the maximum number of participants to one."
                      id="drill-level"
                    >
                      <SelectValue />
                    </SelectTrigger>
                  </ValidatedField>
                  <SelectContent>
                    {TrainingLevelSchema.options.map((lvl) => (
                      <SelectItem key={lvl} value={lvl}>
                        {lvl}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="drill-desc">Description</Label>
              <ValidatedField message={fieldError("description")} attempt={attempt}>
                <Input
                  aria-description="Describe what the drill involves and which skills or attributes it helps improve."
                  id="drill-desc"
                  required
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </ValidatedField>
            </div>

            <fieldset>
              <legend className="mb-1 text-sm font-medium">Tactical units</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {tacticalUnitNames.map((unit) => (
                  <label key={unit} className="flex items-center gap-1 text-sm">
                    <input
                      type="checkbox"
                      checked={tacticalUnits.includes(unit)}
                      aria-description="Players in any selected unit can join this drill. All removes position restrictions."
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...tacticalUnits.filter((item) => item !== "All"), unit]
                          : tacticalUnits.filter((item) => item !== unit);
                        setTacticalUnits(unit === "All" || !next.length ? ["All"] : next);
                      }}
                    />
                    {unit}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-4">
              <div className="space-y-1.5">
                <Label htmlFor="drill-eligible">Eligible Squad</Label>
                <Select
                  value={eligible}
                  onValueChange={(val) => {
                    const parsed = TrainingEligibilitySchema.safeParse(val);
                    if (parsed.success) {
                      setEligible(parsed.data);
                      const cap = parsed.data === "active" ? 25 : 35;
                      if (maxParticipants > cap) {
                        setMaxParticipants(cap);
                      }
                    }
                  }}
                >
                  <ValidatedField
                    message={fieldError("eligible") ?? fieldError("maxParticipants")}
                    attempt={attempt}
                  >
                    <SelectTrigger
                      aria-description="Choose who can take part in this drill. Allow only A-side players (up to 25) or include Youth Academy players as well (up to 35 in total)."
                      id="drill-eligible"
                    >
                      <SelectValue />
                    </SelectTrigger>
                  </ValidatedField>
                  <SelectContent>
                    <SelectItem value="active">
                      {TRAINING_ELIGIBILITY_LABELS.active} Only (max 25)
                    </SelectItem>
                    <SelectItem value="all">
                      {TRAINING_ELIGIBILITY_LABELS.active} + Youth (max 35)
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="drill-days">Duration (1–5 days)</Label>
                <ValidatedField message={fieldError("durationDays")} attempt={attempt}>
                  <Input
                    aria-description="Enter how many consecutive weekdays this drill takes, from 1 to 5. The drill must fit within a single training week."
                    id="drill-days"
                    type="number"
                    min={1}
                    max={5}
                    value={durationDays}
                    onChange={(e) => setDurationDays(Number(e.target.value))}
                  />
                </ValidatedField>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="drill-lanes">Training Lanes (1–3)</Label>
                <ValidatedField message={fieldError("trainingLanes")} attempt={attempt}>
                  <Input
                    aria-description="Enter how many of the three training lanes this drill occupies each day. Any remaining lanes are available for other drills."
                    id="drill-lanes"
                    type="number"
                    min={1}
                    max={3}
                    value={trainingLanes}
                    onChange={(e) => setTrainingLanes(Number(e.target.value))}
                  />
                </ValidatedField>
              </div>
            </div>

            {/* Team Chemistry Benefits (Optional 1-10) */}
            <div className="space-y-2 rounded-lg border border-slate-800 bg-card-deep p-3">
              <div className="font-name text-xs font-semibold uppercase tracking-wider text-emerald-400">
                Team Chemistry Benefits (Optional 1–10)
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {TEAM_BENEFIT_KEYS.map((key) => (
                  <div key={key} className="space-y-1">
                    <Label htmlFor={`teamBenefit-${key}`} className="text-xs text-slate-300">
                      {TEAM_SKILL_RULES[key].label}
                    </Label>
                    <ValidatedField message={fieldError(`teamBenefit.${key}`)} attempt={attempt}>
                      <Input
                        aria-description={`Enter 1 to 10 points to increase the team’s ${key === "setPieceRoutines" ? "Set Piece Routines" : TEAM_SKILL_RULES[key].label}. Leave this field blank if the drill doesn’t improve this skill.`}
                        id={`teamBenefit-${key}`}
                        type="number"
                        min={0}
                        max={10}
                        value={teamBenefit[key] ?? ""}
                        placeholder="0"
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setTeamBenefit((prev) => ({
                            ...prev,
                            [key]: val !== 0 ? val : undefined,
                          }));
                        }}
                        className="h-8 text-xs"
                      />
                    </ValidatedField>
                  </div>
                ))}
              </div>
            </div>

            {/* Player Attribute Benefits */}
            <div className="space-y-3 rounded-lg border border-slate-800 bg-card-deep p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-name text-xs font-semibold uppercase tracking-wider text-amber-400">
                  Player Benefits & <strong className="font-bold">Energy Cost</strong> (Optional)
                </div>

                <div className="flex items-center gap-4 text-xs">
                  <label className="flex cursor-pointer items-center gap-1.5 text-slate-200">
                    <input
                      type="checkbox"
                      checked={playerBenefit.managerAttunement === 1}
                      onChange={(e) =>
                        setPlayerBenefit((prev) => ({
                          ...prev,
                          managerAttunement: e.target.checked ? 1 : undefined,
                        }))
                      }
                      className="rounded border-slate-700 bg-slate-900"
                    />
                    +1 Loyalty
                  </label>

                  <label className="flex cursor-pointer items-center gap-1.5 text-slate-200">
                    <input
                      type="checkbox"
                      checked={playerBenefit.playerSynergy === 1}
                      onChange={(e) =>
                        setPlayerBenefit((prev) => ({
                          ...prev,
                          playerSynergy: e.target.checked ? 1 : undefined,
                        }))
                      }
                      className="rounded border-slate-700 bg-slate-900"
                    />
                    +1 Teammate Synergy
                  </label>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {NUMERIC_PLAYER_BENEFIT_KEYS.map(({ key, label, max }) => (
                  <div key={key} className="space-y-1">
                    <Label
                      htmlFor={`playerBenefit-${key}`}
                      className={`text-2xs text-slate-300 ${key === "energyCost" ? "font-bold" : ""}`}
                    >
                      {label}
                    </Label>
                    <ValidatedField message={fieldError(`playerBenefit.${key}`)} attempt={attempt}>
                      <Input
                        id={`playerBenefit-${key}`}
                        type="number"
                        min={key === "aggression" ? -5 : 0}
                        max={max}
                        value={playerBenefit[key] ?? ""}
                        placeholder="0"
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setPlayerBenefit((prev) => ({
                            ...prev,
                            [key]: val !== 0 ? val : undefined,
                          }));
                        }}
                        className={`h-8 text-xs ${key === "energyCost" ? "font-bold" : ""}`}
                      />
                    </ValidatedField>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-800 pt-3">
              <Button
                aria-description="Close the drill editor without saving your changes."
                type="button"
                variant="outline"
                onClick={() => setIsDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                aria-description="Save this training drill and its settings in the catalog."
                type="submit"
                disabled={busy}
              >
                {isSaving ? "Saving..." : "Save Training Option"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
