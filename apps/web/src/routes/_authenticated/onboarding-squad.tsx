import { createDraftWriter, lockSquad } from "@/lib/squad-draft";
import { OnboardingLogout } from "@/components/OnboardingLogout";
import { SquadPlayerAttributes } from "@/components/SquadPlayerAttributes";
import { Pencil, X } from "lucide-react";
import { z } from "zod";
import {
  generatePlayerName,
  needsPlayerSaveConfirmation,
  newPlayerTemplateBudget,
} from "@/lib/new-player";
import { readDraft, saveDraft } from "@/lib/onboarding-draft";
import { useEffect, useState, useRef, useMemo } from "react";
import { loadOnboardingPlayers } from "@/routes/-onboarding";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import {
  CreatePlayerInputSchema,
  HEIGHT_LABELS,
  MAX_ACTIVE_PLAYERS,
  MAX_YOUTH_PLAYERS,
  PLAYER_ATTRIBUTE_RULES,
  PLAYER_STATUS_LABELS,
  PositionGroupSchema,
  STARTING_POSITIONS,
  TOTAL_INITIAL_SQUAD_SIZE,
  TrainableAttributeKeySchema,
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
  DialogTrigger,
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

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
  loader: {
    staleReloadMode: "blocking",
    handler: async ({ context: { profile: rawProfile } }) => {
      const clubPlayers = await loadOnboardingPlayers(rawProfile.id);
      // Indexed reads have no guaranteed creation order. Keep review numbers stable.
      clubPlayers.sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
      );
      const players: Array<VirtualPlayer> = clubPlayers.map((p) => {
        const parsedGroup = PositionGroupSchema.safeParse(p.positionGroup);
        return VirtualPlayerSchema.parse({
          id: String(p.id),
          name: String(p.name),
          status: p.status === "youth" ? "youth" : "active",
          positionGroup: parsedGroup.success ? parsedGroup.data : "Front Row",
          templateApplied: typeof p.templateApplied === "boolean" ? p.templateApplied : null,
          templatePosition: typeof p.templatePosition === "number" ? p.templatePosition : null,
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
          savedDraft:
            typeof rawProfile.onboardingPlayerDraft === "string"
              ? rawProfile.onboardingPlayerDraft
              : null,
        },
        players,
      };
    },
  },
  component: OnboardingSquadWizard,
});

export function buildTemplateStats(
  position: StartingPositionNumber,
  status: PlayerStatus,
  age: number,
) {
  const pool = getInitialTrainingPointsPool(status, age);
  return applyPositionPriorityTemplate(getBaseStats(), position, newPlayerTemplateBudget(pool));
}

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
  const local = readDraft(key, draftSchema);
  let remote;
  if (savedDraft) {
    try {
      remote = draftSchema.safeParse(JSON.parse(savedDraft)).data;
    } catch {
      // Ignore malformed remote data and try the local draft.
    }
  }
  const draft =
    remote?.count === players.length &&
    (local?.count !== players.length || (remote.savedAt ?? 0) >= (local.savedAt ?? 0))
      ? remote
      : local;
  if (!draft || draft.count !== players.length) {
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
    savedAt: draft.savedAt,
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

export function shouldShowBackToTop(
  {
    scrollTop,
    scrollHeight,
    clientHeight,
  }: Pick<Element, "scrollTop" | "scrollHeight" | "clientHeight">,
  smallScreen: boolean,
) {
  const maxScroll = scrollHeight - clientHeight;
  // Scroll offsets can be fractional even though the two heights are rounded.
  return (
    maxScroll > 0 &&
    scrollTop > 0 &&
    (scrollTop >= maxScroll - 1 || (smallScreen && scrollTop >= clientHeight))
  );
}

function SquadBackToTop() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const smallScreen = window.matchMedia("(width < 40rem)");
    function updateVisibility() {
      setVisible(shouldShowBackToTop(document.documentElement, smallScreen.matches));
    }

    const observer = new ResizeObserver(updateVisibility);
    observer.observe(document.body);
    window.addEventListener("scroll", updateVisibility, { passive: true });
    window.addEventListener("resize", updateVisibility);
    updateVisibility();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", updateVisibility);
      window.removeEventListener("resize", updateVisibility);
    };
  }, []);

  if (!visible) {
    return null;
  }

  return (
    <button
      type="button"
      aria-label="Back to top"
      title="Back to top"
      className="fixed bottom-[env(safe-area-inset-bottom,0px)] left-1/2 z-20 grid h-12 w-24 -translate-x-1/2 cursor-pointer place-items-center rounded-xl opacity-20 transition-opacity hover:opacity-75 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-neutral-300 active:opacity-100"
      onClick={() => {
        document.getElementById("squad-setup")?.focus({ preventScroll: true });
        window.scrollTo({
          top: 0,
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "instant"
            : "smooth",
        });
      }}
    >
      <svg aria-hidden="true" viewBox="0 0 96 36" className="w-full drop-shadow-[0_2px_2px_#0009]">
        <path
          d="M3 20 48 2 93 20H63V33H33V20Z"
          className="fill-neutral-300 stroke-neutral-950"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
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
    const position = usedTemplate(player, number)
      ? (STARTING_POSITIONS.find((p) => p.number === number)?.label ?? player.positionGroup)
      : "Custom Setting";
    return { player, role, position } as const;
  });
}

