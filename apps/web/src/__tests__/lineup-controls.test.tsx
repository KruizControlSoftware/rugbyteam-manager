import { VirtualPlayerSchema } from "@rugbyteam-manager/schemas";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { TooltipProvider } from "../components/ui/tooltip";
import { DashboardRefresh } from "../components/DashboardRefresh";
import { MatchdayLineupPitch } from "../components/MatchdayLineupPitch";
import { rosterPositions } from "../lib/roster";

function renderLineup(
  assigned: boolean,
  count = 25,
  lineupDraft?: string,
  templates: Array<number> = [],
  onboarding = false,
) {
  const profile = { id: "club", createdAt: "2026-12-01T00:00:00Z" };
  const players = Array.from({ length: count }, (_, i) =>
    VirtualPlayerSchema.parse({
      id: "player-" + i,
      name: "Player " + (i + 1),
      templatePosition: templates[i],
      templateApplied: templates[i] !== undefined,
      lineupSlot: assigned ? i + 1 : null,
    }),
  );
  players.push(VirtualPlayerSchema.parse({ id: "academy", name: "Academy", status: "youth" }));
  return renderToStaticMarkup(
    <TooltipProvider>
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
            finishOnboarding={onboarding ? async () => {} : undefined}
          />
        )}
      </DashboardRefresh>
    </TooltipProvider>,
  );
}

test("the pitch offers a position list with one named selector per jersey in number order", () => {
  const html = renderLineup(false);
  expect(html).toContain('aria-controls="lineup-pitch lineup-positions"');
  expect(html).toContain(">Matchday Lineup</");
  expect(html).not.toContain("Unpositioned / Replacements");
  expect(html.indexOf("Show position list")).toBeGreaterThan(0);
  expect(html.indexOf("Show position list")).toBeLessThan(html.indexOf("Save Lineup"));
  expect(html).toContain('id="lineup-pitch"');
  expect(html).toContain('id="lineup-positions"');
  const selectors = [
    ...html.matchAll(/<button [^>]*aria-label="(Player for [^"]+)".*?<\/button>/gs),
  ];
  expect(selectors.map((match) => match[1])).toEqual(
    rosterPositions("ALL").map((position) => "Player for " + position.label),
  );
  for (const [select] of selectors) {
    expect(select).toContain("Unassigned");
    expect(select).toContain('aria-description="This dropdown lets you choose a player');
    expect(select).toContain('role="combobox"');
    expect(select).not.toContain("Academy");
  }
  expect(html).not.toContain("Academy");
  expect(html.match(/aria-label="Player Quality [1-5] of 5 stars"/g)).toHaveLength(25);
  expect(html.match(/Auto-Assign 1–25/g)).toHaveLength(1);
  expect(html).not.toContain('aria-label="Move ');
  expect(html).not.toContain("Starting XV");
  expect(html).toContain(">Save Lineup</button>");
});

