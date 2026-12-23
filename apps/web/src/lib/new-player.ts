export function needsPlayerSaveConfirmation(
  isEditing: boolean,
  pointsSpent: number,
  totalPool: number,
) {
  return !isEditing && pointsSpent * 100 < totalPool * 67;
}
