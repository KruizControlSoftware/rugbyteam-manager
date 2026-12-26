import { z } from "zod";
import outputs from "../../../../amplify_outputs.json";
import { readDraft, saveDraft } from "./onboarding-draft";

// Only a navigation hint. Cognito decides whether a code or a sign-in is valid.
export const pendingRegistrationKey = `rugby:registration:${outputs.auth.user_pool_id}`;
const pendingRegistration = z.object({
  email: z.string().email(),
  // A duplicate username alone doesn't tell us whether verification is complete.
  duplicate: z.boolean(),
});

export function readPendingRegistration() {
  return readDraft(pendingRegistrationKey, pendingRegistration) ?? null;
}

export function rememberRegistration(email: string, duplicate = false) {
  const pending = { email, duplicate };
  saveDraft(pendingRegistrationKey, pending);
  return pending;
}

export function forgetRegistration(email: string) {
  // A delayed response must not clear a different registration in another tab.
  if (readPendingRegistration()?.email.toLowerCase() === email.toLowerCase()) {
    saveDraft(pendingRegistrationKey, null);
  }
}
