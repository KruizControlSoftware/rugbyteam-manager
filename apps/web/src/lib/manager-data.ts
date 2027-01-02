import type { z } from "zod";
import { isClubOwner } from "../../../../amplify/functions/shared/club-owner";

// A response can contain partial data alongside service errors. Keep the
// structured errors so recovery can distinguish a lost connection from a conflict.
export function assertServiceResult(
  errors: ReadonlyArray<{ message?: string }> | null | undefined,
  fallback: string,
  valid = true,
): asserts valid {
  if (errors?.length || !valid) {
    throw new Error(errors?.[0]?.message ?? fallback, { cause: { errors } });
  }
}

type DashboardSection = "squad" | "training options" | "weekly training schedule";

export class ManagerDataError extends Error {
  constructor(section: DashboardSection, cause?: unknown) {
    super(`We couldn't load your ${section}. Please reload this page to try again.`, { cause });
  }
}

export function ownsProfile(userId: string, profile: { id: string; owner?: unknown }) {
  return profile.id === userId && isClubOwner(userId, profile.owner);
}

export class ManagerAccessError extends Error {
  constructor(cause: unknown) {
    super("Please reload to verify the current manager.", { cause });
  }
}

export async function listManagerRows<T extends { managerProfileId?: unknown }>(
  id: string,
  section: DashboardSection,
  fetchPage: (nextToken?: string) => Promise<{
    data: Array<T>;
    nextToken?: string | null;
    errors?: ReadonlyArray<unknown> | null;
  }>,
) {
  const rows: Array<T> = [];
  const seen = new Set<string>();
  let token: string | undefined;
  do {
    const page = await fetchPage(token).catch((error: unknown) => {
      throw new ManagerDataError(section, error);
    });
    token = page.nextToken ?? undefined;
    if (page.errors?.length || (token && seen.has(token))) {
      throw new ManagerDataError(section, { errors: page.errors });
    }
    if (token) {
      seen.add(token);
    }
    rows.push(...page.data.filter((row) => row.managerProfileId === id));
  } while (token);
  return rows;
}

// A blocked or malformed browser cache must never prevent an authoritative read.
export function readManagerCache<T>(key: string, schema: z.ZodType<T>) {
  try {
    const raw = globalThis.window?.localStorage?.getItem(key);
    if (!raw) {
      return;
    }
    const cached = schema.safeParse(JSON.parse(raw));
    if (cached.success) {
      return cached.data;
    }
  } catch {
    // Storage can be disabled or a previous version may have saved invalid JSON.
  }
  writeManagerCache(key, null);
}
export function writeManagerCache(key: string, value: unknown) {
  try {
    const storage = globalThis.window?.localStorage;
    if (!storage) {
      return;
    }
    if (value === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // The loaded data remains usable in memory.
  }
}

export function clubSetupKey(userId: string) {
  return "rugby:club:" + userId;
}

export type ClubIdentity = { id: string; createdAt: string };

function ownerPrefix(id: string) {
  return `rugby:manager:${encodeURIComponent(id)}:`;
}

// Use the original creation timestamp. updatedAt would strand drafts on every save.
export function clubScope({ id, createdAt }: ClubIdentity) {
  if (!id || !createdAt) {
    throw new Error("Please reload to verify the current club.");
  }
  return ownerPrefix(id) + encodeURIComponent(createdAt) + ":";
}

export function rankingCache(scope: string, day: Date) {
  const prefix = scope + "global-ranking:";
  return { prefix, key: prefix + "v2:" + day.toISOString().slice(0, 10) };
}

export function invalidateChallengeRanking(scope: string, matchId: string) {
  // Both participants receive the same challenge ID, even when Ranking is closed.
  if (matchId.startsWith("challenge-")) {
    writeManagerCache(rankingCache(scope, new Date()).key, null);
  }
}

export function matchHistoryCache(club: ClubIdentity, day: Date) {
  const prefix = clubScope(club) + "match-history:";
  return { prefix, key: prefix + "v6:" + day.toISOString().slice(0, 10) };
}

// Only discard data for the confirmed owner. An older response from a second
// tab cannot remove a newer club's pending edits. Never adopt an unscoped copy.
function pruneClubStorage(userId: string, id: string, current?: ClubIdentity) {
  const prefix = ownerPrefix(id);
  const oldKeys = [
    "rugby:dashboard:",
    "rugbyteam:match-history:",
    "rugbyteam:season-view:v3:",
    "rugbyteam:today-match:",
    "rugbyteam:season-review:",
    "rugbyteam:challenge-match:",
    "rugbyteam:friendly-opponents:",
    "rugbyteam:challenge-opponents:",
    "rugbyteam:friendly-preview:",
    "rugbyteam:challenge-preview:",
  ].map((name) => name + id + ":");
  function obsolete(key: string) {
    if (key.startsWith(prefix)) {
      if (!current) {
        return true;
      }
      const created = key.slice(prefix.length).split(":", 1)[0];
      return (
        created < encodeURIComponent(current.createdAt) ||
        key.startsWith(clubScope(current) + "season-view:") ||
        key.startsWith(clubScope(current) + "today-match:")
      );
    }
    return (
      key === "rugby:squad:" + id ||
      key === "rugby:chemistry:" + id ||
      oldKeys.some((old) => key.startsWith(old))
    );
  }
  for (const area of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = globalThis.window?.[area];
      if (!storage) {
        continue;
      }
      storage.removeItem(clubSetupKey(userId));
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i);
        if (key && obsolete(key)) {
          storage.removeItem(key);
        }
      }
    } catch {
      // Private browsing may disable either store independently.
    }
  }
}

export function clearRetiredClub(userId: string) {
  pruneClubStorage(userId, userId);
}

export function cleanEstablishedClubCache(userId: string, club: ClubIdentity) {
  if (!club.createdAt) {
    return;
  }
  pruneClubStorage(userId, club.id, club);
  const { prefix, key } = matchHistoryCache(club, new Date());
  pruneDailyCache(prefix, key);
}

function pruneDailyCache(prefix: string, key: string) {
  try {
    const storage = globalThis.window?.localStorage;
    if (!storage) {
      return;
    }
    for (let index = storage.length - 1; index >= 0; index--) {
      const item = storage.key(index);
      if (item?.startsWith(prefix) && item !== key) {
        storage.removeItem(item);
      }
    }
  } catch {
    // Cleanup is optional when storage is disabled.
  }
}

// A reload must not keep selecting the same broken daily cache.
export function readDailyCache<T>(
  prefix: string,
  key: string,
  schema: z.ZodType<T>,
  fresh = false,
) {
  pruneDailyCache(prefix, key);
  return fresh ? undefined : readManagerCache(key, schema);
}
