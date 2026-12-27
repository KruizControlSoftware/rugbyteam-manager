import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import {
  commit,
  fieldsForUpdate,
  guardDeletion,
  key,
  read,
  table,
  valueOf,
} from "./onboarding-store";
import type { Row } from "./onboarding-store";
import { fixturePreferenceDay } from "./match-index";

export const busy = "this player is currently already playing another match.";
const kickoffPending = "Weekly kick-off change is still pending.";

// The outgoing claim is part of the same write as both participants and the game.
// For a pre-upgrade claim the old fields must still match, but no new slot is spent.
export type OutgoingClaim = {
  owner: string;
  expected: Record<string, string | null>;
  changes?: Record<string, string | number | boolean>;
  rankings?: { home: number; away: number };
};

export function attributes(input: Record<string, string | number | boolean | undefined>) {
  const values: Row = {};
  for (const [field, value] of Object.entries(input)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      throw new Error("Invalid match attribute.");
    }
    values[field] = valueOf(value);
  }
  return values;
}

function reserve(
  id: string,
  matchId: string,
  previous?: string,
  claim?: OutgoingClaim,
  opponent?: { name: string; bot: boolean },
  dispatchDay?: string,
): TransactWriteItem {
  // activeMatchId is server-only and deliberately absent from the public schema.
  const fields: Row = { activeMatchId: valueOf(matchId) };
  if (claim?.changes) {
    Object.assign(fields, attributes(claim.changes), {
      updatedAt: valueOf(new Date().toISOString()),
    });
  }
  const update = fieldsForUpdate(fields);
  const names = update.ExpressionAttributeNames;
  const values: Row = {
    ...update.ExpressionAttributeValues,
    ":yes": valueOf(true),
    ":nullType": valueOf("NULL"),
  };
  const conditions = [
    "isSquadInitialized = :yes",
    "(attribute_not_exists(deletionStartedAt) OR attribute_type(deletionStartedAt, :nullType))",
    previous ? "activeMatchId = :previous" : "attribute_not_exists(activeMatchId)",
  ];
  if (previous) {
    values[":previous"] = valueOf(previous);
  }
  const available =
    "(attribute_not_exists(deletionDate) OR attribute_type(deletionDate, :nullType))";
  if (dispatchDay) {
    // The dispatcher may have read an old profile just before midnight.
    // Check the due marker and the scheduled time in the same reservation.
    values[":today"] = valueOf(dispatchDay);
    conditions.push(
      "(attribute_not_exists(preferredMatchTimeEffectiveDateGmt) OR " +
        "attribute_type(preferredMatchTimeEffectiveDateGmt, :nullType) OR " +
        "preferredMatchTimeEffectiveDateGmt > :today OR NOT " +
        available +
        ")",
    );
  }
  if (claim) {
    names["#owner"] = "owner";
    values[":owner"] = valueOf(claim.owner);
    conditions.push("#owner = :owner", available);
    for (const [index, [field, prior]] of Object.entries(claim.expected).entries()) {
      const alias = "#prior" + index;
      names[alias] = field;
      if (prior === null) {
        conditions.push(
          "(attribute_not_exists(" + alias + ") OR attribute_type(" + alias + ", :nullType))",
        );
      } else {
        values[":prior" + index] = valueOf(prior);
        conditions.push(alias + " = :prior" + index);
      }
    }
  }
  if (opponent) {
    values[":team"] = valueOf(opponent.name);
    conditions.push("teamName = :team", opponent.bot ? "NOT " + available : available);
  }
  return {
    Update: {
      ...update,
      TableName: table("ManagerProfile"),
      Key: key(id),
      ConditionExpression: conditions.join(" AND "),
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    },
  };
}

function checkRanking(id: string, ranking: number): TransactWriteItem {
  return {
    ConditionCheck: {
      TableName: table("GlobalRanking"),
      Key: key(id),
      ConditionExpression: "teamId = :team AND #ranking = :ranking",
      ExpressionAttributeNames: { "#ranking": "ranking" },
      ExpressionAttributeValues: { ":team": valueOf(id), ":ranking": valueOf(ranking) },
    },
  };
}

type Admission = {
  matchId: string;
  dispatchDay?: string;
  profileIds: Array<string>;
  game: TransactWriteItem;
  outgoing?: { claim: OutgoingClaim; opponent: { name: string; bot: boolean } };
};

export function conditionalFailure(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === "TransactionCanceledException" || error.name === "TransactionConflictException")
  );
}

