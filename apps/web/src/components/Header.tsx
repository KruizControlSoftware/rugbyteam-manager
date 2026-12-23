import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { getCurrentUser, signOut } from "aws-amplify/auth";
import { getUrl } from "aws-amplify/storage";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { DEFAULT_AVATAR_128 } from "@/lib/avatar";

const navigation = [
  { label: "Home", view: "home", icon: "/nav/home.svg" },
  { label: "Schedule", view: "schedule", icon: "/nav/schedule.svg" },
  { label: "Planning", view: "planning", icon: "/nav/planning.svg" },
  { label: "Leaderboard", view: "leaderboard", icon: "/nav/leaderboard.svg" },
] as const;
const unreadMailAndMessageCount = 0;

export default function Header() {
  const navigate = useNavigate();
  const currentHref = useRouterState({ select: (state) => state.location.href });
  const menuRef = useRef<HTMLDetailsElement>(null);
  const [avatarUrl, setAvatarUrl] = useState(DEFAULT_AVATAR_128);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  useEffect(() => {
    function closeOutside(event: Event) {
      const menu = menuRef.current;
      if (menu?.open && !event.composedPath().includes(menu)) {
        menu.open = false;
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && menuRef.current?.open) {
        menuRef.current.open = false;
        menuRef.current.querySelector("summary")?.focus();
      }
    }
    document.addEventListener("click", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("click", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  useEffect(() => {
    let active = true;
    async function refreshAvatar() {
      try {
        const user = await getCurrentUser();
        const client = await loadAmplifyDataClient();
        const { data: profiles } = await client.models.ManagerProfile.list();
        const profile = profiles.find(
          (item) =>
            item.owner === user.userId || String(item.owner ?? "").startsWith(`${user.userId}::`),
        );
        if (!active) {
          return;
        }
        setIsAuthenticated(true);
        if (typeof profile?.avatarKey === "string" && profile.avatarKey.length > 0) {
          try {
            const { url } = await getUrl({ path: profile.avatarKey });
            if (active) {
              setAvatarUrl(url.toString());
            }
          } catch {
            // Keep the default avatar if the saved object is temporarily unavailable.
          }
        }
      } catch {
        if (active) {
          setIsAuthenticated(false);
        }
      }
    }
    void refreshAvatar();
    const handleAvatarUpdated = () => {
      void refreshAvatar();
    };
    window.addEventListener("profile-avatar-updated", handleAvatarUpdated);
    return () => {
      active = false;
      window.removeEventListener("profile-avatar-updated", handleAvatarUpdated);
    };
  }, []);

  const currentView = new URLSearchParams(currentHref.split("?")[1] ?? "").get("view") ?? "home";

  async function handleSignOut() {
    menuRef.current?.removeAttribute("open");
    await signOut();
    setIsAuthenticated(false);
    await navigate({ to: "/auth" });
  }

  return (
    <header className="sticky top-0 z-50 border-b border-slate-800 bg-slate-950/95 px-3 text-slate-100 backdrop-blur-lg sm:px-6">
      <nav className="mx-auto flex min-h-14 max-w-7xl items-center justify-between gap-3 py-2">
        {isAuthenticated && (
          <div className="hidden min-w-0 flex-1 items-center gap-1 overflow-x-auto sm:flex sm:gap-3">
            {navigation.map((item) => (
              <Link
                key={item.view}
                to="/"
                search={{ view: item.view }}
                className={`whitespace-nowrap rounded-md px-2 py-2 text-xs font-semibold no-underline transition hover:bg-slate-800 hover:text-white sm:px-3 sm:text-sm ${currentView === item.view ? "bg-slate-800 text-white" : "text-slate-300"}`}
              >
                {item.label}
              </Link>
            ))}
          </div>
        )}

        {isAuthenticated && (
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Link
              to="/"
              search={{ view: "messages" }}
              title="Mail and Messages"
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
                <span className="absolute -right-2 -top-2 min-w-5 rounded-full bg-rose-500 px-1 text-center text-[10px] font-bold leading-5 text-white shadow">
                  {unreadMailAndMessageCount > 99 ? "99+" : unreadMailAndMessageCount}
                </span>
              )}
            </Link>
            <details ref={menuRef} className="relative shrink-0">
              <summary className="list-none cursor-pointer rounded-full outline-none ring-sky-400 focus-visible:ring-2">
                <img
                  src={avatarUrl}
                  alt="Open user menu"
                  className="h-9 w-9 rounded-full border border-slate-600 object-cover sm:h-10 sm:w-10"
                />
              </summary>
              <div className="absolute right-0 top-full z-[70] mt-2 min-w-40 rounded-lg border border-slate-700 bg-slate-900 p-1.5 shadow-xl">
                <Link
                  to="/"
                  search={{ view: "account" }}
                  onClick={() => menuRef.current?.removeAttribute("open")}
                  className="block rounded-md px-3 py-2 text-sm text-slate-200 no-underline hover:bg-slate-800"
                >
                  Account
                </Link>
                <Link
                  to="/"
                  search={{ view: "profile" }}
                  onClick={() => menuRef.current?.removeAttribute("open")}
                  className="block rounded-md px-3 py-2 text-sm text-slate-200 no-underline hover:bg-slate-800"
                >
                  Profile
                </Link>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="block w-full rounded-md px-3 py-2 text-left text-sm text-rose-300 hover:bg-slate-800"
                >
                  Log out
                </button>
              </div>
            </details>
          </div>
        )}
      </nav>
      {isAuthenticated && (
        <nav
          aria-label="Primary navigation"
          className="fixed inset-x-0 bottom-0 z-50 border-t border-slate-700 bg-slate-950/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_rgba(0,0,0,0.28)] backdrop-blur-lg sm:hidden"
        >
          <div className="mx-auto grid max-w-lg grid-cols-4 px-1 pt-1.5">
            {navigation.map((item) => (
              <Link
                key={item.view}
                to="/"
                search={{ view: item.view }}
                aria-label={item.label}
                aria-current={currentView === item.view ? "page" : undefined}
                className={`flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] font-medium no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${currentView === item.view ? "bg-slate-800/80 text-emerald-300" : "text-slate-400"}`}
              >
                <img
                  src={item.icon}
                  alt=""
                  aria-hidden="true"
                  className={`size-5 ${currentView === item.view ? "opacity-100" : "opacity-70"}`}
                />
                <span className="truncate">{item.label}</span>
              </Link>
            ))}
          </div>
        </nav>
      )}
    </header>
  );
}
