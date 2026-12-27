// Only paths that bind the permanent file to this authenticated subject
// can be removed automatically. A legacy identity-only key cannot prove it.
export function isOwnedAvatarPath(
  key: string,
  userSub: string,
  prefix: "avatars" | "avatar-staging",
): boolean {
  const parts = key.split("/");
  return (
    parts.length === 4 &&
    parts[0] === prefix &&
    /^[a-z0-9-]+:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(parts[1] ?? "") &&
    parts[2] === userSub &&
    /^avatar-[A-Za-z0-9-]+\.jpg$/.test(parts[3] ?? "")
  );
}
