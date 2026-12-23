import { kickoffOptions } from "@/lib/local-time";
import { TeamKitPicker } from "@/components/TeamKitPicker";
import { OnboardingLogout } from "@/components/OnboardingLogout";
import { z } from "zod";
import { readDraft, saveDraft } from "@/lib/onboarding-draft";
import { useEffect, useState } from "react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useForm } from "@tanstack/react-form";
import { checkManagerStep } from "@/routes/-onboarding";
import { getCurrentUser } from "aws-amplify/auth";
import { uploadData } from "aws-amplify/storage";
import {
  TeamOnboardingSchema,
  SupportedLanguageSchema,
  MatchTimeGmtSchema,
  normalizeKitColor,
  KitColorSchema,
} from "@rugbyteam-manager/schemas";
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
    } catch {
      throw redirect({ to: "/auth" });
    }

    await checkManagerStep(userId, "/onboarding");
    return { userId };
  },
  component: OnboardingPage,
});

const clubDraft = z.object({
  alias: z.string(),
  teamName: z.string(),
  nationality: z.string(),
  preferredLanguage: SupportedLanguageSchema,
  kickoff: MatchTimeGmtSchema,
  jerseyColor: KitColorSchema.optional(),
  shortsColor: KitColorSchema.optional(),
});
function OnboardingPage() {
  const { userId } = Route.useRouteContext();
  const draftKey = "rugby:club:" + userId;
  const [draft] = useState(() => readDraft(draftKey, clubDraft));
  const navigate = useNavigate();
  const [avatarWarning, setAvatarWarning] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [avatarBlob, setAvatarBlob] = useState<Blob | null>(null);
  const avatarPreviewRef = useAvatarPreview(avatarBlob, DEFAULT_AVATAR_128);
  const [preferredMatchTimeGmt, setPreferredMatchTimeGmt] = useState(
    MatchTimeGmtSchema.parse(draft?.kickoff),
  );
  const [jerseyColor, setJerseyColor] = useState(() => normalizeKitColor(draft?.jerseyColor));
  const [shortsColor, setShortsColor] = useState(() => normalizeKitColor(draft?.shortsColor));
  const [processingAvatar, setProcessingAvatar] = useState(false);

  const form = useForm({
    defaultValues: {
      alias: draft?.alias ?? "",
      teamName: draft?.teamName ?? "",
      nationality: draft?.nationality ?? "NL",
      preferredLanguage: draft?.preferredLanguage ?? "en",
    },
    validators: {
      onSubmit: TeamOnboardingSchema,
    },
    onSubmitMeta: { autoGenerateSquad: false },
    onSubmit: async ({ value, meta }) => {
      setServerError(null);

      try {
        const user = await getCurrentUser();
        if (user.userId !== userId) {
          throw new Error("Your session changed. Reload before continuing.");
        }
        const client = await loadAmplifyDataClient();
        const { data: initializedClub, errors } = await client.mutations.registerTeam({
          alias: value.alias.trim(),
          teamName: value.teamName.trim(),
          nationality: value.nationality,
          preferredLanguage: value.preferredLanguage,
          preferredMatchTimeGmt,
          jerseyColor,
          shortsColor,
          autoGenerateSquad: meta.autoGenerateSquad,
        });

        if (errors?.length || !initializedClub) {
          throw new Error(errors?.[0]?.message ?? "Failed to initialize rugby club.");
        }

        saveDraft(draftKey, null);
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
            });
            if (saved.errors?.length || !saved.data) {
              throw new Error("Could not confirm avatar.");
            }
          } catch {
            setAvatarWarning(true);
            return;
          }
        }
        await navigate({ replace: true, to: "/onboarding-squad" });
      } catch (error) {
        setServerError(error instanceof Error ? error.message : "Something went wrong.");
      }
    },
  });

  useEffect(() => {
    function persist() {
      saveDraft(draftKey, {
        ...form.state.values,
        kickoff: preferredMatchTimeGmt,
        jerseyColor,
        shortsColor,
      });
    }
    persist();
    let previous = form.state.values;
    const subscription = form.store.subscribe(({ values }) => {
      if (values !== previous) {
        previous = values;
        persist();
      }
    });
    return () => subscription.unsubscribe();
  }, [form, draftKey, preferredMatchTimeGmt, jerseyColor, shortsColor]);

  async function handleAvatarFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      return;
    }

    if (!file.type.startsWith("image/")) {
      setServerError("Please select a valid image file (JPG/PNG/WebP).");
      return;
    }

    try {
      setServerError(null);
      setProcessingAvatar(true);
      const resized = await resizeImageTo128Jpeg(file);
      setAvatarBlob(resized);
    } catch (error) {
      setServerError(error instanceof Error ? error.message : "Could not process avatar image.");
    } finally {
      setProcessingAvatar(false);
    }
  }

  if (avatarWarning) {
    return (
      <div className="mx-auto max-w-md space-y-4 rounded-lg bg-slate-900 p-6 text-white">
        <p role="alert">
          Your club was saved. We could not confirm your avatar upload. You can check or replace it
          in Profile after onboarding.
        </p>
        <Button onClick={() => void navigate({ replace: true, to: "/onboarding-squad" })}>
          Continue to Squad
        </Button>
      </div>
    );
  }
  return (
    <div className="flex min-h-dvh items-center justify-center px-3 py-4 sm:px-5">
      <Card className="w-full min-w-0 max-w-2xl gap-4 border-slate-800 py-4 bg-slate-900 text-slate-100">
        <CardHeader className="px-4 sm:px-6">
          <div className="flex items-center justify-between gap-3">
            <CardTitle className="text-xl font-bold sm:text-2xl">Found Your Rugby Club</CardTitle>
            <OnboardingLogout />
          </div>
          <CardDescription className="text-slate-400">
            Choose your club details, home kick-off time and team kit.
          </CardDescription>
        </CardHeader>

        <CardContent className="px-4 sm:px-6">
          {serverError && (
            <div
              role="alert"
              className="mb-4 rounded-md border border-red-500/40 bg-red-950/50 p-3 text-sm text-red-300"
            >
              {serverError}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!processingAvatar && !form.state.isSubmitting) {
                void form.handleSubmit({ autoGenerateSquad: false });
              }
            }}
          >
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <fieldset disabled={isSubmitting} className="grid min-w-0 gap-4 sm:grid-cols-2">
                  {/* 128x128 Avatar Upload + Live Preview */}
                  <div className="flex min-w-0 items-center gap-4 sm:col-span-2">
                    <img
                      ref={avatarPreviewRef}
                      src={DEFAULT_AVATAR_128}
                      alt="Manager avatar preview"
                      width={128}
                      height={128}
                      className="hidden size-16 shrink-0 rounded-xl border border-slate-700 object-cover sm:block"
                    />
                    <div className="min-w-0 space-y-1.5">
                      <Label htmlFor="avatar-upload">Manager Avatar (Optional, 128×128 JPG)</Label>
                      <Input
                        id="avatar-upload"
                        disabled={processingAvatar}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={(e) => {
                          void handleAvatarFileChange(e);
                        }}
                      />
                    </div>
                  </div>

                  {/* Public Manager Alias */}
                  <form.Field name="alias">
                    {(field) => (
                      <div className="min-w-0 space-y-1.5">
                        <Label htmlFor="manager-alias">Manager Alias</Label>
                        <Input
                          id="manager-alias"
                          maxLength={30}
                          placeholder="e.g., ScrumMaster_NL"
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                        />
                        <p className="text-xs text-slate-400">
                          Max 30 chars. Letters, numbers, - and _ only.
                        </p>
                        {field.state.meta.errors[0] && (
                          <p className="text-xs text-red-400">
                            {String(
                              field.state.meta.errors[0].message ?? field.state.meta.errors[0],
                            )}
                          </p>
                        )}
                      </div>
                    )}
                  </form.Field>

                  {/* Team Name */}
                  <form.Field name="teamName">
                    {(field) => (
                      <div className="min-w-0 space-y-1.5">
                        <Label htmlFor="team-name">Team Name</Label>
                        <Input
                          id="team-name"
                          maxLength={32}
                          placeholder="e.g., Haagsche Rugby Club"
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
                          <SelectTrigger id="nationality" className="w-full">
                            <SelectValue placeholder="Select a nation" />
                          </SelectTrigger>
                          <SelectContent>
                            {RUGBY_NATIONS.map((nation) => (
                              <SelectItem key={nation.code} value={nation.code}>
                                {nation.name} ({nation.code})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {field.state.meta.errors[0] && (
                          <p className="text-xs text-red-400">
                            {String(
                              field.state.meta.errors[0].message ?? field.state.meta.errors[0],
                            )}
                          </p>
                        )}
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
                          <SelectTrigger id="preferred-language" className="w-full">
                            <SelectValue placeholder="Select language" />
                          </SelectTrigger>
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

                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-950/60 p-3 sm:col-span-2">
                    <div className="min-w-0 flex-1 basis-60 space-y-1">
                      <Label htmlFor="preferredMatchTimeGmt">
                        Preferred Home Kick-Off Time (local)
                      </Label>
                      <p id="kickoff-help" className="text-xs text-slate-400">
                        Applies to home matches and away matches against computer-controlled clubs.
                      </p>
                    </div>
                    <select
                      id="preferredMatchTimeGmt"
                      aria-describedby="kickoff-help"
                      value={preferredMatchTimeGmt}
                      onChange={(e) => setPreferredMatchTimeGmt(e.target.value)}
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
                      jerseyColor={jerseyColor}
                      shortsColor={shortsColor}
                      onJerseyChange={setJerseyColor}
                      onShortsChange={setShortsColor}
                    />
                  </fieldset>

                  <div className="space-y-2 border-t border-slate-700 pt-3 sm:col-span-2">
                    <p className="text-sm text-slate-300" role="status">
                      {isSubmitting
                        ? "Preparing your club…"
                        : "Build your squad manually or generate 35 players to review and edit before locking."}
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Button
                        type="submit"
                        className="h-auto min-h-11 whitespace-normal bg-blue-600 px-2 text-white hover:bg-blue-600"
                        disabled={processingAvatar || isSubmitting}
                      >
                        Establish Club &amp; Build Squad
                      </Button>
                      <Button
                        type="button"
                        className="h-auto min-h-11 whitespace-normal bg-green-700 px-2 text-white hover:bg-green-700"
                        disabled={processingAvatar || isSubmitting}
                        onClick={() => void form.handleSubmit({ autoGenerateSquad: true })}
                      >
                        Proceed and Auto-Generate Squad
                      </Button>
                    </div>
                  </div>
                </fieldset>
              )}
            </form.Subscribe>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
