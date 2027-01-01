import { classifyFailure } from "./recovery";
import type { z } from "zod";

type DraftStorage = "localStorage" | "sessionStorage";

export function readDraft<T>(
  key: string,
  schema: z.ZodType<T>,
  storage: DraftStorage = "localStorage",
) {
  try {
    const raw = globalThis.window?.[storage]?.getItem(key);
    if (!raw) {
      return;
    }
    return schema.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

export function saveDraft(key: string, value: unknown, storage: DraftStorage = "localStorage") {
  try {
    const target = globalThis.window?.[storage];
    if (!target) {
      return;
    }
    if (value === null) {
      target.removeItem(key);
    } else {
      target.setItem(key, JSON.stringify(value));
    }
  } catch {
    // When browser storage is disabled the server still tracks completed steps.
  }
}

export function draftFailure(error: unknown) {
  const failure = classifyFailure(error);
  if (failure === "failed" && !(globalThis.navigator?.onLine ?? true)) {
    return "connection";
  }
  return failure;
}
