import type { z } from "zod";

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

// A reload must not keep selecting the same broken daily cache.
export function readDailyCache<T>(
  prefix: string,
  key: string,
  schema: z.ZodType<T>,
  fresh = false,
) {
  try {
    for (let index = localStorage.length - 1; index >= 0; index--) {
      const item = localStorage.key(index);
      if (item?.startsWith(prefix) && item !== key) {
        localStorage.removeItem(item);
      }
    }
  } catch {
    // Cleanup is optional when storage is disabled.
  }
  return fresh ? undefined : readManagerCache(key, schema);
}
