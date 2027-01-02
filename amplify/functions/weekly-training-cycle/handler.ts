import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import {
  getGmtWeekStartDate,
  nextTrainingEntries,
  readTrainingPlan,
} from "@rugbyteam-manager/schemas";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { env } from "$amplify/env/weekly-training-cycle";
import { applyDuePreferredMatchTime } from "../shared/apply-due-preferred-match-time";
import { readKickoff } from "../shared/kickoff-preference";
import { checkedOwner } from "../shared/training-ownership";
import { listAllPages, listPages } from "../shared/list-all-pages";
import { commit, guardDeletion, key, read, table, valueOf } from "../shared/onboarding-store";
import {
  bookingCheck,
  changeWeek,
  checkBooking,
  deleteFutureCopy,
  loadWeek,
  putBooking,
  trainingManager,
} from "../shared/training-week";
import type { TrainingManager } from "../shared/training-week";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

// Only interrupted pre-transaction journals can have partially copied rows.
// Remove their exact versions and rebuild from the latest committed source.
async function legacyCopies(manager: TrainingManager, week: number) {
  const copies = await listAllPages(
    (nextToken) =>
      client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
        managerProfileId: manager.id,
        weekNumber: { eq: week },
        nextToken,
      }),
    "Could not inspect a pending rollover.",
  );
  return Promise.all(copies.map((copy) => deleteFutureCopy(manager, copy, week)));
}

async function rollWeek(managerProfileId: string, weekStartGmt: string) {
  const runId = managerProfileId + "-" + weekStartGmt;
  const [profile, run] = await Promise.all([
    read("ManagerProfile", managerProfileId),
    read("WeeklyCycleRun", runId),
  ]);
  const manager = trainingManager(profile);
  if (
    profile?.isSquadInitialized?.BOOL &&
    !profile.deletionDate?.S &&
    !profile.deletionStartedAt?.S &&
    manager?.id !== managerProfileId
  ) {
    throw new Error("Cannot verify the manager for weekly rollover.");
  }
  if (
    !manager ||
    run?.status?.S === "completed" ||
    (profile?.lastTrainingWeekStart?.S ?? "") >= weekStartGmt
  ) {
    return;
  }
  const sources = await loadWeek(client, manager);
  let nextWeek = manager.week + 1;
  const at = new Date().toISOString();
  const items: Array<TransactWriteItem> = [guardDeletion(managerProfileId)];
  if (run) {
    if (
      run.status?.S !== "planned" ||
      run.managerProfileId?.S !== managerProfileId ||
      !run.updatedAt?.S
    ) {
      throw new Error("Invalid weekly training journal.");
    }
    // The old writer advanced currentWeek before completing the journal.
    // A crash in that gap must not advance the profile a second time.
    const planned = run.plan?.S
      ? z.object({ nextWeek: z.number().int() }).parse(JSON.parse(run.plan.S)).nextWeek
      : Number(run.plan?.M?.nextWeek?.N);
    if (planned === manager.week) {
      nextWeek = planned;
    } else if (planned === nextWeek) {
      items.push(...(await legacyCopies(manager, nextWeek)));
    } else {
      throw new Error("The weekly training journal refers to a different week.");
    }
  }
  const ids: Array<string> = [];
  const plan = readTrainingPlan(manager.nextPlan);
  if (plan && plan.weekStart !== weekStartGmt) {
    throw new Error("Training plan belongs to a different week.");
  }
  const bookings = nextWeek === manager.week ? sources : nextTrainingEntries(sources, plan);
  for (const entry of sources) {
    items.push({ ConditionCheck: bookingCheck(manager, entry) });
  }
  for (const [index, entry] of bookings.entries()) {
    if (nextWeek === manager.week) {
      ids.push(entry.id);
      continue;
    }
    checkBooking(bookings.slice(0, index), entry);
    // Keep keys bounded. Old keys grew by a full manager ID on every rollover.
    const id = ["carry", managerProfileId, nextWeek, entry.startDay, entry.laneIndex].join("-");
    ids.push(id);
    items.push(putBooking(manager, { ...entry, id, weekNumber: nextWeek }, at));
  }
  items.push(
    changeWeek(manager, crypto.randomUUID(), ids, at, {
      weekStart: weekStartGmt,
      advance: nextWeek !== manager.week,
      ended: nextWeek !== manager.week ? sources : [],
    }),
    {
      Put: {
        TableName: table("WeeklyCycleRun"),
        Item: {
          ...key(runId),
          managerProfileId: valueOf(managerProfileId),
          weekStartGmt: valueOf(weekStartGmt),
          __typename: valueOf("WeeklyCycleRun"),
          weeklyCycleRunPartition: valueOf("GLOBAL"),
          status: valueOf("completed"),
          createdAt: run?.createdAt ?? valueOf(at),
          updatedAt: valueOf(at),
          expiresAt: valueOf(Math.floor(Date.now() / 1000) + 90 * 86_400),
          plan: {
            M: {
              kind: valueOf("atomic"),
              managerProfileId: valueOf(managerProfileId),
              weekStartGmt: valueOf(weekStartGmt),
              nextWeek: valueOf(nextWeek),
            },
          },
        },
        ...(run
          ? {
              ConditionExpression: "#status = :planned AND updatedAt = :version",
              ExpressionAttributeNames: { "#status": "status" },
              ExpressionAttributeValues: {
                ":planned": valueOf("planned"),
                ":version": run.updatedAt,
              },
            }
          : { ConditionExpression: "attribute_not_exists(id)" }),
      },
    },
  );
  await commit(items);
}

export async function processManager(id: string, weekStartGmt: string) {
  const preference = await readKickoff(id);
  if (!preference) {
    return;
  }
  checkedOwner(id, preference.owner);
  await applyDuePreferredMatchTime(client, preference, weekStartGmt);
  for (let attempt = 0; ; attempt++) {
    try {
      await rollWeek(id, weekStartGmt);
      return;
    } catch (error) {
      const current = await read("WeeklyCycleRun", id + "-" + weekStartGmt);
      if (current?.status?.S === "completed") {
        return;
      }
      if (attempt >= 2) {
        throw error;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 50 * (attempt + 1));
      });
    }
  }
}

export const handler = async (): Promise<void> => {
  const weekStartGmt = getGmtWeekStartDate();
  for await (const page of listPages(
    (nextToken) => client.models.ManagerProfile.list({ limit: 100, nextToken }),
    "Could not load managers for weekly rollover.",
  )) {
    for (const profile of page) {
      if (profile.isSquadInitialized) {
        await processManager(String(profile.id), weekStartGmt);
      }
    }
  }
};
