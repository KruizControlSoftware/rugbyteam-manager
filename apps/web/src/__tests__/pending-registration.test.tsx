import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Route } from "../routes/auth";
import {
  forgetRegistration,
  pendingRegistrationKey,
  readPendingRegistration,
  rememberRegistration,
} from "../lib/pending-registration";

vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: vi.fn(),
}));

const Auth = Route.options.component!;
const email = "manager@example.com";
const data = new Map<string, string>();

beforeEach(() => {
  data.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test.each([false, true])("restores the code form on reload (duplicate %s)", (duplicate) => {
  rememberRegistration(email, duplicate);
  expect([...data.values()]).toEqual([JSON.stringify({ email, duplicate })]);
  for (let render = 0; render < 2; render++) {
    const html = renderToStaticMarkup(<Auth />);
    expect(html).toContain(email);
    expect(html).toContain('id="verify-code"');
    expect(html).toContain("Resend verification code");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Login<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reset<\/button>/);
    expect(html).not.toContain('id="login-password"');
    expect(html.includes("Already verified?")).toBe(duplicate);
  }
  forgetRegistration(email.toUpperCase());
  expect(readPendingRegistration()).toBeNull();
  expect(renderToStaticMarkup(<Auth />)).toContain('id="login-password"');
});

test("clearing an earlier account does not discard another tab's pending email", () => {
  rememberRegistration(email);
  const latest = rememberRegistration("another@example.com");
  forgetRegistration(email);
  expect(readPendingRegistration()).toEqual(latest);
});

test("corrupt or unavailable browser storage does not prevent login or in-memory verification", () => {
  data.set(pendingRegistrationKey, JSON.stringify({ email: "bad", duplicate: false }));
  expect(readPendingRegistration()).toBeNull();
  data.set(pendingRegistrationKey, "{");
  expect(renderToStaticMarkup(<Auth />)).toContain('id="login-password"');
  vi.stubGlobal("localStorage", undefined);
  expect(rememberRegistration(email)).toEqual({ email, duplicate: false });
  expect(() => forgetRegistration(email)).not.toThrow();
});
