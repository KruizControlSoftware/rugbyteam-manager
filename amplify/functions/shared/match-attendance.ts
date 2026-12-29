import { BatchGetItemCommand } from "@aws-sdk/client-dynamodb";
import { z } from "zod";
import {
  LIVE_MATCH_WINDOW_MS,
  WATCH_LEASE_MS,
  WATCH_WINDOW_MS,
} from "@rugbyteam-manager/schemas/match-tactics";
import { commit, db, key, read, table, valueOf } from "./onboarding-store";
import type { Row } from "./onboarding-store";

type Fixture = {
  id: string;
  matchDateGmt?: unknown;
  matchTimeGmt?: unknown;
  liveStartedAtIso?: unknown;
  status?: unknown;
};

// A postponed fixture or a change of club cannot inherit another manager's attendance.
function attendanceKey(match: Fixture, club: string) {
  const time = match.matchTimeGmt ?? "19:00";
  if (typeof match.matchDateGmt !== "string" || typeof time !== "string") {
    throw new Error("Missing match date or time.");
  }
  const kickoff = Date.parse(`${match.matchDateGmt}T${time}:00Z`);
  if (!Number.isFinite(kickoff)) {
    throw new Error("Invalid kick-off.");
  }
  return { id: "watch:" + JSON.stringify([match.id, club, kickoff]), kickoff };
}

const signal = z.object({ open: z.boolean(), sequence: z.number().int().positive() }).strict();
const visits = z.array(
  z.object({
    windowId: z.string(),
    sequence: z.number(),
    from: z.number(),
    until: z.number(),
    closed: z.boolean(),
  }),
);

function decode(row?: Row) {
  if (row?.visits?.S) {
    return visits.parse(JSON.parse(row.visits.S));
  }
  const from = Number(row?.openedAt?.N);
  // A viewer opened before the upgrade has no renewal or close event.
  return Number.isFinite(from)
    ? [{ windowId: "", sequence: 1, from, until: from + WATCH_LEASE_MS, closed: true }]
    : [];
}

function attendingAt(windows: z.infer<typeof visits>, at: number, kickoff: number) {
  return windows.some(
    ({ from, until }) => from >= kickoff - WATCH_WINDOW_MS && from <= at && at < until,
  );
}

// Each opening has its own ID. Keep closed intervals for a delayed worker that
// needs the exact kick-off decision, even if the viewer has since returned.
// Omit the command index keys so presence cannot replay as an instruction.
export async function recordAttendance(
  match: Fixture,
  club: string,
  windowId: string,
  payload: unknown,
) {
  const { id, kickoff } = attendanceKey(match, club);
  const now = Date.now();
  const start = Date.parse(String(match.liveStartedAtIso ?? ""));
  if (
    match.status === "live"
      ? !(now >= start && now < start + LIVE_MATCH_WINDOW_MS)
      : match.status !== "scheduled" || now < kickoff - WATCH_WINDOW_MS
  ) {
    throw new Error("Watching is not available now.");
  }
  const data: unknown = typeof payload === "string" ? JSON.parse(payload) : payload;
  // Older tabs send an empty object only on first opening.
  const { open, sequence } = signal.parse(
    JSON.stringify(data) === "{}" ? { open: true, sequence: 1 } : data,
  );
  for (let attempt = 0; ; attempt++) {
    const row = await read("MatchCommand", id);
    const windows = decode(row);
    const current = windows
      .slice()
      .reverse()
      .find((visit) => visit.windowId === windowId);
    if (current && (current.closed || current.sequence >= sequence)) {
      return attendingAt(windows, now, kickoff);
    }
    if (!current || (open && current.until < now)) {
      if (windows.length >= 128) {
        throw new Error("Too many viewing sessions.");
      }
      windows.push({
        windowId,
        sequence,
        from: now,
        until: now + (open ? WATCH_LEASE_MS : 0),
        closed: !open,
      });
    } else {
      current.sequence = sequence;
      current.closed = !open;
      current.until = open
        ? Math.max(current.until, now + WATCH_LEASE_MS)
        : Math.min(current.until, now);
    }
    const version = Number(row?.watchRevision?.N ?? 0);
    try {
      await commit([
        {
          Put: {
            TableName: table("MatchCommand"),
            Item: {
              ...key(id),
              visits: valueOf(JSON.stringify(windows)),
              watchRevision: valueOf(version + 1),
              expiresAt: valueOf(Math.floor(now / 1000) + 86_400),
            },
            ...(version
              ? {
                  ConditionExpression: "watchRevision = :version",
                  ExpressionAttributeValues: { ":version": valueOf(version) },
                }
              : {
                  ConditionExpression: row
                    ? "attribute_exists(openedAt) AND attribute_not_exists(watchRevision)"
                    : "attribute_not_exists(id)",
                }),
          },
        },
      ]);
      return attendingAt(windows, now, kickoff);
    } catch (error) {
      // Merge concurrent tab changes without replacing a newer open or close.
      if (
        attempt >= 3 ||
        !(error instanceof Error) ||
        error.name !== "TransactionCanceledException"
      ) {
        throw error;
      }
    }
  }
}

export async function attendedAtKickoff(match: Fixture, club: string, startIso: string) {
  const { id, kickoff } = attendanceKey(match, club);
  const name = table("MatchCommand");
  const result = await db.send(
    new BatchGetItemCommand({
      RequestItems: { [name]: { Keys: [key(id)], ConsistentRead: true } },
    }),
  );
  if (result.UnprocessedKeys?.[name]?.Keys?.length || !result.Responses?.[name]) {
    throw new Error("Could not verify match attendance.");
  }
  return attendingAt(
    decode(result.Responses[name].find((item) => item.id?.S === id)),
    Date.parse(startIso),
    kickoff,
  );
}
