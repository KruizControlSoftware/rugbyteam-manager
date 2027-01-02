import { stubBrowserStorage } from "./browser-storage";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Route } from "../routes/auth";
import {
  clearRegistration,
  notifyRegistrationEnd,
  pendingRegistrationKey,
  prepareRegistrationStorage,
  readPendingRegistration,
  rememberRegistration,
  watchRegistration,
} from "../lib/pending-registration";

vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: vi.fn(),
}));

const Auth = Route.options.component!;
const email = "manager@example.com";
const local = new Map<string, string>();
const session = new Map<string, string>();

function openTab(storage: Map<string, string>, type = "navigate", pathname = "/auth") {
  stubBrowserStorage(local, storage);
  Object.assign(window, {
    performance: { getEntriesByType: () => [{ type }] },
    location: { pathname },
  });
  prepareRegistrationStorage();
}

beforeEach(() => {
  local.clear();
  session.clear();
  openTab(session);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test.each([false, true])("same-tab reload masks the address (duplicate %s)", (duplicate) => {
  const pending = rememberRegistration(email, duplicate);
  expect(local.size).toBe(0);
  expect([...session.values()]).toEqual([
    JSON.stringify({ email, duplicate, expiresAt: pending.expiresAt }),
  ]);
  for (let render = 0; render < 2; render++) {
    openTab(session, "reload");
    const html = renderToStaticMarkup(<Auth />);
    expect(html).not.toContain(email);
    expect(html).not.toContain("example.com");
    expect(html).toContain("m•••@•••");
    expect(html).toContain('id="verify-code"');
    expect(html).toContain("Resend verification code");
    expect(html).toContain("Return to Login");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Login<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reset<\/button>/);
    expect(html).not.toContain('id="login-password"');
    expect(html.includes("Already verified?")).toBe(duplicate);
    expect(readPendingRegistration()).toEqual(pending);
  }
  clearRegistration();
  expect(session.size).toBe(0);
  expect(renderToStaticMarkup(<Auth />)).toContain('id="login-password"');
});

test("discards the legacy persistent address without adopting it or removing other drafts", () => {
  local.set(pendingRegistrationKey, JSON.stringify({ email, duplicate: false }));
  local.set("unrelated", "draft");
  openTab(session, "reload");
  expect([...local.entries()]).toEqual([["unrelated", "draft"]]);
  expect(session.size).toBe(0);
  expect(renderToStaticMarkup(<Auth />)).not.toContain("Resend verification code");
});

test("separate and opener-copied tabs cannot resume the previous visitor's registration", () => {
  const pending = rememberRegistration(email);
  for (const other of [new Map<string, string>(), new Map(session)]) {
    openTab(other);
    expect(readPendingRegistration()).toBeNull();
    expect(renderToStaticMarkup(<Auth />)).toContain('id="login-password"');
    rememberRegistration("another@example.com");
    openTab(session, "reload");
    expect(readPendingRegistration()).toEqual(pending);
  }
  openTab(session, "reload", "/");
  expect(session.has(pendingRegistrationKey)).toBe(false);
});

test("reload does not extend the privacy window or save verification secrets", () => {
  vi.useFakeTimers();
  const pending = rememberRegistration(email);
  expect(pending.expiresAt - Date.now()).toBe(30 * 60 * 1000);
  vi.setSystemTime(pending.expiresAt - 1);
  expect(readPendingRegistration()).toEqual(pending);
  vi.setSystemTime(pending.expiresAt);
  expect(renderToStaticMarkup(<Auth />)).not.toContain("Resend verification code");
  expect(session.size).toBe(0);
  session.set(
    pendingRegistrationKey,
    JSON.stringify({ ...rememberRegistration(email), code: "123456" }),
  );
  expect(readPendingRegistration()).toBeNull();
  expect(session.size).toBe(0);
});

test("completion dismisses only a matching prompt and sign-in dismisses any prompt", async () => {
  const dismiss = vi.fn();
  const messages: Array<unknown> = [];
  Object.assign(window, { BroadcastChannel });
  const listener = new BroadcastChannel(pendingRegistrationKey);
  listener.onmessage = ({ data }) => messages.push(data);
  const stop = watchRegistration(rememberRegistration(email), dismiss);
  const unrelated = vi.fn();
  const stopOther = watchRegistration(rememberRegistration("another@example.com"), unrelated);
  try {
    await notifyRegistrationEnd(email.toUpperCase());
    await vi.waitFor(() => expect(dismiss).toHaveBeenCalledOnce());
    expect(unrelated).not.toHaveBeenCalled();
    stop?.();
    await notifyRegistrationEnd();
    await vi.waitFor(() => expect(unrelated).toHaveBeenCalledOnce());
    expect(dismiss).toHaveBeenCalledOnce();
    expect(messages).toHaveLength(2);
    expect(JSON.stringify(messages).toLowerCase()).not.toContain("manager");
    expect(JSON.stringify(messages)).not.toContain("@");
    expect(local.size).toBe(0);
  } finally {
    stop?.();
    stopOther?.();
    listener.close();
  }
});

test("corrupt or unavailable storage cannot block login or in-memory verification", async () => {
  session.set(pendingRegistrationKey, "{");
  expect(renderToStaticMarkup(<Auth />)).toContain('id="login-password"');
  expect(session.size).toBe(0);
  stubBrowserStorage(null);
  prepareRegistrationStorage();
  const pending = rememberRegistration(email);
  expect(pending).toMatchObject({ email, duplicate: false });
  expect(readPendingRegistration()).toBeNull();
  expect(watchRegistration(pending, vi.fn())).toBeUndefined();
  await expect(notifyRegistrationEnd(email)).resolves.toBeUndefined();
  expect(() => clearRegistration()).not.toThrow();
});
