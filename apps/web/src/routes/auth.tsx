import { FloatingNotice, ServerConfirmation } from "@/components/ui/notice";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { assertServiceResult } from "@/lib/manager-data";
import { signedOutOrThrow } from "@/lib/auth-guard";
import { useRecovery } from "@/components/RecoveryProvider";
import { z } from "zod";
import { ValidatedField } from "@/components/ui/validated-field";
import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate, redirect } from "@tanstack/react-router";
import { revalidateLogic, useForm, useSelector } from "@tanstack/react-form";
import {
  signIn,
  signUp,
  confirmSignUp,
  resendSignUpCode,
  resetPassword,
  confirmResetPassword,
  getCurrentUser,
} from "aws-amplify/auth";
import { LoginSchema, RegisterSchema, ResetPasswordSchema } from "@rugbyteam-manager/schemas";
import {
  clearRegistration,
  maskedRegistrationEmail,
  notifyRegistrationEnd,
  watchRegistration,
  readPendingRegistration,
  rememberRegistration,
} from "@/lib/pending-registration";
import type { PendingRegistration } from "@/lib/pending-registration";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export const Route = createFileRoute("/auth")({
  // Auth state is browser-backed; do not evaluate getCurrentUser during SSR.
  ssr: false,
  beforeLoad: async () => {
    const user = await getCurrentUser().catch(signedOutOrThrow);
    if (user) {
      clearRegistration();
      throw redirect({ to: "/", replace: true });
    }
  },
  component: AuthPage,
});

const resetEmailSchema = ResetPasswordSchema.extend({ code: z.string(), newPassword: z.string() });
const codeFormat = /^\d{6}$/;
const verificationHint = "Please enter the 6-digit verification code.";
const resetConfirmationSchema = ResetPasswordSchema.extend({
  code: ResetPasswordSchema.shape.code.regex(codeFormat, verificationHint),
});

