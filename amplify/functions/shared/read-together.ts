import { TransactGetItemsCommand } from "@aws-sdk/client-dynamodb";
import { db, key, projection, table } from "./onboarding-store";

export async function readTogether(
  items: Array<{ model: string; id: string; fields: Array<string> }>,
) {
  const result = await db.send(
    new TransactGetItemsCommand({
      TransactItems: items.map(({ model, id, fields }) => ({
        Get: { TableName: table(model), Key: key(id), ...projection(fields) },
      })),
    }),
  );
  return result.Responses?.map((row) => row.Item) ?? [];
}
