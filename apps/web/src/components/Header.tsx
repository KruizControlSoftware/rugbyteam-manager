import { TextHint } from "@/components/ui/tooltip";
import { PendingNotice } from "@/components/ui/notice";
import { useRecovery } from "@/components/RecoveryProvider";
import { Menu } from "lucide-react";
import { AppMenu, AppMenuItem, AppMenuSeparator } from "./ui/app-menu";
import type { ReactNode } from "react";
import { useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { signOut } from "aws-amplify/auth";
const navigation = [
  {
    label: "Home",
    view: "home",
    hint: "Open your club dashboard to see upcoming events, season progress and system status.",
  },
  {
    label: "Schedule",
    view: "schedule",
    hint: "View this month’s fixtures and results and set your preferred home kick-off time.",
  },
  {
    label: "Squad",
    view: "squad",
    hint: "View your club roster, compare player attributes and review team chemistry and tactical mastery.",
  },
  {
    label: "Planning",
    view: "planning",
    hint: "Choose your matchday lineup, plan weekly training and set triggers for automated behaviour during attended and unattended matches.",
  },
  {
    label: "Leaderboard",
    view: "leaderboard",
    hint: "View your match results, check the Championship standings and see where your club ranks globally.",
  },
] as const;
const unreadMailAndMessageCount = 0;

export default function Header({
  avatarUrl,
  children,
}: {
  avatarUrl: string;
  children?: ReactNode;
}) {
  const recover = useRecovery();
  const [loggingOut, setLoggingOut] = useState(false);
  const navigating = useRouterState({
    select: (state) =>
      state.status === "pending" &&
      state.resolvedLocation &&
      state.location.href !== state.resolvedLocation.href,
  });
  const currentHref = useRouterState({ select: (state) => state.location.href });
  const currentView = new URLSearchParams(currentHref.split("?")[1] ?? "").get("view") ?? "home";

  async function handleSignOut() {
    setLoggingOut(true);
    try {
      await signOut();
    } catch (error) {
      setLoggingOut(false);
      if (!recover(error, handleSignOut)) {
        recover(new Error("Reload to verify the current session."));
      }
      return;
    }
    // Drop authenticated router snapshots and in-memory editors before another sign-in.
    window.location.replace("/auth");
  }

  return (
    <header className="sticky top-0 z-50 border-b border-slate-800 bg-slate-950/95 px-3 text-slate-100 backdrop-blur-lg sm:px-6">
      {loggingOut && <PendingNotice message="Logging out…" />}
      {navigating && !loggingOut && (
        <div
          role="status"
          className="absolute inset-x-0 bottom-0 h-0.5 bg-sky-400 motion-safe:animate-pulse"
        >
          <span className="sr-only">Loading page…</span>
        </div>
      )}
      <nav
        aria-label="Primary navigation"
        className="dashboard-nav relative mx-auto flex min-h-14 max-w-7xl flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5"
      >
        <AppMenu
          align="start"
          trigger={
            <button
              type="button"
              aria-description="Open or close the main navigation menu."
              aria-label="Navigation menu"
              className="nav-toggle grid size-11 shrink-0 place-items-center rounded-md border border-slate-600 bg-slate-900 hover:border-sky-300 focus-visible:ring-2 focus-visible:ring-sky-400 data-[state=open]:bg-slate-800 md:hidden"
            >
              <Menu aria-hidden="true" className="size-6" />
            </button>
          }
        >
          {navigation.map((item) => (
            <AppMenuItem key={item.view} hint={item.hint}>
              <Link
                to="/"
                search={{ view: item.view }}
                aria-current={currentView === item.view ? "page" : undefined}
              >
                {item.label}
              </Link>
            </AppMenuItem>
          ))}
        </AppMenu>
        <div className="nav-links hidden min-w-0 flex-1 items-center gap-3 md:flex">
          {navigation.map((item) => (
            <Link
              aria-description={item.hint}
              key={item.view}
              to="/"
              search={{ view: item.view }}
              aria-current={currentView === item.view ? "page" : undefined}
              className={`whitespace-nowrap rounded-md px-3 py-2 text-sm font-semibold no-underline transition hover:bg-slate-800 hover:text-white ${currentView === item.view ? "bg-slate-800 text-white" : "text-slate-300"}`}
            >
              {item.label}
            </Link>
          ))}
        </div>
        {children}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <TextHint text="Mail and Messages">
            <Link
              to="/"
              search={{ view: "messages" }}

              aria-label="Mail and Messages"
              className="relative grid size-11 place-items-center rounded-md border border-slate-600 bg-slate-900 text-slate-100 no-underline transition hover:border-sky-300 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 32 32"
                className="size-6 sm:size-7"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 5H6a3 3 0 0 0-3 3v9a3 3 0 0 0 3 3h2v5l5-5h8a3 3 0 0 0 3-3V8a3 3 0 0 0-3-3Z" />
                <path d="M8 10h11M8 15h7M28 12v10a3 3 0 0 1-3 3h-1v4l-5-4h-5" />
              </svg>
              {unreadMailAndMessageCount > 0 && (
                <span className="absolute -right-2 -top-2 min-w-5 rounded-full bg-rose-500 px-1 text-center text-3xs font-bold leading-5 text-white shadow">
                  {unreadMailAndMessageCount > 99 ? "99+" : unreadMailAndMessageCount}
                </span>
              )}
            </Link>
          </TextHint>
          <AppMenu
            trigger={
              <button
                type="button"
                aria-description="Open the user menu to manage your account, edit your profile, open Preferences, consult the Wiki, ask for support or log out."
                aria-label="Open user menu"
                disabled={loggingOut}
                className="grid size-11 shrink-0 place-items-center rounded-full outline-none ring-sky-400 focus-visible:ring-2 data-[state=open]:ring-2"
              >
                <img
                  src={avatarUrl}
                  alt=""
                  className="size-10 rounded-full border border-slate-600 object-cover"
                />
              </button>
            }
          >
            <AppMenuItem hint="Manage your account settings.">
              <Link to="/" search={{ view: "account" }}>
                Account
              </Link>
            </AppMenuItem>
            <AppMenuItem hint="Edit your manager alias, preferred language, club colours and avatar.">
              <Link to="/" search={{ view: "profile" }}>
                Profile
              </Link>
            </AppMenuItem>
            <AppMenuItem hint="Open your game preferences.">
              <Link
                to="/"
                search={{ view: "preferences" }}
                aria-current={currentView === "preferences" ? "page" : undefined}
              >
                Preferences
              </Link>
            </AppMenuItem>
            <AppMenuSeparator />
            <AppMenuItem hint="Consult the online encyclopidia to better understand the mechanics behind this game.">
              <Link
                to="/"
                search={{ view: "wiki" }}
                aria-current={currentView === "wiki" ? "page" : undefined}
              >
                Wiki
              </Link>
            </AppMenuItem>
            <AppMenuItem hint="Send a request for assistance to support via an online form.">
              <Link
                to="/"
                search={{ view: "support" }}
                aria-current={currentView === "support" ? "page" : undefined}
              >
                Support
              </Link>
            </AppMenuItem>
            <AppMenuSeparator />
            <AppMenuItem hint="End your current session and return to the login screen.">
              <button type="button" onClick={() => void handleSignOut()} className="text-rose-300">
                Log out
              </button>
            </AppMenuItem>
          </AppMenu>
        </div>
      </nav>
    </header>
  );
}
