import { commit, fieldsForUpdate, key, read, table, valueOf } from "../shared/onboarding-store";
import type { Row } from "../shared/onboarding-store";
import { z } from "zod";

const phases = [
  "started",
  "archived",
  "cleaned",
  "players-aged",
  "league-fixtures",
  "cup-fixtures",
  "completed",
] as const;
type Phase = (typeof phases)[number];
const phaseSchema = z.enum(phases);
const model = "MonthlyRolloverRun";

// Outlive the 300 second Lambda, even if it times out without releasing its claim.
const leaseSeconds = 330;

export type MonthlyRun = {
  backfilledAt?: number;
  resultsCutoff: string;
  waitingCounts: Record<string, number>;
  rememberCounts: (counts: Record<string, number>) => Promise<void>;
  reached: (phase: Phase) => boolean;
  checkpoint: (phase: Phase, backfilledAt?: number) => Promise<void>;
};

async function update(month: string, fields: Row, condition: string, values: Row) {
  const change = fieldsForUpdate({ ...fields, updatedAt: valueOf(new Date().toISOString()) });
  if (condition.includes("#phase")) {
    change.ExpressionAttributeNames["#phase"] = "phase";
  }
  await commit([
    {
      Update: {
        ...change,
        TableName: table(model),
        Key: key(month),
        ConditionExpression: condition,
        ExpressionAttributeValues: { ...change.ExpressionAttributeValues, ...values },
      },
    },
  ]);
}

// A previous attempt can save waiting counts and release its lease without
// changing phase between the initial read and the claim.
async function readClaim(month: string, lease: string, phase: Phase) {
  const claimed = await read(model, month);
  if (claimed?.rolloverLease?.S !== lease || claimed.phase?.S !== phase) {
    throw new Error("Cannot verify the monthly rollover claim.");
  }
  return claimed;
}

export async function withMonthlyRun(month: string, work: (run: MonthlyRun) => Promise<void>) {
  const startedAt = new Date().toISOString();
  const saved = await read(model, month);
  let phase: Phase = saved ? phaseSchema.parse(saved.phase?.S) : "started";
  if (phase === "completed") {
    return;
  }
  const token = { S: crypto.randomUUID() };
  const now = Math.floor(Date.now() / 1000);
  const fields: Row = {
    rolloverLease: token,
    rolloverLeaseUntil: valueOf(now + leaseSeconds),
  };
  if (!saved) {
    Object.assign(fields, {
      __typename: valueOf(model),
      monthlyRolloverRunPartition: valueOf("GLOBAL"),
      month: valueOf(month),
      phase: valueOf(phase),
      createdAt: valueOf(new Date().toISOString()),
    });
  }
  try {
    await update(
      month,
      fields,
      saved
        ? "#phase = :phase AND (attribute_not_exists(rolloverLeaseUntil) OR rolloverLeaseUntil <= :now)"
        : "attribute_not_exists(id)",
      saved ? { ":phase": valueOf(phase), ":now": valueOf(now) } : {},
    );
  } catch (error) {
    const current = await read(model, month);
    if (current?.phase?.S === "completed") {
      return;
    }
    if (current?.rolloverLease?.S !== token.S) {
      throw error;
    }
  }

  // Never downgrade a checkpoint on replay. The lease is private to the table.
  const reached = (target: Phase) => phases.indexOf(phase) >= phases.indexOf(target);
  let resultsCutoff = startedAt;
  const checkpoint = async (target: Phase, backfilledAt?: number) => {
    if (reached(target) && backfilledAt === undefined) {
      return;
    }
    const next = reached(target) ? phase : target;
    const changes: Row = { phase: valueOf(next) };
    if (next === "archived") {
      // Remember which results could have contributed to these standings.
      // After a partial purge we cannot safely reconstruct them from scratch.
      changes.resultsCutoff = valueOf(resultsCutoff);
    }
    if (backfilledAt !== undefined) {
      changes.managerIndexBackfilledAt = valueOf(backfilledAt);
    }
    if (next === "completed") {
      const [year, number] = month.split("-").map(Number);
      changes.expiresAt = valueOf(Math.floor(Date.UTC(year, number + 12, 1) / 1000));
      changes.rolloverLeaseUntil = valueOf(0);
    }
    try {
      await update(month, changes, "rolloverLease = :token AND #phase = :phase", {
        ":token": token,
        ":phase": valueOf(phase),
      });
    } catch (error) {
      const current = await read(model, month);
      if (
        current?.rolloverLease?.S !== token.S ||
        current.phase?.S !== next ||
        (backfilledAt !== undefined && current.managerIndexBackfilledAt?.N !== String(backfilledAt))
      ) {
        throw error;
      }
    }
    phase = next;
  };
  try {
    const claimed = await readClaim(month, token.S, phase);
    resultsCutoff = claimed.resultsCutoff?.S ?? startedAt;
    await work({
      reached,
      checkpoint,
      resultsCutoff,
      waitingCounts: Object.fromEntries(
        Object.entries(claimed.waitingCounts?.M ?? {}).map(([type, count]) => [
          type,
          z.int().nonnegative().parse(Number(count.N)),
        ]),
      ),
      async rememberCounts(counts) {
        await update(
          month,
          {
            waitingCounts: {
              M: Object.fromEntries(
                Object.entries(counts).map(([type, count]) => [type, valueOf(count)]),
              ),
            },
          },
          "rolloverLease = :token AND #phase = :phase",
          { ":token": token, ":phase": valueOf(phase) },
        );
      },
      backfilledAt: claimed.managerIndexBackfilledAt?.N
        ? Number(claimed.managerIndexBackfilledAt.N)
        : undefined,
    });
    await checkpoint("completed");
  } catch (error) {
    // A failed release cannot hide the original error. Expiry permits recovery.
    await update(month, { rolloverLeaseUntil: valueOf(0) }, "rolloverLease = :token", {
      ":token": token,
    }).catch(() => undefined);
    throw error;
  }
}
