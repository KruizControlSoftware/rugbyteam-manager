import { Hub } from "aws-amplify/utils";
import { CONNECTION_STATE_CHANGE, ConnectionState } from "aws-amplify/api";

// Amplify can restore the transport without ending our subscription. Reconcile
// once after such a gap, independently of the usual score milestones.
export function onMatchReconnect(refresh: () => void, onGap?: () => void) {
  let connected = false;
  let interrupted = false;
  return Hub.listen("api", ({ payload }) => {
    if (payload.event !== CONNECTION_STATE_CHANGE) {
      return;
    }
    const data = payload.data;
    if (!data || typeof data !== "object" || !("connectionState" in data)) {
      return;
    }
    const state = data.connectionState;
    if (state === ConnectionState.Connected) {
      connected = true;
      if (interrupted) {
        interrupted = false;
        refresh();
      }
    } else if (
      (connected || state !== ConnectionState.Connecting) &&
      state !== ConnectionState.ConnectedPendingDisconnect
    ) {
      if (!interrupted) {
        onGap?.();
      }
      interrupted = true;
    }
  });
}
