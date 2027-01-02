// The transaction and its IAM projection must expose the same fields.
export const matchOwnerFields = ["id", "owner"];
export const matchControlFields = [...matchOwnerFields, "deletionDate", "deletionStartedAt"];
export const seasonProfileFields = [
  ...matchOwnerFields,
  "division",
  "previousDivision",
  "previousDivisionSeasonMonth",
];
export const heartbeatFields = [...matchControlFields, "createdAt"];
export const lineupPlayerFields = ["id", "managerProfileId", "owner", "status", "lineupSlot"];
export const lineupClubFields = [
  "id",
  "owner",
  "isSquadInitialized",
  "deletionStartedAt",
  "playersRolledCount",
  "lineupRevision",
];
