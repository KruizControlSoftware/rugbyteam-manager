import {
  INSTRUCTION_COOLDOWN_MS,
  matchCommandsOpen,
} from "@rugbyteam-manager/schemas/match-tactics";
import { attributes } from "../shared/match-admission";
import { commit, key, read, table, valueOf } from "../shared/onboarding-store";

interface Instruction {
  id: string;
  matchId: string;
  managerProfileId: string;
  commandId: string;
  commandType: string;
  payload: string;
}

const closed = "This match is no longer accepting instructions.";

function conflict(error: unknown) {
  return (
    error instanceof Error &&
    error.name === "TransactionCanceledException" &&
    "CancellationReasons" in error &&
    Array.isArray(error.CancellationReasons) &&
    error.CancellationReasons.some(
      (reason: { Code?: string }) => reason.Code === "TransactionConflict",
    )
  );
}

export async function recordCommand(command: Instruction, startedAtIso: string, home: boolean) {
  const { id, matchId, commandType, managerProfileId } = command;
  const start = Date.parse(startedAtIso);
  // A transaction retry may cross the end of another instruction's
  // cooldown. Eligibility stays anchored to the original attempt.
  const arrivedAt = Date.now();
  const cutoff = new Date(arrivedAt - INSTRUCTION_COOLDOWN_MS).toISOString();
  // The ID appears both in the receipt set and the checkpoint. Reserve
  // additional space for the ordered substitution log when needed.
  const bytes = 2 * Buffer.byteLength(id) + (commandType === "replacement" ? 320 : 8);
  for (let attempt = 0; ; attempt++) {
    const now = attempt === 0 ? arrivedAt : Date.now();
    const open = matchCommandsOpen(start, now, false);
    const submittedAtIso = new Date(now).toISOString();
    const expiresAt = Math.floor(now / 1000) + 60 * 60 * 24 * 35;
    let failure: unknown;
    if (open) {
      try {
        await commit([
          {
            Put: {
              TableName: table("MatchCommand"),
              Item: attributes({
                ...command,
                submittedAtIso,
                expiresAt,
                matchCommandPartition: "GLOBAL",
                createdAt: submittedAtIso,
                updatedAt: submittedAtIso,
                __typename: "MatchCommand",
              }),
              ConditionExpression: "attribute_not_exists(id)",
            },
          },
          {
            Update: {
              TableName: table("MatchSession"),
              Key: key(matchId),
              // Only manager submissions use this writer. Keep each side's clock
              // in the same transaction as the command and its full-time receipt.
              UpdateExpression:
                "SET #bytes = #bytes - :cost, #last = :now ADD acceptedCommandIds :receipt",
              ConditionExpression:
                "matchId = :match AND startedAtIso = :start AND #status = :live AND attribute_not_exists(commandsClosed) AND #bytes >= :cost AND (attribute_not_exists(#last) OR #last <= :cutoff)",
              ExpressionAttributeNames: {
                "#last": home ? "homeInstructionAt" : "awayInstructionAt",
                "#status": "status",
                "#bytes": home ? "homeCommandBytesLeft" : "awayCommandBytesLeft",
              },
              ExpressionAttributeValues: {
                ":receipt": { SS: [id] },
                ":match": valueOf(matchId),
                ":start": valueOf(startedAtIso),
                ":live": valueOf("live"),
                ":cost": valueOf(bytes),
                ":now": valueOf(submittedAtIso),
                ":cutoff": valueOf(cutoff),
              },
            },
          },
        ]);
        return { duplicate: false, submittedAtIso, expiresAt, payload: command.payload };
      } catch (error) {
        if (attempt < 2 && conflict(error)) {
          await new Promise((resolve) => {
            setTimeout(resolve, 20 * (attempt + 1));
          });
          continue;
        }
        failure = error;
      }
    }

    // An ambiguous response or a duplicate may cross full time. Only return
    // the original durable receipt, never retry a different payload as new.
    const previous = await read("MatchCommand", id);
    if (previous) {
      if (
        previous.matchId?.S !== matchId ||
        previous.managerProfileId?.S !== managerProfileId ||
        previous.commandType?.S !== commandType ||
        !previous.submittedAtIso?.S
      ) {
        throw new Error("This command reference is already used.");
      }
      return {
        duplicate: true,
        submittedAtIso: previous.submittedAtIso.S,
        payload: previous.payload?.S,
      };
    }
    if (!matchCommandsOpen(start, Date.now(), false)) {
      throw new Error(closed);
    }
    throw new Error("Could not accept the match command.", { cause: failure });
  }
}
