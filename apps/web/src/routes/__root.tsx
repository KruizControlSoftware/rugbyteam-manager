import "@/lib/amplify-config";
import {
  useHydrated,
  HeadContent,
  Navigate,
  Scripts,
  createRootRouteWithContext,
} from "@tanstack/react-router";
import { TooltipProvider } from "../components/ui/tooltip";
import { ManagerDataError } from "@/lib/manager-data";
import { prepareRegistrationStorage } from "@/lib/pending-registration";
import { announceSessionChanges } from "@/lib/manager-session";

import { RecoveryProvider } from "@/components/RecoveryProvider";
import { RecoveryDialog } from "@/components/RecoveryDialog";

import appCss from "../styles.css?url";

import { useEffect } from "react";
import type { ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";

prepareRegistrationStorage();

interface MyRouterContext {
  queryClient: QueryClient;
}

const THEME_INIT_SCRIPT = `(function(){try{var stored=window.localStorage.getItem('theme');var mode=(stored==='light'||stored==='dark'||stored==='auto')?stored:'auto';var prefersDark=window.matchMedia('(prefers-color-scheme: dark)').matches;var resolved=mode==='auto'?(prefersDark?'dark':'light'):mode;var root=document.documentElement;root.classList.remove('light','dark');root.classList.add(resolved);if(mode==='auto'){root.removeAttribute('data-theme')}else{root.setAttribute('data-theme',mode)}root.style.colorScheme=resolved;}catch(e){}})();`;

export const Route = createRootRouteWithContext<MyRouterContext>()({
  head: () => ({
    meta: [
      {
        charSet: "utf8",
      },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1, viewport-fit=cover",
      },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/nav/home.svg" },
      {
        rel: "stylesheet",
        href: appCss,
      },
    ],
  }),
  notFoundComponent: () => <Navigate to="/" replace />,
  errorComponent: PageLoadError,
  shellComponent: RootDocument,
});

export function PageLoadError({ error }: { error: unknown }) {
  const message =
    error instanceof ManagerDataError
      ? error.message
      : "Unable to load this page. Please check your connection and reload this window.";
  // The dialog portal mounts after hydration. The initial HTML still provides a way back.
  if (!useHydrated()) {
    return (
      <main className="grid min-h-dvh place-items-center text-white">
        <section role="alert" className="bg-slate-950 p-6">
          <p>{message}</p>
          <a href="">Reload</a>
        </section>
      </main>
    );
  }
  return <RecoveryDialog sync="reload" message={message} />;
}

export function RootDocument({ children }: { children: ReactNode }) {
  useEffect(announceSessionChanges, []);
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <title>Robo-Rugby Manager</title>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body className="pb-[env(safe-area-inset-bottom,0px)] font-sans antialiased [overflow-wrap:anywhere] selection:bg-sky-400 selection:text-slate-950">
        <TooltipProvider>
          <RecoveryProvider>{children}</RecoveryProvider>
        </TooltipProvider>
        <Scripts />
      </body>
    </html>
  );
}
