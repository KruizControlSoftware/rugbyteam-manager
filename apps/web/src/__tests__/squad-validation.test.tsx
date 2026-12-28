import { shouldShowBackToTop } from "../components/BackToTop";
import {
  PLAYER_ATTRIBUTE_RULES,
  PRIORITY_ATTRIBUTE_KEYS,
  calculatePlayerQuality,
  OpponentRatingsSchema,
  VirtualPlayerSchema,
} from "@rugbyteam-manager/schemas";
import type { VirtualPlayer } from "@rugbyteam-manager/schemas";
import { renderWithTooltips } from "./render-with-tooltips";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { SquadPlayerAttributes } from "../components/SquadPlayerAttributes";
import { PlayerName } from "../components/PlayerName";
import { OpponentSquare } from "../components/ui/rating";
import { TooltipProvider } from "../components/ui/tooltip";
import { buildTemplateStats, Route } from "../routes/_authenticated/onboarding-squad";

vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: vi.fn(),
  useRouter: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

test("opponents see colour squares without numeric ratings or visible descriptions", () => {
  for (const [band, colour] of [
    ["rose", "rose-200"],
    ["amber", "amber-200"],
    ["sky", "sky-100"],
    ["emerald", "emerald-200"],
  ] as const) {
    const markup = renderWithTooltips(<OpponentSquare colour={band} label="Player Quality" />);
    expect(markup).toContain(`aria-label="Player Quality — ${band}"`);
    expect(markup).toContain(`bg-current text-${colour}`);
    expect(markup).toContain('role="img"');
    expect(markup).toMatch(/><\/span>$/);
  }
});

test("the public tooltip shows age, height and position but keeps the strength values private", () => {
  const ratings = OpponentRatingsSchema.parse({
    template: "LHP",
    age: 23,
    height: "Medium",
    quality: "sky",
    constitution: "rose",
    energy: "amber",
    morale: "emerald",
    skills: { strength: "sky", handling: "amber" },
  });
  const html = renderWithTooltips(<SquadPlayerAttributes player={{ name: "Forward", ratings }} />);
  const text = html.replaceAll(/<[^>]+>/g, "");
  expect(text).toContain("Loosehead Prop");
  expect(text).toContain("Age 23");
  expect(text).toContain("Height Medium");
  expect(text.replace("23", "")).not.toMatch(/\d|Poor|Lacking|Good|Excellent/);
  expect(html.match(/role="img"/g)).toHaveLength(6);
  expect(html).toContain("text-sky-300 font-bold underline");
  expect(html).toContain("bg-current text-amber-200");
  expect(html).toContain("Attribute legend");
  for (const extra of [
    { quality: 87 },
    { height: 2 },
    { skills: { strength: 70 } },
    { speed: 80 },
  ]) {
    expect(OpponentRatingsSchema.safeParse({ ...ratings, ...extra }).success).toBe(false);
  }
});

function renderDraft(
  name: string,
  editing = false,
  position: number | null = 1,
  templateApplied = false,
) {
  const players = editing
    ? [
        VirtualPlayerSchema.parse({
          id: "saved",
          name: "Saved Player",
          age: 20,
          positionGroup: "Front Row",
        }),
      ]
    : [];
  const savedDraft = JSON.stringify({
    count: players.length,
    editingId: editing ? "saved" : null,
    exactTemplate: true,
    name,
    age: 20,
    position,
    templateApplied,
    stats: buildTemplateStats(1, "active", 20),
  });
  return renderSquad(players, savedDraft);
}

function renderSquad(players: Array<VirtualPlayer>, savedDraft: string | null) {
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    profile: { id: "fixture", createdAt: "2026-01-01T10:00:00.000Z", teamName: "Test", savedDraft },
    players,
  });
  const Squad = Route.options.component!;
  return renderWithTooltips(
    <TooltipProvider>
      <Squad />
    </TooltipProvider>,
  );
}

