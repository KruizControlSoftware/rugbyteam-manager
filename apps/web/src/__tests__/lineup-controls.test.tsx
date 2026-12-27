import { VirtualPlayerSchema } from "@rugbyteam-manager/schemas";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { DashboardRefresh } from "../components/DashboardRefresh";
import { MatchdayLineupPitch } from "../components/MatchdayLineupPitch";
import { rosterPositions } from "../lib/roster";

function renderLineup(assigned: boolean, count = 25, lineupDraft?: string) {
  const profile = { id: "club", createdAt: "2026-12-01T00:00:00Z" };
  const players = Array.from({ length: count }, (_, i) =>
    VirtualPlayerSchema.parse({
      id: "player-" + i,
      name: "Player " + (i + 1),
      lineupSlot: assigned ? i + 1 : null,
    }),
  );
  players.push(VirtualPlayerSchema.parse({ id: "academy", name: "Academy", status: "youth" }));
  return renderToStaticMarkup(
    <DashboardRefresh
      baseline={{ profile, loadedAt: Date.now(), currentWeek: 1 }}
      read={async () => null}
    >
      {() => (
        <MatchdayLineupPitch
          managerProfileId={profile.id}
          players={players}
          lineupRevision={0}
          lineupDraft={lineupDraft}
        />
      )}
    </DashboardRefresh>,
  );
}

test("the pitch offers a position list with one named selector per jersey in number order", () => {
  const html = renderLineup(false);
  expect(html).toContain('aria-controls="lineup-pitch lineup-positions"');
  expect(html).toContain("Show position list");
  expect(html).toContain('id="lineup-pitch"');
  expect(html).toContain('id="lineup-positions"');
  const selectors = [...html.matchAll(/<select aria-label="([^"]+)".*?<\/select>/gs)];
  expect(selectors.map((match) => match[1])).toEqual(
    rosterPositions("ALL").map((position) => "Player for " + position.label),
  );
  for (const [select] of selectors) {
    expect(select).toContain("Unassigned");
    expect(select.match(/<option /g)).toHaveLength(26);
    expect(select).not.toContain("Academy");
  }
  expect(html.match(/Auto-Assign 1–25/g)).toHaveLength(1);
  expect(html.match(/aria-label="Move /g)).toHaveLength(50);
});

test("Auto-Assign announces a confirmation for a restored bench edit, but not an untouched squad", () => {
  const draft = JSON.stringify({
    revision: "manual",
    base: "0",
    value: JSON.stringify({
      starters: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [i + 1, "player-" + i])),
      replacementIds: ["player-16", "player-15"],
    }),
  });
  const trigger = /<button [^>]*>Auto-Assign 1–25<\/button>/;
  expect(renderLineup(false).match(trigger)?.[0]).not.toContain("aria-haspopup");
  expect(renderLineup(true, 17, draft).match(trigger)?.[0]).toContain('aria-haspopup="dialog"');
});

test.each([16, 20, 25])("one bench serves both layouts with %i available players", (count) => {
  const html = renderLineup(true, count);
  const buttons = [...html.matchAll(/<button [^>]*aria-label="Move ([^"]+)"[^>]*>/g)];
  expect(buttons).toHaveLength((count - 15) * 2);
  const disabled = buttons.flatMap(([tag, name]) => (tag.includes(" disabled=") ? [name] : []));
  expect(disabled).toEqual(["Player 16 up", `Player ${count} down`]);
  expect(html.match(/aria-label="Remove /g)).toHaveLength(15);
});
