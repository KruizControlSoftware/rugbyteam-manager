import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { expect, test, vi } from "vite-plus/test";
import { classifyFailure, viewRecovery } from "../lib/recovery";
import { RecoveryDialog } from "../components/RecoveryDialog";
import { requireAuthenticatedUser } from "../lib/auth-guard";

// Render the real dialog contents without the browser-only portal.
function part({ children }: { children: ReactNode }) {
  return <div>{children}</div>;
}

vi.mock("@/components/ui/dialog", () => {
  return {
    Dialog: part,
    DialogContent: part,
    DialogTitle: part,
    DialogDescription: part,
    DialogHeader: part,
    DialogFooter: part,
  };
});

test.each(["conflict", "reload", "connection"] as const)("one recovery action for %s", (sync) => {
  const html = renderToStaticMarkup(<RecoveryDialog sync={sync} onRetry={vi.fn()} />);
  expect(html.match(/<button\b/g)).toHaveLength(1);
  expect(html).toContain(sync === "connection" ? "Connection Error" : "Please Reload");
  expect(html).toContain(sync === "connection" ? ">Retry</button>" : ">Reload</button>");
  expect(renderToStaticMarkup(<RecoveryDialog sync={sync} onRetry={vi.fn()} retrying />)).toContain(
    'disabled=""',
  );
});

test.each([
  "Load failed",
  "Failed to fetch",
  "NetworkError",
  "The live match connection was interrupted.",
  "The request timed out",
])("safe retry after %s", (text) => {
  const retry = vi.fn();
  const error = new Error("Please reload", { cause: { errors: [{ message: text }] } });
  expect(viewRecovery(error, retry)).toEqual({ sync: "connection", retry });
  expect(viewRecovery(error)).toEqual({ sync: "reload" });
  expect(retry).not.toHaveBeenCalled();
});

test.each([
  "The manager profile changed while it was being updated.",
  "Refresh the opponent list and try again.",
  "Your session changed. Reload before continuing.",
  "The squad has changed.",
  "Setup changed while this window was working. Reload and retry setup.",
])("never replay stale requests for %s", (message) => {
  const recovery = viewRecovery(new Error(message), vi.fn());
  expect(["conflict", "reload"]).toContain(recovery?.sync);
  expect(recovery).not.toHaveProperty("retry");
});

test("conditional failures take precedence over a connection message", () => {
  const error = new Error("Network error", {
    cause: { errors: [{ errorType: "ConditionalCheckFailedException" }] },
  });
  expect(viewRecovery(error, vi.fn())).toEqual({ sync: "conflict" });
});

test.each([
  "Passwords do not match",
  "Incorrect username or password.",
  "Unauthorized",
  "Refresh token has expired",
  "This player is currently already playing another match.",
  "You have played all five friendly matches available this week.",
  "Avatar upload failed.",
])("keeps ordinary errors in the view for %s", (message) => {
  expect(classifyFailure(new Error(message))).toBe("failed");
  expect(viewRecovery(new Error(message))).toBeUndefined();
});

test("a connection failure while checking the session reaches the root recovery dialog", async () => {
  const redirect = vi.fn((): never => {
    throw new Error("redirect");
  });
  await expect(
    requireAuthenticatedUser(async () => {
      throw new Error("Network error");
    }, redirect),
  ).rejects.toThrow("Network error");
  expect(redirect).not.toHaveBeenCalled();
});

test("route and component reloads always use the shared recovery control", () => {
  const views = import.meta.glob<string>(["../routes/**/*.tsx", "../components/**/*.tsx"], {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const direct = Object.keys(views).filter((path) =>
    /\blocation\s*\.\s*reload\s*\(/.test(views[path]),
  );
  expect(direct).toEqual(["../components/RecoveryDialog.tsx"]);
});
