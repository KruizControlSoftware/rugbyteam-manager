import { FloatingNotice, ServerConfirmation } from "@/components/ui/notice";
import { clubScope } from "@/lib/manager-data";
import { assertServiceResult } from "@/lib/manager-data";
import { BackToTop } from "@/components/BackToTop";
import { PriorityLabel, RatingValue } from "@/components/ui/rating";
import { playerAttributePriority } from "@/lib/roster";
import { useOnboardingGuard } from "@/lib/use-onboarding-guard";
import { ValidatedField } from "@/components/ui/validated-field";
import { RecoveryDialog } from "@/components/RecoveryDialog";
import { squadRecovery } from "@/lib/squad-sync";
import type { SquadRecovery } from "@/lib/squad-sync";
import { createSquadDraftWriter, lockSquad, squadDraftSource } from "@/lib/squad-draft";
import { OnboardingLogout } from "@/components/OnboardingLogout";
import { OnboardingLockDialog } from "@/components/OnboardingLockDialog";
import { PlayerTooltip } from "@/components/SquadPlayerAttributes";
import { PlayerName, PlayerQuality } from "@/components/PlayerName";
import { Pencil, X } from "lucide-react";
import { z } from "zod";
import { needsPlayerSaveConfirmation } from "@/lib/new-player";
import { readDraft, saveDraft } from "@/lib/onboarding-draft";
import { useEffect, useEffectEvent, useState, useRef, useMemo } from "react";
import { generateSquad, loadSquadEditor, onboardingPlayers } from "@/routes/-onboarding";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import {
  CreatePlayerInputSchema,
  HEIGHT_LABELS,
  MAX_ACTIVE_PLAYERS,
  MAX_YOUTH_PLAYERS,
  PLAYER_ATTRIBUTE_RULES,
  PLAYER_STATUS_LABELS,
  STARTING_POSITIONS,
  TOTAL_INITIAL_SQUAD_SIZE,
  TrainableAttributeKeySchema,
  buildTemplateStats,
  generatePlayerName,
  getBaseStats,
  calculateInitialPointsSpent,
  calculatePlayerQuality,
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
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { TextHint, Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const heightHints = [
  "Set this player’s height to Short. This costs no training points and refunds any points already spent on height. A short player costs less training points, but has some disadvantages in for example the line-out.",
  "Set this player’s height to Medium. This costs 50 training points in total and refunds any points spent above that amount. A medium-height player has more reach in for instance the line-out than a short player.",
  "Set this player’s height to Tall. This costs 100 training points in total and refunds any points spent above that amount. A tall player has more reach in for instance the line-out than a medium-height player.",
  "Set this player’s height to Huge. This costs 150 training points in total and gives the player the greatest reach in for instance the line-out.",
] as const;

const saveButtonColors = "bg-blue-600 text-white hover:bg-blue-600";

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

function getPositionGroupForNumber(posNumber: StartingPositionNumber): PositionGroup {
  const found = STARTING_POSITIONS.find((p) => p.number === posNumber);
  return found ? found.unit : "Front Row";
}

export const Route = createFileRoute("/_authenticated/onboarding-squad")({
  gcTime: 0,
  loader: {
    staleReloadMode: "blocking",
    handler: async ({ context: { profile: rawProfile } }) => {
      const { players: clubPlayers, savedDraft } = await loadSquadEditor(rawProfile);
      return {
        profile: {
          id: String(rawProfile.id),
          createdAt: rawProfile.createdAt,
          teamName: String(rawProfile.teamName),
          savedDraft,
        },
        players: onboardingPlayers(clubPlayers),
      };
    },
  },
  component: function ClubEditor() {
    const { profile } = Route.useLoaderData();
    return <OnboardingSquadWizard key={clubScope(profile)} />;
  },
});

export { buildTemplateStats };

export function playerTemplate(player: VirtualPlayer) {
  const candidates = STARTING_POSITIONS.filter((p) => p.unit === player.positionGroup);
  const saved = candidates.find((p) => p.number === player.templatePosition);
  if (saved) {
    return saved.number;
  }
  // Older players only stored their group. Never guess between identical templates.
  const matches = candidates.filter((p) => {
    const expected = buildTemplateStats(p.number, player.status, player.age);
    return TrainableAttributeKeySchema.options.every((key) => expected[key] === player[key]);
  });
  return matches.length === 1 ? (matches[0]?.number ?? null) : null;
}

// Older saves lack the flag. Allow extra points allocated after applying a template.
function matchesLegacyTemplate(
  stats: TrainableStats,
  position: number | null,
  status: PlayerStatus,
  age: number,
) {
  const selected = STARTING_POSITIONS.find((p) => p.number === position);
  if (!selected) {
    return false;
  }
  const expected = buildTemplateStats(selected.number, status, age);
  return TrainableAttributeKeySchema.options.every((key) => stats[key] >= expected[key]);
}

function usedTemplate(player: VirtualPlayer, position: number | null) {
  return (
    player.templateApplied ?? matchesLegacyTemplate(player, position, player.status, player.age)
  );
}

const playerFields = z.object({
  name: z.string().max(30),
  age: z.number().int(),
  position: z.number().int().nullable(),
  templateApplied: z.boolean().optional(),
  stats: z.record(z.string(), z.number()),
});

const draftSchema = playerFields.extend({
  savedAt: z.number().optional(),
  count: z.number().int(),
  editingId: z.string().nullable(),
  exactTemplate: z.boolean().optional(),
  pendingPlayer: playerFields.optional(),
});

export function restorePlayerDraft(
  key: string,
  players: Array<VirtualPlayer>,
  nextStatus: PlayerStatus,
  savedDraft: string | null = null,
) {
  const source = squadDraftSource(key, savedDraft);
  let draft: z.infer<typeof draftSchema> | undefined;
  if (source) {
    try {
      draft = draftSchema.safeParse(JSON.parse(source)).data;
    } catch {
      return;
    }
  } else if (savedDraft === null) {
    // Older versions cached every open editor, including already synced edits.
    // Only an unfinished new player may be recovered without a server draft.
    const legacy = readDraft(key, draftSchema);
    if (legacy?.editingId === null) {
      draft = legacy;
    }
  }
  if (
    !draft ||
    draft.count !== players.length ||
    (draft.editingId !== null && savedDraft === null)
  ) {
    return;
  }
  const editing = players.find((p) => p.id === draft.editingId) ?? null;
  const selected = editing && !draft.exactTemplate ? playerTemplate(editing) : draft.position;
  const position = STARTING_POSITIONS.find((p) => p.number === selected);
  if (
    (!position && !(editing && selected === null)) ||
    (draft.editingId !== null && (!editing || draft.age !== editing.age))
  ) {
    return;
  }
  const fields = validatePlayerFields(
    draft,
    editing?.status ?? nextStatus,
    position?.unit ?? editing?.positionGroup,
  );
  if (!fields) {
    return;
  }
  const pending = draft.pendingPlayer;
  const pendingPosition = STARTING_POSITIONS.find((p) => p.number === pending?.position);
  const pendingFields =
    editing && pending && pendingPosition
      ? validatePlayerFields(pending, nextStatus, pendingPosition.unit)
      : undefined;
  return {
    editing,
    ...fields,
    position: position?.number ?? null,
    source,
    pendingPlayer:
      pendingFields && pendingPosition
        ? { ...pendingFields, position: pendingPosition.number }
        : undefined,
  };
}

function validatePlayerFields(
  draft: z.infer<typeof playerFields>,
  status: PlayerStatus,
  group: PositionGroup | undefined,
) {
  const result = CreatePlayerInputSchema.safeParse({
    ...draft.stats,
    age: draft.age,
    status,
    positionGroup: group,
    // Validate the allocation independently of the unfinished name, which may be too short to save.
    name: "Draft",
  });
  if (!result.success) {
    return;
  }
  const {
    age,
    status: _status,
    positionGroup: _group,
    name: _name,
    templatePosition: _template,
    templateApplied: _applied,
    ...stats
  } = result.data;
  return {
    age,
    name: draft.name,
    stats,
    templateApplied:
      draft.templateApplied ?? matchesLegacyTemplate(stats, draft.position, status, age),
  };
}

function focusSquadSection(id: "squad-review" | "player-editor") {
  const section = document.getElementById(id);
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ block: "start" });
}

