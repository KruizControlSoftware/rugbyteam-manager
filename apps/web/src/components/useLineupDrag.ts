import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { calculatePlayerQuality } from "@rugbyteam-manager/schemas";
import type { PlayerQualityInput } from "@rugbyteam-manager/schemas";
import { qualityStars } from "@/lib/roster";
import { isElement } from "@/lib/utils";

export function lineupDropHighlight(player: PlayerQualityInput, slot: number) {
  // The draft slot determines current Quality. A replacement has a null slot.
  const current = qualityStars(calculatePlayerQuality(player));
  const projected = qualityStars(calculatePlayerQuality(player, slot));
  if (projected > current) {
    return "border-green-400 ring-green-400 bg-green-950/95";
  }
  if (projected === current) {
    return "border-blue-400 ring-blue-400 bg-blue-950/95";
  }
  if (projected === current - 1) {
    return "border-amber-400 ring-amber-400 bg-amber-950/95";
  }
  return "border-red-500 ring-red-500 bg-red-950/95";
}

type Destination = number | "bench";
type Gesture = {
  pointer: number;
  source: Element;
  origin: Destination;
  player: string;
  baseline: string;
  x: number;
  y: number;
  moving: boolean;
};

function containerOf(card: HTMLElement): Destination {
  return card.dataset.dropSlot ? Number(card.dataset.dropSlot) : "bench";
}

// Pointer capture keeps delivery on the source, so hit-test the actual pointer
// location on release, even if the last move was over a different position.
function destination(event: PointerEvent<HTMLDivElement>): Destination | null {
  const target = document
    .elementFromPoint(event.clientX, event.clientY)
    ?.closest<HTMLElement>("[data-drop-slot], [data-drop-bench]");
  if (!target || !event.currentTarget.contains(target)) {
    return null;
  }
  return containerOf(target);
}

function positionLabel(label: HTMLElement | null, { x, y }: Gesture) {
  if (label) {
    const gap = 6;
    const left = Math.max(0, Math.min(x + gap, window.innerWidth - label.offsetWidth - 4));
    const top =
      y + gap + label.offsetHeight < window.innerHeight ? y + gap : y - label.offsetHeight - gap;
    label.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  }
}

export function useLineupDrag(
  enabled: boolean,
  baseline: string,
  drop: (player: string, target: Destination) => void,
) {
  const gesture = useRef<Gesture | null>(null);
  const label = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [over, setOver] = useState<Destination | null>(null);
  const [releasePoint, setReleasePoint] = useState<{ x: number; y: number } | null>(null);

  // The bench re-sorts after a drop. Suppress the preview of the player
  // actually under the pointer after layout, who may be a different player.
  useLayoutEffect(() => {
    if (!releasePoint) {
      return;
    }
    const card = document
      .elementFromPoint(releasePoint.x, releasePoint.y)
      ?.closest<HTMLElement>("[data-drag-player]");
    if (!card) {
      return;
    }
    const listeners = new AbortController();
    const release = () => listeners.abort();
    const options = { signal: listeners.signal };
    card.addEventListener("pointerover", (event) => event.stopPropagation(), options);
    card.addEventListener("pointerleave", release, options);
    document.addEventListener(
      "pointermove",
      (event) => {
        if (!event.composedPath().includes(card)) {
          release();
        }
      },
      options,
    );
    document.addEventListener("keydown", release, options);
    window.addEventListener("blur", release, options);
    return () => listeners.abort();
  }, [releasePoint]);

  const cancel = useCallback(() => {
    const current = gesture.current;
    gesture.current = null;
    if (current?.source.hasPointerCapture(current.pointer)) {
      current.source.releasePointerCapture(current.pointer);
    }
    setPlayerId(null);
    setOver(null);
  }, []);

  // Recheck the viewport bounds when the preview switches to a Quality comparison.
  useLayoutEffect(() => {
    if (gesture.current?.moving) {
      positionLabel(label.current, gesture.current);
    }
  });

  useLayoutEffect(() => {
    if (!playerId) {
      return;
    }
    const listeners = new AbortController();
    window.addEventListener("blur", cancel, { signal: listeners.signal });
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") {
          cancel();
        }
      },
      { signal: listeners.signal },
    );
    return () => listeners.abort();
  }, [playerId, cancel]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || !isElement(event.target)) {
      return;
    }
    suppressClick.current = false;
    const card = event.target.closest<HTMLElement>("[data-drag-player]");
    const player = card?.dataset.dragPlayer;
    if (
      !enabled ||
      !card ||
      !player ||
      !event.currentTarget.querySelector("#lineup-pitch")?.getClientRects().length
    ) {
      return;
    }
    // Capture on the remove button itself when pressed so an ordinary click
    // still removes the player. A drag from the same spot consumes that click.
    const source = event.target.closest("button") ?? event.currentTarget;
    source.setPointerCapture(event.pointerId);
    gesture.current = {
      pointer: event.pointerId,
      source,
      origin: containerOf(card),
      player,
      baseline,
      x: event.clientX,
      y: event.clientY,
      moving: false,
    };
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (current?.pointer !== event.pointerId) {
      return;
    }
    // A captured WebKit move can report buttons === 0. Only end the
    // gesture on release, cancellation or loss of pointer capture.
    if (!enabled || current.baseline !== baseline) {
      cancel();
      return;
    }
    if (!current.moving) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 4) {
        return;
      }
      current.moving = true;
      suppressClick.current = true;
      setReleasePoint(null);
      setPlayerId(current.player);
    }
    current.x = event.clientX;
    current.y = event.clientY;
    positionLabel(label.current, current);
    const target = destination(event);
    setOver(target === current.origin ? null : target);
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (current?.pointer !== event.pointerId) {
      return;
    }
    cancel();
    if (event.type === "pointerup" && current.moving && enabled && current.baseline === baseline) {
      const target = destination(event);
      if (target !== null) {
        setReleasePoint({ x: event.clientX, y: event.clientY });
        drop(current.player, target);
      }
    }
  }

  return {
    playerId,
    over,
    label,
    suppressClick,
    handlers: {
      onPointerDown: start,
      onPointerMove: move,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
    },
  };
}
