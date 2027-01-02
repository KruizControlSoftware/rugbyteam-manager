import { CriticalNotice, FloatingNotice, ServerConfirmation } from "@/components/ui/notice";
import { assertServiceResult } from "@/lib/manager-data";
import { useOnboardingGuard } from "@/lib/use-onboarding-guard";
import { signedOutOrThrow } from "@/lib/auth-guard";
import { useRecovery } from "@/components/RecoveryProvider";
import { aliasTakenMessage, clubFormSchema } from "@/lib/club-validation";
import { ValidatedField } from "@/components/ui/validated-field";
import { kickoffOptions } from "@/lib/local-time";
import { TeamKitPicker } from "@/components/TeamKitPicker";
import { OnboardingLogout } from "@/components/OnboardingLogout";
import { createClubDraft, fetchClubDraft } from "@/lib/club-draft";
import { draftFailure } from "@/lib/onboarding-draft";
import { RecoveryDialog } from "@/components/RecoveryDialog";
import { ManagerSession } from "@/components/ManagerSession";
import type { ChangeEvent } from "react";
import { useEffect, useState } from "react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { revalidateLogic, useForm, useSelector } from "@tanstack/react-form";
import { checkManagerStep } from "@/routes/-onboarding";
import { getCurrentUser, signOut } from "aws-amplify/auth";
import { uploadData } from "aws-amplify/storage";
import { ClubDraftValuesSchema } from "@rugbyteam-manager/schemas";
import type { SupportedLanguage } from "@rugbyteam-manager/schemas";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { DEFAULT_AVATAR_128, resizeImageTo128Jpeg, useAvatarPreview } from "@/lib/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const registrationSchema = ClubDraftValuesSchema.extend({
  alias: clubFormSchema.shape.alias,
  teamName: clubFormSchema.shape.teamName,
});

const UI_LANGUAGES: ReadonlyArray<{ code: SupportedLanguage; label: string }> = [
  { code: "en", label: "English" },
  { code: "fr", label: "Français (French)" },
  { code: "de", label: "Deutsch (German)" },
  { code: "es", label: "Español (Spanish)" },
  { code: "it", label: "Italiano (Italian)" },
  { code: "nl", label: "Nederlands (Dutch)" },
];

const RUGBY_NATIONS = [
  { code: "NL", name: "Netherlands" },
  { code: "NZ", name: "New Zealand" },
  { code: "ZA", name: "South Africa" },
  { code: "IE", name: "Ireland" },
  { code: "FR", name: "France" },
  { code: "GB", name: "United Kingdom" },
  { code: "AU", name: "Australia" },
  { code: "AR", name: "Argentina" },
  { code: "JP", name: "Japan" },
  { code: "IT", name: "Italy" },
  { code: "FJ", name: "Fiji" },
  { code: "DE", name: "Germany" },
  { code: "BE", name: "Belgium" },
] as const;

export const Route = createFileRoute("/onboarding")({
  // Onboarding reads the signed-in user's browser Amplify session and data.
  ssr: false,
  beforeLoad: async () => {
    let userId: string;
    try {
      const user = await getCurrentUser();
      userId = user.userId;
    } catch (error) {
      signedOutOrThrow(error);
      throw redirect({ to: "/auth" });
    }

    await checkManagerStep(userId, "/onboarding");
    const savedDraft = await fetchClubDraft(userId).catch(() => undefined);
    if (savedDraft === "retired") {
      // An old tab may have resumed after a different sign-in in this browser.
      const current = await getCurrentUser().catch(signedOutOrThrow);
      if (current && current.userId !== userId) {
        throw redirect({ to: "/", replace: true });
      }
      if (current) {
        await signOut();
      }
      throw redirect({ to: "/auth", replace: true });
    }
    return { userId, savedDraft };
  },
  component: OnboardingPage,
});

