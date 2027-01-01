import { renderToStaticMarkup } from "react-dom/server";
import { VirtualPlayerSchema } from "@rugbyteam-manager/schemas";
import type { ReactNode } from "react";
import { expect, test, vi } from "vite-plus/test";
import { classifyFailure, viewRecovery } from "../lib/recovery";
import { RecoveryDialog } from "../components/RecoveryDialog";
import { LineupDifferences, OfflineDraftReview } from "../components/OfflineDraftReview";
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

function lineup(first: string, reserve: string) {
  return JSON.stringify({
    starters: Object.fromEntries(
      Array.from({ length: 15 }, (_, i) => [i + 1, i === 0 ? first : null]),
    ),
    replacementIds: [reserve],
  });
}

test.each([true, false])("offline lineup comparison, compatible squad %s", (compatible) => {
  const review = {
    current: lineup("player-a", "player-b"),
    offline: lineup(compatible ? "player-b" : "player-c", "player-a"),
    compatible,
  };
  const players = new Map([
    ["player-a", VirtualPlayerSchema.parse({ id: "player-a", name: "Aria" })],
    ["player-b", VirtualPlayerSchema.parse({ id: "player-b", name: "Blake" })],
  ]);
  const html = renderToStaticMarkup(
    <OfflineDraftReview
      title="Matchday Lineup"
      review={review}
      resolve={vi.fn()}
      players={players}
    />,
  );
  expect(html).toContain("Review Offline Changes");
  expect(html).toContain("Loosehead Prop");
  expect(html).not.toContain("Bench 1");
  expect(html).toContain("Aria");
  expect(html).toContain("Blake");
  expect(html).not.toContain("Hooker");
  expect(html).not.toContain("player-");
  if (compatible) {
    const footer = html.split("<tfoot")[1].split("</tfoot>")[0];
    const columns = footer.split("<td ");
    expect(columns).toHaveLength(3);
    expect(columns[1]).toContain("Keep current version");
    expect(columns[2]).toContain("Use offline edit");
    expect(html).not.toContain("Replacement");
    expect(html).toContain("Keep current version");
    expect(html).toContain("Use offline edit");
    expect(html).toContain("Apply Choice");
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('checked=""');
  } else {
    expect(html).not.toContain("<tfoot");
    expect(html).toContain("Replacement");
    expect(html).toContain("Unavailable");
    expect(html).toContain("Keep Current Lineup");
    expect(html).not.toContain("Use offline edit");
  }
});

test("profile choices keep their fieldset outside the comparison", () => {
  const review = { current: "Current club", offline: "Offline club", compatible: true };
  const html = renderToStaticMarkup(
    <OfflineDraftReview title="Team" review={review} resolve={vi.fn()}>
      <dl>
        <dt>Current</dt>
        <dd>{review.current}</dd>
      </dl>
    </OfflineDraftReview>,
  );
  expect(html).toContain("<fieldset");
  expect(html).not.toContain("<tfoot");
  expect(html.match(/type="radio"/g)).toHaveLength(2);
});

test("changing #3 shows only the two props even when every bench index shifts", () => {
  const reserves = Array.from({ length: 9 }, (_, i) => "reserve-" + i);
  const starters = Object.fromEntries(
    Array.from({ length: 15 }, (_, i) => [i + 1, "starter-" + i]),
  );
  const review = {
    current: JSON.stringify({
      starters: { ...starters, 3: "a" },
      replacementIds: ["b", ...reserves],
    }),
    offline: JSON.stringify({
      starters: { ...starters, 3: "b" },
      replacementIds: [...reserves, "a"],
    }),
    compatible: true,
  };
  const players = new Map([
    ["a", VirtualPlayerSchema.parse({ id: "a", name: "Aria" })],
    ["b", VirtualPlayerSchema.parse({ id: "b", name: "Blake" })],
  ]);
  const html = renderToStaticMarkup(<LineupDifferences review={review} players={players} />);
  expect(html.match(/<td /g)).toHaveLength(2);
  expect(html).toContain("3. Tighthead Prop");
  expect(html).toContain("Aria");
  expect(html).toContain("Blake");
  expect(html.indexOf("Aria")).toBeLessThan(html.indexOf("Blake"));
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
  "The training schedule was updated elsewhere. Please reload.",
  "Could not verify the training change. Please reload.",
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
  "Your weekly Friendly match records are inconsistent. Please contact support.",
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

test("recovery immediately signals a pending retry", () => {
  const html = renderToStaticMarkup(
    <RecoveryDialog sync="connection" onRetry={vi.fn()} retrying />,
  );
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain("Retrying…");
});