test("only a complete squad outside an edit can open the permanent lock dialog", () => {
  const players = Array.from({ length: 35 }, (_, index) =>
    VirtualPlayerSchema.parse({
      id: String(index),
      name: "Saved Player",
      status: index < 25 ? "active" : "youth",
      age: 18,
    }),
  );
  const trigger = /<button[^>]*>Lock 35 Players &amp; Proceed to Team Skills<\/button>/;
  expect(renderSquad(players.slice(0, 34), null)).not.toMatch(trigger);
  const ready = renderSquad(players, null).match(trigger)?.[0];
  expect(ready).toContain('aria-haspopup="dialog"');
  expect(ready).toContain('aria-expanded="false"');
  expect(ready).not.toContain('disabled=""');

  const edit = JSON.stringify({
    count: 35,
    editingId: "34",
    exactTemplate: true,
    name: "Edited Player",
    age: 18,
    position: 1,
    stats: buildTemplateStats(1, "youth", 18),
  });
  expect(renderSquad(players, edit).match(trigger)?.[0]).toContain('disabled=""');
});

test("Quality uses the current weighted skills, skipping zero stars and non-template attributes", () => {
  const player = VirtualPlayerSchema.parse({
    id: "p",
    name: "Example",
    templatePosition: 1,
    templateApplied: true,
    strength: 100,
    tackling: 65,
    rucking: 70,
    discipline: 90,
    stamina: 54,
    composure: 33,
    handling: 31,
    speed: 100,
    agility: 100,
    vision: 100,
    kicking: 100,
  });
  // Loosehead Prop has four crucial attributes, two important and one niche.
  expect(calculatePlayerQuality(player)).toBe(Math.round((325 * 5 + 87 * 2 + 31) / 25));
  const changed = {
    ...player,
    speed: 0,
    kicking: 0,
    agility: 0,
    vision: 0,
    aggression: 0,
    constitution: 1,
    energy: 2,
    morale: 3,
    lineupSlot: 16,
  };
  expect(calculatePlayerQuality(changed)).toBe(73);
  expect(calculatePlayerQuality({ ...changed, handling: 39 })).toBe(74);
  expect(calculatePlayerQuality({ ...changed, templateApplied: false })).toBe(Math.round(443 / 11));
  expect(calculatePlayerQuality({ ...changed, templatePosition: null })).toBe(Math.round(443 / 11));
  // Left Winger is a very different role from this player's Loosehead Prop template.
  const winger = { ...changed, lineupSlot: 11 };
  expect(calculatePlayerQuality(winger)).toBe(Math.round(626 / 23));
  expect(calculatePlayerQuality({ ...winger, templateApplied: false })).toBe(Math.round(626 / 23));
  expect(calculatePlayerQuality(winger, 1)).toBe(73);
  expect(calculatePlayerQuality(winger, 25)).toBe(73);
  expect(calculatePlayerQuality(winger, null)).toBe(73);
  expect(calculatePlayerQuality(winger)).toBe(27);
});

test.each([
  [0, 1, "#000000"],
  [20, 1, "#000000"],
  [21, 2, "#f59e0b"],
  [30, 2, "#f59e0b"],
  [31, 2, "#f59e0b"],
  [40, 2, "#f59e0b"],
  [41, 3, "#38bdf8"],
  [59, 3, "#38bdf8"],
  [60, 3, "#38bdf8"],
  [61, 4, "#10b981"],
  [74, 4, "#10b981"],
  [75, 4, "#10b981"],
  [80, 4, "#10b981"],
  [81, 5, "#ffd700"],
  [100, 5, "#ffd700"],
] as const)(
  "Quality %i shows %i stars with the same fill inline and in tooltips",
  (value, stars, color) => {
    const player = VirtualPlayerSchema.parse({
      id: "test",
      name: "Rugby Player",
      templatePosition: 9,
      templateApplied: true,
    });
    for (const key of PRIORITY_ATTRIBUTE_KEYS) {
      player[key] = value;
    }
    const html = renderWithTooltips(<PlayerName player={player} />);
    expect(html).toContain("quality-stars");
    expect(html).toContain(`fill="${color}"`);
    const tooltip = renderWithTooltips(<PlayerName player={player} inTooltip />);
    expect(tooltip).toContain(`fill="${color}"`);
    expect(html.includes('stroke="#cbd5e1"')).toBe(stars === 1);
    expect(html.match(/<svg\b/g)).toHaveLength(1);
    expect(html.match(/<path\b/g)).toHaveLength(stars);
    expect(html).toContain(`aria-label="Player Quality ${stars} of 5 stars"`);
    expect(html.replaceAll(/<[^>]+>/g, "")).toBe("Rugby Player");
  },
);

