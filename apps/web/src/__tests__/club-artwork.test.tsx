import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { BOT_AVATAR, BotAvatar, TeamName } from "../components/BotAvatar";
import { TeamKitPicker } from "../components/TeamKitPicker";
import { DEFAULT_AVATAR_128 } from "../lib/avatar";
import { Route } from "../routes/onboarding";

vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

test("club setup keeps its original manager placeholder", () => {
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ userId: "test", savedDraft: null });
  const ClubSetup = Route.options.component!;
  const html = renderToStaticMarkup(<ClubSetup />);
  expect(decodeURIComponent(DEFAULT_AVATAR_128)).toContain("Robo-Rugby robot");
  expect(html).toContain(DEFAULT_AVATAR_128);
  expect(html).not.toContain(BOT_AVATAR);
  const text = html.replaceAll(/<[^>]*>/g, "");
  expect(text).toContain("Found your Robo-Rugby Club");
  expect(text).toContain("Preferred Home Kick-Off Time");
  expect(text).not.toContain("Kick-Off Time (local)");
  expect(text).toContain("Establish Club &amp; Build Squad");
  expect(text).toContain("Establish Club &amp; Generate Squad");
});

test("bot teams use the dedicated silver robot without circular cropping", () => {
  const html = renderToStaticMarkup(<BotAvatar />);
  expect(html).toContain(BOT_AVATAR);
  expect(html).not.toContain("rounded-full");
  expect(BOT_AVATAR).not.toBe(DEFAULT_AVATAR_128);
});

test("both square kit previews use their own chosen color", () => {
  const html = renderToStaticMarkup(
    <TeamKitPicker
      jerseyColor="#10b981"
      shortsColor="#0e162c"
      onJerseyChange={vi.fn()}
      onShortsChange={vi.fn()}
    />,
  );
  const previews = Array.from(html.matchAll(/src="data:image\/svg\+xml,([^"]+)"/g), (match) =>
    decodeURIComponent(match[1]),
  );
  expect(previews).toHaveLength(2);
  expect(previews[0]).toContain('fill="#10B981"');
  expect(previews[1]).toContain('fill="#0E162C"');
  for (const preview of previews) {
    expect(preview).toContain('viewBox="0 0 64 64"');
    expect(preview).not.toContain("__KIT_COLOR__");
  }
});

test.each([false, true])("kit colors have one non-submit button each, disabled=%s", (disabled) => {
  const html = renderToStaticMarkup(
    <TeamKitPicker
      jerseyColor="#ED2222"
      shortsColor="#00007F"
      onJerseyChange={vi.fn()}
      onShortsChange={vi.fn()}
      disabled={disabled}
    />,
  );
  const buttons = html.match(/<button\b[^>]+>/g) ?? [];
  const swatches = html.match(/<input\b[^>]+>/g) ?? [];
  expect(buttons).toHaveLength(2);
  expect(swatches).toHaveLength(2);
  for (const [index, item] of ["jersey", "shorts"].entries()) {
    const button = buttons[index];
    expect(button).toContain('type="button"');
    expect(button).toContain(`aria-label="Choose ${item} color"`);
    expect(button).not.toMatch(/tabindex/i);
    const description = button.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toContain(`<p id="${description}"`);
    expect(swatches[index]).toContain('type="color"');
    expect(swatches[index]).toMatch(/tabindex="-1"/i);
    for (const element of [button, swatches[index]]) {
      expect(element.includes('disabled=""')).toBe(disabled);
    }
  }
});

test("only robot names receive the silver finish", () => {
  expect(renderToStaticMarkup(<TeamName name="Falcons" bot />)).toContain(
    'class="robot-team-name"',
  );
  expect(renderToStaticMarkup(<TeamName name="Falcons" bot={false} />)).toBe("Falcons");
});
