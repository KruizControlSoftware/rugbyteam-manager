import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getCurrentUser } from "aws-amplify/auth";

export const Route = createFileRoute("/_authenticated")({
  beforeLoad: async () => {
    try {
      const user = await getCurrentUser();
      return { user };
    } catch {
      throw redirect({ to: "/auth" });
    }
  },
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  return (
    <TooltipProvider delayDuration={200}>
      <Outlet />
    </TooltipProvider>
  );
}
