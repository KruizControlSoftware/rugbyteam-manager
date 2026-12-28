export const WEEKLY_FRIENDLIES = 5;

// Only a confirmed, positive allowance can supply a slot for a new request.
export function nextFriendlySlot(remaining: number | null) {
  if (
    remaining === null ||
    !Number.isInteger(remaining) ||
    remaining < 1 ||
    remaining > WEEKLY_FRIENDLIES
  ) {
    return null;
  }
  return WEEKLY_FRIENDLIES - remaining + 1;
}

type FriendlyReply =
  | { kind: "limit"; matchesRemaining: 0 }
  | { kind: "claim"; status: "claimed" | "played"; matchesRemaining: number };

// A reservation spends its slot immediately. The last match can still be live.
export function friendlyOutcome(reply: FriendlyReply) {
  if (reply.kind === "claim" && reply.status === "claimed") {
    return "watch";
  }
  return reply.matchesRemaining === 0 ? "exhausted" : "reselect";
}
