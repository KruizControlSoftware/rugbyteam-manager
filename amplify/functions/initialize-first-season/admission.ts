import { isClubOwner } from "../shared/club-owner";
import { onboardingPlayerCheck } from "../shared/onboarding-roster";
import type { OnboardingPlayer } from "../shared/onboarding-roster";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { z } from "zod";
import {
  DraftLineupSchema,
  parseDashboardDraft,
  publishedDraft,
} from "@rugbyteam-manager/schemas/dashboard-drafts";
import {
  buildInitialPlayerSynergies,
  calculateTeamSkillsPointsSpent,
  initialPlayerBalance,
  MAX_ACTIVE_PLAYERS,
  STARTING_POSITIONS,
  MAX_YOUTH_PLAYERS,
  TeamChemistryInputSchema,
  TeamSkillKeySchema,
  TrainableAttributeKeySchema,
} from "@rugbyteam-manager/schemas";

import {
  commit,
  fieldsForUpdate,
  guardDeletion,
  key,
  notDeleting,
  read,
  scan,
  table,
  valueOf,
} from "../shared/onboarding-store";
import type { Row } from "../shared/onboarding-store";

const submission = z.object({
  kind: z.literal("chemistry"),
  submitted: z.literal(true),
  revision: z.string().min(1),
  skills: TeamChemistryInputSchema,
});
type Player = OnboardingPlayer & {
  lastTrainedAttributes?: unknown;
  lastTrainedSynergies?: unknown;
  playerSynergies?: unknown;
  availableTrainingPoints?: unknown;
};
const retry = "Setup changed while this window was working. Reload and retry setup.";
function frozenProfile(profile: Row) {
  return {
    TableName: table("ManagerProfile"),
    Key: key(profile.id.S!),
    ConditionExpression:
      "#owner = :owner AND " +
      notDeleting +
      " AND attribute_not_exists(deletionStartedAt) AND isPlayersLocked = :yes AND isSquadInitialized = :no AND onboardingPlayerDraft = :draft AND lineupEditDraft = :lineup",
    ExpressionAttributeNames: { "#owner": "owner" },
    ExpressionAttributeValues: {
      ":yes": { BOOL: true },
      ":no": { BOOL: false },
      ":draft": profile.onboardingPlayerDraft,
      ":lineup": profile.lineupEditDraft,
      ":owner": profile.owner,
      ":nullType": { S: "NULL" },
    },
  };
}

// Only the confirmed, complete A-side may enter the championship. Drafts are
// private and can contain unassigned positions right up to this point.
function initialSlots(profile: Row, players: Array<Player>) {
  const draft = parseDashboardDraft("lineup", profile.lineupEditDraft.S!);
  if (!("value" in draft) || draft.base !== "0" || Number(profile.lineupRevision?.N ?? 0) !== 0) {
    throw new Error(retry);
  }
  const { starters, replacementIds } = DraftLineupSchema.parse(JSON.parse(draft.value));
  const order = [
    ...Array.from({ length: STARTING_POSITIONS.length }, (_, i) => starters[i + 1]),
    ...replacementIds,
  ];
  const slots = new Map(order.map((id, i) => [id, i + 1]));
  if (
    order.length !== MAX_ACTIVE_PLAYERS ||
    players.some((p) => p.status === "active" && !slots.has(p.id))
  ) {
    throw new Error("Please assign all 25 A-side players before finishing onboarding.");
  }
  return slots;
}

