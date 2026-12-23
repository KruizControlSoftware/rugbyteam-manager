import {
  DynamoDBClient,
  GetItemCommand,
  ScanCommand,
  TransactWriteItemsCommand,
} from "@aws-sdk/client-dynamodb";
import type { AttributeValue, TransactWriteItem } from "@aws-sdk/client-dynamodb";

declare const process: { env: Record<string, string | undefined> };
const db = new DynamoDBClient({});
export type Row = Record<string, AttributeValue>;
export function table(model: string) {
  const name = process.env["ONBOARDING_" + model];
  if (!name) {
    throw new Error("Onboarding storage is not configured.");
  }
  return name;
}
export function key(id: string) {
  return { id: { S: id } };
}
export async function read(model: string, id: string) {
  return (
    await db.send(
      new GetItemCommand({ TableName: table(model), Key: key(id), ConsistentRead: true }),
    )
  ).Item;
}
export async function* scan(
  model: string,
  fields: Array<string>,
  filter?: { expression: string; values: Row },
) {
  let cursor: Row | undefined;
  do {
    const result = await db.send(
      new ScanCommand({
        TableName: table(model),
        ConsistentRead: true,
        ExclusiveStartKey: cursor,
        ProjectionExpression: fields.map((_, i) => "#f" + i).join(", "),
        ExpressionAttributeNames: Object.fromEntries(fields.map((f, i) => ["#f" + i, f])),
        FilterExpression: filter?.expression,
        ExpressionAttributeValues: filter?.values,
      }),
    );
    yield* result.Items ?? [];
    cursor = result.LastEvaluatedKey;
  } while (cursor);
}
export function guardDeletion(id: string): TransactWriteItem {
  return {
    ConditionCheck: {
      TableName: table("ProfileDeletionRun"),
      Key: key(id),
      ConditionExpression: "attribute_not_exists(id)",
    },
  };
}
export async function commit(items: Array<TransactWriteItem>) {
  if (items.length > 100) {
    throw new Error("Too many records to safely finish setup in one transaction.");
  }
  await db.send(new TransactWriteItemsCommand({ TransactItems: items }));
}
export const notDeleting =
  "(attribute_not_exists(deletionDate) OR attribute_type(deletionDate, :nullType))";

export function valueOf(value: string | boolean | number | null | undefined): AttributeValue {
  if (value === null || value === undefined) {
    return { NULL: true };
  }
  if (typeof value === "number") {
    return { N: String(value) };
  }
  if (typeof value === "boolean") {
    return { BOOL: value };
  }
  return { S: value };
}
export function fieldsForUpdate(fields: Row) {
  const entries = Object.entries(fields);
  return {
    UpdateExpression: "SET " + entries.map((_, i) => "#c" + i + " = :v" + i).join(", "),
    ExpressionAttributeNames: Object.fromEntries(entries.map(([name], i) => ["#c" + i, name])),
    ExpressionAttributeValues: Object.fromEntries(entries.map(([, value], i) => [":v" + i, value])),
  };
}
