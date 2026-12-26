import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { AppMenu, AppMenuItem } from "../components/ui/app-menu";
import { Table } from "../components/ui/table";

const views = import.meta.glob<string>(["../routes/**/*.tsx", "../components/**/*.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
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
