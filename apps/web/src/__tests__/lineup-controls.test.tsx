import { PRIORITY_ATTRIBUTE_KEYS, VirtualPlayerSchema } from "@rugbyteam-manager/schemas";
import type { VirtualPlayer } from "@rugbyteam-manager/schemas";
import type { DraftLineup } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vite-plus/test";
import * as select from "../components/ui/select";
import { TooltipProvider } from "../components/ui/tooltip";
import { DashboardRefresh } from "../components/DashboardRefresh";
import { MatchdayLineupPitch } from "../components/MatchdayLineupPitch";
import { AutoAssignPreview } from "../components/AutoAssignPreview";
import { LineupCandidate, LineupDragPreview } from "../components/PlayerName";
import { lineupDropHighlight } from "../components/useLineupDrag";
import { rosterPositions } from "../lib/roster";

function renderLineup(
  assigned: boolean,
  count = 25,
  lineupDraft?: string,
  templates: Array<number> = [],
  onboarding = false,
) {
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
  return renderPlayers(players, lineupDraft, onboarding);
}

function renderPlayers(
  players: ReadonlyArray<VirtualPlayer>,
  lineupDraft?: string,
  onboarding = false,
) {
  const profile = { id: "club", createdAt: "2026-12-01T00:00:00Z" };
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
  expect(html.match(/>Auto-Assign<\/button>/g)).toHaveLength(1);
  expect(html).not.toContain('aria-label="Move ');
  expect(html).not.toContain("Starting XV");
  expect(html).toContain(">Save Lineup</button>");
});

test.each([55, 60])(
  "a one-point Quality improvement from %i only shows a comparison when the stars change",
  (base) => {
    // Fullbacks have no rucking weight. At Loosehead Prop it contributes one fifth.
    const player = VirtualPlayerSchema.parse({
      id: "candidate",
      name: "Player One",
      templatePosition: 15,
      templateApplied: true,
      ...Object.fromEntries(PRIORITY_ATTRIBUTE_KEYS.map((key) => [key, base])),
      rucking: base + 5,
    });
    const html = renderToStaticMarkup(<LineupCandidate player={player} lineupSlot={1} />);
    expect(lineupDropHighlight(player, 1)).toContain(
      base === 60 ? "border-green-" : "border-blue-",
    );
    expect(html).toMatch(/Player One.*> FB<.*Original Quality 3 of 5 stars/);
    expect(html.includes("=&gt;")).toBe(base === 60);
    expect(html.match(/role="img"/g)).toHaveLength(base === 60 ? 2 : 1);
    if (base === 60) {
      expect(html).toContain("Position Quality 4 of 5 stars");
    }
  },
);

test("a custom replacement without an applied template has no position code", () => {
  const player = VirtualPlayerSchema.parse({
    id: "custom",
    name: "Custom Player",
    templatePosition: 15,
    templateApplied: false,
  });
  const html = renderToStaticMarkup(<LineupCandidate player={player} lineupSlot={1} />);
  expect(html).not.toContain("data-candidate-code");
  expect(html).toContain("Original Quality");
});

test.each([
  [25, "blue"],
  [50, "amber"],
  [75, "red"],
  [100, "red"],
] as const)(
  "dragging a starter compares against his current slot at attribute level %i",
  (value, color) => {
    // These four attributes put a prop at 1, 2, 3 or 4 stars. Fullback stays at one.
    const player = VirtualPlayerSchema.parse({
      id: "starter",
      name: "Player One",
      templatePosition: 15,
      templateApplied: true,
      lineupSlot: 1,
      ...Object.fromEntries(PRIORITY_ATTRIBUTE_KEYS.map((key) => [key, 0])),
      strength: value,
      tackling: value,
      rucking: value,
      discipline: value,
    });
    expect(lineupDropHighlight(player, 15)).toContain(`border-${color}-`);
    expect(lineupDropHighlight(player, 3)).toContain("border-blue-");
    const replacement = { ...player, lineupSlot: null };
    expect(lineupDropHighlight(replacement, 1)).toContain(
      value === 25 ? "border-blue-" : "border-green-",
    );
  },
);

function dragPlayer(rucking: number) {
  // A Fullback ignores rucking. At Loosehead Prop it contributes one fifth.
  return VirtualPlayerSchema.parse({
    id: "drag",
    name: "Player One",
    templatePosition: 15,
    templateApplied: true,
    ...Object.fromEntries(PRIORITY_ATTRIBUTE_KEYS.map((key) => [key, 60])),
    rucking,
  });
}

