import { expect, test } from "vite-plus/test";
import { friendlyOutcome, nextFriendlySlot } from "../friendly-slots";

test("only a positive weekly balance can produce a Friendly request", () => {
  expect([5, 4, 3, 2, 1].map(nextFriendlySlot)).toEqual([1, 2, 3, 4, 5]);
  for (const remaining of [null, 0, -1, 6, 1.5, Number.NaN]) {
    expect(nextFriendlySlot(remaining)).toBeNull();
  }
});

test("an exhausted preview cannot offer a sixth Friendly", () => {
  for (const reply of [
    { kind: "limit", matchesRemaining: 0 },
    { kind: "claim", status: "played", matchesRemaining: 0 },
  ] as const) {
    expect(friendlyOutcome(reply)).toBe("exhausted");
    expect(nextFriendlySlot(reply.matchesRemaining)).toBeNull();
  }
});

test("a fifth match that was just started or resumed stays watchable", () => {
  expect(friendlyOutcome({ kind: "claim", status: "claimed", matchesRemaining: 0 })).toBe("watch");
});

test("an already played Friendly with slots left requires a new selection", () => {
  const reply = { kind: "claim", status: "played", matchesRemaining: 1 } as const;
  expect(friendlyOutcome(reply)).toBe("reselect");
  expect(nextFriendlySlot(reply.matchesRemaining)).toBe(5);
});
