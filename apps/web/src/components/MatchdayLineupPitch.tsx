import { assertServiceResult } from "@/lib/manager-data";
import { lineupToPublish } from "@/lib/lineup-publication";
import { useDashboardDraft } from "@/lib/use-dashboard-draft";
import { useLineupSave } from "./DashboardRefresh";
import { useRecoveryPending } from "./RecoveryProvider";
import { OfflineDraftReview } from "./OfflineDraftReview";
import { AutoAssignPreview } from "./AutoAssignPreview";
import {
  autoAssignAction,
  autoAssignLineup,
  autoAssignMessage,
  rosterPositionCode,
  rosterPositionOrder,
  rosterPositions,
  sameLineup,
} from "@/lib/roster";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { lineupDropHighlight, useLineupDrag } from "./useLineupDrag";
import { PlayerTooltip } from "./SquadPlayerAttributes";
import { LineupCandidate, LineupDragPreview, PlayerName, PlayerQuality } from "./PlayerName";
import { DisabledHint, FloatingNotice } from "./ui/notice";
import { TextHint } from "./ui/tooltip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { OnboardingLogout } from "./OnboardingLogout";
import { List, Map as MapIcon } from "lucide-react";
import { calculatePlayerQuality, STARTING_POSITIONS } from "@rugbyteam-manager/schemas";
import { DraftLineupSchema } from "@rugbyteam-manager/schemas/dashboard-drafts";
import type { VirtualPlayer } from "@rugbyteam-manager/schemas";
import type { DraftLineup } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

const positionsByNumber = rosterPositions("ALL");
const positionHint =
  "This dropdown lets you choose a player for this position, thereby removing any player currently in that position, or select “Unassigned” to clear this position.";
const autoAssignHint =
  "Keeps your saved starters and fills vacant positions with available A-side players. Save the lineup to make the changes permanent.";
const alreadyAssigned = "The lineup already matches the auto-assign effects completely.";

interface MatchdayLineupPitchProps {
  managerProfileId: string;
  players: ReadonlyArray<VirtualPlayer>;
  lineupRevision: number;
  lineupDraft?: string | null;
  onSaved?: () => Promise<void>;
  finishOnboarding?: (draft: string) => Promise<void>;
}

