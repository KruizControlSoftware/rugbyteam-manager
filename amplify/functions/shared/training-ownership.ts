import { isClubOwner as isTrainingOwner } from "./club-owner";
import { BatchGetItemCommand } from "@aws-sdk/client-dynamodb";
import { db, key, projection, read, table } from "./onboarding-store";
import type { Row } from "./onboarding-store";

export const staleTraining = "The training schedule was updated elsewhere. Please reload.";

export { isTrainingOwner };

export function checkedOwner(club: string, owner: string | undefined) {
  if (!isTrainingOwner(club, owner)) {
    throw new Error("Cannot process another club’s training.");
  }
  return owner;
}

export async function storedManagerOwner(id: string) {
  const record = await read("ManagerProfile", id, ["id", "owner"]);
  return record?.id?.S === id ? record.owner?.S : undefined;
}

type LinkedRecord = {
  id: string;
  managerProfileId: unknown;
  updatedAt: string;
};

// Participant edits check eligibility in the transaction itself. Settlement
// also needs the version of every previously loaded record to match.
async function storedOwners(
  model: "Player" | "TrainingSchedule" | "TrainingOption",
  club: string,
  ids: Array<string>,
  versions?: Map<string, LinkedRecord>,
) {
  const expected = new Set(ids);
  if (expected.size !== ids.length || expected.has("")) {
    throw new Error("Could not verify the club's training records.");
  }
  const fields = ["id", "owner", "managerProfileId"];
  if (versions) {
    fields.push("updatedAt");
  }
  const name = table(model);
  const owners = new Map<string, string>();
  for (let offset = 0; offset < ids.length; offset += 100) {
    let keys: Array<Row> = ids.slice(offset, offset + 100).map(key);
    for (let attempt = 0; keys.length; attempt++) {
      if (attempt === 4) {
        throw new Error("Could not verify every training record.");
      }
      if (attempt) {
        await new Promise((resolve) => {
          setTimeout(resolve, 40 * 2 ** attempt);
        });
      }
      const result = await db.send(
        new BatchGetItemCommand({
          RequestItems: {
            [name]: {
              Keys: keys,
              ConsistentRead: true,
              ...projection(fields),
            },
          },
        }),
      );
      for (const row of result.Responses?.[name] ?? []) {
        const id = row.id?.S;
        if (!id || !expected.delete(id) || row.managerProfileId?.S !== club) {
          throw new Error("Could not verify the club's training records.");
        }
        if (versions && (!row.updatedAt?.S || row.updatedAt.S !== versions.get(id)?.updatedAt)) {
          throw new Error(staleTraining);
        }
        owners.set(id, checkedOwner(club, row.owner?.S));
      }
      keys = result.UnprocessedKeys?.[name]?.Keys ?? [];
    }
  }
  if (expected.size) {
    throw new Error(staleTraining);
  }
  return owners;
}

export function participantOwners(club: string, ids: Array<string>) {
  return storedOwners("Player", club, ids);
}

export async function withStoredOwners<T extends LinkedRecord>(
  model: "Player" | "TrainingSchedule" | "TrainingOption",
  club: string,
  records: Array<T>,
) {
  if (records.some((record) => record.managerProfileId !== club)) {
    throw new Error("Could not verify the club's training records.");
  }
  const owners = await storedOwners(
    model,
    club,
    records.map((r) => r.id),
    new Map(records.map((r) => [r.id, r])),
  );
  return records.map((record) => ({ ...record, owner: checkedOwner(club, owners.get(record.id)) }));
}