export function prepareSquad(profile: Row, revision: unknown, players: Array<Player>, now: string) {
  const raw = profile.onboardingPlayerDraft?.S;
  const draft = submission.safeParse(raw && JSON.parse(raw));
  if (
    !profile.isPlayersLocked?.BOOL ||
    !draft.success ||
    draft.data.revision !== revision ||
    TeamSkillKeySchema.options.some((k) => Number(profile[k]?.N) !== draft.data.skills[k])
  ) {
    throw new Error("Reload to verify the submitted Team Skills.");
  }
  const club = profile.id?.S;
  const ids = players.map((p) => p.id);
  if (
    !club ||
    !isClubOwner(club, profile.owner?.S) ||
    players.filter((p) => p.status === "active").length !== MAX_ACTIVE_PLAYERS ||
    players.filter((p) => p.status === "youth").length !== MAX_YOUTH_PLAYERS ||
    players.length !== MAX_ACTIVE_PLAYERS + MAX_YOUTH_PLAYERS ||
    new Set(ids).size !== players.length ||
    (profile.rosterCount && Number(profile.rosterCount.N) !== players.length) ||
    players.some(
      (p) => !p.id || p.managerProfileId !== club || !isClubOwner(club, p.owner) || !p.updatedAt,
    )
  ) {
    throw new Error("Could not verify the locked squad. Reload before retrying setup.");
  }
  const slots = initialSlots(profile, players);
  const pool = players.reduce((total, p) => total + initialPlayerBalance(p), 0);
  if (calculateTeamSkillsPointsSpent(draft.data.skills) > pool) {
    throw new Error("The submitted skills exceed the original pool.");
  }
  const timestamps = Object.fromEntries(
    TrainableAttributeKeySchema.options.filter((k) => k !== "height").map((k) => [k, { S: now }]),
  );
  return players.map((p): TransactWriteItem => {
    const check = onboardingPlayerCheck(p);
    // The legacy browser wrote each player's balance, timestamps and synergies together.
    // Never reset those values on a partially or fully completed legacy attempt.
    const slot = slots.get(p.id);
    const legacy = p.lastTrainedAttributes !== null && p.lastTrainedAttributes !== undefined;
    if (legacy) {
      if (
        p.availableTrainingPoints !== 0 ||
        p.lastTrainedSynergies === null ||
        p.lastTrainedSynergies === undefined ||
        p.playerSynergies === null ||
        p.playerSynergies === undefined
      ) {
        throw new Error("Could not verify previously initialized training data.");
      }
      if (!slot) {
        return { ConditionCheck: check };
      }
    } else if (p.availableTrainingPoints !== initialPlayerBalance(p)) {
      throw new Error("Could not verify this player's original training balance.");
    }
    const changes: Row = { updatedAt: { S: now } };
    if (slot) {
      changes.lineupSlot = valueOf(slot);
    }
    if (!legacy) {
      const links = buildInitialPlayerSynergies(p.id, ids);
      Object.assign(changes, {
        availableTrainingPoints: { N: "0" },
        managerAttunement: { N: "50" },
        playerSynergies: {
          M: Object.fromEntries(Object.entries(links).map(([id, n]) => [id, valueOf(n)])),
        },
        lastTrainedAttributes: { M: timestamps },
        // Missing timestamps count as neglected, even on the squad's first day.
        lastTrainedSynergies: {
          M: Object.fromEntries(Object.keys(links).map((id) => [id, { S: now }])),
        },
      });
    }
    const update = fieldsForUpdate(changes);
    return {
      Update: {
        ...check,
        ...update,
        ExpressionAttributeNames: {
          ...check.ExpressionAttributeNames,
          ...update.ExpressionAttributeNames,
        },
        ExpressionAttributeValues: {
          ...check.ExpressionAttributeValues,
          ...update.ExpressionAttributeValues,
        },
      },
    };
  });
}

// The counter and its consumer always change together, even on a lost response.
function advance(id: string, previous: Row | undefined, next: number): TransactWriteItem {
  return {
    Put: {
      TableName: table("Allocation"),
      Item: { ...key(id), allocated: valueOf(next) },
      ...(previous
        ? {
            ConditionExpression: "allocated = :previous",
            ExpressionAttributeValues: { ":previous": previous.allocated },
          }
        : { ConditionExpression: "attribute_not_exists(id)" }),
    },
  };
}
export async function reserveDivision(profile: Row, month: string, highest: number) {
  const id = profile.id.S!;
  const counterKey = "division";
  const previous = await read("Allocation", counterKey);
  if (previous?.seasonMonth?.S && previous.seasonMonth.S > month) {
    throw new Error(retry);
  }
  const level =
    Math.max(highest, previous?.seasonMonth?.S === month ? Number(previous.allocated.N) : 0) + 1;
  const reservation = advance(counterKey, previous, level);
  reservation.Put!.Item!.seasonMonth = { S: month };
  if (previous) {
    reservation.Put!.ConditionExpression += " AND seasonMonth = :priorMonth";
    reservation.Put!.ExpressionAttributeValues![":priorMonth"] = previous.seasonMonth;
  }
  const check = frozenProfile(profile);
  try {
    await commit([
      guardDeletion(id),
      reservation,
      {
        Update: {
          ...check,
          ConditionExpression:
            check.ConditionExpression +
            " AND (attribute_not_exists(setupMonth) OR setupMonth < :month)",
          UpdateExpression: "SET setupMonth = :month, setupLevel = :level",
          ExpressionAttributeValues: {
            ...check.ExpressionAttributeValues,
            ":month": { S: month },
            ":level": valueOf(level),
          },
        },
      },
    ]);
  } catch (error) {
    const latest = await read("ManagerProfile", id);
    if (
      latest?.id?.S === id &&
      isClubOwner(id, latest.owner?.S) &&
      !latest.deletionDate?.S &&
      !latest.deletionStartedAt?.S &&
      latest.setupMonth?.S === month &&
      latest.onboardingPlayerDraft?.S === profile.onboardingPlayerDraft.S
    ) {
      return Number(latest.setupLevel.N);
    }
    throw new Error(retry, { cause: error });
  }
  return level;
}