test("the player tooltip shows only starred attributes and their priorities, including all 11 for custom players", () => {
  const player = VirtualPlayerSchema.parse({
    id: "private-player-id",
    name: "Sam Smith",
    status: "youth",
    age: 17,
    height: 2,
    kicking: 78,
    availableTrainingPoints: 0,
  });
  const html = renderWithTooltips(<SquadPlayerAttributes player={player} />);
  const fields = PRIORITY_ATTRIBUTE_KEYS;
  expect(html).not.toContain("quality-stars");
  expect(html.match(/aria-label="Player Quality [1-5] of 5 stars"/g)).toHaveLength(1);
  expect(html).toContain('aria-label="Attribute legend"');
  expect(html.match(/<svg\b/g)).toHaveLength(fields.length + 2);
  expect([...html.matchAll(/aria-description="([^"]+)"/g)].map((match) => match[1]).sort()).toEqual(
    fields.map((key) => PLAYER_ATTRIBUTE_RULES[key].label).sort(),
  );
  expect(html).toContain("Custom Setting");
  expect(html).toContain('text-emerald-200">78<');
  expect(html.match(/>Niche</g)).toHaveLength(11);
  const templated = renderWithTooltips(
    <SquadPlayerAttributes
      player={{ ...player, templateApplied: true, templatePosition: 1, strength: 78 }}
    />,
  );
  expect(templated).toContain('text-emerald-300 font-bold underline">78<');
  expect(templated).not.toContain('aria-description="Kicking"');
  expect(templated.match(/>Crucial</g)).toHaveLength(4);
  expect(templated.match(/>Important</g)).toHaveLength(2);
  expect(templated.match(/>Niche</g)).toHaveLength(1);
  expect(html).toContain("Constitution");
  expect(html).toContain("Energy");
  expect(html).toContain("Morale");
  expect(html).toContain("Height Tall");
  expect(html).toContain("Age 17");
  expect(html).toContain("text-yellow-300");
  expect(html).not.toContain(player.id);
});

test("training previews keep the common legend and player details alongside projected gains", () => {
  const player = VirtualPlayerSchema.parse({
    id: "club-player",
    name: "Test",
    age: 22,
    height: 1,
    constitution: 75,
    energy: 0,
    morale: 61,
    templatePosition: 1,
    templateApplied: true,
  });
  const bar = { currentValue: 40, max: 100, priorUnappliedGain: 2, thisExerciseDelta: 3 };
  const html = renderWithTooltips(
    <SquadPlayerAttributes
      player={player}
      trainingBars={[
        { ...bar, label: "Strength", key: "strength" },
        { ...bar, label: "Agility", key: "agility" },
      ]}
    />,
  );
  for (const field of [
    "Attribute legend",
    "lucide-info",
    "text-yellow-300",
    "Age 22",
    "Height Medium",
    "Constitution",
    "Energy",
    "Morale",
    "Excellent",
    "Poor",
    "Good",
    "Strength",
    "+2",
    "+3",
  ]) {
    expect(html).toContain(field);
  }
  expect(html).not.toContain("Agility");
  expect(html).not.toMatch(/>(75|0%|61)</);
});

