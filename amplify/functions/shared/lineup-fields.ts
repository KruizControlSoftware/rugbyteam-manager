// The transaction and its IAM projection must expose the same fields.
export const lineupPlayerFields = ["id", "managerProfileId", "owner", "status", "lineupSlot"];
export const lineupClubFields = [
  "id",
  "owner",
  "isSquadInitialized",
  "deletionStartedAt",
  "playersRolledCount",
  "lineupRevision",
];
