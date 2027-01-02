import { AdminGetUserCommand } from "@aws-sdk/client-cognito-identity-provider";
import type { CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";

export function orphanDeletionDate(confirmedAt: Date) {
  const year = confirmedAt.getUTCFullYear();
  const next = confirmedAt.getUTCMonth() + 1;
  const boundary = Date.UTC(year, next, 1);
  const defer = boundary - confirmedAt.getTime() < 3 * 86_400_000;
  return new Date(Date.UTC(year, next + Number(defer), 1)).toISOString().slice(0, 10);
}

export function isLoginSubject(subject: string) {
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(subject);
}

// ListUsers can be stale. Only this pool's explicit absence of the immutable
// subject counts. An inaccessible pool or a suspended login is not a deletion.
export async function missingLogin(
  client: CognitoIdentityProviderClient,
  pool: string,
  subject: string,
) {
  if (!pool || !isLoginSubject(subject)) {
    throw new Error("Cannot verify the original Cognito subject.");
  }
  try {
    await client.send(new AdminGetUserCommand({ UserPoolId: pool, Username: subject }));
    return false;
  } catch (error) {
    if (error instanceof Error && error.name === "UserNotFoundException") {
      return true;
    }
    throw new Error("The original login could not be verified.", { cause: error });
  }
}
