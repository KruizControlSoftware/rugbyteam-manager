import type { VirtualPlayer } from "@rugbyteam-manager/schemas";
import type { DraftLineup } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { changedStartingPositions } from "@/lib/roster";
import { PlayerName } from "./PlayerName";

const visibleRows = 4;

// Names may wrap on small screens. Measure the first four rows and the
// heading again when their heights change, without clipping a player's name.
function fitPreview(viewport: HTMLDivElement | null) {
  const table = viewport?.querySelector("table");
  const fifth = table?.tBodies[0]?.rows[visibleRows];
  if (!viewport || !table || !fifth) {
    return;
  }
  const fit = () => {
    viewport.style.maxHeight = fifth.offsetTop + "px";
  };
  fit();
  const observer = new ResizeObserver(fit);
  for (const row of Array.from(table.rows).slice(0, visibleRows + 1)) {
    observer.observe(row);
  }
  return () => observer.disconnect();
}

export function AutoAssignPreview({
  current,
  proposed,
  players,
}: {
  current: DraftLineup;
  proposed: DraftLineup;
  players: ReadonlyMap<string, VirtualPlayer>;
}) {
  const changes = changedStartingPositions(current, proposed);
  if (!changes.length) {
    return null;
  }
  function playerAt(lineup: DraftLineup, lineupSlot: number) {
    const id = lineup.starters[lineupSlot];
    if (!id) {
      return <span className="italic text-slate-400">Unassigned</span>;
    }
    const player = players.get(id);
    return player ? (
      <PlayerName player={{ ...player, lineupSlot }} showTemplateCode />
    ) : (
      "Unavailable"
    );
  }

  return (
    <div
      ref={fitPreview}
      role="region"
      aria-label="Proposed starting position changes"
      tabIndex={changes.length > visibleRows ? 0 : undefined}
      className="box-content overflow-y-auto overscroll-contain rounded-md border border-slate-700 bg-slate-950/50 wrap-anywhere focus-visible:ring-2 focus-visible:ring-sky-400"
    >
      <table className="relative w-full table-fixed border-separate border-spacing-0 text-left text-xs sm:text-sm">
        <thead className="sticky top-0 z-10 bg-slate-800">
          <tr>
            <th scope="col" className="p-2">
              Current (unsaved)
            </th>
            <th scope="col" className="w-6 sm:w-9">
              <span className="sr-only">Replaced by</span>
            </th>
            <th scope="col" className="p-2 text-sky-200">
              Proposed player
            </th>
          </tr>
        </thead>
        <tbody>
          {changes.map(({ number, label }) => (
            <tr key={number} className="even:bg-slate-800/40">
              <td className="p-2">
                <div className="flex items-center gap-1.5">
                  <span className="shrink-0 text-xs text-slate-400">
                    #{number}
                    <span className="sr-only"> {label}</span>
                  </span>
                  {playerAt(current, number)}
                </div>
              </td>
              <td className="text-center font-mono font-bold text-sky-300">
                <span aria-hidden="true">{" << "}</span>
              </td>
              <td className="p-2 text-slate-100">{playerAt(proposed, number)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
