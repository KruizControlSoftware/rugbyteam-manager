import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { MAX_ACTIVE_PLAYERS, STARTING_POSITIONS } from "@rugbyteam-manager/schemas";
import { publishedDraft } from "@rugbyteam-manager/schemas/dashboard-drafts";
import { env } from "$amplify/env/save-manager-lineup";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import type { Schema } from "../../data/resource";
import { readPublishedLineup } from "../shared/lineup-snapshot";
import { listAllPages } from "../shared/list-all-pages";
import { matchSubject, ownsTeam } from "../shared/match-identity";
import {
  commit,
  guardDeletion,
  key,
  notDeleting,
  read,
  table,
  valueOf,
} from "../shared/onboarding-store";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const slot = z.number().int().min(1).max(MAX_ACTIVE_PLAYERS);
const assignmentsSchema = z
  .array(
    z.object({
      playerId: z.string().min(1),
      lineupSlot: slot,
      previousSlot: slot.nullable(),
    }),
  )
  .min(STARTING_POSITIONS.length)
  .max(MAX_ACTIVE_PLAYERS);
const conflict = "The lineup was updated elsewhere. Please reload.";

function parseAssignments(raw: unknown) {
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new Error("Lineup assignments are invalid JSON.");
    }
  }
  const parsed = assignmentsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Please assign the complete A-side before saving.");
  }
  const players = new Set(parsed.data.map((a) => a.playerId));
  const slots = new Set(parsed.data.map((a) => a.lineupSlot));
  if (
    players.size !== parsed.data.length ||
    slots.size !== players.size ||
    Math.max(...slots) !== players.size
  ) {
    throw new Error("Assign each A-side player and each lineup position exactly once.");
  }
  return parsed.data;
}