function AuthPage() {
  const navigate = useNavigate();
  const [pending, setPending] = useState(readPendingRegistration);
  const [activeTab, setActiveTab] = useState<"login" | "register" | "reset">(
    pending ? "register" : "login",
  );
  const recover = useRecovery();
  const [serverError, setServerError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  // Password reset step state ('REQUEST' -> 'CONFIRM')
  const [resetStep, setResetStep] = useState<"REQUEST" | "CONFIRM">("REQUEST");

  // Keep the post-login call separate from authentication. A lost reply
  // can safely retry the same daily journal without resubmitting credentials.
  const [settling, setSettling] = useState(false);
  async function enterDashboard() {
    setSettling(true);
    try {
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.mutations.settleTrainingOnLogin();
      assertServiceResult(errors, "Could not confirm training after sign-in.", data === true);
    } catch (error) {
      if (recover(error, enterDashboard)) {
        return;
      }
      // A training failure must not lock a signed-in manager out. The
      // planner remains locked until the match or midnight retry succeeds.
      setServerError("Training could not be confirmed. It will be retried at rollover.");
    } finally {
      setSettling(false);
    }
    await navigate({ to: "/", replace: true });
  }

  // --- 1. LOGIN FORM ---
  const loginForm = useForm({
    defaultValues: { email: "", password: "" },
    validationLogic: revalidateLogic(),
    validators: { onDynamic: LoginSchema },
    onSubmit: async ({ value }) => {
      setServerError(null);
      setInfoMessage(null);
      try {
        const result = await signIn({
          username: value.email,
          password: value.password,
        });

        if (result.nextStep.signInStep === "CONFIRM_SIGN_UP") {
          beginVerification(value.email);
          return;
        }

        if (result.isSignedIn) {
          clearRegistration();
          void notifyRegistrationEnd();
          await enterDashboard();
        }
      } catch (error) {
        if (recover(error, () => loginForm.handleSubmit())) {
          return;
        }
        setServerError(error instanceof Error ? error.message : "Failed to sign in.");
      }
    },
  });

  // --- 2. REGISTRATION FORM ---
  const registerForm = useForm({
    defaultValues: { email: "", password: "", confirmPassword: "" },
    validationLogic: revalidateLogic(),
    validators: { onDynamic: RegisterSchema },
    onSubmit: async ({ value }) => {
      setServerError(null);
      setInfoMessage(null);
      try {
        const { nextStep } = await signUp({
          username: value.email,
          password: value.password,
          options: {
            userAttributes: { email: value.email },
          },
        });

        if (nextStep.signUpStep === "CONFIRM_SIGN_UP") {
          beginVerification(value.email);
        }
      } catch (error) {
        if (error instanceof Error && error.name === "UsernameExistsException") {
          beginVerification(value.email, true);
          return;
        }
        if (error instanceof Error && error.name === "InvalidPasswordException") {
          registerForm.setFieldMeta("password", (meta) => ({
            ...meta,
            errorMap: { ...meta.errorMap, onDynamic: [{ message: error.message }] },
          }));
          return;
        }
        if (recover(error, () => registerForm.handleSubmit())) {
          return;
        }
        setServerError(error instanceof Error ? error.message : "Registration failed.");
      }
    },
  });

  function beginVerification(email: string, duplicate = false) {
    loginForm.reset();
    registerForm.reset();
    setPending(rememberRegistration(email, duplicate));
    setActiveTab("register");
  }

  const finishVerification = useCallback((message?: string) => {
    clearRegistration();
    setPending(null);
    setServerError(null);
    setInfoMessage(message ?? null);
    setActiveTab("login");
  }, []);

  // --- 3. FORGOT PASSWORD FORM ---
  const resetForm = useForm({
    defaultValues: { email: "", code: "", newPassword: "" },
    validationLogic: revalidateLogic(),
    validators: { onDynamic: resetStep === "REQUEST" ? resetEmailSchema : resetConfirmationSchema },
    onSubmit: async ({ value }) => {
      setServerError(null);
      setInfoMessage(null);

      try {
        if (resetStep === "REQUEST") {
          await resetPassword({ username: value.email });
          clearResetChallenge(value.email);
          setResetStep("CONFIRM");
          setInfoMessage(`Password reset code sent to ${value.email}.`);
        } else {
          await confirmResetPassword({
            username: value.email,
            confirmationCode: value.code,
            newPassword: value.newPassword,
          });
          resetForm.reset();
          setResetStep("REQUEST");
          setActiveTab("login");
          setInfoMessage("Password updated! Sign in with your new password.");
        }
      } catch (error) {
        if (
          error instanceof Error &&
          resetStep === "CONFIRM" &&
          (error.name === "CodeMismatchException" || error.name === "ExpiredCodeException")
        ) {
          resetForm.setFieldMeta("code", (meta) => ({
            ...meta,
            errorMap: { ...meta.errorMap, onDynamic: [{ message: error.message }] },
          }));
        } else if (error instanceof Error && error.name === "InvalidPasswordException") {
          resetForm.setFieldMeta("newPassword", (meta) => ({
            ...meta,
            errorMap: { ...meta.errorMap, onDynamic: [{ message: error.message }] },
          }));
        } else {
          if (recover(error, () => resetForm.handleSubmit())) {
            return;
          }
          setServerError(error instanceof Error ? error.message : "Password reset failed.");
        }
      }
    },
  });

  function clearResetChallenge(email: string) {
    // Keep the original defaults so the next render doesn't replace the submitted email.
    resetForm.reset({ email, code: "", newPassword: "" }, { keepDefaultValues: true });
  }

  const signingIn = useSelector(loginForm.store, (state) => state.isSubmitting);
  const registering = useSelector(registerForm.store, (state) => state.isSubmitting);
  const resetting = useSelector(resetForm.store, (state) => state.isSubmitting);
  const loginAttempt = useSelector(loginForm.store, (state) => state.submissionAttempts);
  const registerAttempt = useSelector(registerForm.store, (state) => state.submissionAttempts);
  const resetAttempt = useSelector(resetForm.store, (state) => state.submissionAttempts);
  return (
    <div className="flex min-h-screen items-center justify-center px-[min(1rem,4vw)]">
      <ServerConfirmation
        action={
          settling
            ? "Checking today’s training"
            : signingIn
              ? "Signing in"
              : registering
                ? "Creating account"
                : resetting
                  ? "Resetting password"
                  : undefined
        }
      />
      <Card className="auth-card w-full min-w-0 max-w-md border-slate-800 wrap-anywhere">
        <CardHeader className="px-[min(1.5rem,3vw)] text-center">
          <CardTitle className="text-2xl font-bold tracking-tight">Robo-Rugby Manager</CardTitle>
          <CardDescription className="text-slate-400">
            Sign in or register your club to enter the competition
          </CardDescription>
        </CardHeader>

        <CardContent className="px-[min(1.5rem,5vw)]">
          {serverError && (
            <FloatingNotice message={serverError} onDismiss={() => setServerError(null)} />
          )}

          {infoMessage && (
            <div className="mb-4 rounded-md border border-emerald-500/40 bg-emerald-950/50 p-3 text-sm text-emerald-300">
              {infoMessage}
            </div>
          )}

          <Tabs
            className="[&>[data-slot=tabs-content]]:pt-3"
            value={pending ? "register" : activeTab}
            onValueChange={(val) => {
              if (
                pending ||
                registerForm.state.isSubmitting ||
                loginForm.state.isSubmitting ||
                resetForm.state.isSubmitting
              ) {
                return;
              }
              setServerError(null);
              setInfoMessage(null);
              if (val === "login" || val === "register" || val === "reset") {
                setActiveTab(val);
              }
            }}
          >
            <TabsList aria-label="Authentication" className="flex-wrap">
              <TabsTrigger
                aria-description="Open the sign-in form to access your existing account."
                value="login"
                disabled={!!pending}
              >
                Login
              </TabsTrigger>
              <TabsTrigger
                aria-description="Open the registration form to create a new account."
                value="register"
              >
                Register
              </TabsTrigger>
              <TabsTrigger
                aria-description="Open the password reset form to regain access to your account."
                value="reset"
                disabled={!!pending}
              >
                Reset
              </TabsTrigger>
            </TabsList>

            {/* LOGIN TAB */}
            <TabsContent value="login">
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  void loginForm.handleSubmit();
                }}
                className="space-y-4"
              >
                <loginForm.Field name="email">
                  {(field) => (
                    <div className="space-y-1.5">
                      <Label htmlFor="login-email">Email</Label>
                      <ValidatedField
                        message={field.state.meta.errors[0]?.message}
                        attempt={loginAttempt}
                      >
                        <Input
                          aria-description="Enter the email address you used to register your account."
                          id="login-email"
                          type="email"
                          placeholder="me@club.com"
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                        />
                      </ValidatedField>
                    </div>
                  )}
                </loginForm.Field>

                <loginForm.Field name="password">
                  {(field) => (
                    <div className="space-y-1.5">
                      <Label htmlFor="login-password">Password</Label>
                      <ValidatedField
                        message={field.state.meta.errors[0]?.message}
                        attempt={loginAttempt}
                      >
                        <Input
                          aria-description="Enter your account password. If you’ve forgotten it, use the Reset tab."
                          id="login-password"
                          type="password"
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                        />
                      </ValidatedField>
                    </div>
                  )}
                </loginForm.Field>

                <loginForm.Subscribe selector={(s) => s.isSubmitting}>
                  {(isSubmitting) => (
                    <Button
                      aria-description="Sign in to your account using the email address and password you entered."
                      type="submit"
                      className="w-full"
                      disabled={isSubmitting}
                    >
                      {isSubmitting ? "Signing in..." : "Sign In"}
                    </Button>
                  )}
                </loginForm.Subscribe>
              </form>
            </TabsContent>

            {/* REGISTER + EMAIL VERIFICATION TAB */}
            <TabsContent value="register">
              {pending ? (
                <RegistrationVerification pending={pending} finish={finishVerification} />
              ) : (
                <form
                  noValidate
                  onSubmit={(e) => {
                    e.preventDefault();
                    void registerForm.handleSubmit();
                  }}
                  className="space-y-4"
                >
                  <registerForm.Field name="email">
                    {(field) => (
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-email">Email</Label>
                        <ValidatedField
                          message={field.state.meta.errors[0]?.message}
                          attempt={registerAttempt}
                        >
                          <Input
                            aria-description="Enter the email address you’ll use to sign in. We’ll send your verification code to this address."
                            id="reg-email"
                            type="email"
                            placeholder="me@club.com"
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                          />
                        </ValidatedField>
                      </div>
                    )}
                  </registerForm.Field>

                  <registerForm.Field name="password">
                    {(field) => (
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-password">Password</Label>
                        <ValidatedField
                          message={field.state.meta.errors[0]?.message}
                          attempt={registerAttempt}
                        >
                          <Input
                            aria-description="Choose a password with at least 8 characters, including at least one uppercase letter and one number."
                            id="reg-password"
                            type="password"
                            aria-describedby="reg-password-help"
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                          />
                        </ValidatedField>
                        <p id="reg-password-help" className="text-xs text-slate-200">
                          Use at least 8 characters, including an uppercase letter and a number.
                        </p>
                      </div>
                    )}
                  </registerForm.Field>

                  <registerForm.Field name="confirmPassword">
                    {(field) => (
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-confirm">Confirm Password</Label>
                        <ValidatedField
                          message={field.state.meta.errors[0]?.message}
                          attempt={registerAttempt}
                        >
                          <Input
                            aria-description="Enter your password again to make sure both entries match."
                            id="reg-confirm"
                            type="password"
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                          />
                        </ValidatedField>
                      </div>
                    )}
                  </registerForm.Field>

                  <registerForm.Subscribe selector={(s) => s.isSubmitting}>
                    {(isSubmitting) => (
                      <Button
                        aria-description="Submit your registration and receive a six-digit verification code by email."
                        type="submit"
                        className="w-full"
                        disabled={isSubmitting}
                      >
                        {isSubmitting ? "Creating account..." : "Create Manager Account"}
                      </Button>
                    )}
                  </registerForm.Subscribe>
                </form>
              )}
            </TabsContent>

            {/* FORGOT PASSWORD RESET TAB */}
            <TabsContent value="reset">
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  void resetForm.handleSubmit();
                }}
                className="space-y-4"
              >
                <resetForm.Field name="email">
                  {(field) => (
                    <div className="space-y-1.5">
                      <Label htmlFor="reset-email">Account Email</Label>
                      <ValidatedField
                        message={field.state.meta.errors[0]?.message}
                        attempt={resetAttempt}
                      >
                        <Input
                          aria-description="Enter the email address linked to your account. We’ll send your password reset code to this address."
                          id="reset-email"
                          type="email"
                          disabled={resetStep === "CONFIRM"}
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                        />
                      </ValidatedField>
                    </div>
                  )}
                </resetForm.Field>

                {resetStep === "CONFIRM" && (
                  <>
                    <resetForm.Field name="code">
                      {(field) => (
                        <div className="space-y-1.5">
                          <Label htmlFor="reset-code">6-Digit Reset Code</Label>
                          <ValidatedField
                            message={field.state.meta.errors[0]?.message}
                            attempt={resetAttempt}
                          >
                            <Input
                              aria-description="Enter the six-digit password reset code sent to your email address. If you can’t find it, please also check your spam folder."
                              id="reset-code"
                              inputMode="numeric"
                              maxLength={6}
                              value={field.state.value}
                              onBlur={field.handleBlur}
                              onChange={(e) => field.handleChange(e.target.value)}
                            />
                          </ValidatedField>
                        </div>
                      )}
                    </resetForm.Field>

                    <resetForm.Field name="newPassword">
                      {(field) => (
                        <div className="space-y-1.5">
                          <Label htmlFor="reset-new-pw">New Password</Label>
                          <ValidatedField
                            message={field.state.meta.errors[0]?.message}
                            attempt={resetAttempt}
                          >
                            <Input
                              aria-description="Choose a new password with at least 8 characters, including at least one uppercase letter and one number."
                              id="reset-new-pw"
                              type="password"
                              value={field.state.value}
                              onBlur={field.handleBlur}
                              onChange={(e) => field.handleChange(e.target.value)}
                            />
                          </ValidatedField>
                        </div>
                      )}
                    </resetForm.Field>
                  </>
                )}

                <resetForm.Subscribe selector={(s) => s.isSubmitting}>
                  {(isSubmitting) => (
                    <Button
                      aria-description={
                        resetStep === "REQUEST"
                          ? "Request a six-digit password reset code by email."
                          : "Submit your reset code and new password, then return to the Login tab to sign in."
                      }
                      type="submit"
                      className="w-full"
                      disabled={isSubmitting}
                    >
                      {isSubmitting
                        ? "Processing..."
                        : resetStep === "REQUEST"
                          ? "Send Reset Code"
                          : "Confirm New Password"}
                    </Button>
                  )}
                </resetForm.Subscribe>

                {resetStep === "CONFIRM" && (
                  <Button
                    aria-description="Go back and enter a different email address to request a password reset code."
                    type="button"
                    variant="ghost"
                    className="w-full text-xs text-slate-400"
                    onClick={() => {
                      clearResetChallenge(resetForm.state.values.email);
                      setInfoMessage(null);
                      setServerError(null);
                      setResetStep("REQUEST");
                    }}
                  >
                    Use a different email
                  </Button>
                )}
              </form>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
}