export function MatchdayLineupPitch({
  managerProfileId,
  players,
  lineupRevision,
  lineupDraft,
  onSaved,
  finishOnboarding,
}: MatchdayLineupPitchProps) {
  const activePlayers = useMemo(
    () =>
      players
        .filter((p) => p.status === "active")
        .sort((a, b) => rosterPositionOrder(a) - rosterPositionOrder(b)),
    [players],
  );

  const savedLineup = useMemo(() => {
    const slots: Record<number, string | null> = {};
    for (const pos of STARTING_POSITIONS) {
      slots[pos.number] = null;
    }
    for (const player of activePlayers) {
      if (player.lineupSlot && player.lineupSlot >= 1 && player.lineupSlot <= 15) {
        slots[player.lineupSlot] = player.id;
      }
    }
    const assigned = new Set(Object.values(slots));
    const bench = activePlayers
      .filter((player) => !assigned.has(player.id))
      .map((player) => player.id);
    return { starters: slots, replacementIds: bench };
  }, [activePlayers]);
  const { publication, isSaving } = useLineupSave();
  const [statusMessage, setStatusMessage] = useState<{
    message: string;
    success?: boolean;
    auto?: boolean;
  } | null>(null);
  const clearFeedback = useCallback(() => {
    setStatusMessage(null);
  }, []);
  const draft = useDashboardDraft(
    managerProfileId,
    "lineup",
    JSON.stringify(savedLineup),
    lineupDraft ?? null,
    { base: String(lineupRevision), publishing: publication.busy, onReplace: clearFeedback },
  );
  // Normalise old private drafts as well as manual moves. Ties retain creation order.
  const sortedLineup = useCallback(
    (value: DraftLineup) => {
      const bench = new Set(value.replacementIds);
      return {
        starters: value.starters,
        replacementIds: activePlayers.filter((p) => bench.has(p.id)).map((p) => p.id),
      };
    },
    [activePlayers],
  );
  const lineup = useMemo(
    () => sortedLineup(DraftLineupSchema.parse(JSON.parse(draft.value))),
    [draft.value, sortedLineup],
  );
  const { starters, replacementIds } = lineup;
  function setLineup(next: DraftLineup) {
    if (publication.busy()) {
      return;
    }
    draft.set(JSON.stringify(sortedLineup(next)));
    clearFeedback();
  }

  const [showList, setShowList] = useState(false);

  const playerById = useMemo(() => {
    const map = new Map<string, VirtualPlayer>();
    for (const p of activePlayers) {
      map.set(p.id, p);
    }
    return map;
  }, [activePlayers]);

  // Preview the draft role without changing the saved slots used for publication.
  const draftPlayers = useMemo(() => {
    const roles = new Map(positionsByNumber.map(({ number }) => [starters[number], number]));
    return new Map(
      activePlayers.map((player) => [
        player.id,
        { ...player, lineupSlot: roles.get(player.id) ?? null },
      ]),
    );
  }, [activePlayers, starters]);

  const replacements = useMemo(
    () => replacementIds.flatMap((id) => draftPlayers.get(id) ?? []),
    [draftPlayers, replacementIds],
  );

  const benchRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = benchRef.current;
    if (!list) {
      return;
    }
    const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-bench-row]"), (row) => ({
      name: row.firstElementChild!,
      stars: row.lastElementChild!,
      code: row.querySelector<HTMLElement>(".bench-position"),
    }));
    const update = () => {
      // Measure the text inside each slot even when its wrapper is collapsed.
      // The decision to scroll must never depend on the optional codes.
      const available = list.clientWidth;
      const widths = rows.map(({ name, stars, code }) => ({
        required: name.getBoundingClientRect().width + stars.getBoundingClientRect().width,
        optional: code?.firstElementChild?.getBoundingClientRect().width ?? 0,
      }));
      const scroll = widths.some(({ required }) => required > available + 0.5);
      rows.forEach(({ code }, i) => {
        const { required, optional } = widths[i];
        code?.toggleAttribute("data-collapsed", !scroll && required + optional > available);
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(list);
    for (const { name, stars, code } of rows) {
      observer.observe(name);
      observer.observe(stars);
      if (code?.firstElementChild) {
        observer.observe(code.firstElementChild);
      }
    }
    return () => observer.disconnect();
  }, [replacements]);

  function changeStarter(slot: number, playerId: string | null, input: "pitch" | "list") {
    const displaced = starters[slot];
    if (displaced === playerId) {
      return;
    }
    // Only a pitch drag may move a starter out of another position.
    if (
      playerId !== null &&
      (input === "list" ? !replacementIds.includes(playerId) : !playerById.has(playerId))
    ) {
      return;
    }
    const source = playerId === null ? null : draftPlayers.get(playerId)?.lineupSlot;
    const slots = { ...starters, [slot]: playerId };
    const bench = replacementIds.filter((id) => id !== playerId);
    if (source) {
      slots[source] = null;
    }
    if (displaced) {
      bench.push(displaced);
    }
    setLineup({ starters: slots, replacementIds: bench });
  }

  const proposed = useMemo(() => sortedLineup(autoAssignLineup(players)), [players, sortedLineup]);
  const action = autoAssignAction(lineup, savedLineup, proposed);
  const recoveryPending = useRecoveryPending();
  const autoAssignBlocked = isSaving || Boolean(draft.review) || recoveryPending;
  const pitchDragEnabled = !showList && !autoAssignBlocked;
  const drag = useLineupDrag(pitchDragEnabled, draft.value, (playerId, target) => {
    if (target === "bench") {
      const source = draftPlayers.get(playerId)?.lineupSlot;
      if (source) {
        changeStarter(source, null, "pitch");
      }
    } else {
      changeStarter(target, playerId, "pitch");
    }
  });
  const draggedPlayer = drag.playerId ? draftPlayers.get(drag.playerId) : undefined;
  const targetSlot = typeof drag.over === "number" ? drag.over : undefined;
  const occupantId = targetSlot === undefined ? null : starters[targetSlot];
  const dragging = drag.playerId !== null;
  const autoAssignDisabled = autoAssignBlocked || action === "unchanged";
  const [confirmation, setConfirmation] = useState<{
    value: string;
    revision: number;
    stored: typeof lineupDraft;
    proposed: DraftLineup;
  } | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const focusingCancelOnOpen = useRef(false);

  // A refresh or a recovery dialog invalidates consent to replace the earlier draft.
  if (
    confirmation &&
    (autoAssignBlocked ||
      confirmation.revision !== lineupRevision ||
      confirmation.stored !== lineupDraft ||
      confirmation.value !== draft.value ||
      !sameLineup(confirmation.proposed, proposed))
  ) {
    setConfirmation(null);
  }

  function requestAutoAssign(open: boolean) {
    if (!open) {
      setConfirmation(null);
      return;
    }
    if (autoAssignBlocked || publication.busy()) {
      return;
    }
    if (action === "confirm") {
      setConfirmation({
        value: draft.value,
        revision: lineupRevision,
        stored: lineupDraft,
        proposed,
      });
      return;
    }
    if (action === "unchanged") {
      setStatusMessage({ message: alreadyAssigned, auto: true });
      return;
    }
    applyAutoAssign();
  }

  function applyAutoAssign() {
    if (autoAssignBlocked || publication.busy() || (action === "confirm" && !confirmation)) {
      return;
    }
    setConfirmation(null);
    setLineup(proposed);
    const complete = activePlayers.length >= STARTING_POSITIONS.length;
    setStatusMessage({
      auto: true,
      success: complete,
      message: complete
        ? autoAssignMessage(lineup, proposed)
        : "Not enough A-side players to fill all 15 positions.",
    });
  }

  const changes = useMemo(() => lineupToPublish(lineup, playerById), [lineup, playerById]);
  const canPublish = changes !== null && !isSaving && !draft.review;

  function handleSaveLineup() {
    if (!canPublish || publication.busy()) {
      return;
    }
    clearFeedback();
    const assignments = JSON.stringify(changes);
    return publication.publish({
      flush: () => draft.flush(draft.value),
      async submit(expectedDraft) {
        if (finishOnboarding) {
          if (!expectedDraft) {
            throw new Error("Please reload to verify the lineup draft.");
          }
          await finishOnboarding(expectedDraft);
          return;
        }
        const client = await loadAmplifyDataClient();
        const { data, errors } = await client.mutations.saveManagerLineup({
          managerProfileId,
          expectedRevision: lineupRevision,
          expectedDraft,
          assignments,
        });
        assertServiceResult(errors, "Please reload to verify the saved lineup.", data === true);
      },
      finish(expectedDraft) {
        draft.finish({ draft: expectedDraft, value: draft.value });
        setStatusMessage({ message: "Lineup saved!", success: true });
      },
      refresh: onSaved,
      failure(error) {
        setStatusMessage({
          message: error instanceof Error ? error.message : "Failed to save lineup.",
        });
      },
    });
  }

  const assignedStarterCount = Object.values(starters).filter(Boolean).length;

  return (
    <Card className="min-w-0 border-slate-800">
      {draft.review && (
        <OfflineDraftReview
          title="Matchday Lineup"
          review={draft.review}
          resolve={draft.resolve}
          players={playerById}
        />
      )}
      <CardHeader className="flex flex-col gap-4 border-b border-slate-800 md:flex-row md:items-center md:justify-between">
        <div>
          <CardTitle className="text-xl font-bold">Matchday Lineup</CardTitle>
          <CardDescription className="text-slate-400">
            <span className="hidden lg:inline">
              Drag players onto the pitch or use the position list.{" "}
            </span>
            <span className="lg:hidden">Choose a player for each position. </span>
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          {draft.ignored && <FloatingNotice message="Squad changed. Outdated draft skipped." />}
          <span role="status" className="text-xs text-slate-300">
            {draft.pending ? "Saving draft…" : draft.dirty ? "Draft saved" : ""}
          </span>
          {draft.dirty && (
            <TextHint text="Will undo the changes to your lineup and restores it to your previous lineup.">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11"
                disabled={isSaving}
                onClick={() => {
                  draft.discard();
                  clearFeedback();
                }}
              >
                Discard Draft
              </Button>
            </TextHint>
          )}
          <div className="flex min-w-0 items-center justify-end gap-2">
            <TextHint
              text={
                showList
                  ? "Switches from position-list to pitch-view, without changing the lineup."
                  : "Switches from pitch-view to position-list, without changing the lineup."
              }
            >
              <Button
                type="button"
                variant="outline"
                disabled={isSaving}
                className="hidden min-h-11 min-w-44 border-blue-500 bg-blue-950 text-blue-100 focus-visible:ring-sky-300 lg:inline-flex"
                aria-controls="lineup-pitch lineup-positions"
                onClick={() => setShowList((current) => !current)}
              >
                {showList ? <MapIcon aria-hidden="true" /> : <List aria-hidden="true" />}
                {showList ? "Show pitch" : "Show position list"}
              </Button>
            </TextHint>
            <TextHint
              text={
                finishOnboarding
                  ? "Save your starting XV lineup and finish the onboarding process. After a short while, during which the system sets up your team and schedule, you will arrive in the Dashboard. Please don't close your window until all preparations have finished."
                  : "Saves any changes that you made to your lineup for future matches."
              }
            >
              <Button
                type="button"
                size="sm"
                disabled={!canPublish}
                onClick={() => {
                  void handleSaveLineup();
                }}
                className="min-h-11 h-auto whitespace-normal bg-emerald-700 text-white enabled:hover:bg-emerald-600 disabled:pointer-events-auto"
              >
                {isSaving
                  ? "Saving Lineup..."
                  : finishOnboarding
                    ? "Save Lineout & Finish Onboarding"
                    : "Save Lineup"}
              </Button>
            </TextHint>
          </div>
          {finishOnboarding && !isSaving && (
            <OnboardingLogout
              beforeLogout={async () => {
                await draft.flush();
              }}
            />
          )}
        </div>
      </CardHeader>

      <CardContent inert={isSaving} className="@container/lineup px-1.5 sm:px-6">
        {statusMessage && !statusMessage.auto && (
          <FloatingNotice
            message={statusMessage.message}
            success={statusMessage.success}
            onDismiss={clearFeedback}
          />
        )}

        {draggedPlayer &&
          createPortal(
            <div
              ref={drag.label}
              role="status"
              data-lineup-drag=""
              data-drag-cursor={drag.over === null ? "grabbing" : "drop"}
              className="pointer-events-none fixed top-0 left-0 z-[200] flex w-max max-w-[calc(100vw-0.5rem)] items-center gap-1 rounded-md border border-slate-500/60 bg-slate-900 px-2 py-0.5 text-sm font-semibold whitespace-nowrap text-slate-100 shadow-sm"
            >
              <LineupDragPreview
                player={draggedPlayer}
                targetSlot={targetSlot}
                occupant={occupantId ? draftPlayers.get(occupantId) : undefined}
              />
            </div>,
            document.body,
          )}
        <div
          {...drag.handlers}
          className="grid grid-cols-2 gap-1 min-[31rem]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] sm:gap-2 lg:grid-cols-[minmax(0,1fr)_clamp(15rem,22vw,18rem)] lg:gap-4"
        >
          <section aria-label="Starting positions" className="min-w-0">
            <div
              id="lineup-pitch"
              className={`relative hidden h-[clamp(34rem,65dvh,42rem)] w-full overflow-hidden rounded-xl border-2 border-emerald-700/70 bg-emerald-950 shadow-inner [--card-opacity:95%] ${showList ? "" : "lg:block"}`}
            >
              <svg
                viewBox="0 0 680 1000"
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 h-full w-full opacity-35"
                aria-hidden="true"
              >
                <rect x="0" y="0" width="680" height="1000" fill="#064e3b" />
                <rect x="0" y="100" width="680" height="100" fill="#065f46" />
                <rect x="0" y="300" width="680" height="100" fill="#065f46" />
                <rect x="0" y="500" width="680" height="100" fill="#065f46" />
                <rect x="0" y="700" width="680" height="100" fill="#065f46" />
                <rect x="0" y="900" width="680" height="100" fill="#065f46" />
                <rect
                  x="24"
                  y="20"
                  width="632"
                  height="960"
                  fill="none"
                  stroke="rgba(255,255,255,0.65)"
                  strokeWidth="3"
                />
                <line
                  x1="24"
                  y1="80"
                  x2="656"
                  y2="80"
                  stroke="rgba(255,255,255,0.85)"
                  strokeWidth="3"
                />
                <line
                  x1="24"
                  y1="920"
                  x2="656"
                  y2="920"
                  stroke="rgba(255,255,255,0.85)"
                  strokeWidth="3"
                />
                <line
                  x1="24"
                  y1="265"
                  x2="656"
                  y2="265"
                  stroke="rgba(255,255,255,0.65)"
                  strokeWidth="2.5"
                />
                <line
                  x1="24"
                  y1="735"
                  x2="656"
                  y2="735"
                  stroke="rgba(255,255,255,0.65)"
                  strokeWidth="2.5"
                />
                <line
                  x1="24"
                  y1="416"
                  x2="656"
                  y2="416"
                  stroke="rgba(255,255,255,0.5)"
                  strokeWidth="2"
                  strokeDasharray="12 10"
                />
                <line
                  x1="24"
                  y1="584"
                  x2="656"
                  y2="584"
                  stroke="rgba(255,255,255,0.5)"
                  strokeWidth="2"
                  strokeDasharray="12 10"
                />
                <line
                  x1="24"
                  y1="500"
                  x2="656"
                  y2="500"
                  stroke="rgba(255,255,255,0.85)"
                  strokeWidth="3"
                />
                <line x1="312" y1="80" x2="368" y2="80" stroke="#fbbf24" strokeWidth="6" />
                <line x1="312" y1="920" x2="368" y2="920" stroke="#fbbf24" strokeWidth="6" />
              </svg>

              {/* 15 Equal-Sized Position Containers */}
              {positionsByNumber.map((pos) => {
                const assignedId = starters[pos.number] ?? null;
                const assignedPlayer = assignedId ? draftPlayers.get(assignedId) : undefined;
                const borderClass =
                  draggedPlayer && drag.over === pos.number
                    ? `scale-105 ring-2 ${lineupDropHighlight(draggedPlayer, pos.number)}`
                    : assignedPlayer
                      ? `border-slate-700 bg-card ${dragging ? "" : "transition-colors hover:border-sky-400"}`
                      : "border-dashed border-white/50 bg-slate-950/70";

                return (
                  <PlayerTooltip
                    suspended={dragging}
                    hint={
                      assignedPlayer
                        ? "Drag this player to another position on the pitch or back to the replacements. If the new position is occupied, the player there returns to the replacements."
                        : undefined
                    }
                    player={assignedPlayer}
                    key={pos.number}
                  >
                    <div
                      data-drag-player={assignedPlayer?.id}
                      data-drop-slot={pos.number}
                      style={{
                        left: `${pos.xPercent}%`,
                        top: `${pos.yPercent}%`,
                      }}
                      className={`absolute flex h-14 w-[23%] -translate-x-1/2 -translate-y-1/2 flex-col justify-between rounded-lg border p-1.5 text-left shadow-md ${assignedPlayer ? "cursor-grab touch-none select-none active:cursor-grabbing" : ""} ${borderClass}`}
                    >
                      <div className="flex items-center justify-between gap-1 text-3xs leading-none">
                        <span className="font-bold text-sky-400">
                          #{pos.number} {pos.code}
                        </span>

                        {assignedPlayer ? (
                          <button
                            aria-description="Remove this player from the starting XV and return him to the replacements. The position will be left empty."
                            type="button"
                            aria-label={`Remove ${assignedPlayer.name} from ${pos.label}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!e.detail || !drag.suppressClick.current) {
                                changeStarter(pos.number, null, "pitch");
                              }
                            }}
                            className="-mr-1 -mt-1 flex size-7 cursor-pointer items-center justify-center rounded bg-slate-800 text-base font-bold text-slate-300 hover:bg-red-600 focus-visible:outline-2 focus-visible:outline-sky-300"
                          >
                            ×
                          </button>
                        ) : (
                          <span className="truncate text-slate-400">{pos.unit}</span>
                        )}
                      </div>

                      {assignedPlayer ? (
                        <div className="truncate text-xs font-semibold text-slate-100">
                          <PlayerName player={assignedPlayer} compact />
                        </div>
                      ) : (
                        <div className="truncate text-3xs italic text-slate-400">{pos.label}</div>
                      )}
                    </div>
                  </PlayerTooltip>
                );
              })}
            </div>
            <div id="lineup-positions" className={showList ? "space-y-px" : "space-y-px lg:hidden"}>
              {positionsByNumber.map((position) => {
                const assigned = draftPlayers.get(starters[position.number] ?? "");
                return (
                  <PlayerTooltip
                    key={position.number}
                    suspended={dragging}
                    player={assigned}
                    hint={assigned ? undefined : positionHint}
                  >
                    <div className="flex min-w-0 flex-col rounded-lg border border-slate-800 bg-card-deep px-1 py-px @min-[30rem]/lineup:flex-row @min-[30rem]/lineup:items-center @min-[30rem]/lineup:gap-2 @min-[30rem]/lineup:px-1.5">
                      <span className="shrink-0 text-xs font-semibold text-sky-300 @min-[30rem]/lineup:w-16 @min-[50rem]/lineup:w-44 @min-[50rem]/lineup:text-sm">
                        #{position.number}{" "}
                        <span className="@min-[50rem]/lineup:hidden">{position.code}</span>
                        <span className="hidden @min-[50rem]/lineup:inline">{position.label}</span>
                      </span>
                      <Select
                        value={assigned ? "player-" + assigned.id : "unassigned"}
                        onValueChange={(value) =>
                          changeStarter(
                            position.number,
                            value === "unassigned" ? null : value.slice("player-".length),
                            "list",
                          )
                        }
                      >
                        <SelectTrigger
                          aria-label={`Player for ${position.label}`}
                          aria-description={assigned ? undefined : positionHint}
                          className="w-full min-w-0 gap-1 border-slate-600 bg-slate-900 px-1 py-1 text-sm text-slate-100 data-[size=default]:h-8 pointer-coarse:min-h-11 @min-[30rem]/lineup:w-0 @min-[30rem]/lineup:flex-1 @min-[30rem]/lineup:px-2 @min-[30rem]/lineup:text-base *:data-[slot=select-value]:min-w-0"
                        >
                          <SelectValue>
                            {assigned ? <PlayerName player={assigned} compact /> : "Unassigned"}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent
                          position="popper"
                          className="z-[115] max-w-[calc(100vw-1rem)] border-slate-600 bg-slate-950 text-slate-100"
                        >
                          <SelectItem value="unassigned">Unassigned</SelectItem>
                          {replacements.map((player) => (
                            <SelectItem
                              key={player.id}
                              value={"player-" + player.id}
                              textValue={player.name}
                              className="min-w-0 pr-2 wrap-anywhere focus:bg-blue-900 focus:text-white *:last:w-full *:last:min-w-0"
                            >
                              <LineupCandidate player={player} lineupSlot={position.number} />
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </PlayerTooltip>
                );
              })}
            </div>
          </section>
          <section
            aria-labelledby="lineup-bench-title"
            data-drop-bench=""
            className={`flex min-h-0 min-w-0 flex-col gap-2 lg:rounded-xl lg:border lg:border-slate-800 lg:bg-card-deep lg:p-2 ${draggedPlayer?.lineupSlot ? "ring-2 ring-sky-400" : ""}`}
          >
            <h3
              id="lineup-bench-title"
              className="text-xs font-bold wrap-anywhere text-slate-100 @min-[30rem]/lineup:text-sm"
            >
              Replacements &amp; Unpositioned ({replacementIds.length})
            </h3>
            <Dialog open={confirmation !== null} onOpenChange={requestAutoAssign}>
              <div className="relative">
                {statusMessage?.auto && (
                  <FloatingNotice
                    above
                    message={statusMessage.message}
                    success={statusMessage.success}
                    onDismiss={clearFeedback}
                  />
                )}
                <DisabledHint
                  message={
                    action === "unchanged" && !statusMessage?.auto ? alreadyAssigned : undefined
                  }
                >
                  <DialogTrigger asChild>
                    <Button
                      type="button"
                      disabled={autoAssignDisabled}
                      aria-description={autoAssignDisabled ? undefined : autoAssignHint}
                      aria-haspopup={action === "confirm" ? "dialog" : undefined}
                      className="min-h-11 w-full bg-blue-600 px-1 text-white hover:bg-blue-700"
                    >
                      Auto-Assign
                    </Button>
                  </DialogTrigger>
                </DisabledHint>
              </div>
              <DialogContent
                showCloseButton={false}
                className="max-h-[90dvh] grid-cols-1 overflow-y-auto border-slate-700 bg-slate-900 p-4 text-slate-100 sm:max-w-xl sm:p-5"
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  focusingCancelOnOpen.current = true;
                  cancelRef.current?.focus({ preventScroll: true });
                  focusingCancelOnOpen.current = false;
                }}
              >
                <DialogHeader className="text-left">
                  <DialogTitle>Please Confirm</DialogTitle>
                  <DialogDescription asChild className="leading-relaxed text-slate-300">
                    <div className="space-y-3">
                      <p>
                        Auto-Assign will replace your unsaved changes, so you will lose your latest
                        draft edits.
                      </p>
                      {confirmation && (
                        <AutoAssignPreview
                          current={lineup}
                          proposed={confirmation.proposed}
                          players={playerById}
                        />
                      )}
                      {!finishOnboarding && (
                        <p>Your already saved positions will not be affected.</p>
                      )}
                    </div>
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="flex-col sm:flex-row">
                  <TextHint text="Use to close this dialog and keep your current lineout, including any manual edits.">
                    <DialogClose asChild>
                      <Button
                        ref={cancelRef}
                        type="button"
                        onFocus={(event) => {
                          // Keep the dialog readable on open. Tab and hover still show the hint.
                          if (focusingCancelOnOpen.current) {
                            event.preventDefault();
                          }
                        }}
                        className="min-h-11 bg-blue-600 text-white hover:bg-blue-600"
                      >
                        Cancel
                      </Button>
                    </DialogClose>
                  </TextHint>
                  <TextHint text="Use to confirm that you want to replace the lineup. These changes are not permanent until saved afterwards.">
                    <Button
                      type="button"
                      className="min-h-11 bg-red-700 text-white hover:bg-red-700"
                      disabled={!confirmation}
                      onClick={applyAutoAssign}
                    >
                      Replace Draft
                    </Button>
                  </TextHint>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <div
              ref={benchRef}
              role="region"
              aria-label="Replacement players"
              tabIndex={0}
              className={`font-list h-0 flex-auto space-y-px overflow-auto opacity-75 focus-visible:outline-sky-400 ${showList ? "" : "lg:opacity-100"}`}
            >
              {replacements.map((player, index) => {
                const code = rosterPositionCode(player);
                return (
                  <PlayerTooltip
                    suspended={dragging}
                    hint={
                      <>
                        <span
                          className={
                            showList
                              ? "font-tooltip-description"
                              : "font-tooltip-description lg:hidden"
                          }
                        >
                          Dragging is unavailable in the position list. Use a position’s dropdown to
                          select this player.
                        </span>
                        {!showList && (
                          <span className="font-tooltip-description hidden lg:block">
                            Drag this player onto the pitch to fill a position. If the position is
                            occupied, the current player returns to the replacements.
                          </span>
                        )}
                      </>
                    }
                    key={player.id}
                    player={player}
                  >
                    <div
                      data-bench-row=""
                      data-drag-player={pitchDragEnabled ? player.id : undefined}
                      className={`flex min-w-min items-center rounded-lg bg-card py-0.5 text-sm font-semibold whitespace-nowrap text-slate-100 inset-ring inset-ring-slate-800 hover:inset-ring-slate-600 ${pitchDragEnabled ? "lg:cursor-grab lg:touch-none lg:select-none lg:active:cursor-grabbing" : showList ? "" : "bench-readonly-pitch"}`}
                    >
                      <span className="shrink-0 pl-1.5">
                        <span className="mr-1.5 text-xs font-bold text-amber-300">
                          {assignedStarterCount === 15 ? "#" + (16 + index) : "—"}
                        </span>
                        {player.name}&nbsp;
                      </span>
                      {code && (
                        <span className="bench-position shrink-0 overflow-hidden text-xs text-sky-300 data-collapsed:invisible data-collapsed:w-0">
                          <span className="inline-block">({code})&nbsp;</span>
                        </span>
                      )}
                      <span className="flex shrink-0 pr-1.5">
                        <PlayerQuality value={calculatePlayerQuality(player, null)} alwaysVisible />
                      </span>
                    </div>
                  </PlayerTooltip>
                );
              })}
              {replacementIds.length === 0 && (
                <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
                  All A-side players are on the pitch.
                </div>
              )}
            </div>
          </section>
        </div>
      </CardContent>
    </Card>
  );
}
