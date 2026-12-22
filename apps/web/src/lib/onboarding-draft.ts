import type { z } from "zod";

export function readDraft<T>(key: string, schema: z.ZodType<T>) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      return;
    }
    return schema.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

export function saveDraft(key: string, value: unknown) {
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // When browser storage is disabled the server still tracks completed steps.
  }
}