const expiredHint =
  "For privacy, the verification prompt was cleared. Sign in with your original details to continue.";

// Unmounting this form also releases any pending recovery callback and code.
function RegistrationVerification({
  pending,
  finish,
}: {
  pending: PendingRegistration;
  finish: (message?: string) => void;
}) {
  const recover = useRecovery();
  const [serverError, setServerError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const verificationRequest = useRef<symbol | null>(null);
  const [canReturnToLogin, setCanReturnToLogin] = useState(false);
  const [verificationCode, setVerificationCode] = useState("");
  const [codeError, setCodeError] = useState<string>();
  const [codeAttempt, setCodeAttempt] = useState(0);
  const [busy, setBusy] = useState<"confirm" | "resend" | null>(null);

  useEffect(() => {
    const stop = watchRegistration(pending, () => finish());
    const timer = window.setTimeout(
      () => finish(expiredHint),
      Math.max(0, pending.expiresAt - Date.now()),
    );
    function checkExpiry(event: PageTransitionEvent) {
      if (event.persisted || Date.now() >= pending.expiresAt) {
        finish(expiredHint);
      }
    }
    window.addEventListener("pageshow", checkExpiry);
    return () => {
      verificationRequest.current = null;
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", checkExpiry);
      stop?.();
    };
  }, [pending, finish]);

  async function verifyEmail(action: "confirm" | "resend") {
    if (Date.now() >= pending.expiresAt) {
      finish(expiredHint);
      return;
    }
    if (verificationRequest.current) {
      return;
    }
    const confirmationCode = verificationCode.trim();
    setCodeAttempt((count) => count + 1);
    setCodeError(undefined);
    if (action === "confirm" && !codeFormat.test(confirmationCode)) {
      setCodeError(verificationHint);
      return;
    }

    const request = Symbol();
    verificationRequest.current = request;
    setBusy(action);
    setServerError(null);
    setInfoMessage(null);
    try {
      if (action === "resend") {
        await resendSignUpCode({ username: pending.email });
        if (verificationRequest.current !== request) {
          return;
        }
        setInfoMessage("A new code was sent. Use the most recent email.");
      } else {
        await confirmSignUp({ username: pending.email, confirmationCode });
        if (verificationRequest.current !== request) {
          return;
        }
        void notifyRegistrationEnd(pending.email);
        finish("Email verified! You can now sign in to create your rugby club.");
      }
      setVerificationCode("");
      setCodeError(undefined);
    } catch (error) {
      if (verificationRequest.current !== request) {
        return;
      }
      if (error instanceof Error && error.name === "NotAuthorizedException") {
        // Confirmation may have succeeded on another device or before a lost response.
        setCanReturnToLogin(true);
        setServerError(
          "If you already verified this email, return to Login. Otherwise request a new code.",
        );
      } else if (error instanceof Error && error.name === "CodeMismatchException") {
        setCodeError("Invalid verification code provided, please try again.");
      } else if (error instanceof Error && error.name === "ExpiredCodeException") {
        setCodeError(
          "This code has expired. Select Resend verification code to request a new one.",
        );
      } else {
        if (recover(error, () => verifyEmail(action))) {
          return;
        }
        setServerError("Verification failed. Please retry.");
      }
    } finally {
      if (verificationRequest.current === request) {
        verificationRequest.current = null;
        setBusy(null);
      }
    }
  }

  return (
    <>
      <ServerConfirmation
        action={
          busy === "confirm"
            ? "Verifying email"
            : busy === "resend"
              ? "Sending verification code"
              : undefined
        }
      />
      {serverError && (
        <FloatingNotice message={serverError} onDismiss={() => setServerError(null)} />
      )}
      {infoMessage && (
        <div className="mb-4 rounded-md border border-emerald-500/40 bg-emerald-950/50 p-3 text-sm text-emerald-300">
          {infoMessage}
        </div>
      )}
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void verifyEmail("confirm");
        }}
        className="space-y-4"
      >
        <p className="text-sm text-slate-200">
          {pending.duplicate
            ? "If you started this registration, use the code from your latest email. Your original password still applies."
            : "Enter the 6-digit verification code sent to your email."}
          <span className="block font-medium">{maskedRegistrationEmail(pending.email)}</span>
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="verify-code">6-Digit Verification Code</Label>
          <ValidatedField message={codeError} attempt={codeAttempt}>
            <Input
              aria-description="Enter the six-digit code sent to your email address. If you requested a new code, use the most recent one."
              id="verify-code"
              autoComplete="one-time-code"
              disabled={!!busy}
              inputMode="numeric"
              maxLength={6}
              placeholder="123456"
              value={verificationCode}
              onChange={(e) => {
                const next = e.target.value;
                setVerificationCode(next);
                setCodeError(codeError && !codeFormat.test(next) ? verificationHint : undefined);
              }}
            />
          </ValidatedField>
        </div>

        <Button
          aria-description="Submit your code to verify your email address and return to the Login tab."
          type="submit"
          className="w-full"
          disabled={!!busy}
        >
          {busy === "confirm" ? "Verifying..." : "Confirm Email"}
        </Button>

        <Button
          aria-description="Request a new six-digit verification code by email. Please, check first if the current six-digit verification code has  arrived in your spam folder."
          type="button"
          variant="ghost"
          className="w-full text-xs text-slate-400"
          disabled={!!busy}
          onClick={() => void verifyEmail("resend")}
        >
          {busy === "resend" ? "Sending…" : "Resend verification code"}
        </Button>

        <Button
          aria-description={
            pending.duplicate || canReturnToLogin
              ? "Return to the Login tab if you’ve already verified your email address in another tab or on another device."
              : "Clear this verification prompt and return to Login. Sign in with your original details to continue later."
          }
          type="button"
          variant="ghost"
          className="w-full text-sm"
          disabled={!!busy}
          onClick={() => finish()}
        >
          {pending.duplicate || canReturnToLogin
            ? "Already verified? Return to Login"
            : "Return to Login"}
        </Button>
      </form>
    </>
  );
}