test("editor priorities follow the applied template, not just the selected position", () => {
  const applied = renderDraft("Sam", false, 1, true);
  expect(applied).toContain('aria-label="60, Good"');
  expect(applied).toContain("text-neutral-400 w-8");
  expect(applied).toContain("font-bold underline w-8");
  const custom = renderDraft("Sam", false, 1, false);
  expect(custom).not.toContain("text-neutral-400 w-8");
  expect(custom).not.toContain("underline w-8");
  expect(custom.match(/text-(?:rose|amber|sky|emerald)-200 w-8/g)).toHaveLength(11);
});

test("each review card has one keyboard-accessible edit action and no role-only title", () => {
  const html = renderDraft("Sam", true);
  const review = html.slice(html.indexOf('id="squad-review"'));
  expect(review.match(/<button\b/g)).toHaveLength(1);
  const action = review.match(/<button[^>]*type="button"[^>]*>.*?<\/button>/s)?.[0];
  expect(action?.replaceAll(/<[^>]+>/g, "")).toContain("#1 Saved Player");
  expect(action).toMatch(/aria-label="Player Quality [1-5] of 5 stars"/);
  expect(review).toContain("lucide-pencil");
  expect(review).not.toContain('title="Starters"');
  expect(review).not.toContain(">Edit<");
});

test("only editable text can be selected and the current height is skipped by Tab", () => {
  const html = renderDraft("Sam");
  expect(html).toMatch(/^<div[^>]*select-none/);
  expect(html).toMatch(/<input[^>]*select-text[^>]*id="wizard-player-name"/);
  expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*tabindex="-1"/i);
  expect(html).toMatch(/<button[^>]*aria-label="Increase Strength by 1"/);
});

test("the back-to-top arrow only appears at the bottom on larger screens", () => {
  const page = { clientHeight: 800, scrollHeight: 3000 };
  expect(shouldShowBackToTop({ ...page, scrollTop: 800 }, false)).toBe(false);
  expect(shouldShowBackToTop({ ...page, scrollTop: 2198 }, false)).toBe(false);
  expect(shouldShowBackToTop({ ...page, scrollTop: 2199.5 }, false)).toBe(true);
  expect(shouldShowBackToTop({ ...page, scrollTop: 2200 }, false)).toBe(true);
});

test("small screens show the arrow after one viewport or at an earlier page bottom", () => {
  const page = { clientHeight: 640, scrollHeight: 3000 };
  expect(shouldShowBackToTop({ ...page, scrollTop: 639 }, true)).toBe(false);
  expect(shouldShowBackToTop({ ...page, scrollTop: 640 }, true)).toBe(true);
  expect(shouldShowBackToTop({ ...page, scrollTop: 1500 }, true)).toBe(true);
  expect(shouldShowBackToTop({ ...page, scrollHeight: 900, scrollTop: 260 }, true)).toBe(true);
});

test("the arrow stays hidden at the top and on pages that fit the window", () => {
  for (const smallScreen of [true, false]) {
    expect(
      shouldShowBackToTop({ clientHeight: 800, scrollHeight: 801, scrollTop: 0 }, smallScreen),
    ).toBe(false);
    expect(
      shouldShowBackToTop({ clientHeight: 800, scrollHeight: 800, scrollTop: 0 }, smallScreen),
    ).toBe(false);
  }
});

test.each(["", "   "])(
  "a blank draft name disables confirmation and identifies the field error",
  (value) => {
    const html = renderDraft(value);
    expect(html).toMatch(/<input[^>]*aria-invalid="true"[^>]*aria-describedby="wizard-name-error"/);
    expect(html).toContain("Player name is required");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
  },
);

test.each(["A", "Al", "  Al "])(
  "a short name %j survives a reload but cannot be confirmed",
  (name) => {
    const html = renderDraft(name);
    expect(html).toContain(`value="${name}"`);
    expect(html).toContain("Use at least 3 characters");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
  },
);

