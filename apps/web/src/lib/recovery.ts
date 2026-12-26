// Look at the service error before its wrapper. Some wrappers suggest a reload
// even when the underlying connection failure has a safe in-place retry.
function failureMessages(error: unknown): Array<string> {
  if (!error || typeof error !== "object") {
    return typeof error === "string" ? [error] : [];
  }
  if ("errors" in error && Array.isArray(error.errors)) {
    return error.errors.flatMap((entry: unknown) => failureMessages(entry));
  }
  const type = "errorType" in error ? error.errorType : "";
  const name = "name" in error ? error.name : "";
  const message = "message" in error ? error.message : "";
  return [`${type} ${name} ${message}`];
}

export type Failure = "conflict" | "connection" | "reload" | "failed";

export function classifyFailure(error: unknown): Failure {
  const cause = error instanceof Error ? error.cause : undefined;
  const messages = [...failureMessages(cause), ...failureMessages(error)];
  if (
    messages.some((s) =>
      /ConditionalCheckFailed|conditional request failed|ConflictUnhandled|updated elsewhere|squad has changed|squad is no longer editable|manager profile changed|team ranking changed|weekly friendly-match list changed/i.test(
        s,
      ),
    )
  ) {
    return "conflict";
  }
  if (
    messages.some((s) =>
      /offline|network|ECONNRESET|ECONNREFUSED|ERR_INTERNET_DISCONNECTED|failed to fetch|fetch failed|\bload failed|timed? ?out|internet connection|connection (?:was )?(?:lost|interrupted)|could not reconnect/i.test(
        s,
      ),
    )
  ) {
    return "connection";
  }
  if (
    messages.some((s) =>
      /\b(?:reload|refresh)\b(?!\s+token\b)|session changed|out of date|stale (?:data|version|draft)/i.test(
        s,
      ),
    )
  ) {
    return "reload";
  }
  return "failed";
}

export type Retry = () => Promise<void> | void;

export function viewRecovery(error: unknown, retry?: Retry) {
  const kind = classifyFailure(error);
  if (kind === "failed") {
    return;
  }
  if (kind === "connection" && retry) {
    return { sync: kind, retry } as const;
  }
  // An operation without an explicitly safe retry may already have completed.
  return { sync: kind === "conflict" ? "conflict" : "reload" } as const;
}
