import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { AppMenu, AppMenuItem } from "../components/ui/app-menu";
import { DashboardPlaceholder } from "../components/DashboardPlaceholder";
import { Table } from "../components/ui/table";
import { DEFAULT_TOOLTIP_DELAY } from "../components/ui/tooltip";
import { CriticalNotice, FloatingNotice } from "../components/ui/notice";

const views = import.meta.glob<string>(["../routes/**/*.tsx", "../components/**/*.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

test("hover hints use the shared delay and avoid browser-controlled title tooltips", () => {
  expect(DEFAULT_TOOLTIP_DELAY).toBe(1500);
  const overrides = Object.keys(views).filter((path) => /\bdelayDuration=\{\d/.test(views[path]));
  expect(overrides).toEqual([]);
  // Interactive previews use popovers and do not inherit TooltipProvider's delay.
  const previews = views["../components/SquadPlayerAttributes.tsx"];
  const icon = previews.match(
    /<Popover\.Trigger\s+aria-label="Attribute legend"[\s\S]*?onPointerEnter=\{\(event\) => \{([\s\S]*?)}}/,
  );
  expect(icon?.[1]).toContain("showLegend(true);");
  expect(previews).toContain("showLegend(true, false, legend.open ? 0 : DEFAULT_TOOLTIP_DELAY)");
  for (const handler of previews
    .replace(icon?.[0] ?? "", "")
    .matchAll(/onPointer(?:Enter|Over)=\{\(event\) => \{([\s\S]*?)}}/g)) {
    expect(handler[1]).toContain("DEFAULT_TOOLTIP_DELAY");
  }
  const nativeHints = Object.keys(views).filter((path) =>
    /<(?:[a-z][\w-]*|Button|Link)\b[^>]*\stitle=/.test(views[path]),
  );
  expect(nativeHints).toEqual([]);
});

test("nonblocking warnings float without reflow and blocking errors stay prominent", () => {
  const warning = renderToStaticMarkup(<FloatingNotice above message="Already assigned" />);
  expect(warning).toContain('role="status"');
  expect(warning).toContain("absolute");
  expect(warning).toContain("text-amber-200");
  expect(renderToStaticMarkup(<FloatingNotice message="Unavailable" />)).toContain("fixed");
  const failure = renderToStaticMarkup(<CriticalNotice message="Could not load the match" />);
  expect(failure).toContain('role="alert"');
  expect(failure).toContain("border-red-400");
  expect(failure).not.toContain("fixed");
});

test("app menus start collapsed and expose their state to keyboard users", () => {
  const html = renderToStaticMarkup(
    <AppMenu trigger={<button type="button">Navigation menu</button>}>
      <AppMenuItem>
        <a href="/">Home</a>
      </AppMenuItem>
    </AppMenu>,
  );
  expect(html).toContain('aria-haspopup="menu"');
  expect(html).toContain('aria-expanded="false"');
  expect(html).not.toContain('role="menuitem"');
});

test.each([
  ["account", "Account"],
  ["preferences", "Preferences"],
  ["messages", "Message Center"],
  ["wiki", "Wiki"],
  ["support", "Support"],
] as const)("the %s placeholder has its own heading and no active form", (view, title) => {
  const html = renderToStaticMarkup(<DashboardPlaceholder view={view} />);
  expect(html).toContain(`>${title}</h1>`);
  expect(html).not.toContain("<form");
});

test("routes use the shared dropdown behavior for action menus", () => {
  const customMenus = Object.entries(views)
    .filter(
      ([path, source]) =>
        path !== "../components/ui/app-menu.tsx" &&
        /\bDropdownMenu\b|role=["']menu["']|<details\b[^>]*>[\s\S]*?<Link\b[^]*?<\/details>/.test(
          source,
        ),
    )
    .map(([path]) => path);
  expect(customMenus).toEqual([]);
});

test("page layouts omit the template footer and fixed bottom navigation", () => {
  const withFooter = Object.keys(views).filter((path) =>
    /<Footer\b|<nav\b[^>]*bottom-0/.test(views[path]),
  );
  expect(withFooter).toEqual([]);
});

test("scrollable list tables use the shared container that pins their first column", () => {
  const html = renderToStaticMarkup(<Table />);
  expect(html).toContain('data-slot="table-container"');
  expect(html).toContain("overflow-x-auto");

  // The calendar pages through whole weekdays. Its first day must scroll with the others.
  const unpinned = Object.keys(views).filter(
    (path) =>
      path !== "../components/MatchCalendar.tsx" &&
      /<[^>]*\boverflow-(?:x-)?(?:auto|scroll)\b[^>]*>\s*<table\b/.test(views[path]),
  );
  expect(unpinned).toEqual([]);
});

test("switching between squad and planning remounts each tab bar on its own first panel", () => {
  const route = views["../routes/_authenticated/index.tsx"];
  expect(route).toContain('<Tabs key="squad" defaultValue="players">');
  expect(route).toContain('<Tabs key="planning" defaultValue="lineup">');
  expect(route).toContain('useState("results")');
});