test.each([3, 30])("a valid %i-character name enables confirmation", (length) => {
  const html = renderDraft("a".repeat(length));
  expect(html).not.toContain("wizard-name-error");
  expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Save Player \(1\/35\)/);
  expect(html).not.toMatch(/<button[^>]*type="submit"[^>]*disabled/);
});

test("the 25-player counter and squad status include the entire A-side", () => {
  const html = renderDraft("Sam");
  expect(html).toContain("Define Player #1 of 25");
  expect(html).toContain("Create 25 A-side players, then 10 youth players.");
  expect(html).toMatch(/>A-side<\/div><div[^>]*>0 \/ 25<\/div>/);
  expect(html).toMatch(/Status: <strong[^>]*text-sky-400[^>]*>A-side<\/strong>/);
  expect(html).not.toMatch(/\bactive\b/i);
});

test("the first youth player's status is orange once the A-side is full", () => {
  const players = Array.from({ length: 25 }, (_, index) =>
    VirtualPlayerSchema.parse({ id: String(index), name: "Saved Player", age: 20 }),
  );
  const html = renderSquad(players, null);
  expect(html).toContain("Define Youth Player #1 of 10");
  expect(html).toContain("Save Youth (26/35)");
  expect(html).toMatch(/Status: <strong[^>]*text-orange-400[^>]*>Youth<\/strong>/);
});

test("the second youth player and edits use the same primary save action", () => {
  const players = Array.from({ length: 26 }, (_, index) =>
    VirtualPlayerSchema.parse({
      id: String(index),
      name: "Saved Player",
      status: index === 25 ? "youth" : "active",
      age: 18,
    }),
  );
  const youth = renderSquad(players, null);
  const edit = renderDraft("Sam", true);
  expect(youth).toContain("Save Youth (27/35)");
  expect(edit).toContain("Save Changes");
  for (const html of [youth, edit, renderDraft("Sam")]) {
    expect(html).toMatch(/<button[^>]*bg-blue-600[^>]*type="submit"[^>]*aria-keyshortcuts="Enter"/);
  }
});

test("the default position alone does not display a group", () => {
  const html = renderDraft("Sam");
  expect(html).toContain("Status:");
  expect(html).not.toContain("Group:");
});

test("the draft status stays centered between reset and the save actions in both modes", () => {
  const draft = renderDraft("Sam");
  const edit = renderDraft("Sam", true);
  for (const html of [draft, edit]) {
    expect(html).toMatch(/role="status"[^>]*text-center[^>]*text-slate-400/);
    expect(html).toMatch(/text-sky-300 italic[^>]*>Saving draft…<\/span>/);
  }
  expect(draft).not.toContain("Cancel Edit");
  expect(draft).toMatch(/Reset Attributes.*role="status".*Save Player/);
  expect(edit).toMatch(/Reset Attributes.*role="status".*Cancel Edit.*Save Changes/);
  expect(edit).toMatch(/<button[^>]*bg-red-700[^>]*type="button"[^>]*aria-keyshortcuts="Escape"/);
});

test("an applied template displays its group", () => {
  const html = renderDraft("Sam", false, 1, true);
  expect(html).toContain("Group:");
  expect(html).toContain("Front Row");
});

test("editing requires a name and a selected position", () => {
  const html = renderDraft("  ", true, null);
  expect(html).toContain('aria-describedby="wizard-position-error"');
  expect(html).toContain('aria-describedby="wizard-name-error"');
  expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled[^>]*>Save Changes/);
});

test("Generate All precedes the A-side counter and disappears once a player is saved", () => {
  const html = renderSquad([], null);
  expect(html).toMatch(/<button[^>]*bg-green-700[^>]*>Generate All<\/button>.*>A-side</);
  expect(renderDraft("Saved Player", true)).not.toContain("Generate All");
});
