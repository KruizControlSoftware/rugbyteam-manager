import { instructionVersion } from "../shared/match-tactics";
import { generateClient as generateApiClient } from "aws-amplify/api";
import type { GraphQLSubscription } from "aws-amplify/api";
import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { listPages } from "../shared/list-all-pages";

type Client = ReturnType<typeof generateClient<Schema>>;
const POLL_INTERVAL_MS = 5000;
const READ_BUDGET_MS = 1500;

export interface MatchCommandEnvelope {
  id: string;
  managerProfileId: string;
  commandType: string;
  version: string;
  payload: unknown;
}

interface MatchCommandSubscriptionData {
  onUpdateMatchCommand?: {
    id?: unknown;
    matchId?: unknown;
    managerProfileId?: unknown;
    submittedAtIso?: unknown;
    commandType?: unknown;
    payload?: unknown;
  } | null;
}

const MATCH_COMMAND_SUBSCRIPTION = /* GraphQL */ `
  subscription MatchCommandForMatch($filter: ModelSubscriptionMatchCommandFilterInput) {
    onUpdateMatchCommand(filter: $filter) {
      id
      matchId
      managerProfileId
      commandType
      submittedAtIso
      payload
    }
  }
`;

// Limit the entire reconciliation, including pagination. A timed-out request
// must never enqueue a late response or hold up subsequent engine ticks.
async function readPage(client: Client, matchId: string, deadline: number, nextToken?: string) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new Error("Command read deadline reached.");
  }
  const request = client.models.MatchCommand.listMatchCommandsByMatchAndTime({
    matchId,
    limit: 100,
    nextToken,
  });
  const timedOut = new Error("Command read timed out.");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timedOut), remaining);
  });
  try {
    return await Promise.race([request, timeout]);
  } catch (error) {
    if (error === timedOut) {
      client.cancel(request, timedOut.message);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function createMatchCommandInbox(client: Client, matchId: string, enabled: boolean) {
  const pending = new Map<string, MatchCommandEnvelope>();
  let wakeWaiter: (() => void) | undefined;
  let subscription: { unsubscribe: () => void } | undefined;
  let closed = false;
  let polling = false;
  let reportedReadFailure = false;
  let nextRead = Infinity;

  function disconnect() {
    const current = subscription;
    subscription = undefined;
    try {
      current?.unsubscribe();
    } catch {
      // Teardown must never obscure a failed checkpoint or a completed result.
      console.error("Could not close the live match command subscription.");
    }
  }

  function switchToPolling() {
    if (closed || polling) {
      return;
    }
    polling = true;
    nextRead = 0;
    wakeWaiter?.();
    disconnect();
    console.error("Live match command subscription unavailable. Checking saved commands.");
  }

  function enqueue(command: MatchCommandSubscriptionData["onUpdateMatchCommand"]) {
    if (
      command?.matchId === matchId &&
      typeof command.id === "string" &&
      command.id &&
      typeof command.managerProfileId === "string" &&
      command.managerProfileId &&
      typeof command.commandType === "string" &&
      command.commandType
    ) {
      const version = instructionVersion(command.id, command.submittedAtIso);
      if (!version) {
        return;
      }
      pending.set(command.id, {
        version,
        id: command.id,
        managerProfileId: command.managerProfileId,
        commandType: command.commandType,
        payload: command.payload,
      });
    }
  }

  if (enabled) {
    try {
      subscription = generateApiClient()
        .graphql<GraphQLSubscription<MatchCommandSubscriptionData>>({
          // Amplify's model-generated filter mis-types this ID field.
          query: MATCH_COMMAND_SUBSCRIPTION,
          variables: { filter: { matchId: { eq: matchId } } },
        })
        .subscribe({
          next: (message) => {
            if (closed || polling) {
              return;
            }
            const hasErrors =
              "errors" in message && Array.isArray(message.errors) && message.errors.length > 0;
            if (hasErrors || !message.data?.onUpdateMatchCommand) {
              switchToPolling();
              return;
            }
            enqueue(message.data.onUpdateMatchCommand);
            wakeWaiter?.();
          },
          error: switchToPolling,
          complete: switchToPolling,
        });
      // Some transports report failure before subscribe returns its handle.
      if (polling) {
        disconnect();
      }
    } catch {
      switchToPolling();
    }
  }

  async function loadBacklog() {
    if (!enabled) {
      return;
    }
    // A disconnect during the read sets nextRead back to zero for immediate catch-up.
    nextRead = polling ? Date.now() + POLL_INTERVAL_MS : Infinity;
    const deadline = Date.now() + READ_BUDGET_MS;
    try {
      for await (const commands of listPages(
        (token) => readPage(client, matchId, deadline, token),
        "Could not read saved match commands.",
      )) {
        for (const command of commands) {
          enqueue(command);
        }
      }
    } catch {
      if (!reportedReadFailure) {
        reportedReadFailure = true;
        console.error("Could not read saved match commands. Retrying during play.");
      }
      nextRead = Math.min(nextRead, Date.now() + POLL_INTERVAL_MS);
    }
  }

  async function waitUntil(targetMs: number) {
    const delay = Math.min(targetMs, nextRead) - Date.now();
    if (!pending.size && delay > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(wake, delay);
        function wake() {
          clearTimeout(timer);
          wakeWaiter = undefined;
          resolve();
        }
        wakeWaiter = wake;
      });
    }
    // Even healthy streams can miss events during connection setup. Keep the
    // normal engine-tick reconciliation and only poll between ticks on failure.
    if (Date.now() >= Math.min(targetMs, nextRead)) {
      await loadBacklog();
    }
  }

  return {
    loadBacklog,
    waitUntil,
    enqueue,
    drain() {
      const commands = Array.from(pending.values());
      pending.clear();
      return commands.sort((a, b) => (a.version < b.version ? -1 : a.version > b.version ? 1 : 0));
    },
    close() {
      closed = true;
      disconnect();
    },
  };
}