// The fast path never depends on an eventually consistent live-match index.
// If cleanup was interrupted, atomically replace a stale pointer only while
// the game it named is still completed or gone. Never unlock by age alone.
export async function admit({ matchId, profileIds, game, outgoing, dispatchDay }: Admission) {
  const previous = new Map<string, string>();
  for (let attempt = 0; ; attempt++) {
    const items: Array<TransactWriteItem> = [game];
    for (const [i, id] of profileIds.entries()) {
      items.push(
        guardDeletion(id),
        reserve(
          id,
          matchId,
          previous.get(id),
          i === 0 ? outgoing?.claim : undefined,
          i === 1 ? outgoing?.opponent : undefined,
          dispatchDay,
        ),
      );
      const ranks = outgoing?.claim.rankings;
      if (ranks) {
        items.push(checkRanking(id, i === 0 ? ranks.home : ranks.away));
      }
    }
    for (const oldId of new Set(previous.values())) {
      items.push({
        ConditionCheck: {
          TableName: table("Match"),
          Key: key(oldId),
          ConditionExpression: "attribute_not_exists(id) OR #status = :done",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":done": valueOf("completed") },
        },
      });
    }
    try {
      await commit(items);
      return;
    } catch (error) {
      if (!conditionalFailure(error) || attempt >= 2) {
        throw error;
      }
      previous.clear();
      for (const id of profileIds) {
        const profile = await read("ManagerProfile", id);
        const effective = profile?.preferredMatchTimeEffectiveDateGmt?.S;
        if (dispatchDay && effective && effective <= dispatchDay && !profile?.deletionDate?.S) {
          throw new Error(kickoffPending, { cause: error });
        }
        const oldId = profile?.activeMatchId?.S;
        if (!oldId) {
          continue;
        }
        if (oldId === matchId) {
          throw error;
        }
        const old = await read("Match", oldId);
        if (old && old.status?.S !== "completed") {
          throw new Error(busy, { cause: error });
        }
        previous.set(id, oldId);
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 35 * (attempt + 1));
      });
    }
  }
}

type Fixture = {
  id: string;
  homeTeamId: string;
  awayTeamId: string;
  matchDateGmt: string;
  matchTimeGmt?: string | null;
};

export async function admitFixture(match: Fixture, profileIds: Array<string>, now: Date) {
  const at = valueOf(now.toISOString());
  const game = {
    Update: {
      TableName: table("Match"),
      Key: key(match.id),
      UpdateExpression: "SET #status = :live, liveStartedAtIso = :now, updatedAt = :now",
      ConditionExpression:
        "attribute_not_exists(rolloverCleanup) AND #status = :waiting AND homeTeamId = :home AND awayTeamId = :away AND matchDateGmt = :day AND matchTimeGmt = :kickoff",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: {
        ":waiting": valueOf("scheduled"),
        ":live": valueOf("live"),
        ":now": at,
        ":home": valueOf(match.homeTeamId),
        ":away": valueOf(match.awayTeamId),
        ":day": valueOf(match.matchDateGmt),
        ":kickoff": valueOf(match.matchTimeGmt ?? "19:00"),
      },
    },
  };
  try {
    await admit({
      matchId: match.id,
      profileIds,
      game,
      // Weekly rollover runs after monthly rollover. A preference due in
      // the new season cannot change an overdue fixture in the old one.
      dispatchDay: fixturePreferenceDay(match.matchDateGmt, now),
    });
    return true;
  } catch (error) {
    if (error instanceof Error && (error.message === busy || error.message === kickoffPending)) {
      return false;
    }
    const current = await read("Match", match.id);
    if (current?.status?.S === "live") {
      return true;
    }
    if (
      !current ||
      current.rolloverCleanup?.BOOL ||
      current.status?.S === "completed" ||
      current.matchTimeGmt?.S !== match.matchTimeGmt ||
      current.matchDateGmt?.S !== match.matchDateGmt ||
      current.homeTeamId?.S !== match.homeTeamId ||
      current.awayTeamId?.S !== match.awayTeamId
    ) {
      return false;
    }
    throw error;
  }
}

// Release both clubs at full time in the same commit as the result. Pre-upgrade
// live games can finish without a pointer. A late retry cannot clear a new one.
export async function completeMatch(
  match: Pick<Fixture, "id" | "homeTeamId" | "awayTeamId">,
  profileIds: Array<string>,
  result: {
    homeScore: number;
    awayScore: number;
    homeIsBot: boolean;
    awayIsBot: boolean;
    expiresAt: number;
  },
) {
  const update = fieldsForUpdate(
    attributes({ ...result, status: "completed", updatedAt: new Date().toISOString() }),
  );
  const items: Array<TransactWriteItem> = [
    {
      Update: {
        ...update,
        TableName: table("Match"),
        Key: key(match.id),
        ConditionExpression: "#status = :live AND homeTeamId = :home AND awayTeamId = :away",
        ExpressionAttributeNames: { ...update.ExpressionAttributeNames, "#status": "status" },
        ExpressionAttributeValues: {
          ...update.ExpressionAttributeValues,
          ":live": valueOf("live"),
          ":home": valueOf(match.homeTeamId),
          ":away": valueOf(match.awayTeamId),
        },
      },
    },
  ];
  for (const id of profileIds) {
    items.push({
      Update: {
        TableName: table("ManagerProfile"),
        Key: key(id),
        UpdateExpression: "REMOVE activeMatchId",
        ConditionExpression:
          "attribute_exists(id) AND (attribute_not_exists(activeMatchId) OR activeMatchId = :match)",
        ExpressionAttributeValues: { ":match": valueOf(match.id) },
      },
    });
  }
  try {
    await commit(items);
  } catch (error) {
    const game = await read("Match", match.id);
    if (
      game?.status?.S !== "completed" ||
      game.homeTeamId?.S !== match.homeTeamId ||
      game.awayTeamId?.S !== match.awayTeamId ||
      Number(game.homeScore?.N) !== result.homeScore ||
      Number(game.awayScore?.N) !== result.awayScore
    ) {
      throw error;
    }
  }
}
