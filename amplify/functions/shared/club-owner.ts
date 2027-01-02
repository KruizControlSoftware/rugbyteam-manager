// ManagerProfile keys are Cognito subjects. Only a stored owner establishes
// ownership. AppSync can project just the username from a combined value.
export function isClubOwner(club: string, owner: unknown): owner is string {
  if (typeof owner !== "string") {
    return false;
  }
  const [subject, username, extra] = owner.split("::");
  return (
    !!subject?.trim() &&
    subject === club &&
    (username === undefined || !!username.trim()) &&
    extra === undefined
  );
}