test.each([
  [100, 55, "Quality loss: 9 (Player loses: 1)", "red", "red"],
  [100, 65, "Quality loss: 7 (Player wins: 1)", "red", "green"],
  [20, 55, "Quality gain: 7 (Player loses: 1)", "green", "red"],
  [20, 65, "Quality gain: 9 (Player wins: 1)", "green", "green"],
] as const)(
  "dragging over a prop with rucking %i and incoming rucking %i reports %s",
  (current, incoming, expected, positionColor, playerColor) => {
    const html = renderToStaticMarkup(
      <LineupDragPreview
        player={dragPlayer(incoming)}
        targetSlot={1}
        occupant={{ ...dragPlayer(current), lineupSlot: 15 }}
      />,
    );
    expect(html.replaceAll(/<[^>]+>/g, "")).toBe(expected);
    expect(html.match(/text-(?:red|green)-400/g)).toEqual([
      `text-${positionColor}-400`,
      `text-${playerColor}-400`,
    ]);
  },
);

test("dragging handles vacant positions, ties, and starters playing outside their template", () => {
  const player = dragPlayer(65);
  const preview = (lineupSlot: number | null, targetSlot?: number, occupant?: VirtualPlayer) =>
    renderToStaticMarkup(
      <LineupDragPreview
        player={{ ...player, lineupSlot }}
        targetSlot={targetSlot}
        occupant={occupant}
      />,
    );
  expect(preview(null)).toMatch(/Player One.*\(FB\).*Player Quality 3 of 5 stars/);
  expect(preview(1)).toMatch(/Player One.*\(LHP\).*Player Quality 4 of 5 stars/);
  expect(preview(1, 15)).toContain(
    'Quality gain: <span class="text-green-400">60</span> (Player unchanged)',
  );
  expect(preview(1, 15, dragPlayer(100))).toContain("Quality unchanged (Player unchanged)");
  expect(preview(null, 1, dragPlayer(65))).toContain(
    'Quality unchanged (Player wins: <span class="text-green-400">1</span>)',
  );
});

test("each dropdown rates only draft replacements for its own position", () => {
  // Render the portalled choices inline so the server render includes them.
  const content = vi
    .spyOn(select, "SelectContent")
    .mockImplementation(({ children }) => <ul>{children}</ul>);
  const item = vi
    .spyOn(select, "SelectItem")
    .mockImplementation(({ children }) => <li>{children}</li>);
  try {
    const players = Array.from({ length: 25 }, (_, i) =>
      VirtualPlayerSchema.parse({
        ...Object.fromEntries(PRIORITY_ATTRIBUTE_KEYS.map((key) => [key, 0])),
        strength: 100,
        tackling: 100,
        rucking: 100,
        discipline: 100,
        id: "p-" + i,
        name: "Player " + i,
        lineupSlot: i + 1,
        templatePosition: 15,
        templateApplied: true,
      }),
    );
    players.push(VirtualPlayerSchema.parse({ id: "academy", name: "Academy", status: "youth" }));
    // The draft has moved the published number 1 to the bench.
    const replacements = [players[0], ...players.slice(16, 25)];
    const draft = JSON.stringify({
      revision: "manual",
      base: "0",
      value: JSON.stringify({
        starters: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [i + 1, "p-" + (i + 1)])),
        replacementIds: replacements.map((player) => player.id),
      }),
    });
    const html = renderPlayers(players, draft);
    const menus = Array.from(html.matchAll(/<ul>(.*?)<\/ul>/gs), (match) => match[1]);
    expect(menus).toHaveLength(15);
    for (const menu of menus) {
      const options = Array.from(menu.matchAll(/<li>(.*?)<\/li>/gs), (match) =>
        match[1].replaceAll(/<[^>]+>/g, "").replace(" =&gt; ", ""),
      );
      expect(options).toEqual(["Unassigned", ...replacements.map((player) => player.name + " FB")]);
      expect(menu.match(/Original Quality 1 of 5 stars/g)).toHaveLength(10);
      expect(menu).not.toContain("Position Quality 1 of 5 stars");
    }
    expect(menus[0].match(/=&gt;/g)).toHaveLength(10);
    expect(menus[0].match(/Position Quality 4 of 5 stars/g)).toHaveLength(10);
    expect(menus[14]).not.toContain("=&gt;");
    expect(menus[14]).not.toContain("Position Quality");
    expect(
      html.slice(html.indexOf('id="lineup-bench-title"')).match(/Player Quality 1 of 5 stars/g),
    ).toHaveLength(10);
  } finally {
    item.mockRestore();
    content.mockRestore();
  }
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

