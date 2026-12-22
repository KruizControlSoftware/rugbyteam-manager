import { OnboardingLogout } from "@/components/OnboardingLogout";
import { z } from "zod";
import { readDraft, saveDraft } from "@/lib/onboarding-draft";
import { useEffect, useState } from "react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useForm } from "@tanstack/react-form";
import { checkManagerStep } from "@/routes/-onboarding";
import { getCurrentUser } from "aws-amplify/auth";
import { remove, uploadData } from "aws-amplify/storage";
import { TeamOnboardingSchema, SupportedLanguageSchema } from "@rugbyteam-manager/schemas";
import type { SupportedLanguage } from "@rugbyteam-manager/schemas";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { DEFAULT_AVATAR_128, resizeImageTo128Jpeg } from "@/lib/avatar";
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

const KICKOFF_TIME_OPTIONS_GMT: ReadonlyArray<string> = [
  "01:00",
  "02:00",
  "03:00",
  "04:00",
  "05:00",
  "06:00",
  "07:00",
  "08:00",
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "13:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
  "18:00",
  "19:00",
  "20:00",
  "21:00",
  "22:00",
  "23:00",
];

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
  kickoff: z.string().regex(/^(?:[01]\d|2[0-3]):00$/),
});
function OnboardingPage() {
  const draftKey = "rugby:club:" + Route.useRouteContext().userId;
  const [draft] = useState(() => readDraft(draftKey, clubDraft));
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const [avatarBlob, setAvatarBlob] = useState<Blob | null>(null);
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState<string>(DEFAULT_AVATAR_128);
  const [preferredMatchTimeGmt, setPreferredMatchTimeGmt] = useState(draft?.kickoff ?? "19:00");

  useEffect(() => {
    if (!avatarPreviewUrl.startsWith("blob:")) {
      return;
    }
    return () => URL.revokeObjectURL(avatarPreviewUrl);
  }, [avatarPreviewUrl]);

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
    onSubmit: async ({ value }) => {
      setServerError(null);
      let uploadedAvatarKey: string | undefined;
      let profileCreated = false;
      try {
        const user = await getCurrentUser();
        const client = await loadAmplifyDataClient();
        // 1. Check if alias is already claimed by another MMO manager (case-insensitive)
        // Once your MMO scales beyond a few hundred managers, you can move that uniqueness check into
        // your createInitialSquad Lambda using DynamoDB conditional writes attribute_not_exists(alias)
        // so the client doesn't download the full list.
        const normalizedAlias = value.alias.trim().toLowerCase();
        const { data: existingProfiles } = await client.models.ManagerProfile.list();
        const isAliasTaken = existingProfiles.some(
          (p) => String(p.alias).toLowerCase() === normalizedAlias,
        );
        if (isAliasTaken) {
          throw new Error("That manager alias is already taken. Please choose another.");
        }

        // 2. Upload 128x128 JPEG avatar to S3 if provided
        if (avatarBlob) {
          const uploadResult = await uploadData({
            path: ({ identityId }) => `avatars/${identityId}/${user.userId}/avatar-128.jpg`,
            data: avatarBlob,
            options: { contentType: "image/jpeg" },
          }).result;
          uploadedAvatarKey = uploadResult.path;
        }

        // 3. Validate & initialize club via serverless Lambda
        const { data: initializedClub, errors } = await client.mutations.registerTeam({
          alias: value.alias.trim(),
          teamName: value.teamName.trim(),
          nationality: value.nationality,
          preferredLanguage: value.preferredLanguage,
          preferredMatchTimeGmt,
          avatarKey: uploadedAvatarKey,
        });

        if (errors?.length || !initializedClub) {
          throw new Error(errors?.[0]?.message ?? "Failed to initialize rugby club.");
        }

        profileCreated = true;
        saveDraft(draftKey, null);

        await navigate({ replace: true, to: "/onboarding-squad" });
      } catch (error) {
        if (uploadedAvatarKey && !profileCreated) {
          let confirmedNotPersisted = false;
          try {
            const client = await loadAmplifyDataClient();
            let nextToken: string | undefined;
            const seenTokens = new Set<string>();
            let isAvatarReferenced = false;
            let queryCompleted = true;
            do {
              const {
                data: profiles,
                errors,
                nextToken: pageToken,
              } = await client.models.ManagerProfile.list({ nextToken });
              if (errors?.length) {
                queryCompleted = false;
                break;
              }
              isAvatarReferenced = profiles.some(
                (profile) => profile.avatarKey === uploadedAvatarKey,
              );
              if (isAvatarReferenced) {
                break;
              }
              nextToken = pageToken ?? undefined;
              if (nextToken && seenTokens.has(nextToken)) {
                queryCompleted = false;
                break;
              }
              if (nextToken) {
                seenTokens.add(nextToken);
              }
            } while (nextToken);
            confirmedNotPersisted = queryCompleted && !isAvatarReferenced;
          } catch (cleanupError) {
            console.error(
              "Could not verify an avatar uploaded for a failed registration.",
              cleanupError,
            );
          }
          if (confirmedNotPersisted) {
            try {
              await remove({ path: uploadedAvatarKey });
            } catch (cleanupError) {
              console.error(
                "Could not remove an avatar uploaded for a failed registration.",
                cleanupError,
              );
            }
          }
        }
        setServerError(error instanceof Error ? error.message : "Something went wrong.");
      }
    },
  });

  useEffect(() => {
    function persist() {
      saveDraft(draftKey, { ...form.state.values, kickoff: preferredMatchTimeGmt });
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
  }, [form, draftKey, preferredMatchTimeGmt]);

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
      const resized = await resizeImageTo128Jpeg(file);
      setAvatarBlob(resized);
      setAvatarPreviewUrl(URL.createObjectURL(resized));
    } catch (error) {
      setServerError(error instanceof Error ? error.message : "Could not process avatar image.");
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-8">
      <Card className="w-full max-w-md border-slate-800 bg-slate-900 text-slate-100">
        <CardHeader>
          <div className="flex items-center justify-between gap-3">
            <CardTitle className="text-2xl font-bold">Found Your Rugby Club</CardTitle>
            <OnboardingLogout />
          </div>
          <CardDescription className="text-slate-400">
            Set up your public manager identity, club details, and UI language.
          </CardDescription>
        </CardHeader>

        <CardContent>
          {serverError && (
            <div className="mb-4 rounded-md border border-red-500/40 bg-red-950/50 p-3 text-sm text-red-300">
              {serverError}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void form.handleSubmit();
            }}
            className="space-y-5"
          >
            {/* 128x128 Avatar Upload + Live Preview */}
            <div className="flex items-center gap-4">
              <img
                src={avatarPreviewUrl}
                alt="Manager avatar preview"
                width={128}
                height={128}
                className="hidden h-20 w-20 shrink-0 rounded-xl border border-slate-700 object-cover sm:block"
              />
              <div className="space-y-1.5">
                <Label htmlFor="avatar-upload">Manager Avatar (Optional, 128×128 JPG)</Label>
                <Input
                  id="avatar-upload"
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
                <div className="space-y-1.5">
                  <Label htmlFor="manager-alias">Manager Alias (Public ID)</Label>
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
                      {String(field.state.meta.errors[0].message ?? field.state.meta.errors[0])}
                    </p>
                  )}
                </div>
              )}
            </form.Field>

            {/* Team Name */}
            <form.Field name="teamName">
              {(field) => (
                <div className="space-y-1.5">
                  <Label htmlFor="team-name">Team Name</Label>
                  <Input
                    id="team-name"
                    placeholder="e.g., Haagsche Rugby Club"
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
            </form.Field>

            {/* Club Nationality */}
            <form.Field name="nationality">
              {(field) => (
                <div className="space-y-1.5">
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
                      {String(field.state.meta.errors[0].message ?? field.state.meta.errors[0])}
                    </p>
                  )}
                </div>
              )}
            </form.Field>

            {/* Preferred Match time in HH:mm GMT */}
            <div>
              <label
                htmlFor="preferredMatchTimeGmt"
                className="mb-1.5 block text-sm font-medium text-slate-300"
              >
                Preferred Home Kick-Off Time (GMT)
              </label>
              <select
                id="preferredMatchTimeGmt"
                value={preferredMatchTimeGmt}
                onChange={(e) => setPreferredMatchTimeGmt(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {KICKOFF_TIME_OPTIONS_GMT.map((slot) => (
                  <option key={slot} value={slot}>
                    {slot} GMT
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-slate-400">
                Used for your home matches and away matches against computer-controlled clubs.
              </p>
            </div>

            {/* Preferred Interface Language */}
            <form.Field name="preferredLanguage">
              {(field) => (
                <div className="space-y-1.5">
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

            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <Button type="submit" className="w-full" disabled={isSubmitting}>
                  {isSubmitting ? "Creating Club..." : "Establish Club & Build Squad"}
                </Button>
              )}
            </form.Subscribe>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
