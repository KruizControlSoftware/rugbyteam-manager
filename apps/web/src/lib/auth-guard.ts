export async function requireAuthenticatedUser<User>(
  getCurrentUser: () => Promise<User>,
  redirectToAuth: () => never,
): Promise<User> {
  try {
    return await getCurrentUser();
  } catch {
    return redirectToAuth();
  }
}