export async function handler(event: {
  identity?: unknown;
  fieldName?: string;
  arguments:
    | Parameters<Schema["getManagerLineup"]["functionHandler"]>[0]["arguments"]
    | Parameters<Schema["saveManagerLineup"]["functionHandler"]>[0]["arguments"];
}) {
  const sub = matchSubject(event.identity);
  const id = z.string().min(1).parse(event.arguments.managerProfileId);
  if (sub !== id) {
    throw new Error("Not authorized to access this lineup.");
  }
  const profile = await read("ManagerProfile", id);
  if (profile?.id?.S !== id || !ownsTeam(id, profile.owner?.S)) {
    throw new Error("Not authorized to access this lineup.");
  }
  const readLineup = () =>
    readPublishedLineup(
      id,
      () =>
        listAllPages(
          (nextToken) =>
            client.models.Player.listPlayersByManagerProfileId(
              { managerProfileId: id, nextToken },
              { selectionSet: ["id"] },
            ),
          "Could not load the complete squad. Please reload.",
        ),
      sub,
    );
  if (event.fieldName === "getManagerLineup") {
    const { players, revision, draft } = await readLineup();
    return {
      players: players.map(({ id, status, lineupSlot }) => ({ id, status, lineupSlot })),
      revision,
      draft,
    };
  }
  if (!("assignments" in event.arguments)) {
    throw new Error("Missing lineup assignments.");
  }
  const expected = event.arguments.expectedRevision;
  if (typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0) {
    throw new Error(conflict);
  }
  const revision = expected;
  const expectedDraft =
    z.string().max(16_384).nullish().parse(event.arguments.expectedDraft) ?? null;
  const marker = expectedDraft === null ? null : publishedDraft("lineup", expectedDraft);
  const assignments = parseAssignments(event.arguments.assignments);
  if (
    !profile.isSquadInitialized?.BOOL ||
    profile.deletionDate?.S ||
    profile.deletionStartedAt?.S
  ) {
    throw new Error("This squad is unavailable. Please reload.");
  }
  const current = Number(profile.lineupRevision?.N ?? 0);
  if (current !== revision && current !== revision + 1) {
    throw new Error(conflict);
  }
  const snapshot = await readLineup();
  const slots = new Map(
    snapshot.players.filter((p) => p.status === "active").map((p) => [p.id, p.lineupSlot]),
  );
  // Retirements can leave a smaller bench. All remaining players must be assigned.
  if (slots.size !== assignments.length || assignments.some((a) => !slots.has(a.playerId))) {
    throw new Error("The squad has changed. Please reload.");
  }
  const canWrite = current === revision && snapshot.revision === revision;
  if (canWrite) {
    if (assignments.some((a) => slots.get(a.playerId) !== a.previousSlot)) {
      throw new Error(conflict);
    }
    // A repeat of the current lineup must leave its revision and private draft intact.
    if (assignments.every((a) => a.lineupSlot === a.previousSlot)) {
      if (snapshot.draft !== expectedDraft) {
        throw new Error(conflict);
      }
      return true;
    }
  }

  // Verify a lost response with a read-only condition on EVERY requested slot.
  // Never resend an old write with a freshly fetched revision.
  async function submit(verifyOnly: boolean) {
    const now = new Date().toISOString();
    const version = verifyOnly ? revision + 1 : revision;
    const profileCheck = {
      TableName: table("ManagerProfile"),
      Key: key(id),
      ConditionExpression:
        "#owner = :owner AND isSquadInitialized = :yes AND " +
        notDeleting +
        " AND (attribute_not_exists(deletionStartedAt) OR attribute_type(deletionStartedAt, :nullType)) AND " +
        (version === 0
          ? "(attribute_not_exists(lineupRevision) OR lineupRevision = :version OR attribute_type(lineupRevision, :nullType))"
          : "lineupRevision = :version"),
      ExpressionAttributeNames: { "#owner": "owner" },
      ExpressionAttributeValues: {
        ":owner": valueOf(snapshot.owner),
        ":yes": valueOf(true),
        ":nullType": valueOf("NULL"),
        ":version": valueOf(version),
      },
    };
    const items: Array<TransactWriteItem> = [
      guardDeletion(id),
      verifyOnly
        ? { ConditionCheck: profileCheck }
        : {
            Update: {
              ...profileCheck,
              // Save and consume one exact draft atomically. Verification after a
              // lost reply must never remove a newer draft started on another device.
              ConditionExpression:
                profileCheck.ConditionExpression +
                (expectedDraft === null
                  ? " AND (attribute_not_exists(lineupEditDraft) OR attribute_type(lineupEditDraft, :nullType))"
                  : " AND lineupEditDraft = :draft"),
              UpdateExpression:
                "SET lineupRevision = :next, updatedAt = :now" +
                (marker ? ", lineupEditDraft = :marker" : ""),
              ExpressionAttributeValues: {
                ...profileCheck.ExpressionAttributeValues,
                ...(marker && { ":draft": valueOf(expectedDraft), ":marker": valueOf(marker) }),
                ":next": valueOf(revision + 1),
                ":now": valueOf(now),
              },
            },
          },
    ];
    for (const { playerId, lineupSlot, previousSlot } of assignments) {
      const playerOwner = snapshot.playerOwners.get(playerId);
      if (!playerOwner) {
        throw new Error(conflict);
      }
      const expected = verifyOnly ? lineupSlot : previousSlot;
      const check = {
        TableName: table("Player"),
        Key: key(playerId),
        ConditionExpression:
          "managerProfileId = :club AND #owner = :owner AND #status = :active AND " +
          (expected === null
            ? "(attribute_not_exists(lineupSlot) OR attribute_type(lineupSlot, :expected))"
            : "lineupSlot = :expected"),
        ExpressionAttributeNames: { "#owner": "owner", "#status": "status" },
        ExpressionAttributeValues: {
          ":club": valueOf(id),
          ":owner": valueOf(playerOwner),
          ":active": valueOf("active"),
          ":expected": valueOf(expected ?? "NULL"),
        },
      };
      items.push(
        verifyOnly || previousSlot === lineupSlot
          ? { ConditionCheck: check }
          : {
              Update: {
                ...check,
                UpdateExpression: "SET lineupSlot = :slot, updatedAt = :now",
                ExpressionAttributeValues: {
                  ...check.ExpressionAttributeValues,
                  ":slot": valueOf(lineupSlot),
                  ":now": valueOf(now),
                },
              },
            },
      );
    }
    await commit(items);
  }

  if (canWrite) {
    try {
      await submit(false);
      return true;
    } catch (error) {
      const latest = await read("ManagerProfile", id);
      if (Number(latest?.lineupRevision?.N ?? 0) !== revision + 1) {
        throw new Error("Could not verify the saved lineup. Please reload.", { cause: error });
      }
    }
  }
  try {
    await submit(true);
    return true;
  } catch (error) {
    throw new Error(conflict, { cause: error });
  }
}
