import { useState } from "react";
import { createFileRoute, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import {
  HEIGHT_LABELS,
  MAX_ACTIVE_PLAYERS,
  MAX_YOUTH_PLAYERS,
  PLAYER_ATTRIBUTE_RULES,
  PositionGroupSchema,
  STARTING_POSITIONS,
  TOTAL_INITIAL_SQUAD_SIZE,
  VirtualPlayerSchema,
  applyPositionPriorityTemplate,
  calculateInitialPointsSpent,
  generateRandomPlayerAge,
  getInitialTrainingPointsPool,
} from "@rugbyteam-manager/schemas";
import type {
  PlayerStatus,
  PositionGroup,
  StartingPositionNumber,
  TrainableAttributeKey,
  VirtualPlayer,
} from "@rugbyteam-manager/schemas";
import { client } from "@/lib/amplify";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const STAT_GROUPS: ReadonlyArray<{
  category: "Core Physical" | "Technical Skill" | "Mental Skill";
  keys: ReadonlyArray<Exclude<TrainableAttributeKey, "height">>;
}> = [
  {
    category: "Core Physical",
    keys: ["constitution", "strength", "speed", "agility", "stamina"],
  },
  {
    category: "Technical Skill",
    keys: ["handling", "tackling", "rucking", "kicking"],
  },
  {
    category: "Mental Skill",
    keys: ["vision", "composure", "discipline"],
  },
];

type TrainableStats = Pick<VirtualPlayer, TrainableAttributeKey>;

function getBaseStats(): TrainableStats {
  return {
    constitution: PLAYER_ATTRIBUTE_RULES.constitution.initialValue,
    height: 0,
    strength: PLAYER_ATTRIBUTE_RULES.strength.initialValue,
    speed: PLAYER_ATTRIBUTE_RULES.speed.initialValue,
    agility: PLAYER_ATTRIBUTE_RULES.agility.initialValue,
    stamina: PLAYER_ATTRIBUTE_RULES.stamina.initialValue,
    handling: PLAYER_ATTRIBUTE_RULES.handling.initialValue,
    tackling: PLAYER_ATTRIBUTE_RULES.tackling.initialValue,
    rucking: PLAYER_ATTRIBUTE_RULES.rucking.initialValue,
    kicking: PLAYER_ATTRIBUTE_RULES.kicking.initialValue,
    vision: PLAYER_ATTRIBUTE_RULES.vision.initialValue,
    composure: PLAYER_ATTRIBUTE_RULES.composure.initialValue,
    discipline: PLAYER_ATTRIBUTE_RULES.discipline.initialValue,
  };
}

function getPositionGroupForNumber(posNumber: StartingPositionNumber): PositionGroup {
  const found = STARTING_POSITIONS.find((p) => p.number === posNumber);
  return found ? found.unit : "Front Row";
}

export const Route = createFileRoute("/_authenticated/onboarding-squad")({
  loader: async () => {
    const { data: profiles } = await client.models.ManagerProfile.list();
    const rawProfile = profiles[0];

    if (!rawProfile) {
      throw redirect({ to: "/onboarding" });
    }

    if (rawProfile.isSquadInitialized) {
      throw redirect({ to: "/" });
    }

    if (rawProfile.isPlayersLocked) {
      throw redirect({ to: "/onboarding-chemistry" });
    }

    const { data: rawPlayers } = await client.models.Player.list();
    const players: Array<VirtualPlayer> = rawPlayers
      .filter((p) => String(p.managerProfileId) === String(rawProfile.id))
      .map((p) => {
        const parsedGroup = PositionGroupSchema.safeParse(p.positionGroup);
        return VirtualPlayerSchema.parse({
          id: String(p.id),
          name: String(p.name),
          status: p.status === "youth" ? "youth" : "active",
          positionGroup: parsedGroup.success ? parsedGroup.data : "Front Row",
          lineupSlot: typeof p.lineupSlot === "number" ? p.lineupSlot : null,
          age: Number(p.age ?? 18),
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
          availableTrainingPoints: Number(p.availableTrainingPoints ?? 0),
        });
      });

    return {
      profile: {
        id: String(rawProfile.id),
        teamName: String(rawProfile.teamName),
      },
      players,
    };
  },
  component: OnboardingSquadWizard,
});

function OnboardingSquadWizard() {
  const { profile, players } = Route.useLoaderData();
  const navigate = useNavigate();
  const router = useRouter();

  const activePlayers = players.filter((p) => p.status === "active");
  const youthPlayers = players.filter((p) => p.status === "youth");
  const isSquadFull =
    activePlayers.length >= MAX_ACTIVE_PLAYERS && youthPlayers.length >= MAX_YOUTH_PLAYERS;

  const nextStatus: PlayerStatus = activePlayers.length < MAX_ACTIVE_PLAYERS ? "active" : "youth";

  const [editingPlayer, setEditingPlayer] = useState<VirtualPlayer | null>(null);
  const [playerName, setPlayerName] = useState("");
  const [rolledAge, setRolledAge] = useState<number>(() => generateRandomPlayerAge(nextStatus));
  const [stats, setStats] = useState<TrainableStats>(getBaseStats);
  const [selectedPositionNumber, setSelectedPositionNumber] = useState<StartingPositionNumber>(1);
  const [isSaving, setIsSaving] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const currentStatus: PlayerStatus = editingPlayer ? editingPlayer.status : nextStatus;
  const currentAge = editingPlayer ? editingPlayer.age : rolledAge;
  const totalPool = getInitialTrainingPointsPool(currentStatus, currentAge);
  const pointsSpent = calculateInitialPointsSpent(stats);
  const remainingPoints = totalPool - pointsSpent;
  const currentPositionGroup = getPositionGroupForNumber(selectedPositionNumber);

  function startEditingPlayer(player: VirtualPlayer) {
    setErrorMsg(null);
    setEditingPlayer(player);
    setPlayerName(player.name);
    const matchingPos = STARTING_POSITIONS.find((p) => p.unit === player.positionGroup);
    setSelectedPositionNumber(matchingPos ? matchingPos.number : 1);
    setStats({
      constitution: player.constitution,
      height: player.height,
      strength: player.strength,
      speed: player.speed,
      agility: player.agility,
      stamina: player.stamina,
      handling: player.handling,
      tackling: player.tackling,
      rucking: player.rucking,
      kicking: player.kicking,
      vision: player.vision,
      composure: player.composure,
      discipline: player.discipline,
    });
  }

  function handleApplyTemplate() {
    setErrorMsg(null);
    setStats((prev) => applyPositionPriorityTemplate(prev, selectedPositionNumber, totalPool));
  }
  async function handleSavePlayer(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = playerName.trim();
    if (!trimmedName || trimmedName.length > 30) {
      setErrorMsg("Player name must be between 1 and 30 characters.");
      return;
    }

    setErrorMsg(null);
    setIsSaving(true);

    try {
      const { data: validated, errors } = await client.mutations.createCustomPlayer({
        managerProfileId: profile.id,
        name: trimmedName,
        status: currentStatus,
        positionGroup: currentPositionGroup,
        age: currentAge,
        ...stats,
      });

      if (errors?.length || !validated) {
        throw new Error(errors?.[0]?.message ?? "Invalid player attributes.");
      }

      if (editingPlayer) {
        const { errors: updateErrors } = await client.models.Player.update({
          id: editingPlayer.id,
          name: String(validated.name),
          positionGroup: currentPositionGroup,
          constitution: Number(validated.constitution),
          height: Number(validated.height),
          strength: Number(validated.strength),
          speed: Number(validated.speed),
          agility: Number(validated.agility),
          stamina: Number(validated.stamina),
          handling: Number(validated.handling),
          tackling: Number(validated.tackling),
          rucking: Number(validated.rucking),
          kicking: Number(validated.kicking),
          vision: Number(validated.vision),
          composure: Number(validated.composure),
          discipline: Number(validated.discipline),
          availableTrainingPoints: Number(validated.availableTrainingPoints),
        });

        if (updateErrors?.length) {
          throw new Error(updateErrors[0]?.message ?? "Could not update player.");
        }

        setEditingPlayer(null);
      } else {
        const { errors: createErrors } = await client.models.Player.create({
          managerProfileId: profile.id,
          name: String(validated.name),
          status: currentStatus,
          positionGroup: currentPositionGroup,
          age: currentAge,
          constitution: Number(validated.constitution),
          height: Number(validated.height),
          strength: Number(validated.strength),
          speed: Number(validated.speed),
          agility: Number(validated.agility),
          stamina: Number(validated.stamina),
          handling: Number(validated.handling),
          tackling: Number(validated.tackling),
          rucking: Number(validated.rucking),
          kicking: Number(validated.kicking),
          vision: Number(validated.vision),
          composure: Number(validated.composure),
          discipline: Number(validated.discipline),
          aggression: 75,
          energy: 100,
          morale: 0,
          availableTrainingPoints: Number(validated.availableTrainingPoints),
        });

        if (createErrors?.length) {
          throw new Error(createErrors[0]?.message ?? "Could not save player.");
        }

        const nextActiveCount =
          currentStatus === "active" ? activePlayers.length + 1 : activePlayers.length;
        const upcomingStatus: PlayerStatus =
          nextActiveCount < MAX_ACTIVE_PLAYERS ? "active" : "youth";
        setRolledAge(generateRandomPlayerAge(upcomingStatus));
      }

      setPlayerName("");
      setSelectedPositionNumber(1);
      setStats(getBaseStats());
      await router.invalidate();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Failed to save player.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleFinalizeSquad() {
    if (!isSquadFull) {
      return;
    }
    setIsFinalizing(true);
    setErrorMsg(null);

    try {
      const { errors } = await client.models.ManagerProfile.update({
        id: profile.id,
        isPlayersLocked: true,
      });

      if (errors?.length) {
        throw new Error(errors[0]?.message ?? "Could not lock squad.");
      }

      await navigate({ to: "/onboarding-chemistry" });
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Failed to lock squad.");
    } finally {
      setIsFinalizing(false);
    }
  }

  const showEditorForm = !isSquadFull || editingPlayer !== null;
  const sortedPositions = [...STARTING_POSITIONS].sort((a, b) => a.number - b.number);

  return (
    <div className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100">
      <div className="mx-auto max-w-6xl space-y-6">
        <Card className="border-slate-800 bg-slate-900 text-slate-100">
          <CardHeader className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <CardTitle className="text-2xl font-bold">
                {profile.teamName} — Initial Squad Setup
              </CardTitle>
              <CardDescription className="text-slate-400">
                Create all {MAX_ACTIVE_PLAYERS} active players first, then all {MAX_YOUTH_PLAYERS}{" "}
                youth academy players, and review before locking in.
              </CardDescription>
            </div>

            <div className="flex flex-wrap gap-3 text-xs">
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/40 px-3 py-2">
                <div className="text-slate-400">1. Active Squad</div>
                <div className="text-base font-bold text-emerald-300">
                  {activePlayers.length} / {MAX_ACTIVE_PLAYERS}
                </div>
              </div>
              <div className="rounded-lg border border-amber-500/30 bg-amber-950/40 px-3 py-2">
                <div className="text-slate-400">2. Youth Academy</div>
                <div className="text-base font-bold text-amber-300">
                  {youthPlayers.length} / {MAX_YOUTH_PLAYERS}
                </div>
              </div>
            </div>
          </CardHeader>
        </Card>

        {errorMsg && (
          <div className="rounded-md border border-red-500/40 bg-red-950/50 p-3 text-sm text-red-300">
            {errorMsg}
          </div>
        )}

        {showEditorForm && (
          <Card className="border-slate-800 bg-slate-900 text-slate-100">
            <CardHeader className="flex flex-col gap-4 border-b border-slate-800 pb-4 md:flex-row md:items-center md:justify-between">
              <div>
                <CardTitle className="text-xl font-bold">
                  {editingPlayer
                    ? `Editing: ${editingPlayer.name}`
                    : currentStatus === "active"
                      ? `Define Active Player #${activePlayers.length + 1} of ${MAX_ACTIVE_PLAYERS}`
                      : `Define Youth Player #${youthPlayers.length + 1} of ${MAX_YOUTH_PLAYERS}`}
                </CardTitle>
                <CardDescription className="text-slate-400">
                  Rolled Age: <strong className="text-slate-200">{currentAge}</strong> • Status:{" "}
                  <strong className="uppercase text-sky-400">{currentStatus}</strong> • Group:{" "}
                  <strong className="text-emerald-400">{currentPositionGroup}</strong>
                </CardDescription>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <Select
                    value={String(selectedPositionNumber)}
                    onValueChange={(val) => {
                      const num = Number(val);
                      const found = STARTING_POSITIONS.find((p) => p.number === num);
                      if (found) {
                        setSelectedPositionNumber(found.number);
                      }
                    }}
                  >
                    <SelectTrigger className="h-9 w-52 border-slate-700 bg-slate-950 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {sortedPositions.map((pos) => (
                        <SelectItem key={pos.number} value={String(pos.number)} className="text-xs">
                          #{pos.number} {pos.label} ({pos.unit})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <Button type="button" variant="secondary" size="sm" onClick={handleApplyTemplate}>
                    Apply Template
                  </Button>
                </div>

                <div className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-1.5 text-right">
                  <div className="text-[11px] uppercase tracking-wider text-slate-400">
                    Available Points
                  </div>
                  <div className="text-lg font-bold tabular-nums text-emerald-400">
                    {remainingPoints.toLocaleString()} / {totalPool.toLocaleString()}
                  </div>
                </div>
              </div>
            </CardHeader>

            <CardContent className="pt-6">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSavePlayer(e);
                }}
                className="space-y-6"
              >
                <div className="grid gap-6 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="wizard-player-name">Player Name (Max 30 chars)</Label>
                    <Input
                      id="wizard-player-name"
                      maxLength={30}
                      placeholder="Enter player name"
                      value={playerName}
                      onChange={(e) => setPlayerName(e.target.value)}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Label className="cursor-help underline decoration-slate-600 decoration-dotted underline-offset-4">
                            {PLAYER_ATTRIBUTE_RULES.height.label}
                          </Label>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs border-slate-700 bg-slate-950 text-xs text-slate-200">
                          {PLAYER_ATTRIBUTE_RULES.height.description}
                        </TooltipContent>
                      </Tooltip>
                      <span className="text-xs text-slate-400">50 pts / tier</span>
                    </div>
                    <div className="grid grid-cols-4 gap-2">
                      {([0, 1, 2, 3] as const).map((tier) => {
                        const extraCost = (tier - stats.height) * 50;
                        const isSelected = stats.height === tier;
                        const canAfford = extraCost <= remainingPoints;

                        return (
                          <Button
                            key={tier}
                            type="button"
                            size="sm"
                            variant={isSelected ? "default" : "outline"}
                            disabled={!isSelected && !canAfford}
                            onClick={() => setStats((prev) => ({ ...prev, height: tier }))}
                            className="text-xs"
                          >
                            {HEIGHT_LABELS[tier]}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Attribute Steppers */}
                <div className="grid gap-6 lg:grid-cols-3">
                  {STAT_GROUPS.map((group) => (
                    <div
                      key={group.category}
                      className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/40 p-4"
                    >
                      <h3 className="text-sm font-semibold uppercase tracking-wider text-sky-400">
                        {group.category}
                      </h3>

                      <div className="space-y-3">
                        {group.keys.map((key) => {
                          const rule = PLAYER_ATTRIBUTE_RULES[key];
                          const cost = rule.pointCost ?? 0;
                          const current = stats[key];
                          const canDecrease = current > rule.initialValue;
                          const canIncrease = current < rule.max && remainingPoints >= cost;
                          const canIncreaseFive =
                            current + 5 <= rule.max && remainingPoints >= cost * 5;

                          return (
                            <div key={key} className="flex items-center justify-between gap-2">
                              <div>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <div className="inline-block cursor-help text-sm font-medium text-slate-200 underline decoration-slate-600 decoration-dotted underline-offset-4">
                                      {rule.label}
                                    </div>
                                  </TooltipTrigger>
                                  <TooltipContent className="max-w-xs border-slate-700 bg-slate-950 text-xs text-slate-200">
                                    {rule.description}
                                  </TooltipContent>
                                </Tooltip>
                                <div className="text-[11px] text-slate-400">
                                  Base {rule.initialValue} • {cost} pts/pt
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
                                    setStats((prev) => ({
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
                                    setStats((prev) => ({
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
                                    setStats((prev) => ({
                                      ...prev,
                                      [key]: current + 5,
                                    }))
                                  }
                                >
                                  +5
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                {/* Form Action Buttons */}
                <div className="flex items-center justify-end gap-3 border-t border-slate-800 pt-4">
                  {editingPlayer && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setEditingPlayer(null);
                        setPlayerName("");
                        setSelectedPositionNumber(1);
                        setStats(getBaseStats());
                      }}
                    >
                      Cancel Edit
                    </Button>
                  )}

                  <Button type="button" variant="outline" onClick={() => setStats(getBaseStats())}>
                    Reset Attributes
                  </Button>

                  <Button type="submit" disabled={isSaving}>
                    {isSaving
                      ? "Saving..."
                      : editingPlayer
                        ? "Save Changes"
                        : `Confirm ${currentStatus === "active" ? "Active" : "Youth"} Player (${players.length + 1}/${TOTAL_INITIAL_SQUAD_SIZE})`}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        )}

        {/* Review Roster & Final Lock-In Panel */}
        <Card className="border-slate-800 bg-slate-900 text-slate-100">
          <CardHeader className="flex flex-col gap-4 border-b border-slate-800 pb-4 md:flex-row md:items-center md:justify-between">
            <div>
              <CardTitle className="text-xl font-bold">
                Squad Review ({players.length} / {TOTAL_INITIAL_SQUAD_SIZE})
              </CardTitle>
              <CardDescription className="text-slate-400">
                You may edit any player before finalizing. Once acknowledged, initial creation is
                permanently locked.
              </CardDescription>
            </div>

            {isSquadFull && (
              <Button
                type="button"
                disabled={isFinalizing || editingPlayer !== null}
                onClick={() => {
                  void handleFinalizeSquad();
                }}
                className="bg-emerald-600 text-white hover:bg-emerald-500"
              >
                {isFinalizing ? "Locking Squad..." : "Lock 35 Players & Proceed to Team Chemistry"}
              </Button>
            )}
          </CardHeader>

          <CardContent className="pt-4">
            {players.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-400">
                No players created yet. Define Active Player #1 above to begin.
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {players.map((p, idx) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-slate-100">
                        #{idx + 1} {p.name}
                      </div>
                      <div className="mt-0.5 text-slate-400">
                        <span
                          className={p.status === "active" ? "text-emerald-400" : "text-amber-400"}
                        >
                          {p.status === "active" ? "Active" : "Youth"}
                        </span>{" "}
                        • {p.positionGroup} • Age {p.age} • {p.availableTrainingPoints} pts left
                      </div>
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs"
                      onClick={() => startEditingPlayer(p)}
                    >
                      Edit
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
