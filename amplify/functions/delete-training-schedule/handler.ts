import type { Row } from "../shared/onboarding-store";
import { Amplify } from "aws-amplify";
import { z } from "zod";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import type { TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { env } from "$amplify/env/delete-training-schedule";
import type { Schema } from "../../data/resource";
import { listAllPages } from "../shared/list-all-pages";
import { editTraining } from "../shared/training-edit";
import { key, read, table, valueOf } from "../shared/onboarding-store";
import type { TrainingManager } from "../shared/training-week";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

// New journals don't store schedule references. Prune old plans in the SAME
// transaction as removal, without replaying a stale copy of the rest of a plan.
export async function prune(manager: TrainingManager, root: string) {
  const changes: Array<TransactWriteItem> = [];
  const managerProfileId = manager.id;
  const matches = (id: string) => id === root || id.endsWith("-" + root);
  const copies = await listAllPages(
    (nextToken) =>
      client.models.TrainingSchedule.listTrainingSchedulesByManagerAndWeek({
        managerProfileId,
        weekNumber: { gt: manager.week },
        nextToken,
      }),
    "Could not check weekly copies.",
  );
  for (const copy of copies) {
    if (matches(copy.id)) {
      changes.push({
        Delete: {
          TableName: table("TrainingSchedule"),
          Key: key(copy.id),
          ConditionExpression:
            "managerProfileId = :club AND updatedAt = :version AND weekNumber > :week",
          ExpressionAttributeValues: {
            ":club": valueOf(manager.id),
            ":version": valueOf(copy.updatedAt),
            ":week": valueOf(manager.week),
          },
        },
      });
    }
  }
  for (const status of ["planned", "completed"] as const) {
    for (const model of ["DailySettlement", "WeeklyCycleRun"] as const) {
      const field = model === "DailySettlement" ? "scheduleUpdates" : "scheduleCreates";
      const journals =
        model === "DailySettlement"
          ? await listAllPages(
              (nextToken) =>
                client.models.DailySettlement.listDailySettlementsByManagerAndStatus({
                  managerProfileId,
                  status: { eq: status },
                  nextToken,
                }),
              "Could not check daily journals.",
            )
          : await listAllPages(
              (nextToken) =>
                client.models.WeeklyCycleRun.listWeeklyCycleRunsByManagerAndStatus({
                  managerProfileId,
                  status: { eq: status },
                  nextToken,
                }),
              "Could not check weekly journals.",
            );
      for (const journal of journals) {
        const raw: unknown =
          typeof journal.plan === "string" ? JSON.parse(journal.plan) : journal.plan;
        const plan = z.record(z.string(), z.unknown()).parse(raw);
        if (plan.kind === "atomic") {
          continue;
        }
        const entries = z.array(z.looseObject({ id: z.string() })).parse(plan[field]);
        const indexes = entries.flatMap((item, i) => (matches(item.id) ? [i] : []));
        if (!indexes.length) {
          continue;
        }
        const row = await read(model, journal.id);
        const asString = Boolean(row?.plan?.S);
        const values: Row = {
          ":club": valueOf(manager.id),
          ":version": valueOf(journal.updatedAt),
          ":status": valueOf(status),
          ":at": valueOf(new Date().toISOString()),
        };
        if (asString) {
          const remaining = entries.filter((entry) => !matches(entry.id));
          values[":json"] = valueOf(JSON.stringify({ ...plan, [field]: remaining }));
        }
        changes.push({
          Update: {
            TableName: table(model),
            Key: key(journal.id),
            ConditionExpression:
              "managerProfileId = :club AND updatedAt = :version AND #status = :status",
            UpdateExpression: asString
              ? "SET updatedAt = :at, #plan = :json"
              : "SET updatedAt = :at REMOVE " +
                indexes.map((i) => "#plan." + field + "[" + i + "]").join(", "),
            ExpressionAttributeNames: { "#plan": "plan", "#status": "status" },
            ExpressionAttributeValues: values,
          },
        });
      }
    }
  }
  return changes;
}

export const handler: Schema["removeOwnedTrainingSchedule"]["functionHandler"] = async (event) =>
  editTraining(
    client,
    event.identity,
    {
      ...event.arguments,
      kind: "remove",
    },
    prune,
  );
