import "./amplify-config";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../../../amplify/data/resource";

// Flatten just the top level so TypeScript can compare client promises
// without recursively expanding every model's selection types (TS2321).
type GeneratedClient = ReturnType<typeof generateClient<Schema>>;
type DataClient = { [Key in keyof GeneratedClient]: GeneratedClient[Key] };

export const client: DataClient = generateClient<Schema>();
