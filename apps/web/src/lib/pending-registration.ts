import { z } from "zod";
import outputs from "../../../../amplify_outputs.json";
import { readDraft, saveDraft } from "./onboarding-draft";

// Only the browser hint expires. Cognito still decides whether the code is valid.
export const pendingRegistrationKey = `rugby:registration:${outputs.auth.user_pool_id}`;
const retention = 30 * 60 * 1000;
const pendingRegistration = z.strictObject({
  email: z.email(),
  // A duplicate username alone doesn't tell us whether verification is complete.
  duplicate: z.boolean(),
  expiresAt: z.int(),
});
export type PendingRegistration = z.infer<typeof pendingRegistration>;

export function clearRegistration() {
  saveDraft(pendingRegistrationKey, null, "sessionStorage");
}

// Run once at browser startup, including when a signed-in visitor skips /auth.
export function prepareRegistrationStorage() {
  if (typeof window === "undefined") {
    return;
  }
  // Never import a previous visitor's persistent hint.
  saveDraft(pendingRegistrationKey, null);
  // A new window can inherit a copy of the opener's session storage.
  const [navigation] = window.performance?.getEntriesByType?.("navigation") ?? [];
  if (
    !navigation ||
    !("type" in navigation) ||
    navigation.type !== "reload" ||
    !/^\/auth\/?$/.test(window.location.pathname)
  ) {
    clearRegistration();
  }
}

export function readPendingRegistration() {
  const pending = readDraft(pendingRegistrationKey, pendingRegistration, "sessionStorage");
  const now = Date.now();
  if (!pending || pending.expiresAt <= now || pending.expiresAt > now + retention) {
    clearRegistration();
    return null;
  }
  return pending;
}

export function rememberRegistration(email: string, duplicate = false) {
  const pending = { email, duplicate, expiresAt: Date.now() + retention };
  saveDraft(pendingRegistrationKey, pending, "sessionStorage");
  return pending;
}

export function maskedRegistrationEmail(email: string) {
  return `${email[0]}•••@•••`;
}

// Other tabs can dismiss an existing prompt, never create one or obtain its
// address. Use a one-off comparison value for each confirmation. Persist neither.
async function confirmationTag(email: string, time: number) {
  const input = new TextEncoder().encode(`${time}:${email.toLowerCase()}`);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest)).join(".");
}

export async function notifyRegistrationEnd(verifiedEmail?: string) {
  const time = Date.now();
  try {
    const tag = verifiedEmail ? await confirmationTag(verifiedEmail, time) : null;
    const channel = new window.BroadcastChannel(pendingRegistrationKey);
    channel.postMessage({ time, tag });
    channel.close();
  } catch {
    // Cross-tab notifications are optional when browser APIs are unavailable.
  }
}

const completion = z.strictObject({ time: z.int(), tag: z.string().nullable() });

export function watchRegistration(pending: PendingRegistration, dismiss: () => void) {
  let active = true;
  let channel: BroadcastChannel;
  try {
    channel = new window.BroadcastChannel(pendingRegistrationKey);
  } catch {
    return;
  }
  channel.onmessage = async (event: MessageEvent<unknown>) => {
    const { data } = completion.safeParse(event.data);
    if (!data || data.time < pending.expiresAt - retention || data.time > Date.now()) {
      return;
    }
    // A sign-in changes the browser identity. Confirmation affects only the
    // matching address, including when a verification response arrives late.
    const matches =
      data.tag === null ||
      data.tag === (await confirmationTag(pending.email, data.time).catch(() => undefined));
    if (active && matches) {
      dismiss();
    }
  };
  return () => {
    active = false;
    channel.close();
  };
}