const reviewColors = {
  Starters: "text-green-400",
  Replacement: "text-blue-400",
  Youth: "text-orange-400",
};

export function squadReviewRows(players: ReadonlyArray<VirtualPlayer>) {
  const assigned = players.filter(
    (p) =>
      p.status === "active" && p.lineupSlot !== null && p.lineupSlot <= STARTING_POSITIONS.length,
  );
  const openSlots = Math.max(0, STARTING_POSITIONS.length - assigned.length);
  const provisional = players
    .filter((p) => p.status === "active" && p.lineupSlot === null)
    .slice(0, openSlots);
  const starters = new Set([...assigned, ...provisional]);
  return players.map((player) => {
    const role =
      player.status === "youth" ? "Youth" : starters.has(player) ? "Starters" : "Replacement";
    const number = playerTemplate(player);
    const templateApplied = usedTemplate(player, number);
    const position = templateApplied
      ? (STARTING_POSITIONS.find((p) => p.number === number)?.label ?? player.positionGroup)
      : "Custom Setting";
    return {
      player,
      role,
      position,
      template: { templateApplied, templatePosition: number },
    } as const;
  });
}

function OnboardingSquadWizard() {
  const { profile, players } = Route.useLoaderData();
  const navigate = useNavigate();
  const router = useRouter();

  const reviewRows = useMemo(() => squadReviewRows(players), [players]);
  const activePlayers = players.filter((p) => p.status === "active");
  const youthPlayers = players.filter((p) => p.status === "youth");
  const isSquadFull =
    activePlayers.length >= MAX_ACTIVE_PLAYERS && youthPlayers.length >= MAX_YOUTH_PLAYERS;

  const nextStatus: PlayerStatus = activePlayers.length < MAX_ACTIVE_PLAYERS ? "active" : "youth";

  const draftKey = clubScope(profile) + "squad";
  const [draft] = useState(() =>
    restorePlayerDraft(draftKey, players, nextStatus, profile.savedDraft),
  );
  const [pendingPlayer, setPendingPlayer] = useState(draft?.pendingPlayer);
  const [editingPlayer, setEditingPlayer] = useState<VirtualPlayer | null>(draft?.editing ?? null);
  const squadNames = new Set(players.map((player) => player.name));
  const [playerName, setPlayerName] = useState(() => draft?.name ?? generatePlayerName(squadNames));
  const [rolledAge, setRolledAge] = useState<number>(() =>
    draft && !draft.editing
      ? draft.age
      : (pendingPlayer?.age ?? generateRandomPlayerAge(nextStatus)),
  );
  const [templateApplied, setTemplateApplied] = useState(draft?.templateApplied ?? false);
  const [stats, setStats] = useState<TrainableStats>(() => draft?.stats ?? getBaseStats());
  const [selectedPositionNumber, setSelectedPositionNumber] =
    useState<StartingPositionNumber | null>(draft ? draft.position : 1);
  const [savingPlayer, setSavingPlayer] = useState(false);
  const [generation, setGeneration] = useState<"saving" | "loading" | null>(null);
  const isSaving = savingPlayer || generation !== null;
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);
  const cancelEditButtonRef = useRef<HTMLButtonElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const confirmSaveButtonRef = useRef<HTMLButtonElement>(null);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const canRequestLock = isSquadFull && !editingPlayer && !isSaving && !isFinalizing;
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const currentStatus: PlayerStatus = editingPlayer ? editingPlayer.status : nextStatus;
  const currentAge = editingPlayer ? editingPlayer.age : rolledAge;
  const draftTemplate = { templateApplied, templatePosition: selectedPositionNumber };
  const draftQuality = calculatePlayerQuality({ ...stats, ...draftTemplate });
  const totalPool = getInitialTrainingPointsPool(currentStatus, currentAge);
  const pointsSpent = calculateInitialPointsSpent(stats);
  const remainingPoints = totalPool - pointsSpent;
  const currentPositionGroup =
    selectedPositionNumber === null
      ? editingPlayer?.positionGroup
      : getPositionGroupForNumber(selectedPositionNumber);
  const parsedName = CreatePlayerInputSchema.shape.name.safeParse(playerName);
  const nameError = parsedName.error?.issues[0]?.message;
  const positionMissing = selectedPositionNumber === null || !currentPositionGroup;
  const canSavePlayer = !isSaving && parsedName.success && !positionMissing;

  const [writer, setWriter] = useState(() =>
    createSquadDraftWriter(profile.id, draftKey, profile.savedDraft),
  );
  const [syncedSnapshot, setSyncedSnapshot] = useState<string>();
  const [recovery, setRecovery] = useState<SquadRecovery>();
  const [retrying, setRetrying] = useState(false);
  const lastDraft = useRef<{ snapshot: string; value: string | null } | null>(null);
  const fields = {
    count: players.length,
    editingId: editingPlayer?.id ?? null,
    name: playerName,
    age: currentAge,
    position: selectedPositionNumber,
    templateApplied,
    stats,
    pendingPlayer,
  };
  const guard = useOnboardingGuard(
    profile.id,
    "/onboarding-squad",
    isSaving || isFinalizing || Boolean(recovery),
    players.length,
  );
  const snapshot = JSON.stringify(fields);
  // Only stamp a new draft when the serialized editor state changes.
  const serializeDraft = useEffectEvent(() =>
    JSON.stringify({ savedAt: Date.now(), exactTemplate: true, ...fields }),
  );
  useEffect(() => {
    if (isSaving || isFinalizing || recovery || guard.stale) {
      return;
    }
    if (lastDraft.current?.snapshot !== snapshot) {
      // Reopening an unchanged editor must not publish a new revision merely
      // because validation reordered its fields or filled in defaults.
      const restored = lastDraft.current === null ? draft?.source : null;
      const value = isSquadFull && !editingPlayer ? null : (restored ?? serializeDraft());
      lastDraft.current = { snapshot, value };
    }
    const { value } = lastDraft.current;
    writer.stage(value);
    let active = true;
    function flush() {
      void writer.flush().then(
        () => {
          if (active) {
            setSyncedSnapshot(snapshot);
          }
        },
        (error: unknown) => {
          if (active) {
            setConfirmSaveOpen(false);
            setRecovery(squadRecovery(error, "draft"));
          }
        },
      );
    }
    // Establish a server draft on opening an edit, and clear it immediately on cancellation.
    const immediate = value === null || (editingPlayer && writer.acknowledged() === null);
    const timer = immediate ? undefined : setTimeout(flush, 400);
    if (immediate) {
      flush();
    }
    function onVisibility() {
      if (document.hidden) {
        flush();
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [
    snapshot,
    writer,
    isSaving,
    isFinalizing,
    guard.stale,
    recovery,
    draft,
    isSquadFull,
    editingPlayer,
  ]);

  function finishEditingPlayer() {
    setErrorMsg(null);
    setEditingPlayer(null);
    setPlayerName(pendingPlayer?.name ?? generatePlayerName(squadNames));
    setSelectedPositionNumber(pendingPlayer?.position ?? 1);
    setTemplateApplied(pendingPlayer?.templateApplied ?? false);
    setStats(pendingPlayer?.stats ?? getBaseStats());
    setPendingPlayer(undefined);
  }

  function startEditingPlayer(player: VirtualPlayer) {
    setErrorMsg(null);
    if (!editingPlayer && !isSquadFull && selectedPositionNumber !== null) {
      setPendingPlayer({
        name: playerName,
        age: rolledAge,
        position: selectedPositionNumber,
        templateApplied,
        stats,
      });
    }
    setEditingPlayer(player);
    requestAnimationFrame(() => focusSquadSection("player-editor"));
    setPlayerName(player.name);
    const position = playerTemplate(player);
    setSelectedPositionNumber(position);
    setTemplateApplied(usedTemplate(player, position));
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
    if (selectedPositionNumber === null) {
      return;
    }
    setTemplateApplied(true);
    setStats(buildTemplateStats(selectedPositionNumber, currentStatus, currentAge));
  }

  async function handleSavePlayer(confirmed = false) {
    if (!canSavePlayer) {
      return;
    }
    if (!confirmed && needsPlayerSaveConfirmation(editingPlayer !== null, pointsSpent, totalPool)) {
      setConfirmSaveOpen(true);
      return;
    }
    const trimmedName = parsedName.data;

    setErrorMsg(null);
    setSavingPlayer(true);
    let saved = false;

    try {
      if (!(await guard.check())) {
        return;
      }
      const client = await loadAmplifyDataClient();
      const expectedDraft = await writer.flushRequiredDraft();
      const { data: validated, errors } = await client.mutations.createCustomPlayer({
        expectedCount: players.length,
        expectedDraft,
        managerProfileId: profile.id,
        playerId: editingPlayer?.id,
        name: trimmedName,
        status: currentStatus,
        positionGroup: currentPositionGroup,
        templatePosition: selectedPositionNumber,
        templateApplied,
        age: currentAge,
        ...stats,
      });

      assertServiceResult(errors, "Invalid player attributes.", !!validated);

      saved = true;
      if (editingPlayer) {
        finishEditingPlayer();
      } else {
        saveDraft(draftKey, null);
        const nextActiveCount =
          currentStatus === "active" ? activePlayers.length + 1 : activePlayers.length;
        const upcomingStatus: PlayerStatus =
          nextActiveCount < MAX_ACTIVE_PLAYERS ? "active" : "youth";
        setRolledAge(generateRandomPlayerAge(upcomingStatus));
        setPlayerName(generatePlayerName(new Set([...squadNames, trimmedName])));
        setSelectedPositionNumber(1);
        setTemplateApplied(false);
        setStats(getBaseStats());
      }
      await router.invalidate();
      setRecovery(undefined);
    } catch (error) {
      const problem = saved ? { sync: "reload" as const } : squadRecovery(error, "save");
      setRecovery(problem);
      if (!problem) {
        setErrorMsg(error instanceof Error ? error.message : "Failed to save player.");
      }
    } finally {
      setSavingPlayer(false);
    }
  }

  async function handleGenerateAll() {
    if (players.length || isSaving || editingPlayer) {
      return;
    }
    setErrorMsg(null);
    setGeneration("saving");
    let generated = false;
    try {
      if (!(await guard.check())) {
        return;
      }
      const expectedDraft = await writer.flushRequiredDraft();
      await generateSquad(profile.id, expectedDraft);
      generated = true;
      // The transaction cleared the starting draft. Subsequent edits start from an empty draft.
      saveDraft(draftKey, null);
      setWriter(createSquadDraftWriter(profile.id, draftKey, null));
      setGeneration("loading");
      // The player index can briefly lag behind the transaction. Retry only the read.
      for (const delay of [0, 250, 750, 1500]) {
        if (delay) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, delay);
          });
        }
        await router.invalidate();
        const match = router.state.matches.find((row) => row.routeId === Route.id);
        if (!match) {
          return;
        }
        if (match.loaderData?.players.length === TOTAL_INITIAL_SQUAD_SIZE) {
          setRecovery(undefined);
          requestAnimationFrame(() => focusSquadSection("squad-review"));
          return;
        }
      }
      setRecovery({ sync: "reload" });
    } catch (error) {
      setRecovery(generated ? { sync: "reload" } : squadRecovery(error, "generate"));
    } finally {
      setGeneration(null);
    }
  }

  async function handleFinalizeSquad() {
    if (!canRequestLock) {
      return;
    }
    setIsFinalizing(true);
    setErrorMsg(null);
    let locked = false;

    try {
      if (!(await guard.check())) {
        return;
      }
      await writer.flush();
      await lockSquad(profile.id);
      locked = true;

      saveDraft(draftKey, null);
      await navigate({ replace: true, to: "/onboarding-chemistry" });
    } catch (error) {
      setRecovery(locked ? { sync: "reload" } : squadRecovery(error, "lock"));
    } finally {
      setIsFinalizing(false);
    }
  }

  async function retrySync() {
    if (recovery?.sync !== "connection" || retrying) {
      return;
    }
    setRetrying(true);
    try {
      switch (recovery.operation) {
        case "save":
          await handleSavePlayer(true);
          break;
        case "generate":
          await handleGenerateAll();
          break;
        case "lock":
          await handleFinalizeSquad();
          break;
        case "draft":
          await writer.flush();
          setSyncedSnapshot(snapshot);
          setRecovery(undefined);
          break;
      }
    } catch (error) {
      setRecovery(squadRecovery(error, recovery.operation));
    } finally {
      setRetrying(false);
    }
  }

  const showEditorForm = !isSquadFull || editingPlayer !== null;
  const draftStatus = recovery
    ? { label: "Draft not synced", color: "text-amber-300" }
    : syncedSnapshot !== snapshot
      ? { label: "Saving draft…", color: "text-sky-300 italic" }
      : { label: "Draft saved", color: "font-semibold text-green-400" };
  const sortedPositions = [...STARTING_POSITIONS].sort((a, b) => a.number - b.number);

  useEffect(() => {
    if (!showEditorForm || recovery) {
      return;
    }

    // A mouse click can leave focus on a stepper or Apply Template. Keep Enter
    // available for saving, but respect buttons deliberately focused with Tab.
    let pointerTarget: EventTarget | null = null;
    function rememberPointer(event: PointerEvent) {
      pointerTarget = event.target;
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Enter") {
        pointerTarget = null;
        if (event.key !== "Escape") {
          return;
        }
      }
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        document.querySelector('[role="dialog"], [role="listbox"]')
      ) {
        return;
      }
      if (event.key === "Escape") {
        const cancel = cancelEditButtonRef.current;
        if (cancel && !cancel.disabled && !event.repeat) {
          event.preventDefault();
          cancel.click();
        }
        return;
      }
      const save = saveButtonRef.current;
      const target = document.activeElement;
      if (
        !save ||
        !target ||
        (target !== document.body && !save.closest('[data-slot="card"]')?.contains(target)) ||
        target.closest('select, textarea, a, [contenteditable], [role="combobox"]') ||
        (target.matches("button") && target !== save && target !== pointerTarget)
      ) {
        return;
      }

      // Suppress the name input's implicit submission so one press saves at most once.
      event.preventDefault();
      if (event.repeat || save.disabled) {
        return;
      }
      const rect = save.getBoundingClientRect();
      if (
        rect.height > 0 &&
        rect.width > 0 &&
        rect.bottom > 0 &&
        rect.top < window.innerHeight &&
        rect.right > 0 &&
        rect.left < window.innerWidth
      ) {
        save.click();
      }
    }

    document.addEventListener("pointerdown", rememberPointer);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", rememberPointer);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showEditorForm, recovery]);

  if (guard.stale) {
    return <RecoveryDialog sync="conflict" />;
  }
  return (
    <div
      {...guard.events}
      className="min-h-screen min-h-dvh select-none px-3 py-3 text-slate-100 sm:px-4 sm:py-4"
    >
      <ServerConfirmation
        action={
          isFinalizing
            ? "Locking squad"
            : generation === "saving"
              ? "Generating squad"
              : savingPlayer
                ? "Saving player"
                : undefined
        }
      />
      <div className="pointer-events-none fixed inset-x-3 top-3 z-40 mx-auto max-w-lg space-y-2">
        {recovery && (
          <RecoveryDialog
            sync={recovery.sync}
            retrying={retrying}
            onRetry={retrySync}
            message={
              recovery.sync === "connection" && recovery.operation === "lock"
                ? "The connection was interrupted while locking your squad.\n\nOnce reconnected, click Retry to complete the permanent lock and proceed to Team Skills."
                : undefined
            }
          />
        )}
        {errorMsg && <FloatingNotice message={errorMsg} onDismiss={() => setErrorMsg(null)} />}
      </div>
      <div className="mx-auto max-w-6xl space-y-3">
        <Card className="gap-3 border-slate-800 py-3">
          <CardHeader className="flex flex-col gap-2 px-3 sm:px-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <CardTitle
                id="squad-setup"
                tabIndex={-1}
                className="wrap-anywhere text-lg font-bold focus-visible:outline-sky-300 sm:text-xl"
              >
                {profile.teamName} — Initial Squad Setup
              </CardTitle>
              <CardDescription className="text-slate-400">
                Create {MAX_ACTIVE_PLAYERS} {PLAYER_STATUS_LABELS.active} players, then{" "}
                {MAX_YOUTH_PLAYERS} youth players. Review your squad before locking it.
              </CardDescription>
            </div>

            <div className="flex w-full shrink-0 flex-wrap items-center justify-end gap-1.5 text-xs sm:gap-2 lg:w-auto">
              {players.length === 0 || generation ? (
                <Button
                  aria-description="Automatically generate your entire squad. All players will have used up 90% of their available training points. After that you can review and edit each individual player before locking the initial values of their attributes."
                  type="button"
                  size="sm"
                  className="h-10 min-w-0 shrink whitespace-normal bg-green-700 px-2 text-xs leading-tight text-white hover:bg-green-700 sm:h-9 sm:px-3 sm:text-sm"
                  disabled={isSaving}
                  aria-busy={generation !== null}
                  onClick={() => void handleGenerateAll()}
                >
                  {generation === "loading"
                    ? "Loading…"
                    : generation
                      ? "Generating…"
                      : "Generate All"}
                </Button>
              ) : (
                showEditorForm && (
                  <button
                    aria-description={
                      'Scroll down to "Squad Review" to see the players you’ve created so far.'
                    }
                    type="button"
                    className="min-w-0 rounded-md px-1 py-2 text-xs sm:px-2 sm:text-sm font-semibold text-sky-300 underline underline-offset-4 hover:ring-2 hover:ring-sky-300"
                    onClick={() => focusSquadSection("squad-review")}
                  >
                    View squad ↓
                  </button>
                )
              )}
              <div className="flex shrink-0 flex-col items-center rounded-lg sm:flex-row border border-emerald-500/30 bg-emerald-950/40 px-1.5 py-1 sm:gap-2 sm:px-2.5">
                <div className="text-slate-400">{PLAYER_STATUS_LABELS.active}</div>
                <div className="text-sm sm:text-base font-bold text-emerald-300">
                  {activePlayers.length} / {MAX_ACTIVE_PLAYERS}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-center rounded-lg sm:flex-row border border-amber-500/30 bg-amber-950/40 px-1.5 py-1 sm:gap-2 sm:px-2.5">
                <div className="text-slate-400">Youth</div>
                <div className="text-sm sm:text-base font-bold text-amber-300">
                  {youthPlayers.length} / {MAX_YOUTH_PLAYERS}
                </div>
              </div>
              <OnboardingLogout beforeLogout={() => writer.flush()} />
            </div>
          </CardHeader>
        </Card>

        {showEditorForm && (
          <Card className="gap-3 border-slate-800 py-3">
            <CardHeader className="flex flex-col gap-3 border-b border-slate-800 px-3 sm:px-4 md:flex-row md:items-center md:justify-between [.border-b]:pb-3">
              <div>
                <CardTitle
                  id="player-editor"
                  tabIndex={-1}
                  className="scroll-mt-4 wrap-anywhere text-lg font-bold focus-visible:outline-sky-300"
                >
                  {editingPlayer ? (
                    <>
                      Editing:{" "}
                      <PlayerName
                        player={{ name: editingPlayer.name, ...stats, ...draftTemplate }}
                      />
                    </>
                  ) : currentStatus === "active" ? (
                    `Define Player #${activePlayers.length + 1} of ${MAX_ACTIVE_PLAYERS}`
                  ) : (
                    `Define Youth Player #${youthPlayers.length + 1} of ${MAX_YOUTH_PLAYERS}`
                  )}
                </CardTitle>
                <CardDescription className="text-slate-400">
                  Status:{" "}
                  <strong
                    className={`uppercase ${currentStatus === "youth" ? reviewColors.Youth : "text-sky-400"}`}
                  >
                    {PLAYER_STATUS_LABELS[currentStatus]}
                  </strong>
                  {templateApplied && !positionMissing && (
                    <>
                      {" "}
                      • Group: <strong className="text-emerald-400">{currentPositionGroup}</strong>
                    </>
                  )}
                </CardDescription>
              </div>

              <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
                <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto sm:flex-nowrap">
                  <Select
                    disabled={isSaving}
                    value={selectedPositionNumber === null ? "" : String(selectedPositionNumber)}
                    onValueChange={(val) => {
                      const num = Number(val);
                      const found = STARTING_POSITIONS.find((p) => p.number === num);
                      if (found) {
                        if (found.number !== selectedPositionNumber) {
                          setTemplateApplied(false);
                        }
                        setSelectedPositionNumber(found.number);
                      }
                    }}
                  >
                    <div className="w-full min-w-0 sm:w-52">
                      <ValidatedField
                        errorId="wizard-position-error"
                        message={positionMissing ? "Choose a position to save changes." : undefined}
                      >
                        <SelectTrigger
                          aria-description="Choose the position this player will specialise in. You can then apply the position’s template to assign 90% of the player's training points to attributes that matter for this position. After that you can still tweak the attributes yourself."
                          aria-label="Player position"
                          className="h-9 w-full min-w-0 border-slate-700 bg-slate-950 text-xs"
                        >
                          <SelectValue placeholder="Select position" />
                        </SelectTrigger>
                      </ValidatedField>
                    </div>
                    <SelectContent className="select-none">
                      {sortedPositions.map((pos) => (
                        <SelectItem key={pos.number} value={String(pos.number)} className="text-xs">
                          {pos.number}. {pos.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <Button
                    aria-description="Replace the player’s current attribute settings with the selected position’s template. It allocates 90% of the player’s training points to the attributes that matter for this position. You can still adjust them afterwards."
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={isSaving || selectedPositionNumber === null}
                    onClick={handleApplyTemplate}
                  >
                    Apply Template
                  </Button>
                </div>

                <div className="rounded-lg border border-slate-700 bg-card-deep px-4 py-1.5 text-right">
                  <div className="text-2xs uppercase tracking-wider text-slate-400">
                    Available Points
                  </div>
                  <div className="text-lg font-bold tabular-nums text-emerald-400">
                    {remainingPoints.toLocaleString()} / {totalPool.toLocaleString()}
                  </div>
                </div>
              </div>
            </CardHeader>

            <CardContent className="px-3 sm:px-4">
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSavePlayer();
                }}
                className="space-y-4"
              >
                <div className="grid gap-3 md:grid-cols-2 md:gap-5">
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 gap-y-1.5">
                    <div className="min-w-0">
                      <Label htmlFor="wizard-player-name" className="flex-wrap gap-x-1 gap-y-0.5">
                        Player Name <span className="text-xs text-slate-400">(3–30 chars)</span>
                      </Label>
                    </div>
                    <Label htmlFor="wizard-player-age" className="whitespace-nowrap">
                      Rolled Age
                    </Label>
                    <div className="flex min-w-0 items-center">
                      <div className="grid min-w-0 max-w-full grow shrink-0 grid-cols-[minmax(0,1fr)] *:col-start-1 *:row-start-1">
                        {/* Measure the entered name with the input's font and padding. */}
                        <span
                          aria-hidden="true"
                          className="invisible overflow-hidden border px-3 text-base whitespace-pre md:text-sm"
                        >
                          {playerName || "Enter player name"}
                        </span>
                        <ValidatedField message={nameError} errorId="wizard-name-error">
                          <Input
                            aria-description="Enter a name for this player using 3–30 characters or use the automatically generated name."
                            id="wizard-player-name"
                            size={1}
                            disabled={isSaving}
                            minLength={3}
                            maxLength={30}
                            placeholder="Enter player name"
                            value={playerName}
                            className="select-text"
                            onChange={(e) => setPlayerName(e.target.value)}
                          />
                        </ValidatedField>
                      </div>
                      <PlayerQuality value={draftQuality} />
                    </div>
                    <output
                      id="wizard-player-age"
                      className="flex h-9 items-center justify-center rounded-md border border-sky-400/40 bg-sky-400/10 text-lg font-bold tabular-nums text-sky-200"
                    >
                      {currentAge}
                    </output>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Label className="underline decoration-slate-600 decoration-dotted underline-offset-4">
                            {PLAYER_ATTRIBUTE_RULES.height.label}
                          </Label>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs select-none border-slate-700 bg-slate-950 text-xs text-slate-200">
                          <span className="font-tooltip-description">
                            {PLAYER_ATTRIBUTE_RULES.height.description}
                          </span>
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
                            aria-description={heightHints[tier]}
                            key={tier}
                            type="button"
                            size="sm"
                            variant={isSelected ? "default" : "outline"}
                            aria-pressed={isSelected}
                            tabIndex={isSelected ? -1 : undefined}
                            disabled={isSaving || (!isSelected && !canAfford)}
                            onClick={() => setStats((prev) => ({ ...prev, height: tier }))}
                            className="px-1 text-xs"
                          >
                            {HEIGHT_LABELS[tier]}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Attribute Steppers */}
                <div className="grid gap-3 min-[920px]:grid-cols-3">
                  {STAT_GROUPS.map((group) => (
                    <div
                      key={group.category}
                      className="space-y-2 rounded-lg border border-slate-800 bg-card-deep p-3"
                    >
                      <h3 className="text-sm font-semibold uppercase tracking-wider text-sky-400">
                        {group.category}
                      </h3>

                      <div className="space-y-2">
                        {group.keys.map((key) => {
                          const rule = PLAYER_ATTRIBUTE_RULES[key];
                          const cost = rule.pointCost ?? 0;
                          const current = stats[key];
                          const canDecrease = current > rule.initialValue;
                          const canIncrease = current < rule.max && remainingPoints >= cost;
                          const canIncreaseFive =
                            current + 5 <= rule.max && remainingPoints >= cost * 5;

                          return (
                            <div
                              key={key}
                              className="flex flex-col gap-2 min-[320px]:flex-row min-[320px]:items-center min-[320px]:justify-between"
                            >
                              <div>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <div className="inline-block text-sm font-medium text-slate-200 underline decoration-slate-600 decoration-dotted underline-offset-4">
                                      {rule.label}
                                    </div>
                                  </TooltipTrigger>
                                  <TooltipContent className="max-w-xs select-none border-slate-700 bg-slate-950 text-xs text-slate-200">
                                    <span className="font-tooltip-description">
                                      {rule.description}
                                    </span>{" "}
                                    <PriorityLabel
                                      priority={playerAttributePriority(draftTemplate, key)}
                                    />
                                  </TooltipContent>
                                </Tooltip>
                                <div className="text-2xs text-slate-400">
                                  Base{" "}
                                  <RatingValue
                                    player={draftTemplate}
                                    value={rule.initialValue}
                                    attribute={key}
                                  />{" "}
                                  • {cost} pts/pt
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5">
                                <Button
                                  aria-description="Decrease this attribute by 1 and refund the training points spent on that increase. The number of training points refunded is shown underneath the attribute name."
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-7 w-7 p-0"
                                  aria-label={`Decrease ${rule.label} by 1`}
                                  disabled={isSaving || !canDecrease}
                                  onClick={() =>
                                    setStats((prev) => ({
                                      ...prev,
                                      [key]: current - 1,
                                    }))
                                  }
                                >
                                  -
                                </Button>
                                <RatingValue
                                  player={draftTemplate}
                                  value={current}
                                  attribute={key}
                                  className="w-8 text-center text-sm tabular-nums"
                                />
                                <Button
                                  aria-description="Increase this attribute by 1 using the player’s available training points. The number of training points required is shown underneath the attribute name."
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-7 w-7 p-0"
                                  aria-label={`Increase ${rule.label} by 1`}
                                  disabled={isSaving || !canIncrease}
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
                                  aria-description="Increase this attribute by 5 using the player’s available training points. The training point cost per attribute point increase is mentioned underneath the attribute name"
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  className="h-7 px-1.5 text-2xs"
                                  aria-label={`Increase ${rule.label} by 5`}
                                  disabled={isSaving || !canIncreaseFive}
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
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3 sm:gap-3 md:grid md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                  <Button
                    aria-description="Remove the applied template, reset all attributes to their starting values and refund all training points spent on this player."
                    type="button"
                    variant="outline"
                    className="justify-self-start px-2 text-xs sm:px-4 sm:text-sm"
                    disabled={isSaving || (!templateApplied && pointsSpent === 0)}
                    onClick={() => {
                      setTemplateApplied(false);
                      setStats(getBaseStats());
                    }}
                  >
                    Reset Attributes
                  </Button>

                  <span
                    role="status"
                    className="order-first w-full text-center text-xs text-slate-400 md:order-none md:w-auto"
                  >
                    <span
                      key={draftStatus.label}
                      className={`draft-status-message ${draftStatus.color}`}
                    >
                      {draftStatus.label}
                    </span>
                  </span>

                  <div className="ml-auto flex items-center gap-1.5 sm:gap-3">
                    {editingPlayer && (
                      <TextHint text="Cancel edit (Esc)">
                        <Button
                          ref={cancelEditButtonRef}
                          type="button"
                          aria-keyshortcuts="Escape"

                          className="bg-red-700 px-2 text-xs text-white hover:bg-red-700 sm:px-4 sm:text-sm"
                          disabled={isSaving}
                          onClick={finishEditingPlayer}
                        >
                          <X aria-hidden="true" className="hidden sm:block" />
                          Cancel Edit
                        </Button>
                      </TextHint>
                    )}
                    <Button
                      aria-description={
                        !editingPlayer && currentStatus !== "active"
                          ? "Save the changes you’ve made to this youth player's attributes. You can still edit this player's attributes until you lock your squad: To edit, scroll down to the Squad Review, find this youth player's card and click on it."
                          : "Save the changes you’ve made to this player's attributes. You can still edit this player's attributes until you lock your squad: To edit, scroll down to the Squad Review, find this player's card and click on it."
                      }
                      ref={saveButtonRef}
                      type="submit"
                      aria-keyshortcuts="Enter"
                      className={`px-2 text-xs sm:px-4 sm:text-sm ${saveButtonColors}`}
                      disabled={!canSavePlayer}
                    >
                      {savingPlayer
                        ? "Saving..."
                        : editingPlayer
                          ? "Save Changes"
                          : `${currentStatus === "active" ? "Save Player" : "Save Youth"} (${players.length + 1}/${TOTAL_INITIAL_SQUAD_SIZE})`}
                    </Button>
                  </div>
                </div>
              </form>

              <Dialog open={confirmSaveOpen} onOpenChange={setConfirmSaveOpen}>
                <DialogContent
                  showCloseButton={false}
                  className="max-h-[90dvh] select-none overflow-y-auto border-slate-700 bg-slate-900 p-5 text-slate-100 sm:max-w-md"
                  onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    confirmSaveButtonRef.current?.focus();
                  }}
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    saveButtonRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <DialogHeader>
                    <DialogTitle>Please Confirm</DialogTitle>
                    <DialogDescription className="leading-relaxed text-slate-300">
                      You have spent far less training points than are at your disposal to improve
                      this player. Do you still want to proceed?
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter>
                    <DialogClose asChild>
                      <Button
                        aria-description="Postpone saving this player to make further changes to this player's attributes or to be able to undo the unsaved changes you have made thus far."
                        type="button"
                        variant="outline"
                      >
                        Cancel
                      </Button>
                    </DialogClose>
                    <Button
                      aria-description="Save this player with the current attributes. You can spend any remaining training points on this player until you lock your squad. To select this player again for editing, scoll down to Squad Review, locate this player's card and click on it."
                      ref={confirmSaveButtonRef}
                      type="button"
                      className={saveButtonColors}
                      disabled={!confirmSaveOpen || !canSavePlayer}
                      onKeyDown={(event) => {
                        // Holding Enter to open the dialog must never confirm it.
                        if (event.key === "Enter" && event.repeat) {
                          event.preventDefault();
                        }
                      }}
                      onClick={() => {
                        setConfirmSaveOpen(false);
                        void handleSavePlayer(true);
                      }}
                    >
                      Save Player
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </CardContent>
          </Card>
        )}

        {/* Review Roster & Final Lock-In Panel */}
        <Card className="gap-3 border-slate-800 py-3">
          <CardHeader className="flex flex-col gap-3 border-b border-slate-800 px-3 sm:px-4 md:flex-row md:items-center md:justify-between [.border-b]:pb-3">
            <div>
              <CardTitle
                id="squad-review"
                tabIndex={-1}
                className="scroll-mt-4 wrap-anywhere text-lg font-bold focus-visible:outline-sky-300"
              >
                Squad Review ({players.length} / {TOTAL_INITIAL_SQUAD_SIZE})
              </CardTitle>
              <CardDescription className="text-slate-400">
                Select a player to edit. Locking is permanent.
              </CardDescription>
            </div>

            {isSquadFull && (
              <OnboardingLockDialog
                hints={{
                  trigger:
                    "Opens the confirmation dialog that asks if you want to lock your squad and proceed to the next phase of the onboardig: Team Skills. In the confirmation dialog you can still cancel and return to the player editor to continue tweaking your players initial values. Important: Any unspent training points can be used to increase your team skills.",
                  acknowledgement:
                    'Tick this checkbox to enable the "Lock Permanently" button. This is a precaution, because after you have clicked on lock permanently, the initial attributes of your players will become locked for manual editing. After that only training drills or playing matches can improve a player\'s attributes.',
                  cancel:
                    "Close this dialog and return to the player editor without locking your squad. Your changes will stay in place so you can spend (more of) the remaining training points to improve one or more of your players. Scroll down to the Squad Review and watch for any points left underneath the players' names, then click on that player.",
                  confirm:
                    "Permanently lock your players’ initial attributes and proceed to the next onboarding phase: Team Skills. Any unspent trainings points can there be used to increase your team skills. You’ll no longer be able to edit any of your player's attributes manually.",
                }}
                triggerLabel={
                  isFinalizing ? "Locking Squad..." : "Lock 35 Players & Proceed to Team Skills"
                }
                className="w-full whitespace-normal text-center leading-tight bg-emerald-600 text-white hover:bg-emerald-500 md:w-auto"
                disabled={!canRequestLock}
                acknowledgement="I am satisfied with my current squad line-up."
                onLock={handleFinalizeSquad}
              >
                There is no way going back: By proceeding you will permanently lock the posibility
                of changing your player&apos;s attributes via this editor.{"\n\n"}
                After this your player&apos;s attributes can only be influenced indirectly via
                training or matches.
                {"\n\n"}Do you still want to proceed? Then first click on the checkbox to activate
                the &apos;Lock&apos;-button.
              </OnboardingLockDialog>
            )}
          </CardHeader>

          <CardContent className="px-3 sm:px-4">
            {players.length === 0 ? (
              <p className="py-2 text-center text-sm text-slate-400">
                No players created yet. Define Player #1 above to begin.
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {reviewRows.map(({ player: p, role, position, template }, idx) => (
                  <PlayerTooltip
                    hint="Click this card to edit this player’s name or attributes. Editing a player manually in this way remains possible until you lock your squad."
                    key={p.id}
                    player={{ ...p, ...template }}
                  >
                    <button
                      type="button"
                      disabled={isSaving || isFinalizing}
                      onClick={() => startEditingPlayer(p)}
                      className="flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-700 bg-card-deep p-3 text-left text-xs transition-colors hover:border-sky-300 hover:bg-card-raised focus-visible:border-sky-300 focus-visible:outline-2 focus-visible:outline-sky-300 disabled:cursor-default disabled:opacity-50"
                    >
                      <span className="min-w-0 flex-1">
                        <span
                          className={`font-name block wrap-anywhere font-semibold ${reviewColors[role]}`}
                        >
                          <span className="sr-only">Edit {role} </span>#{idx + 1}{" "}
                          <PlayerName player={{ ...p, ...template }} />
                        </span>
                        <span className="mt-0.5 block font-sans text-pretty leading-5 text-slate-300">
                          {position} • {HEIGHT_LABELS[p.height]} •{" "}
                          <span className="whitespace-nowrap">Age {p.age}</span> •{" "}
                          <span className="whitespace-nowrap">
                            {p.availableTrainingPoints} pts left
                          </span>
                        </span>
                      </span>
                      <Pencil aria-hidden="true" className="size-4 shrink-0 text-sky-300" />
                    </button>
                  </PlayerTooltip>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      <BackToTop focusId="squad-setup" />
    </div>
  );
}
