import { classifyFailure } from "./recovery";

// Preserve connection failures for the route error boundary. A missing session
// still follows the normal signed-out path.
export function signedOutOrThrow(error: unknown) {
  if (classifyFailure(error) !== "failed") {
    throw error;
  }
  return null;
}

export async function requireAuthenticatedUser<User>(
  getCurrentUser: () => Promise<User>,
  redirectToAuth: () => never,
): Promise<User> {
  try {
    return await getCurrentUser();
  } catch (error) {
    signedOutOrThrow(error);
    return redirectToAuth();
  }
}