function OnboardingPage() {
  const { userId, savedDraft } = Route.useRouteContext();
  // Never treat a failed read as permission to publish a blank or stale local form.
  return (
    <ManagerSession key={userId} userId={userId}>
      {savedDraft === undefined ? (
        <RecoveryDialog
          sync="reload"
          message="Your club draft could not be loaded. Check your connection and reload this window to restore your saved details."
        />
      ) : (
        <ClubForm userId={userId} savedDraft={savedDraft} />
      )}
    </ManagerSession>
  );
}

function ClubForm({ userId, savedDraft }: { userId: string; savedDraft: string | null }) {
  const recover = useRecovery();
  const [draft] = useState(() => createClubDraft(userId, savedDraft));
  const [sync, setSync] = useState<"idle" | "saving" | "saved" | ReturnType<typeof draftFailure>>(
    draft.resume ? "saving" : draft.saved ? "saved" : "idle",
  );
  const [retrying, setRetrying] = useState(false);
  const blocked =
    sync === "conflict" || sync === "connection" || sync === "reload" || sync === "failed";
  const navigate = useNavigate();
  const [avatarError, setAvatarError] = useState<string>();
  const [aliasError, setAliasError] = useState<string>();
  const [avatarAttempt, setAvatarAttempt] = useState(0);
  const [avatarWarning, setAvatarWarning] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [avatarBlob, setAvatarBlob] = useState<Blob | null>(null);
  const avatarPreviewRef = useAvatarPreview(avatarBlob, DEFAULT_AVATAR_128);
  const [processingAvatar, setProcessingAvatar] = useState(false);

  const form = useForm({
    defaultValues: draft.values,
    validationLogic: revalidateLogic(),
    validators: { onDynamic: registrationSchema },
    onSubmitMeta: { autoGenerateSquad: false },
    onSubmit: async ({ value, meta }) => {
      if (blocked || processingAvatar) {
        return;
      }
      setServerError(null);
      setAliasError(undefined);

      try {
        const user = await getCurrentUser();
        if (user.userId !== userId) {
          recover(new Error("Your session changed. Reload before continuing."));
          return;
        }
        let expectedDraft;
        try {
          if (!(await guard.check())) {
            return;
          }
          expectedDraft = await draft.beforeRegistration(value);
        } catch (error) {
          setSync(draftFailure(error));
          return;
        }
        const client = await loadAmplifyDataClient();
        const { data: initializedClub, errors } = await client.mutations.registerTeam({
          managerProfileId: userId,
          expectedDraft,
          alias: value.alias.trim(),
          teamName: value.teamName.trim(),
          nationality: value.nationality,
          preferredLanguage: value.preferredLanguage,
          preferredMatchTimeGmt: value.kickoff,
          jerseyColor: value.jerseyColor,
          shortsColor: value.shortsColor,
          autoGenerateSquad: meta.autoGenerateSquad,
        });

        assertServiceResult(errors, "Failed to initialize rugby club.", !!initializedClub);

        draft.finish();
        // Link optional media only after the club exists. Unclaimed uploads expire in staging.
        if (avatarBlob) {
          try {
            const upload = await uploadData({
              path: ({ identityId }) =>
                `avatar-staging/${identityId}/${user.userId}/avatar-${crypto.randomUUID()}.jpg`,
              data: avatarBlob,
              options: { contentType: "image/jpeg" },
            }).result;
            const saved = await client.mutations.updateUserProfile({
              managerProfileId: user.userId,
              avatarKey: upload.path,
              expectedAvatarKey: "",
            });
            if (saved.errors?.length || !saved.data) {
              setAvatarWarning(true);
              return;
            }
          } catch {
            setAvatarWarning(true);
            return;
          }
        }
        await navigate({ replace: true, to: "/onboarding-squad" });
      } catch (error) {
        if (recover(error)) {
          return;
        }
        if (error instanceof Error && error.message.includes(aliasTakenMessage)) {
          setAliasError(aliasTakenMessage);
        } else {
          setServerError(error instanceof Error ? error.message : "Something went wrong.");
        }
      }
    },
  });

  const submitting = useSelector(form.store, (state) => state.isSubmitting);
  const guard = useOnboardingGuard(userId, "/onboarding", blocked || submitting || avatarWarning);
  const attempt = useSelector(form.store, (state) => state.submissionAttempts);

  const values = useSelector(form.store, (state) => state.values);
  useEffect(() => {
    if (blocked || guard.stale) {
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let generation = 0;
    function flush() {
      clearTimeout(timer);
      const current = generation;
      void draft.flush().then(
        () => {
          if (active && generation === current) {
            setSync("saved");
          }
        },
        (error: unknown) => {
          if (active) {
            clearTimeout(timer);
            setSync(draftFailure(error));
          }
        },
      );
    }
    function schedule() {
      generation++;
      setSync("saving");
      clearTimeout(timer);
      timer = setTimeout(flush, 400);
    }
    if (draft.resume) {
      schedule();
    }
    const subscription = form.store.subscribe(({ values }) => {
      if (draft.stage(values)) {
        schedule();
      }
    });
    function flushPending() {
      if (generation && document.hidden) {
        flush();
      }
    }
    document.addEventListener("visibilitychange", flushPending);
    window.addEventListener("pagehide", flushPending);
    return () => {
      active = false;
      clearTimeout(timer);
      subscription.unsubscribe();
      document.removeEventListener("visibilitychange", flushPending);
      window.removeEventListener("pagehide", flushPending);
    };
  }, [draft, form, blocked, guard.stale]);

  async function retryDraft() {
    setRetrying(true);
    try {
      await draft.flush();
      setSync("saved");
    } catch (error) {
      setSync(draftFailure(error));
    } finally {
      setRetrying(false);
    }
  }

  async function handleAvatarFileChange(e: ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) {
      return;
    }

    setAvatarAttempt((count) => count + 1);
    setAvatarError(undefined);
    if (!file.type.startsWith("image/")) {
      input.value = "";
      setAvatarError("Please select a valid image file (JPG/PNG/WebP).");
      return;
    }

    try {
      setServerError(null);
      setProcessingAvatar(true);
      const resized = await resizeImageTo128Jpeg(file);
      setAvatarBlob(resized);
    } catch {
      input.value = "";
      setAvatarError("Could not read the avatar. Please choose another image.");
    } finally {
      setProcessingAvatar(false);
    }
  }

  if (guard.stale) {
    return <RecoveryDialog sync="conflict" />;
  }
  if (avatarWarning) {
    return (
      <div className="mx-auto max-w-md space-y-4 rounded-lg bg-card p-6 text-white">
        <CriticalNotice message="Your club was saved. We could not confirm your avatar upload. You can check or replace it in Profile after onboarding." />
        <Button
          aria-description="Establish your club and start the next onboarding phase: Create your players and build your squad. You can check or replace your avatar in User Profile via the user menu after the onboarding process has completed."
          onClick={() => void navigate({ replace: true, to: "/onboarding-squad" })}
        >
          Continue to Squad
        </Button>
      </div>
    );
  }
  return (
    <div {...guard.events} className="flex min-h-dvh items-center justify-center px-3 py-4 sm:px-5">
      <ServerConfirmation action={submitting ? "Establishing club" : undefined} />
      <Card className="w-full min-w-0 max-w-2xl border-slate-800 py-4">
        <CardHeader className="px-4 sm:px-6">
          <div className="flex items-center justify-between gap-3">
            <CardTitle className="text-xl leading-tight font-bold sm:text-2xl">
              Found your <span className="inline-block">Robo-Rugby Club</span>
            </CardTitle>
            <OnboardingLogout beforeLogout={draft.flush} />
          </div>
          <CardDescription className="text-slate-400">
            Choose your club details, home kick-off time and team kit.
          </CardDescription>
        </CardHeader>

        <CardContent className="px-4 sm:px-6">
          {serverError && (
            <FloatingNotice message={serverError} onDismiss={() => setServerError(null)} />
          )}

          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!processingAvatar && !form.state.isSubmitting) {
                void form.handleSubmit({ autoGenerateSquad: false });
              }
            }}
          >
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <fieldset
                  disabled={isSubmitting || blocked}
                  className="grid min-w-0 gap-4 sm:grid-cols-2"
                >
                  {/* 128x128 Avatar Upload + Live Preview */}
                  <div className="flex min-w-0 items-center gap-2 sm:col-span-2 sm:gap-4">
                    <img
                      ref={avatarPreviewRef}
                      src={DEFAULT_AVATAR_128}
                      alt="Manager avatar preview"
                      width={128}
                      height={128}
                      className="size-12 shrink-0 rounded-xl border border-slate-700 object-cover sm:size-16"
                    />
                    <div className="min-w-0 space-y-1.5">
                      <Label htmlFor="avatar-upload" aria-live="polite">
                        {processingAvatar
                          ? "Preparing avatar…"
                          : "Manager Avatar (Optional, 128×128 JPG)"}
                      </Label>
                      <ValidatedField message={avatarError} attempt={avatarAttempt}>
                        <Input
                          aria-description="Choose an image for your avatar. It will be centrally cropped to 128 by 128 pixels and saved when you establish your club."
                          id="avatar-upload"
                          className="max-sm:px-2 max-sm:text-sm"
                          disabled={processingAvatar}
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={(e) => {
                            void handleAvatarFileChange(e);
                          }}
                        />
                      </ValidatedField>
                    </div>
                  </div>

                  {/* Public Manager Alias */}
                  <form.Field name="alias">
                    {(field) => (
                      <div className="min-w-0 space-y-1.5">
                        <Label htmlFor="manager-alias">Manager Alias</Label>
                        <ValidatedField
                          message={field.state.meta.errors[0]?.message ?? aliasError}
                          attempt={attempt}
                        >
                          <Input
                            aria-description="Choose a unique manager alias of 3–30 characters using letters, numbers, hyphens or underscores."
                            id="manager-alias"
                            maxLength={30}
                            placeholder="e.g., ScrumMaster_NL"
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => {
                              setAliasError(undefined);
                              field.handleChange(e.target.value);
                            }}
                          />
                        </ValidatedField>
                        <p className="text-xs text-slate-400">
                          Max 30 chars. Letters, numbers, - and _ only.
                        </p>
                      </div>
                    )}
                  </form.Field>

                  {/* Team Name */}
                  <form.Field name="teamName">
                    {(field) => (
                      <div className="min-w-0 space-y-1.5">
                        <Label htmlFor="team-name">Team Name</Label>
                        <ValidatedField
                          message={field.state.meta.errors[0]?.message}
                          attempt={attempt}
                        >
                          <Input
                            aria-description="Enter a team name of 3–32 characters using letters, numbers, spaces, hyphens or apostrophes."
                            id="team-name"
                            maxLength={32}
                            placeholder="e.g., Haagsche Rugby Club"
                            value={field.state.value}
                            onBlur={field.handleBlur}
                            onChange={(e) => field.handleChange(e.target.value)}
                          />
                        </ValidatedField>
                      </div>
                    )}
                  </form.Field>

                  {/* Club Nationality */}
                  <form.Field name="nationality">
                    {(field) => (
                      <div className="min-w-0 space-y-1.5">
                        <Label htmlFor="nationality">Club Nationality</Label>
                        <Select
                          value={field.state.value}
                          onValueChange={(val) => field.handleChange(val)}
                        >
                          <ValidatedField
                            message={field.state.meta.errors[0]?.message}
                            attempt={attempt}
                          >
                            <SelectTrigger
                              aria-description="Select a country that you would like your club to represent."
                              id="nationality"
                              className="w-full"
                            >
                              <SelectValue placeholder="Select a nation" />
                            </SelectTrigger>
                          </ValidatedField>
                          <SelectContent>
                            {RUGBY_NATIONS.map((nation) => (
                              <SelectItem key={nation.code} value={nation.code}>
                                {nation.name} ({nation.code})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </form.Field>

                  {/* Preferred Interface Language */}
                  <form.Field name="preferredLanguage">
                    {(field) => (
                      <div className="min-w-0 space-y-1.5">
                        <Label htmlFor="preferred-language">Interface Language</Label>
                        <Select
                          value={field.state.value}
                          onValueChange={(val) => {
                            if (
                              val === "en" ||
                              val === "fr" ||
                              val === "de" ||
                              val === "es" ||
                              val === "it" ||
                              val === "nl"
                            ) {
                              field.handleChange(val);
                            }
                          }}
                        >
                          <ValidatedField
                            message={field.state.meta.errors[0]?.message}
                            attempt={attempt}
                          >
                            <SelectTrigger
                              aria-description="Select your preferred language for the game."
                              id="preferred-language"
                              className="w-full"
                            >
                              <SelectValue placeholder="Select language" />
                            </SelectTrigger>
                          </ValidatedField>
                          <SelectContent>
                            {UI_LANGUAGES.map((lang) => (
                              <SelectItem key={lang.code} value={lang.code}>
                                {lang.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </form.Field>

                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-700 bg-card-deep p-3 sm:col-span-2">
                    <div className="min-w-0 flex-1 basis-60 space-y-1">
                      <Label htmlFor="preferredMatchTimeGmt">Preferred Home Kick-Off Time</Label>
                      <p id="kickoff-help" className="text-xs text-slate-400">
                        Applies to home matches and away matches against computer-controlled clubs.
                      </p>
                    </div>
                    <select
                      aria-description="Choose your preferred kick-off time for home matches in your local time zone. You can change it later in Schedule."
                      id="preferredMatchTimeGmt"
                      aria-describedby="kickoff-help"
                      value={values.kickoff}
                      onChange={(e) => form.setFieldValue("kickoff", e.target.value)}
                      className="h-10 w-full rounded-md border border-slate-600 bg-slate-900 px-2 text-sm text-slate-100 focus-visible:outline-sky-300 sm:w-auto"
                    >
                      {kickoffOptions().map(({ value: slot, label }) => (
                        <option key={slot} value={slot}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <fieldset className="min-w-0 sm:col-span-2">
                    <legend className="mb-2 text-sm font-medium">Team kit colors</legend>
                    <TeamKitPicker
                      jerseyColor={values.jerseyColor}
                      shortsColor={values.shortsColor}
                      onJerseyChange={(color) => form.setFieldValue("jerseyColor", color)}
                      onShortsChange={(color) => form.setFieldValue("shortsColor", color)}
                    />
                  </fieldset>

                  <div className="space-y-2 border-t border-slate-700 pt-3 sm:col-span-2">
                    <p className="text-sm text-slate-300" role="status">
                      {isSubmitting
                        ? "Preparing your club…"
                        : "Build your squad manually or generate 35 players to review and edit before locking."}
                    </p>
                    <div role="status" className="min-h-5 text-center text-sm text-slate-400">
                      {sync === "saving" && (
                        <span className="text-sky-300 italic">Saving draft…</span>
                      )}
                      {sync === "saved" && (
                        <span className="draft-status-message font-semibold text-green-400">
                          Draft saved
                        </span>
                      )}
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Button
                        aria-description="Establish your club and start the next onboarding phase: Create your players and build your squad."
                        type="submit"
                        className="h-auto min-h-11 whitespace-normal bg-blue-600 px-2 text-white hover:bg-blue-600"
                        disabled={processingAvatar || isSubmitting}
                      >
                        Establish Club &amp; Build Squad
                      </Button>
                      <Button
                        aria-description="Establish your club and automatically generate your entire squad. All players will have used up 90% of their available training points. After that you can review and edit each individual player before locking the initial values of their attributes."
                        type="button"
                        className="h-auto min-h-11 whitespace-normal bg-green-700 px-2 text-white hover:bg-green-700"
                        disabled={processingAvatar || isSubmitting}
                        onClick={() => void form.handleSubmit({ autoGenerateSquad: true })}
                      >
                        Establish Club &amp; Generate Squad
                      </Button>
                    </div>
                  </div>
                </fieldset>
              )}
            </form.Subscribe>
          </form>
        </CardContent>
      </Card>
      {blocked && (
        <RecoveryDialog
          sync={sync === "failed" ? "reload" : sync}
          retrying={retrying}
          onRetry={retryDraft}
        />
      )}
    </div>
  );
}
