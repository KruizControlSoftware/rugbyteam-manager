import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "../components/ui/tooltip";

// Match the application's document shell when testing isolated views.
export function renderWithTooltips(view: ReactNode) {
  return renderToStaticMarkup(<TooltipProvider>{view}</TooltipProvider>);
}
