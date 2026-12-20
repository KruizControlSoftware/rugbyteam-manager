import { useState } from "react";
import { createFileRoute, useNavigate, redirect } from "@tanstack/react-router";
import { useForm } from "@tanstack/react-form";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export const Route = createFileRoute("/auth")({
  // Auth state is browser-backed; do not evaluate getCurrentUser during SSR.
  ssr: false,
  // Redirect already-authenticated managers straight to the dashboard
  beforeLoad: async () => {
    try {
      await getCurrentUser();
      throw redirect({ to: "/" });
    } catch (error) {
      // If redirect was thrown, rethrow it; otherwise user is unauthenticated
      if (error && typeof error === "object" && "to" in error) {
        throw error;
      }
    }
  },
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<"login" | "register" | "reset">("login");
  const [serverError, setServerError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  // Registration verification step state
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string | null>(null);
  const [verificationCode, setVerificationCode] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);

  // Password reset step state ('REQUEST' -> 'CONFIRM')
  const [resetStep, setResetStep] = useState<"REQUEST" | "CONFIRM">("REQUEST");

  // --- 1. LOGIN FORM ---
  const loginForm = useForm({
    defaultValues: { email: "", password: "" },
    validators: { onSubmit: LoginSchema },
    onSubmit: async ({ value }) => {
      setServerError(null);
      setInfoMessage(null);
      try {
        const result = await signIn({
          username: value.email,
          password: value.password,
        });

        if (result.nextStep.signInStep === "CONFIRM_SIGN_UP") {
          setPendingVerificationEmail(value.email);
          setActiveTab("register");
          setInfoMessage(
            "Please confirm your email address with the 6-digit code sent to your inbox.",
          );
          return;
        }

        if (result.isSignedIn) {
          await navigate({ to: "/" });
        }
      } catch (error) {
        setServerError(error instanceof Error ? error.message : "Failed to sign in.");
      }
    },
  });

  // --- 2. REGISTRATION FORM ---
  const registerForm = useForm({
    defaultValues: { email: "", password: "", confirmPassword: "" },
    validators: { onSubmit: RegisterSchema },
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
          setPendingVerificationEmail(value.email);
          setInfoMessage(`We sent a 6-digit verification code to ${value.email}.`);
        }
      } catch (error) {
        setServerError(error instanceof Error ? error.message : "Registration failed.");
      }
    },
  });

  async function handleConfirmRegistration(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingVerificationEmail || verificationCode.length !== 6) {
      setServerError("Please enter the 6-digit verification code.");
      return;
    }

    setServerError(null);
    setIsVerifying(true);
    try {
      await confirmSignUp({
        username: pendingVerificationEmail,
        confirmationCode: verificationCode.trim(),
      });
      setPendingVerificationEmail(null);
      setVerificationCode("");
      setActiveTab("login");
      setInfoMessage("Email verified! You can now sign in to create your rugby club.");
    } catch (error) {
      setServerError(error instanceof Error ? error.message : "Invalid verification code.");
    } finally {
      setIsVerifying(false);
    }
  }

  async function handleResendCode() {
    if (!pendingVerificationEmail) {
      return;
    }
    setServerError(null);
    try {
      await resendSignUpCode({ username: pendingVerificationEmail });
      setInfoMessage(`A new verification code was sent to ${pendingVerificationEmail}.`);
    } catch (error) {
      setServerError(error instanceof Error ? error.message : "Could not resend code.");
    }
  }

  // --- 3. FORGOT PASSWORD FORM ---
  const resetForm = useForm({
    defaultValues: { email: "", code: "", newPassword: "" },
    onSubmit: async ({ value }) => {
      setServerError(null);
      setInfoMessage(null);

      try {
        if (resetStep === "REQUEST") {
          if (!value.email.includes("@")) {
            setServerError("Enter a valid email address.");
            return;
          }
          await resetPassword({ username: value.email });
          setResetStep("CONFIRM");
          setInfoMessage(`Password reset code sent to ${value.email}.`);
        } else {
          const parsed = ResetPasswordSchema.safeParse(value);
          if (!parsed.success) {
            setServerError(parsed.error.issues[0]?.message ?? "Invalid reset input.");
            return;
          }
          await confirmResetPassword({
            username: parsed.data.email,
            confirmationCode: parsed.data.code,
            newPassword: parsed.data.newPassword,
          });
          setResetStep("REQUEST");
          setActiveTab("login");
          setInfoMessage("Password updated! Sign in with your new password.");
        }
      } catch (error) {
        setServerError(error instanceof Error ? error.message : "Password reset failed.");
      }
    },
  });

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4">
      <Card className="w-full max-w-md border-slate-800 bg-slate-900 text-slate-100">
        <CardHeader className="text-center">
          <CardTitle className="text-2xl font-bold tracking-tight">
            Rugby Team Manager MMO
          </CardTitle>
          <CardDescription className="text-slate-400">
            Sign in or register your club to enter the competition
          </CardDescription>
        </CardHeader>

        <CardContent>
          {serverError && (
            <div className="mb-4 rounded-md border border-red-500/40 bg-red-950/50 p-3 text-sm text-red-300">
              {serverError}
            </div>
          )}

          {infoMessage && (
            <div className="mb-4 rounded-md border border-emerald-500/40 bg-emerald-950/50 p-3 text-sm text-emerald-300">
              {infoMessage}
            </div>
          )}

          <Tabs
            value={activeTab}
            onValueChange={(val) => {
              setServerError(null);
              setInfoMessage(null);
              if (val === "login" || val === "register" || val === "reset") {
                setActiveTab(val);
              }
            }}
          >
            <TabsList className="grid w-full grid-cols-3 bg-slate-800">
              <TabsTrigger value="login">Login</TabsTrigger>
              <TabsTrigger value="register">Register</TabsTrigger>
              <TabsTrigger value="reset">Reset</TabsTrigger>
            </TabsList>

            {/* LOGIN TAB */}
            <TabsContent value="login" className="mt-4">
              <form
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
                      <Input
                        id="login-email"
                        type="email"
                        placeholder="manager@club.com"
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                      />
                      {field.state.meta.errors[0] && (
                        <p className="text-xs text-red-400">
                          {String(field.state.meta.errors[0].message ?? field.state.meta.errors[0])}
                        </p>
                      )}
                    </div>
                  )}
                </loginForm.Field>

                <loginForm.Field name="password">
                  {(field) => (
                    <div className="space-y-1.5">
                      <Label htmlFor="login-password">Password</Label>
                      <Input
                        id="login-password"
                        type="password"
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                      />
                      {field.state.meta.errors[0] && (
                        <p className="text-xs text-red-400">
                          {String(field.state.meta.errors[0].message ?? field.state.meta.errors[0])}
                        </p>
                      )}
                    </div>
                  )}
                </loginForm.Field>

                <loginForm.Subscribe selector={(s) => s.isSubmitting}>
                  {(isSubmitting) => (
                    <Button type="submit" className="w-full" disabled={isSubmitting}>
                      {isSubmitting ? "Signing in..." : "Sign In"}
                    </Button>
                  )}
                </loginForm.Subscribe>
              </form>
            </TabsContent>

            {/* REGISTER + EMAIL VERIFICATION TAB */}
            <TabsContent value="register" className="mt-4">
              {pendingVerificationEmail ? (
                <form
                  onSubmit={(e) => {
                    void handleConfirmRegistration(e);
                  }}
                  className="space-y-4"
                >
                  <div className="space-y-1.5">
                    <Label htmlFor="verify-code">6-Digit Verification Code</Label>
                    <Input
                      id="verify-code"
                      inputMode="numeric"
                      maxLength={6}
                      placeholder="123456"
                      value={verificationCode}
                      onChange={(e) => setVerificationCode(e.target.value)}
                    />
                  </div>

                  <Button type="submit" className="w-full" disabled={isVerifying}>
                    {isVerifying ? "Verifying..." : "Confirm Email"}
                  </Button>

                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full text-xs text-slate-400"
                    onClick={() => {
                      void handleResendCode();
                    }}
                  >
                    Resend verification code
                  </Button>
                </form>
              ) : (
                <form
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
                        <Input
                          id="reg-email"
                          type="email"
                          placeholder="manager@club.com"
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                        />
                        {field.state.meta.errors[0] && (
                          <p className="text-xs text-red-400">
                            {String(
                              field.state.meta.errors[0].message ?? field.state.meta.errors[0],
                            )}
                          </p>
                        )}
                      </div>
                    )}
                  </registerForm.Field>

                  <registerForm.Field name="password">
                    {(field) => (
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-password">Password</Label>
                        <Input
                          id="reg-password"
                          type="password"
                          placeholder="Min 8 chars, 1 uppercase, 1 number"
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                        />
                        {field.state.meta.errors[0] && (
                          <p className="text-xs text-red-400">
                            {String(
                              field.state.meta.errors[0].message ?? field.state.meta.errors[0],
                            )}
                          </p>
                        )}
                      </div>
                    )}
                  </registerForm.Field>

                  <registerForm.Field name="confirmPassword">
                    {(field) => (
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-confirm">Confirm Password</Label>
                        <Input
                          id="reg-confirm"
                          type="password"
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                        />
                        {field.state.meta.errors[0] && (
                          <p className="text-xs text-red-400">
                            {String(
                              field.state.meta.errors[0].message ?? field.state.meta.errors[0],
                            )}
                          </p>
                        )}
                      </div>
                    )}
                  </registerForm.Field>

                  <registerForm.Subscribe selector={(s) => s.isSubmitting}>
                    {(isSubmitting) => (
                      <Button type="submit" className="w-full" disabled={isSubmitting}>
                        {isSubmitting ? "Creating account..." : "Create Manager Account"}
                      </Button>
                    )}
                  </registerForm.Subscribe>
                </form>
              )}
            </TabsContent>

            {/* FORGOT PASSWORD RESET TAB */}
            <TabsContent value="reset" className="mt-4">
              <form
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
                      <Input
                        id="reset-email"
                        type="email"
                        disabled={resetStep === "CONFIRM"}
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                      />
                    </div>
                  )}
                </resetForm.Field>

                {resetStep === "CONFIRM" && (
                  <>
                    <resetForm.Field name="code">
                      {(field) => (
                        <div className="space-y-1.5">
                          <Label htmlFor="reset-code">6-Digit Reset Code</Label>
                          <Input
                            id="reset-code"
                            inputMode="numeric"
                            maxLength={6}
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                          />
                        </div>
                      )}
                    </resetForm.Field>

                    <resetForm.Field name="newPassword">
                      {(field) => (
                        <div className="space-y-1.5">
                          <Label htmlFor="reset-new-pw">New Password</Label>
                          <Input
                            id="reset-new-pw"
                            type="password"
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                          />
                        </div>
                      )}
                    </resetForm.Field>
                  </>
                )}

                <resetForm.Subscribe selector={(s) => s.isSubmitting}>
                  {(isSubmitting) => (
                    <Button type="submit" className="w-full" disabled={isSubmitting}>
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
                    type="button"
                    variant="ghost"
                    className="w-full text-xs text-slate-400"
                    onClick={() => setResetStep("REQUEST")}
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
