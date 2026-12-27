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
