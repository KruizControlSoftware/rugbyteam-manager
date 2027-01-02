import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";
import { getCurrentUser } from "aws-amplify/auth";
import { ManagerSession } from "@/components/ManagerSession";
import { requireAuthenticatedUser } from "@/lib/auth-guard";
import { checkManagerStep } from "@/routes/-onboarding";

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
  beforeLoad: async ({ location }) => {
    const { user } = await loadAuthenticatedUserContext();
    const step = await checkManagerStep(user.userId, location.pathname.replace(/\/+$/, "") || "/");
    if (!step) {
      throw redirect({ to: "/onboarding", replace: true });
    }
    return { user, ...step };
  },
  component: AuthenticatedView,
});

function AuthenticatedView() {
  const { user } = Route.useRouteContext();
  return (
    <ManagerSession key={user.userId} userId={user.userId}>
      <Outlet />
    </ManagerSession>
  );
}
