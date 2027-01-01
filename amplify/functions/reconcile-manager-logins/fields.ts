// DynamoDB checks the partition key as well as the projected attributes.
// The worker itself only requests the club ID, never the alias.
export const managerAliasPartitionKey = "id";
export const aliasScanFields = ["managerProfileId"];
export const aliasScanAttributes = [managerAliasPartitionKey, ...aliasScanFields];

// Restrict both the DynamoDB requests and their execution role to these attributes.
export const managerIdentityFields = [
  "id",
  "owner",
  "createdAt",
  "managerProfilePartition",
  "deletionRevision",
  "deletionDate",
  "deletionStartedAt",
  "orphanedAt",
];
