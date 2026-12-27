import { createHash } from "node:crypto";
import { TacticSchema } from "@rugbyteam-manager/schemas/match-tactics";

// A push and an indexed read can arrive in either order. The server stamps
// submittedAtIso. For equal milliseconds use a stable, opaque tie-breaker
// so neither participant needs the internal row ID to reconcile a snapshot.
export function instructionVersion(id: string, submittedAtIso: unknown) {
  if (typeof submittedAtIso !== "string") {
    return undefined;
  }
  const time = Date.parse(submittedAtIso);
  if (!Number.isFinite(time) || time < 0 || time >= 10 ** 13) {
    return undefined;
  }
  return (
    String(time).padStart(13, "0") +
    "-" +
    createHash("sha256").update(id).digest("hex").slice(0, 32)
  );
}

export function parseTactic(payload: unknown) {
  // AWSJSON may be decoded by the client or still contain a serialized payload.
  try {
    for (let depth = 0; depth < 2 && typeof payload === "string"; depth++) {
      payload = JSON.parse(payload) as unknown;
    }
  } catch {
    return undefined;
  }
  return TacticSchema.safeParse(payload).data;
}

export function savedTactic(payload: unknown, version: string | undefined) {
  const tactic = parseTactic(payload);
  return tactic && version ? { ...tactic, version } : undefined;
}
