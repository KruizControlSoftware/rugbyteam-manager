import type { z } from "zod";

type DashboardSection = "squad" | "training options" | "weekly training schedule";

export class ManagerDataError extends Error {
  constructor(section: DashboardSection) {
    super(`We couldn't load your ${section}. Please reload this page to try again.`);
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
    const page = await fetchPage(token).catch(() => {
      throw new ManagerDataError(section);
    });
    token = page.nextToken ?? undefined;
    if (page.errors?.length || (token && seen.has(token))) {
      throw new ManagerDataError(section);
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
    const raw = localStorage.getItem(key);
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
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // The loaded data remains usable in memory.
  }
}