function ValidationTooltip({ id, message }: { id: string; message: string }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 4000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <span
      role="alert"
      id={id}
      hidden={!visible}
      className="pointer-events-none absolute bottom-full left-0 z-20 mb-1.5 w-max max-w-full rounded-md bg-red-700 px-2.5 py-0.5 text-xs font-medium text-white shadow-lg after:absolute after:top-full after:left-4 after:border-[4px] after:border-transparent after:border-t-red-700"
    >
      {message}
    </span>
  );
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

  const draftKey = "rugby:squad:" + profile.id;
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
  const [isSaving, setIsSaving] = useState(false);
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);
  const cancelEditButtonRef = useRef<HTMLButtonElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const confirmSaveButtonRef = useRef<HTMLButtonElement>(null);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [lockDialog, setLockDialog] = useState<"closed" | "open" | "checked">("closed");
  const cancelLockRef = useRef<HTMLButtonElement>(null);
  const canRequestLock = isSquadFull && !editingPlayer && !isSaving && !isFinalizing;
  const canConfirmLock = canRequestLock && lockDialog === "checked";
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const currentStatus: PlayerStatus = editingPlayer ? editingPlayer.status : nextStatus;
  const currentAge = editingPlayer ? editingPlayer.age : rolledAge;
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

  const [writer] = useState(() => createDraftWriter(profile.id, profile.savedDraft));
  const [syncStatus, setSyncStatus] = useState<{
    snapshot: string;
    failed: boolean;
    dismissed?: boolean;
  }>();
  const lastDraft = useRef<{ snapshot: string; savedAt: number } | null>(null);
  const snapshot = JSON.stringify({
    count: players.length,
    editingId: editingPlayer?.id ?? null,
    name: playerName,
    age: currentAge,
    position: selectedPositionNumber,
    templateApplied,
    stats,
    pendingPlayer,
  });
  useEffect(() => {
    if (isSaving || isFinalizing) {
      return;
    }
    if (lastDraft.current?.snapshot !== snapshot) {
      const savedAt = lastDraft.current === null && draft?.savedAt ? draft.savedAt : Date.now();
      lastDraft.current = { snapshot, savedAt };
    }
    const value =
      isSquadFull && !editingPlayer
        ? null
        : {
            savedAt: lastDraft.current.savedAt,
            count: players.length,
            editingId: editingPlayer?.id ?? null,
            name: playerName,
            age: currentAge,
            exactTemplate: true,
            position: selectedPositionNumber,
            templateApplied,
            stats,
            pendingPlayer,
          };
    saveDraft(draftKey, value);
    writer.stage(value ? JSON.stringify(value) : null);
    let active = true;
    function flush() {
      void writer.flush().then(
        () => {
          if (active) {
            setSyncStatus({ snapshot, failed: false });
          }
        },
        () => {
          if (active) {
            setSyncStatus({ snapshot, failed: true });
          }
        },
      );
    }
    const timer = setTimeout(flush, 400);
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
    draftKey,
    writer,
    isSaving,
    isFinalizing,
    draft,
    isSquadFull,
    editingPlayer,
    players.length,
    playerName,
    currentAge,
    selectedPositionNumber,
    templateApplied,
    stats,
    pendingPlayer,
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
    setIsSaving(true);

    try {
      const client = await loadAmplifyDataClient();
      const { data: validated, errors } = await client.mutations.createCustomPlayer({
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

      if (errors?.length || !validated) {
        throw new Error(errors?.[0]?.message ?? "Invalid player attributes.");
      }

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
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Failed to save player.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleFinalizeSquad() {
    if (!canConfirmLock) {
      return;
    }
    setLockDialog("closed");
    setIsFinalizing(true);
    setErrorMsg(null);

    try {
      await writer.flush();
      await lockSquad(profile.id);

      saveDraft(draftKey, null);
      await navigate({ replace: true, to: "/onboarding-chemistry" });
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Failed to lock squad.");
    } finally {
      setIsFinalizing(false);
    }
  }

  const showEditorForm = !isSquadFull || editingPlayer !== null;
  const draftStatus =
    syncStatus?.snapshot !== snapshot
      ? { label: "Saving draft…", color: "text-sky-300 italic" }
      : syncStatus.failed
        ? { label: "Draft not synced", color: "text-amber-300" }
        : { label: "Draft saved", color: "font-semibold text-green-400" };
  const sortedPositions = [...STARTING_POSITIONS].sort((a, b) => a.number - b.number);

  useEffect(() => {
    if (!showEditorForm) {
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
  }, [showEditorForm]);

  return (
    <div className="min-h-screen min-h-dvh select-none bg-slate-950 px-3 py-3 text-slate-100 sm:px-4 sm:py-4">
      <div className="pointer-events-none fixed inset-x-3 top-3 z-40 mx-auto max-w-lg space-y-2">
        {syncStatus?.failed && syncStatus.snapshot === snapshot && !syncStatus.dismissed && (
          <div
            role="alert"
            className="pointer-events-auto flex items-start gap-2 rounded-md border border-amber-500 bg-amber-950 p-3 text-sm text-amber-100 shadow-lg"
          >
            <span>
              {showEditorForm
                ? "Draft sync failed. Another tab may have changed this player. Check your connection and reload before continuing in another tab."
                : "All 35 players are saved, but the draft could not be cleared. Reload to check for changes before locking the squad."}
            </span>
            <button
              type="button"
              className="p-1"
              aria-label="Dismiss draft warning"
              onClick={() => setSyncStatus({ ...syncStatus, dismissed: true })}
            >
              <X className="size-4" />
            </button>
          </div>
        )}
        {errorMsg && (
          <div
            role="alert"
            className="pointer-events-auto flex items-start gap-2 rounded-md border border-red-500 bg-red-950 p-3 text-sm text-red-100 shadow-lg"
          >
            <span className="min-w-0 flex-1 wrap-anywhere">{errorMsg}</span>
            <button
              type="button"
              className="p-1"
              aria-label="Dismiss error"
              onClick={() => setErrorMsg(null)}
            >
              <X className="size-4" />
            </button>
          </div>
        )}
      </div>
      <div className="mx-auto max-w-6xl space-y-3">
        <Card className="gap-3 border-slate-800 bg-slate-900 py-3 text-slate-100">
          <CardHeader className="flex flex-col gap-2 px-3 sm:px-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <CardTitle
                id="squad-setup"
                tabIndex={-1}
                className="text-lg font-bold focus-visible:outline-sky-300 sm:text-xl"
              >
                {profile.teamName} — Initial Squad Setup
              </CardTitle>
              <CardDescription className="text-slate-400">
                Create {MAX_ACTIVE_PLAYERS} {PLAYER_STATUS_LABELS.active} players, then{" "}
                {MAX_YOUTH_PLAYERS} youth players. Review your squad before locking it.
              </CardDescription>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 text-xs sm:gap-2">
              {showEditorForm && players.length > 0 && (
                <button
                  type="button"
                  className="min-w-0 rounded-md px-1 py-2 text-xs sm:px-2 sm:text-sm font-semibold text-sky-300 underline underline-offset-4 hover:ring-2 hover:ring-sky-300"
                  onClick={() => focusSquadSection("squad-review")}
                >
                  View squad ↓
                </button>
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
          <Card className="gap-3 border-slate-800 bg-slate-900 py-3 text-slate-100">
            <CardHeader className="flex flex-col gap-3 border-b border-slate-800 px-3 sm:px-4 md:flex-row md:items-center md:justify-between [.border-b]:pb-3">
              <div>
                <CardTitle
                  id="player-editor"
                  tabIndex={-1}
                  className="scroll-mt-4 text-lg font-bold focus-visible:outline-sky-300"
                >
                  {editingPlayer
                    ? `Editing: ${editingPlayer.name}`
                    : currentStatus === "active"
                      ? `Define Player #${activePlayers.length + 1} of ${MAX_ACTIVE_PLAYERS}`
                      : `Define Youth Player #${youthPlayers.length + 1} of ${MAX_YOUTH_PLAYERS}`}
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
                    <div className="relative w-full min-w-0 sm:w-52">
                      <SelectTrigger
                        aria-label="Player position"
                        aria-invalid={positionMissing}
                        aria-describedby={positionMissing ? "wizard-position-error" : undefined}
                        className="h-9 w-full min-w-0 border-slate-700 bg-slate-950 text-xs aria-invalid:border-red-500! aria-invalid:ring-red-500/30!"
                      >
                        <SelectValue placeholder="Select position" />
                      </SelectTrigger>
                      {positionMissing && (
                        <ValidationTooltip
                          id="wizard-position-error"
                          message="Choose a position to save changes."
                        />
                      )}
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
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={isSaving || selectedPositionNumber === null}
                    onClick={handleApplyTemplate}
                  >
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
                    <div className="relative min-w-0">
                      <Label htmlFor="wizard-player-name" className="flex-wrap gap-x-1 gap-y-0.5">
                        Player Name <span className="text-xs text-slate-400">(3–30 chars)</span>
                      </Label>
                      {nameError && (
                        <ValidationTooltip
                          key={nameError}
                          id="wizard-name-error"
                          message={nameError}
                        />
                      )}
                    </div>
                    <Label htmlFor="wizard-player-age" className="whitespace-nowrap">
                      Rolled Age
                    </Label>
                    <Input
                      id="wizard-player-name"
                      disabled={isSaving}
                      minLength={3}
                      maxLength={30}
                      placeholder="Enter player name"
                      value={playerName}
                      aria-invalid={!parsedName.success}
                      aria-describedby={nameError ? "wizard-name-error" : undefined}
                      className="select-text aria-invalid:border-red-500! aria-invalid:ring-red-500/30!"
                      onChange={(e) => setPlayerName(e.target.value)}
                    />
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
                          <Label className="cursor-help underline decoration-slate-600 decoration-dotted underline-offset-4">
                            {PLAYER_ATTRIBUTE_RULES.height.label}
                          </Label>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs select-none border-slate-700 bg-slate-950 text-xs text-slate-200">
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
                      className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/40 p-3"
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
                                    <div className="inline-block cursor-help text-sm font-medium text-slate-200 underline decoration-slate-600 decoration-dotted underline-offset-4">
                                      {rule.label}
                                    </div>
                                  </TooltipTrigger>
                                  <TooltipContent className="max-w-xs select-none border-slate-700 bg-slate-950 text-xs text-slate-200">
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
                                <span className="w-8 text-center text-sm font-bold tabular-nums">
                                  {current}
                                </span>
                                <Button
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
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  className="h-7 px-1.5 text-[11px]"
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
                      <Button
                        ref={cancelEditButtonRef}
                        type="button"
                        aria-keyshortcuts="Escape"
                        title="Cancel edit (Esc)"
                        className="bg-red-700 px-2 text-xs text-white hover:bg-red-700 sm:px-4 sm:text-sm"
                        disabled={isSaving}
                        onClick={finishEditingPlayer}
                      >
                        <X aria-hidden="true" className="hidden sm:block" />
                        Cancel Edit
                      </Button>
                    )}
                    <Button
                      ref={saveButtonRef}
                      type="submit"
                      aria-keyshortcuts="Enter"
                      className={`px-2 text-xs sm:px-4 sm:text-sm ${saveButtonColors}`}
                      disabled={!canSavePlayer}
                    >
                      {isSaving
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
                      <Button type="button" variant="outline">
                        Cancel
                      </Button>
                    </DialogClose>
                    <Button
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
        <Card className="gap-3 border-slate-800 bg-slate-900 py-3 text-slate-100">
          <CardHeader className="flex flex-col gap-3 border-b border-slate-800 px-3 sm:px-4 md:flex-row md:items-center md:justify-between [.border-b]:pb-3">
            <div>
              <CardTitle
                id="squad-review"
                tabIndex={-1}
                className="scroll-mt-4 text-lg font-bold focus-visible:outline-sky-300"
              >
                Squad Review ({players.length} / {TOTAL_INITIAL_SQUAD_SIZE})
              </CardTitle>
              <CardDescription className="text-slate-400">
                Select a player to edit. Locking is permanent.
              </CardDescription>
            </div>

            {isSquadFull && (
              <Dialog
                open={lockDialog !== "closed"}
                onOpenChange={(open) => setLockDialog(open ? "open" : "closed")}
              >
                <DialogTrigger asChild>
                  <Button
                    type="button"
                    disabled={!canRequestLock}
                    className="w-full whitespace-normal text-center leading-tight bg-emerald-600 text-white hover:bg-emerald-500 md:w-auto"
                  >
                    {isFinalizing
                      ? "Locking Squad..."
                      : "Lock 35 Players & Proceed to Team Chemistry"}
                  </Button>
                </DialogTrigger>
                <DialogContent
                  showCloseButton={false}
                  className="max-h-[90dvh] select-none overflow-y-auto border-slate-700 bg-slate-900 p-5 text-slate-100 sm:max-w-md"
                  onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    cancelLockRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <DialogHeader className="text-left">
                    <DialogTitle>Please Confirm</DialogTitle>
                    <DialogDescription className="whitespace-pre-line leading-relaxed text-slate-300">
                      There is no way going back: By proceeding you will permanently lock the
                      posibility of changing your player&apos;s attributes via this editor.{"\n\n"}
                      After this your player&apos;s attributes can only be influenced indirectly via
                      training or matches.
                      {"\n\n"}Do you still want to proceed? Then first click on the checkbox to
                      activate the &apos;Lock&apos;-button.
                    </DialogDescription>
                  </DialogHeader>
                  <Label className="cursor-pointer items-start gap-3 rounded-lg border border-slate-700 bg-slate-950/60 p-3 leading-5">
                    <input
                      type="checkbox"
                      className="size-5 shrink-0 cursor-pointer accent-sky-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
                      checked={lockDialog === "checked"}
                      onChange={(event) => setLockDialog(event.target.checked ? "checked" : "open")}
                    />
                    I am satisfied with my current squad line-up.
                  </Label>
                  <DialogFooter className="flex-col sm:flex-row">
                    <DialogClose asChild>
                      <Button ref={cancelLockRef} type="button" className={saveButtonColors}>
                        Cancel
                      </Button>
                    </DialogClose>
                    <Button
                      type="button"
                      className="bg-red-700 text-white hover:bg-red-700 disabled:bg-slate-700 disabled:text-slate-300 disabled:opacity-100"
                      disabled={!canConfirmLock}
                      onClick={() => void handleFinalizeSquad()}
                    >
                      Lock Permanently
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            )}
          </CardHeader>

          <CardContent className="px-3 sm:px-4">
            {players.length === 0 ? (
              <p className="py-2 text-center text-sm text-slate-400">
                No players created yet. Define Player #1 above to begin.
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {reviewRows.map(({ player: p, role, position }, idx) => (
                  <Tooltip key={p.id}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        disabled={isSaving || isFinalizing}
                        onClick={() => startEditingPlayer(p)}
                        className="flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-950/60 p-3 text-left text-xs transition-colors hover:border-sky-300 hover:bg-slate-800 focus-visible:border-sky-300 focus-visible:outline-2 focus-visible:outline-sky-300 disabled:cursor-default disabled:opacity-50"
                      >
                        <span className="min-w-0 flex-1">
                          <span
                            className={`block wrap-anywhere font-semibold ${reviewColors[role]}`}
                          >
                            <span className="sr-only">Edit {role} </span>#{idx + 1} {p.name}
                          </span>
                          <span className="mt-0.5 block text-pretty leading-5 text-slate-300">
                            {position} • {HEIGHT_LABELS[p.height]} •{" "}
                            <span className="whitespace-nowrap">Age {p.age}</span> •{" "}
                            <span className="whitespace-nowrap">
                              {p.availableTrainingPoints} pts left
                            </span>
                          </span>
                        </span>
                        <Pencil aria-hidden="true" className="size-4 shrink-0 text-sky-300" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent
                      sideOffset={6}
                      collisionPadding={8}
                      className="w-[min(18rem,calc(100vw-1rem))] select-none border border-slate-600 bg-slate-950 p-2.5 text-slate-100 shadow-xl"
                    >
                      <SquadPlayerAttributes player={p} />
                    </TooltipContent>
                  </Tooltip>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      <SquadBackToTop />
    </div>
  );
}
