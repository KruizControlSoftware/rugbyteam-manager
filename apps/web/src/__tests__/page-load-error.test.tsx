import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vite-plus/test";
import { ManagerDataError } from "../lib/manager-data";
import { PageLoadError, Route } from "../routes/__root";

vi.mock("@/lib/amplify-config", () => ({}));

test("the root route offers a reload after a dashboard read fails", () => {
  expect(Route.options.errorComponent).toBe(PageLoadError);
  const html = renderToStaticMarkup(
    <PageLoadError error={new ManagerDataError("weekly training schedule")} />,
  );
  expect(html).toContain('role="alert"');
  expect(html).toContain("weekly training schedule");
  expect(html).toContain(">Reload</button>");
});

test("unhandled errors do not expose raw service or identity details", () => {
  const html = renderToStaticMarkup(<PageLoadError error={new Error("private details")} />);
  expect(html).not.toContain("private details");
  expect(html).toContain(">Reload</button>");
});
