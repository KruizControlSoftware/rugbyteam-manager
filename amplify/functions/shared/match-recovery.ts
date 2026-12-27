// The six-minute worker must have stopped before an abandoned lease expires.
// A busy workflow waits in Step Functions, never inside a running Lambda.
export const ENGINE_LEASE_SECONDS = 420;
export const MATCH_WORKER_RETRY_ERROR = "MatchWorkerRecoveryError";
export const MATCH_BUSY_ERROR = "MatchEngineBusyError";
export const LEASE_RETRY = {
  intervalSeconds: 15,
  backoffRate: 2,
  maxDelaySeconds: 120,
  maxAttempts: 6,
};