test("the entire occupied pitch card is draggable and vacant cards remain drop targets", () => {
  const html = renderLineup(true, 14);
  const pitch = html.slice(
    html.indexOf('id="lineup-pitch"'),
    html.indexOf('id="lineup-positions"'),
  );
  const cards = triggers(pitch);
  expect(cards.every((card) => card.includes("data-drop-slot="))).toBe(true);
  expect(cards.filter((card) => card.includes("data-drag-player="))).toHaveLength(14);
  expect(cards[14]).not.toContain("data-drag-player=");
  expect(pitch.match(/data-drag-player=/g)).toHaveLength(14);
  expect(html).not.toContain('draggable="true"');
  const bench = renderLineup(true).split('data-drop-bench=""')[1];
  expect(bench.match(/data-drag-player=/g)).toHaveLength(10);
  expect(pitch.match(/aria-label="Remove /g)).toHaveLength(14);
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

test("a vacant position keeps the draft recoverable but prevents publication and onboarding", () => {
  const draft = JSON.stringify({
    revision: "cleared",
    base: "0",
    value: JSON.stringify({
      starters: Object.fromEntries(
        Array.from({ length: 15 }, (_, i) => [i + 1, i === 2 ? null : "player-" + i]),
      ),
      replacementIds: ["player-2", ...Array.from({ length: 10 }, (_, i) => "player-" + (i + 15))],
    }),
  });
  const save = /<button [^>]*>Save Line[^<]*<\/button>/;
  const html = renderLineup(true, 25, draft);
  expect(html.match(save)?.[0]).toContain('disabled=""');
  expect(html).toContain("Draft saved");
  expect(html).toContain("Discard Draft");
  expect(html.match(/<button [^>]*>Auto-Assign<\/button>/)?.[0]).not.toContain('disabled=""');
  expect(html).toContain("Replacements &amp; Unpositioned (11)");
  expect(renderLineup(false, 25, draft, [], true).match(save)?.[0]).toContain('disabled=""');
  expect(renderLineup(false).match(save)?.[0]).toContain('disabled=""');
});

test.each([0, 1, 4, 5, 15])(
  "Auto-Assign previews only the %i changed jerseys in numerical order",
  (count) => {
    const players = new Map(
      Array.from({ length: 16 }, (_, i) => {
        const player = VirtualPlayerSchema.parse({
          id: "p" + i,
          name: "Player " + i,
          lineupSlot: i + 1,
          templatePosition: i === 15 ? 15 : i + 1,
          templateApplied: i !== 1,
          ...Object.fromEntries(PRIORITY_ATTRIBUTE_KEYS.map((key) => [key, 60])),
          rucking: 65,
        });
        return [player.id, player] as const;
      }),
    );
    const starters = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [i + 1, "p" + i]));
    const proposed = { starters, replacementIds: ["p15"] };
    const current: DraftLineup = structuredClone(proposed);
    for (let slot = 1; slot <= count; slot++) {
      current.replacementIds.push(starters[slot]);
      current.starters[slot] = slot === 1 ? current.replacementIds.shift()! : null;
    }
    const html = renderToStaticMarkup(
      <AutoAssignPreview current={current} proposed={proposed} players={players} />,
    );
    if (!count) {
      expect(html).toBe("");
      return;
    }
    const rows = html.split("<tbody>")[1].match(/<tr\b.*?<\/tr>/gs) ?? [];
    expect(rows).toHaveLength(count);
    expect(html.includes('tabindex="0"')).toBe(count > 4);
    rows.forEach((row, i) => {
      const cells = row.match(/<td\b.*?<\/td>/gs) ?? [];
      expect(cells).toHaveLength(3);
      expect(cells[0]).toContain("#" + (i + 1) + "<");
      expect(cells[0]).toContain(i === 0 ? "Player 15" : "Unassigned");
      if (i === 0) {
        // The current Fullback and proposed prop are both rated for jersey #1.
        expect(cells[0]).toMatch(/Player 15.*> FB<.*Player Quality 4 of 5 stars/);
        expect(cells[2]).toMatch(/Player 0.*> LHP<.*Player Quality 4 of 5 stars/);
      } else {
        expect(cells[0]).not.toContain("data-candidate-code");
      }
      if (i === 1) {
        expect(cells[2]).not.toContain("data-candidate-code");
      }
      expect(cells[1]).toContain("&lt;&lt;");
      expect(cells[2]).toContain("Player " + i + "<");
      expect(cells[2]).toContain("Player Quality");
    });
  },
);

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
  const trigger = /<button [^>]*>Auto-Assign<\/button>/;
  expect(renderLineup(false).match(trigger)?.[0]).not.toContain("aria-haspopup");
  const button = renderLineup(true, 17, draft).match(trigger)?.[0];
  expect(button).toContain('aria-haspopup="dialog"');
  expect(button).toContain('aria-description="Keeps your saved starters');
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
    const trigger = /<button [^>]*>Auto-Assign<\/button>/;
    expect(
      renderLineup(false, 16, undefined, templates, onboarding).match(trigger)?.[0],
    ).not.toContain('disabled=""');
    const html = renderLineup(false, 16, draft, templates, onboarding);
    expect(html.match(trigger)?.[0]).toContain('disabled=""');
    expect(html.match(trigger)?.[0]).not.toContain("aria-description");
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
  expect(bench.match(/\([A-Z0-9]{2,3}\)/g)).toEqual(["(LHP)", "(HK)", "(HK)", "(FB)"]);
  expect(bench).not.toContain("• Age");
  expect(bench.match(/Player Quality [1-5] of 5 stars/g)).toHaveLength(5);
  expect(html).toMatch(
    /<button[^>]*disabled=""[^>]*>Save Lineout &amp; Finish Onboarding<\/button>/,
  );
  expect(html).not.toContain(">Save Lineup</button>");
});