test("only vacant positions explain assignment and occupied cards describe removal", () => {
  const html = renderLineup(true, 12);
  const list = html.slice(
    html.indexOf('id="lineup-positions"'),
    html.indexOf('id="lineup-bench-title"'),
  );
  const choices = [...list.matchAll(/<button [^>]*aria-label="Player for [^"]+".*?<\/button>/gs)];
  expect(choices).toHaveLength(15);
  for (const [choice] of choices) {
    expect(choice.includes("This dropdown lets you choose a player")).toBe(
      choice.includes("Unassigned"),
    );
  }
  expect(html.match(/aria-description="Remove this player from the starting XV/g)).toHaveLength(12);
  expect(renderLineup(true)).not.toContain("This dropdown lets you choose a player");
});

const triggers = (section: string) =>
  section.split("<").filter((tag) => tag.includes("data-player-preview="));

test("the entire pitch, list and replacement cards trigger player previews", () => {
  const html = renderLineup(true);
  const pitch = html.slice(
    html.indexOf('id="lineup-pitch"'),
    html.indexOf('id="lineup-positions"'),
  );
  const list = html.slice(
    html.indexOf('id="lineup-positions"'),
    html.indexOf('id="lineup-bench-title"'),
  );
  const bench = html.slice(html.indexOf('id="lineup-bench-title"'));
  expect(triggers(pitch)).toHaveLength(15);
  expect(triggers(pitch).every((tag) => tag.includes("absolute") && tag.includes("left:"))).toBe(
    true,
  );
  expect(triggers(list)).toHaveLength(15);
  expect(triggers(list).every((tag) => tag.startsWith("div "))).toBe(true);
  expect(list.match(/aria-label="Player Quality [1-5] of 5 stars"/g)).toHaveLength(15);
  expect(pitch.match(/aria-label="Player Quality [1-5] of 5 stars"/g)).toHaveLength(15);
  expect(triggers(bench)).toHaveLength(10);
  expect(triggers(bench).every((tag) => tag.includes("rounded-lg"))).toBe(true);
});

test("even a highlighted drop target clears adjacent cards at the shortest pitch height", () => {
  const positions = rosterPositions("ALL");
  // Cards are 23% wide and 3.5rem tall. Allow for the border on the 34rem pitch.
  const heightPercent = (3.5 / (34 - 0.25)) * 100;
  const scale = 1.05;
  for (const [index, a] of positions.entries()) {
    for (const b of positions.slice(index + 1)) {
      const separate =
        Math.abs(a.xPercent - b.xPercent) > 23 * scale ||
        Math.abs(a.yPercent - b.yPercent) > heightPercent * scale;
      expect(separate, a.label + " and " + b.label).toBe(true);
    }
  }
});

test("Auto-Assign protects restored manual changes to starters", () => {
  const draft = JSON.stringify({
    revision: "manual",
    base: "0",
    value: JSON.stringify({
      starters: Object.fromEntries(
        Array.from({ length: 15 }, (_, i) => [i + 1, "player-" + (i === 0 ? 1 : i === 1 ? 0 : i)]),
      ),
      replacementIds: ["player-16", "player-15"],
    }),
  });
  const trigger = /<button [^>]*>Auto-Assign 1–25<\/button>/;
  expect(renderLineup(false).match(trigger)?.[0]).not.toContain("aria-haspopup");
  expect(renderLineup(true, 17, draft).match(trigger)?.[0]).toContain('aria-haspopup="dialog"');
});

test.each([false, true])(
  "matching drafts disable Auto-Assign without disabling publication (onboarding %s)",
  (onboarding) => {
    const templates = Array.from({ length: 15 }, (_, i) => i + 1);
    const draft = JSON.stringify({
      revision: "automatic",
      base: "0",
      value: JSON.stringify({
        starters: Object.fromEntries(templates.map((slot, i) => [slot, "player-" + i])),
        replacementIds: ["player-15"],
      }),
    });
    const trigger = /<button [^>]*>Auto-Assign 1–25<\/button>/;
    expect(
      renderLineup(false, 16, undefined, templates, onboarding).match(trigger)?.[0],
    ).not.toContain('disabled=""');
    const html = renderLineup(false, 16, draft, templates, onboarding);
    expect(html.match(trigger)?.[0]).toContain('disabled=""');
    expect(html.match(/<button [^>]*>Save Line[^<]*<\/button>/)?.[0]).not.toContain('disabled=""');
    expect(html).toContain("Draft saved");
  },
);

test.each([16, 20, 25])("one bench serves both layouts with %i available players", (count) => {
  const html = renderLineup(true, count);
  expect(html).not.toContain('aria-label="Move ');
  expect(html).toContain("Replacements &amp; Unpositioned (" + (count - 15) + ")");
  expect(html.match(/aria-label="Remove /g)).toHaveLength(15);
});

test("the replacement list follows template order, keeps ties stable and places custom players last", () => {
  const html = renderLineup(false, 5, undefined, [15, 2, 1, 2], true);
  const bench = html.slice(html.indexOf('id="lineup-bench-title"'));
  expect(bench.match(/Player [1-5]/g)).toEqual([
    "Player 3",
    "Player 2",
    "Player 4",
    "Player 1",
    "Player 5",
  ]);
  expect(html).toMatch(
    /<button[^>]*disabled=""[^>]*>Save Lineout &amp; Finish Onboarding<\/button>/,
  );
  expect(html).not.toContain(">Save Lineup</button>");
});
