import { renderWithTooltips } from "./render-with-tooltips";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { INITIAL_TEAM_SKILLS } from "../lib/chemistry-draft";
import { Route } from "../routes/_authenticated/onboarding-chemistry";

vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

function renderSkills(savedDraft: string | null) {
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    profile: {
      id: "fixture",
      createdAt: "2026-01-01T10:00:00.000Z",
      teamName: "Test",
      savedDraft,
      lineupDraft: null,
    },
    players: [],
    pooledPoints: 15,
  });
  const Skills = Route.options.component!;
  return renderWithTooltips(<Skills />);
}

test("the first lock opens a dialog and an invalid draft cannot open it", () => {
  const trigger = /<button[^>]*>Lock Skills &amp; Proceed<\/button>/;
  const ready = renderSkills(null).match(trigger)?.[0];
  expect(ready).toContain('aria-haspopup="dialog"');
  expect(ready).toContain('aria-expanded="false"');
  expect(ready).not.toContain('disabled=""');
  expect(renderSkills("invalid").match(trigger)?.[0]).toContain('disabled=""');
});

test("an already submitted allocation can resume setup without a second lock", () => {
  const html = renderSkills(
    JSON.stringify({
      kind: "chemistry",
      revision: "saved",
      skills: INITIAL_TEAM_SKILLS,
      submitted: true,
    }),
  );
  expect(html).not.toContain("Retry Setup");
  expect(html).not.toContain("Lock Skills &amp; Proceed");
});
