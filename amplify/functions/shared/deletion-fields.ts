// Keep the consistent reads and the Lambda field grants in sync.
export const deletionFields = [
  "id",
  "owner",
  "createdAt",
  "alias",
  "deletionRevision",
  "deletionDate",
  "orphanedAt",
  "deletionStartedAt",
];
export const cleanupFields = [
  ...deletionFields,
  "avatarUpdateLeaseUntilEpochSeconds",
  "avatarKey",
  "avatarCleanupKey",
];
export const deletionRunFields = [
  "id",
  "managerProfileId",
  "ownerSub",
  "owner",
  "createdAt",
  "status",
  "deletionDate",
  "avatarKey",
  "avatarCleanupKey",
  "cleanupLeaseToken",
];
