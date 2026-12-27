// Match operations use only the authenticated subject supplied by AppSync.
export function matchSubject(identity: unknown) {
  if (
    !identity ||
    typeof identity !== "object" ||
    !("sub" in identity) ||
    typeof identity.sub !== "string" ||
    !identity.sub.trim() ||
    identity.sub.includes("::")
  ) {
    throw new Error("Unauthorized");
  }
  return identity.sub;
}

export function ownsTeam(subject: string, owner: unknown) {
  return typeof owner === "string" && (owner === subject || owner.startsWith(subject + "::"));
}
