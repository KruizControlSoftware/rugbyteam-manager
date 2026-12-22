import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vite-plus/test";
import { Tooltip, TooltipTrigger } from "../components/ui/tooltip";
import { RootDocument } from "../routes/__root";

vi.mock("../lib/amplify-config", () => ({}));
vi.mock("../components/Header", () => ({ default: () => null }));
vi.mock("../components/Footer", () => ({ default: () => null }));
vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  HeadContent: () => <></>,
  Scripts: () => <></>,
}));

test("the root layout provides tooltip context to onboarding routes", () => {
  const html = renderToStaticMarkup(
    <RootDocument>
      <Tooltip>
        <TooltipTrigger>Height</TooltipTrigger>
      </Tooltip>
    </RootDocument>,
  );
  expect(html).toContain("Height");
});
