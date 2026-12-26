import { draftFailure } from "./onboarding-draft";

type SquadOperation = "draft" | "save" | "generate" | "lock";

export type SquadRecovery =
  | { sync: "connection"; operation: SquadOperation }
  | { sync: "conflict" | "reload" };

export function squadRecovery(
  error: unknown,
  operation: SquadOperation,
): SquadRecovery | undefined {
  const failure = draftFailure(error);
  if (failure === "conflict") {
    return { sync: "conflict" };
  }
  if (failure === "connection") {
    return { sync: "connection", operation };
  }
  // Keep ordinary player validation errors editable. Never resubmit an
  // unverified change just because its error was not a known conflict.
  if (operation === "save" && failure === "failed") {
    return;
  }
  return { sync: "reload" };
}
