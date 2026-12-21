import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";
import { getCurrentUser } from "aws-amplify/auth";
import { requireAuthenticatedUser } from "@/lib/auth-guard";
import { MarkedForDeletionOverlay } from "@/components/MarkedForDeletionOverlay";

export async function loadAuthenticatedUserContext() {
  const user = await requireAuthenticatedUser(getCurrentUser, () => {
    throw redirect({ to: "/auth" });
  });
  return { user };
}

export const Route = createFileRoute("/_authenticated")({
  // Amplify Auth uses the browser's persisted session. TanStack Start's SSR
  // process has no request-scoped Amplify auth context, so protect this route
  // and its children after hydration in the browser.
  ssr: false,
  beforeLoad: loadAuthenticatedUserContext,
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  return (
    <>
      <Outlet />
      <MarkedForDeletionOverlay />
    </>
  );
}
