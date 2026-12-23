import "@/lib/amplify-config";
import { HeadContent, Navigate, Scripts, createRootRouteWithContext } from "@tanstack/react-router";
import { TooltipProvider } from "../components/ui/tooltip";
import { ManagerDataError } from "@/lib/manager-data";
import { Button } from "@/components/ui/button";

import appCss from "../styles.css?url";

import type { QueryClient } from "@tanstack/react-query";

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
      {
        title: "TanStack Start Starter",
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
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <section
        role="alert"
        className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-950/95 p-6 text-slate-100 shadow-xl"
      >
        <h1 className="text-xl font-semibold">Unable to load this page</h1>
        <p className="my-4 text-sm text-slate-200">
          {error instanceof ManagerDataError
            ? error.message
            : "Please check your connection and reload this page to try again."}
        </p>
        <Button type="button" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </section>
    </main>
  );
}

export function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body className="pb-[calc(4.5rem+env(safe-area-inset-bottom))] font-sans antialiased [overflow-wrap:anywhere] selection:bg-sky-400 selection:text-slate-950 sm:pb-0">
        <TooltipProvider>{children}</TooltipProvider>
        <Scripts />
      </body>
    </html>
  );
}