async function rankingWrites(id: string, now: string): Promise<Array<TransactWriteItem>> {
  const existing = await read("GlobalRanking", id);
  if (existing) {
    if (existing.teamId?.S !== id || !(Number(existing.ranking?.N) > 0)) {
      throw new Error("Could not verify the existing ranking.");
    }
    return [
      {
        ConditionCheck: {
          TableName: table("GlobalRanking"),
          Key: key(id),
          ConditionExpression: "teamId = :club",
          ExpressionAttributeValues: { ":club": { S: id } },
        },
      },
    ];
  }
  const previous = await read("Allocation", "rank");
  let highest = Number(previous?.allocated.N ?? 0);
  if (!previous) {
    for await (const row of scan("GlobalRanking", ["ranking"])) {
      highest = Math.max(highest, Number(row.ranking.N));
    }
  }
  const rank = highest + 1;
  return [
    advance("rank", previous, rank),
    {
      Put: {
        TableName: table("GlobalRanking"),
        ConditionExpression: "attribute_not_exists(id)",
        Item: {
          ...key(id),
          teamId: { S: id },
          ranking: valueOf(rank),
          delta: { N: "0" },
          globalRankingPartition: { S: "GLOBAL" },
          createdAt: { S: now },
          updatedAt: { S: now },
          __typename: { S: "GlobalRanking" },
        },
      },
    },
  ];
}

export async function activate(
  profile: Row,
  month: string,
  level: number,
  players: Array<TransactWriteItem>,
  transfer: Array<TransactWriteItem> = [],
) {
  const id = profile.id.S!;
  const now = new Date().toISOString();
  const check = frozenProfile(profile);
  const ranking = await rankingWrites(id, now);
  if (new Date().toISOString().slice(0, 7) !== month) {
    throw new Error(retry);
  }
  try {
    await commit([
      guardDeletion(id),
      ...ranking,
      ...players,
      ...transfer,
      {
        Update: {
          ...check,
          ConditionExpression:
            check.ConditionExpression +
            " AND (attribute_not_exists(setupMonth) OR setupMonth < :month OR (setupMonth = :month AND setupLevel = :level))",
          UpdateExpression:
            "SET #division = :level, lastMonthlyRolloverMonth = :month, isSquadInitialized = :yes, squadState = :active, lineupRevision = :first, lineupEditDraft = :marker, onboardingPlayerDraft = :clear, updatedAt = :now REMOVE setupMonth, setupLevel, rosterCount",
          ExpressionAttributeNames: { ...check.ExpressionAttributeNames, "#division": "division" },
          ExpressionAttributeValues: {
            ...check.ExpressionAttributeValues,
            ":level": valueOf(level),
            ":month": { S: month },
            ":active": { S: "active" },
            ":first": valueOf(1),
            ":marker": valueOf(publishedDraft("lineup", profile.lineupEditDraft.S!)),
            ":clear": { S: "null" },
            ":now": { S: now },
          },
        },
      },
    ]);
  } catch (error) {
    const saved = await read("ManagerProfile", id);
    if (
      saved?.id?.S === id &&
      isClubOwner(id, saved.owner?.S) &&
      !saved.deletionDate?.S &&
      !saved.deletionStartedAt?.S &&
      saved.isSquadInitialized?.BOOL
    ) {
      return true;
    }
    throw new Error(retry, { cause: error });
  }
  return true;
}
