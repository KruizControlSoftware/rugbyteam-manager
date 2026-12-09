import { useState } from "react";
import { useForm } from "@tanstack/react-form";
import { client } from "@/lib/amplify";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  CreatePlayerInputSchema,
  HEIGHT_LABELS,
  INITIAL_TRAINING_POINTS_POOL,
  PLAYER_ATTRIBUTE_RULES,
  calculateInitialPointsSpent,
} from "@rugbyteam-manager/schemas";
import type { CreatePlayerInput, TrainableAttributeKey } from "@rugbyteam-manager/schemas";

interface CreatePlayerFormProps {
  managerProfileId: string;
  onPlayerCreated?: () => void;
}

const NUMERIC_STAT_GROUPS: ReadonlyArray<{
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

const DEFAULT_PLAYER_VALUES: CreatePlayerInput = {
  name: "",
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

export function CreatePlayerForm({ managerProfileId, onPlayerCreated }: CreatePlayerFormProps) {
  const [serverError, setServerError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const form = useForm({
    defaultValues: DEFAULT_PLAYER_VALUES,
    validators: {
      onSubmit: CreatePlayerInputSchema,
    },
    onSubmit: async ({ value }) => {
      setServerError(null);
      setSuccessMessage(null);

      try {
        // 1. Validate & compute full 19-attribute player via serverless Lambda
        const { data: validatedPlayer, errors } = await client.mutations.createCustomPlayer({
          managerProfileId,
          name: value.name.trim(),
          constitution: value.constitution,
          height: value.height,
          strength: value.strength,
          speed: value.speed,
          agility: value.agility,
          stamina: value.stamina,
          handling: value.handling,
          tackling: value.tackling,
          rucking: value.rucking,
          kicking: value.kicking,
          vision: value.vision,
          composure: value.composure,
          discipline: value.discipline,
        });

        if (errors?.length || !validatedPlayer) {
          throw new Error(errors?.[0]?.message ?? "Invalid player attributes.");
        }

        // 2. Persist the player to DynamoDB
        const { errors: createErrors } = await client.models.Player.create({
          managerProfileId,
          name: String(validatedPlayer.name),
          age: Number(validatedPlayer.age),
          constitution: Number(validatedPlayer.constitution),
          height: Number(validatedPlayer.height),
          strength: Number(validatedPlayer.strength),
          speed: Number(validatedPlayer.speed),
          agility: Number(validatedPlayer.agility),
          stamina: Number(validatedPlayer.stamina),
          handling: Number(validatedPlayer.handling),
          tackling: Number(validatedPlayer.tackling),
          rucking: Number(validatedPlayer.rucking),
          kicking: Number(validatedPlayer.kicking),
          vision: Number(validatedPlayer.vision),
          composure: Number(validatedPlayer.composure),
          discipline: Number(validatedPlayer.discipline),
          aggression: Number(validatedPlayer.aggression),
          energy: Number(validatedPlayer.energy),
          morale: Number(validatedPlayer.morale),
          availableTrainingPoints: Number(validatedPlayer.availableTrainingPoints),
        });

        if (createErrors?.length) {
          throw new Error(createErrors[0]?.message ?? "Could not save player to squad.");
        }

        form.reset();
        setSuccessMessage(
          `Signed ${String(validatedPlayer.name)} (${Number(validatedPlayer.availableTrainingPoints)} training pts remaining).`,
        );
        onPlayerCreated?.();
      } catch (error) {
        setServerError(error instanceof Error ? error.message : "Failed to create player.");
      }
    },
  });

  return (
    <Card className="border-slate-800 bg-slate-900 text-slate-100">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <CardTitle className="text-xl font-bold">Recruit Academy Prospect</CardTitle>
          <CardDescription className="text-slate-400">
            Allocate up to {INITIAL_TRAINING_POINTS_POOL.toLocaleString()} training points across
            physical, technical, and mental attributes.
          </CardDescription>
        </div>

        {/* Live 5,000-Point Pool Counter */}
        <form.Subscribe selector={(state) => state.values}>
          {(values) => {
            const spent = calculateInitialPointsSpent(values);
            const remaining = INITIAL_TRAINING_POINTS_POOL - spent;

            return (
              <div className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-right">
                <div className="text-xs uppercase tracking-wider text-slate-400">
                  Available Training Points
                </div>
                <div
                  className={`text-xl font-bold tabular-nums ${
                    remaining === 0
                      ? "text-amber-400"
                      : remaining < 250
                        ? "text-sky-400"
                        : "text-emerald-400"
                  }`}
                >
                  {remaining.toLocaleString()} / {INITIAL_TRAINING_POINTS_POOL.toLocaleString()}
                </div>
              </div>
            );
          }}
        </form.Subscribe>
      </CardHeader>

      <CardContent className="pt-6">
        {serverError && (
          <div className="mb-4 rounded-md border border-red-500/40 bg-red-950/50 p-3 text-sm text-red-300">
            {serverError}
          </div>
        )}

        {successMessage && (
          <div className="mb-4 rounded-md border border-emerald-500/40 bg-emerald-950/50 p-3 text-sm text-emerald-300">
            {successMessage}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void form.handleSubmit();
          }}
          className="space-y-6"
        >
          {/* Top Row: Player Name + Height Tier Selector */}
          <div className="grid gap-6 md:grid-cols-2">
            <form.Field name="name">
              {(field) => (
                <div className="space-y-1.5">
                  <Label htmlFor="player-name">Player Name (Max 30 chars)</Label>
                  <Input
                    id="player-name"
                    maxLength={30}
                    placeholder="e.g., Daan van der Berg"
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                  {field.state.meta.errors[0] && (
                    <p className="text-xs text-red-400">
                      {String(field.state.meta.errors[0].message ?? field.state.meta.errors[0])}
                    </p>
                  )}
                </div>
              )}
            </form.Field>

            <form.Subscribe selector={(state) => state.values}>
              {(values) => {
                const remaining =
                  INITIAL_TRAINING_POINTS_POOL - calculateInitialPointsSpent(values);
                const heightRule = PLAYER_ATTRIBUTE_RULES.height;
                const heightCost = heightRule.pointCost ?? 50;

                return (
                  <form.Field name="height">
                    {(field) => (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <Label>Height Tier</Label>
                          <span className="text-xs text-slate-400">{heightCost} pts / tier</span>
                        </div>
                        <div className="grid grid-cols-4 gap-2">
                          {([0, 1, 2, 3] as const).map((tier) => {
                            const delta = tier - field.state.value;
                            const extraCost = delta * heightCost;
                            const isSelected = field.state.value === tier;
                            const canAfford = extraCost <= remaining;

                            return (
                              <Button
                                key={tier}
                                type="button"
                                variant={isSelected ? "default" : "outline"}
                                size="sm"
                                disabled={!isSelected && !canAfford}
                                onClick={() => field.handleChange(tier)}
                                className="text-xs"
                              >
                                {HEIGHT_LABELS[tier]}
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </form.Field>
                );
              }}
            </form.Subscribe>
          </div>

          {/* Locked Starting Attributes Summary */}
          <div className="flex flex-wrap gap-4 rounded-lg border border-slate-800 bg-slate-950/60 px-4 py-2.5 text-xs text-slate-300">
            <span>
              Starting Age: <strong className="text-slate-100">15</strong>
            </span>
            <span>
              Aggression: <strong className="text-slate-100">75</strong>
            </span>
            <span>
              Energy: <strong className="text-slate-100">100%</strong>
            </span>
            <span>
              Morale: <strong className="text-slate-100">0</strong>
            </span>
          </div>

          {/* Attribute Categories with Interactive Steppers */}
          <form.Subscribe selector={(state) => state.values}>
            {(values) => {
              const remaining = INITIAL_TRAINING_POINTS_POOL - calculateInitialPointsSpent(values);

              return (
                <div className="grid gap-6 md:grid-cols-3">
                  {NUMERIC_STAT_GROUPS.map((group) => (
                    <div
                      key={group.category}
                      className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/40 p-4"
                    >
                      <h3 className="text-sm font-semibold tracking-wide text-sky-400">
                        {group.category}
                      </h3>

                      <div className="space-y-3">
                        {group.keys.map((key) => {
                          const rule = PLAYER_ATTRIBUTE_RULES[key];
                          const cost = rule.pointCost ?? 0;

                          return (
                            <form.Field key={key} name={key}>
                              {(field) => {
                                const current = field.state.value;
                                const canDecrease = current > rule.initialValue;
                                const canIncrease = current < rule.max && remaining >= cost;
                                const canIncreaseFive =
                                  current + 5 <= rule.max && remaining >= cost * 5;

                                return (
                                  <div className="flex items-center justify-between gap-2">
                                    <div>
                                      <div className="text-sm font-medium text-slate-100">
                                        {rule.label}
                                      </div>
                                      <div className="text-[11px] text-slate-400">
                                        Base {rule.initialValue} • {cost} pts/pt
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-1">
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-7 w-7 p-0"
                                        disabled={!canDecrease}
                                        onClick={() => field.handleChange(current - 1)}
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
                                        onClick={() => field.handleChange(current + 1)}
                                      >
                                        +
                                      </Button>

                                      <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        className="h-7 px-1.5 text-[11px]"
                                        disabled={!canIncreaseFive}
                                        onClick={() => field.handleChange(current + 5)}
                                      >
                                        +5
                                      </Button>
                                    </div>
                                  </div>
                                );
                              }}
                            </form.Field>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              );
            }}
          </form.Subscribe>

          {/* Footer Actions: Reset & Submit */}
          <div className="flex items-center justify-end gap-3 border-t border-slate-800 pt-4">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setServerError(null);
                setSuccessMessage(null);
                form.reset();
              }}
            >
              Reset Points
            </Button>

            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? "Signing Prospect..." : "Sign Player to Squad"}
                </Button>
              )}
            </form.Subscribe>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
