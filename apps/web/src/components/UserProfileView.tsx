import { FloatingNotice } from "@/components/ui/notice";
import { assertServiceResult } from "@/lib/manager-data";
import type { DashboardDrafts } from "@/lib/dashboard-draft";
import { useDashboardDraft } from "@/lib/use-dashboard-draft";
import { profileChanges } from "@/lib/profile-update";
import { useDashboardSave } from "./DashboardRefresh";
import { OfflineDraftReview } from "./OfflineDraftReview";
import { aliasTakenMessage, clubFormSchema } from "@/lib/club-validation";
import { ValidatedField } from "@/components/ui/validated-field";
import { useLayoutEffect, useRef, useState } from "react";
import { fetchAuthSession, getCurrentUser, signOut } from "aws-amplify/auth";
import { uploadData } from "aws-amplify/storage";
import { z } from "zod";
import { X } from "lucide-react";
import { normalizeKitColor, SupportedLanguageSchema } from "@rugbyteam-manager/schemas";
import { ProfileDraftFields } from "@rugbyteam-manager/schemas/dashboard-drafts";
import type { SupportedLanguage } from "@rugbyteam-manager/schemas";
import { TeamKitPicker } from "./TeamKitPicker";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { resizeImageTo128Jpeg, useAvatarPreview } from "@/lib/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const LANGUAGE_OPTIONS: ReadonlyArray<{ code: SupportedLanguage; label: string }> = [
  { code: "en", label: "English" },
  { code: "fr", label: "Français (French)" },
  { code: "de", label: "Deutsch (German)" },
  { code: "es", label: "Español (Spanish)" },
  { code: "it", label: "Italiano (Italian)" },
  { code: "nl", label: "Nederlands (Dutch)" },
];

const NATIONALITY_OPTIONS = [
  { code: "NL", label: "Netherlands" },
  { code: "NZ", label: "New Zealand" },
  { code: "ZA", label: "South Africa" },
  { code: "IE", label: "Ireland" },
  { code: "FR", label: "France" },
  { code: "GB", label: "United Kingdom" },
  { code: "AU", label: "Australia" },
  { code: "AR", label: "Argentina" },
  { code: "JP", label: "Japan" },
  { code: "IT", label: "Italy" },
  { code: "FJ", label: "Fiji" },
  { code: "DE", label: "Germany" },
  { code: "BE", label: "Belgium" },
] as const;

type ProfileField = (typeof ProfileDraftFields)[number];
const fieldLabels = {
  alias: "Alias",
  teamName: "Team Name",
  nationality: "Nationality",
  preferredLanguage: "Preferred Language",
  jerseyColor: "Jersey Color",
  shortsColor: "Shorts Color",
};

function profileValue(field: ProfileField, value: string) {
  if (field === "nationality") {
    return NATIONALITY_OPTIONS.find((option) => option.code === value)?.label ?? value;
  }
  if (field === "preferredLanguage") {
    return LANGUAGE_OPTIONS.find((option) => option.code === value)?.label ?? value;
  }
  if (field === "jerseyColor" || field === "shortsColor") {
    return (
      <span className="inline-flex items-center gap-2">
        <span
          className="size-4 rounded-sm border border-white/50"
          style={{ backgroundColor: normalizeKitColor(value) }}
        />
        {value}
      </span>
    );
  }
  return value.trim() ? value : <em>Empty</em>;
}

interface UserProfileViewProps {
  profile: {
    id: string;
    createdAt: string;
    alias: string;
    teamName: string;
    jerseyColor: string;
    shortsColor: string;
    nationality: string;
    preferredLanguage: SupportedLanguage;
    avatarKey?: string;
    avatarUrl: string;
    editDrafts?: DashboardDrafts;
  };
  onClose: () => void;
  onRefresh: () => Promise<void>;
  deletionRevision: number;
  deletionPending: boolean;
  onDeletionScheduled: (date: string, revision: number) => void;
}

export function UserProfileView({
  profile,
  onClose,
  onRefresh,
  onDeletionScheduled,
  deletionRevision,
  deletionPending,
}: UserProfileViewProps) {
  const { id, editDrafts: raw } = profile;
  const drafts = {
    alias: useDashboardDraft(id, "alias", profile.alias, raw?.aliasEditDraft ?? null),
    teamName: useDashboardDraft(id, "teamName", profile.teamName, raw?.teamNameEditDraft ?? null),
    nationality: useDashboardDraft(
      id,
      "nationality",
      profile.nationality,
      raw?.nationalityEditDraft ?? null,
    ),
    preferredLanguage: useDashboardDraft(
      id,
      "preferredLanguage",
      profile.preferredLanguage,
      raw?.preferredLanguageEditDraft ?? null,
    ),
    jerseyColor: useDashboardDraft(
      id,
      "jerseyColor",
      normalizeKitColor(profile.jerseyColor),
      raw?.jerseyColorEditDraft ?? null,
    ),
    shortsColor: useDashboardDraft(
      id,
      "shortsColor",
      normalizeKitColor(profile.shortsColor),
      raw?.shortsColorEditDraft ?? null,
    ),
  };
  const { value: alias, set: setAlias, saved: savedAlias } = drafts.alias;
  const { value: teamName, set: setTeamName, saved: savedTeam } = drafts.teamName;
  const { value: jerseyColor, set: setJerseyColor, saved: savedJersey } = drafts.jerseyColor;
  const { value: shortsColor, set: setShortsColor, saved: savedShorts } = drafts.shortsColor;
  const { value: nationality, set: setNationality, saved: savedNationality } = drafts.nationality;
  const preferredLanguage = SupportedLanguageSchema.parse(drafts.preferredLanguage.value);
  const savedLanguage = SupportedLanguageSchema.parse(drafts.preferredLanguage.saved);
  const setPreferredLanguage = drafts.preferredLanguage.set;
  const dirty = Object.values(drafts).some((d) => d.dirty);
  const pending = Object.values(drafts).some((d) => d.pending);
  const ignored = Object.values(drafts).some((d) => d.ignored);
  const conflict = ProfileDraftFields.find((field) => drafts[field].review);
  const review = conflict && drafts[conflict].review;
  const [avatarPreview, setAvatarPreview] = useState<{
    image: Blob;
    previousKey?: string;
    key: string;
  } | null>(null);
  const preview = avatarPreview?.previousKey === profile.avatarKey ? avatarPreview : null;
  const avatarPreviewRef = useAvatarPreview(preview?.image ?? null, profile.avatarUrl);
  const [attempt, setAttempt] = useState(0);
  const [aliasError, setAliasError] = useState<string>();
  const [avatarError, setAvatarError] = useState<string>();
  const [avatarAttempt, setAvatarAttempt] = useState(0);
  const details = {
    alias: alias.trim(),
    teamName: teamName.trim(),
    nationality,
    preferredLanguage,
  };
  const validation = clubFormSchema.safeParse(details);
  const errorsByField =
    attempt && validation.error ? z.flattenError(validation.error).fieldErrors : undefined;
  const account = useDashboardSave("profile");
  const busy = account.pending !== null;
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [error, setError] = useState<string | null>(null);
  // Capture what was displayed when the dialog opened. A background refresh
  // must never silently renew permission to delete.
  const [confirmation, setConfirmation] = useState<{
    managerProfileId: string;
    confirmationAlias: string;
    expectedRevision: number;
    expectedCreatedAt: string;
  }>();
  const isSchedulingDeletion = account.pending === "delete";
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function chooseAvatar(file: File | undefined) {
    if (!file) {
      return;
    }
    if (account.busy()) {
      return;
    }
    setAvatarAttempt((count) => count + 1);
    setAvatarError(undefined);
    if (!file.type.startsWith("image/")) {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      setAvatarError("Please select a valid image file.");
      return;
    }
    setError(null);
    let changed = false;
    try {
      await account.run({
        key: "avatar",
        confirmation: "Saving avatar",
        policy: "reload",
        async write(active) {
          const user = await getCurrentUser();
          const session = await fetchAuthSession();
          if (!active()) {
            return;
          }
          if (!session.identityId || user.userId !== profile.id) {
            throw new Error("Please reload to verify the current manager.");
          }
          let image: Blob;
          try {
            image = await resizeImageTo128Jpeg(file);
          } catch {
            setAvatarError("Could not read the avatar. Please choose another image.");
            return;
          }
          if (!active()) {
            return;
          }
          const path = `avatar-staging/${session.identityId}/${user.userId}/avatar-${crypto.randomUUID()}.jpg`;
          await uploadData({ path, data: image, options: { contentType: "image/jpeg" } }).result;
          const key = path.replace(/^avatar-staging\//, "avatars/");
          const client = await loadAmplifyDataClient();
          if (!active()) {
            return;
          }
          try {
            const { data, errors } = await client.mutations.updateUserProfile({
              managerProfileId: profile.id,
              avatarKey: path,
              expectedAvatarKey: preview?.key ?? profile.avatarKey ?? "",
            });
            assertServiceResult(errors, "Please reload to verify your avatar.", data === true);
          } catch (error) {
            // A lost reply can race the copy. Check the exact destination, never
            // replay the upload or remove an object the server may still need.
            if (!active()) {
              return;
            }
            const result = await client.models.ManagerProfile.get({ id: profile.id }).catch(
              () => undefined,
            );
            if (!result || result.errors?.length || result.data?.avatarKey !== key) {
              throw error;
            }
          }
          changed = true;
          if (mounted.current) {
            setAvatarPreview({ image, previousKey: profile.avatarKey, key });
          }
        },
        refresh: () => (changed ? onRefresh() : undefined),
        failure() {
          setError("We could not finish updating your avatar. Please try again later.");
        },
      });
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function saveAndClose() {
    if (account.busy() || review) {
      return;
    }
    setError(null);
    const changes = profileChanges(
      {
        alias: savedAlias,
        teamName: savedTeam,
        nationality: savedNationality,
        preferredLanguage: savedLanguage,
        jerseyColor: savedJersey,
        shortsColor: savedShorts,
      },
      { ...details, jerseyColor, shortsColor },
    );
    const hasChanges = Object.keys(changes).length > 0;
    setAttempt((count) => count + 1);
    if (hasChanges && (!validation.success || aliasError)) {
      return;
    }
    // A retry must reuse the original field values and draft versions, even
    // when the profile was closed and reopened while a reply was in flight.
    let versions: Record<string, string | null> | undefined;
    return account.run({
      key: "details",
      confirmation: hasChanges ? "Saving profile" : undefined,
      policy: "retry",
      async write(active) {
        if (!versions) {
          const results = await Promise.allSettled(
            ProfileDraftFields.map(async (field) => {
              const editor = drafts[field];
              if (!(field in changes) && editor.dirty) {
                editor.discard();
              }
              return [
                field,
                await editor.flush(field in changes ? editor.value : editor.saved),
              ] as const;
            }),
          );
          const entries = results.map((result) => {
            if (result.status === "rejected") {
              throw result.reason;
            }
            return result.value;
          });
          versions = Object.fromEntries(entries);
        }
        if (!hasChanges || !active()) {
          return;
        }
        const client = await loadAmplifyDataClient();
        if (!active()) {
          return;
        }
        const { data, errors } = await client.mutations.updateUserProfile({
          managerProfileId: profile.id,
          ...changes,
          expectedDrafts: JSON.stringify(versions),
        });
        assertServiceResult(errors, "Please reload to verify your profile.", data === true);
        if (!active()) {
          return;
        }
        for (const field of ProfileDraftFields) {
          if (field in changes) {
            drafts[field].finish({ draft: versions[field] ?? null, value: drafts[field].value });
          }
        }
      },
      async refresh() {
        await onRefresh();
        if (mounted.current) {
          onClose();
        }
      },
      failure(saveError) {
        if (saveError instanceof Error && saveError.message.includes(aliasTakenMessage)) {
          setAliasError(aliasTakenMessage);
        } else {
          setError(saveError instanceof Error ? saveError.message : "Could not save your profile.");
        }
      },
    });
  }

  async function scheduleDeletion() {
    if (!confirmation || isSchedulingDeletion || deletionPending) {
      return;
    }
    setError(null);
    return account.run({
      key: "delete",
      confirmation: "Scheduling account deletion",
      policy: "reload",
      async write(active) {
        const client = await loadAmplifyDataClient();
        if (!active()) {
          return;
        }
        const { data, errors } = await client.mutations.scheduleProfileDeletion(confirmation);
        assertServiceResult(
          errors,
          "Please reload to verify the deletion status.",
          z.iso.date().safeParse(data).success,
        );
        if (active()) {
          setConfirmation(undefined);
          onDeletionScheduled(String(data), confirmation.expectedRevision + 1);
        }
      },
      // Only after acknowledgement. A failed sign-out can retry without
      // submitting the deletion request again, even after switching panels.
      async refresh() {
        await signOut();
        window.location.replace("/auth");
      },
      failure(scheduleError) {
        setError(
          scheduleError instanceof Error
            ? scheduleError.message
            : "Could not schedule account deletion.",
        );
      },
    });
  }

  return (
    <section
      className="min-w-0 rounded-xl border border-slate-800 bg-card text-slate-100"
      aria-labelledby="user-profile-title"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3 sm:px-6">
        <h2 id="user-profile-title" className="font-heading text-lg font-semibold sm:text-xl">
          User Profile
        </h2>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {ignored && <FloatingNotice message="Outdated draft skipped." />}
          <span role="status" className="text-xs text-slate-300">
            {pending ? "Saving draft…" : dirty ? "Draft saved" : ""}
          </span>
          {dirty && (
            <Button
              aria-description="Discard your unsaved changes and restore your last saved profile details."
              size="sm"
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                for (const editor of Object.values(drafts)) {
                  editor.discard();
                }
                setAliasError(undefined);
                setAttempt(0);
                setError(null);
              }}
            >
              Discard Draft
            </Button>
          )}
          <Button
            aria-description="Save your profile changes and return to your club dashboard."
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Save changes and close User Profile"
            disabled={busy}
            onClick={() => void saveAndClose()}
          >
            {busy ? <span className="text-xs">Saving</span> : <X aria-hidden="true" />}
          </Button>
        </div>
      </header>

      <div className="min-w-0">
        <div className="mx-auto grid w-full max-w-5xl gap-6 px-4 pt-section pb-10 sm:px-8 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div className="grid content-start gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="user-profile-alias">Alias</Label>
              <ValidatedField message={errorsByField?.alias?.[0] ?? aliasError} attempt={attempt}>
                <Input
                  aria-description="Choose a unique manager alias of 3–30 characters using letters, numbers, hyphens or underscores."
                  id="user-profile-alias"
                  maxLength={30}
                  value={alias}
                  disabled={busy}
                  onChange={(event) => {
                    setAliasError(undefined);
                    setAlias(event.currentTarget.value);
                  }}
                />
              </ValidatedField>
            </div>
            <div className="space-y-2">
              <Label htmlFor="user-profile-team">Team</Label>
              <ValidatedField message={errorsByField?.teamName?.[0]} attempt={attempt}>
                <Input
                  aria-description="Enter a team name of 3–32 characters using letters, numbers, spaces, hyphens or apostrophes."
                  id="user-profile-team"
                  maxLength={32}
                  value={teamName}
                  disabled={busy}
                  onChange={(event) => setTeamName(event.currentTarget.value)}
                />
              </ValidatedField>
            </div>
            <div className="space-y-2">
              <Label htmlFor="user-profile-nationality">Nationality</Label>
              <Select value={nationality} disabled={busy} onValueChange={setNationality}>
                <ValidatedField message={errorsByField?.nationality?.[0]} attempt={attempt}>
                  <SelectTrigger
                    aria-description="Select a country that you would like your club to represent."
                    id="user-profile-nationality"
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                </ValidatedField>
                <SelectContent>
                  {NATIONALITY_OPTIONS.map((option) => (
                    <SelectItem key={option.code} value={option.code}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="user-profile-language">Language</Label>
              <Select
                value={preferredLanguage}
                disabled={busy}
                onValueChange={(value) => {
                  const parsed = SupportedLanguageSchema.safeParse(value);
                  if (parsed.success) {
                    setPreferredLanguage(parsed.data);
                  }
                }}
              >
                <ValidatedField message={errorsByField?.preferredLanguage?.[0]} attempt={attempt}>
                  <SelectTrigger
                    aria-description="Select your preferred language for the game."
                    id="user-profile-language"
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                </ValidatedField>
                <SelectContent>
                  {LANGUAGE_OPTIONS.map((option) => (
                    <SelectItem key={option.code} value={option.code}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <section
              aria-labelledby="user-profile-kit-heading"
              className="space-y-4 rounded-lg border border-slate-800 bg-card p-4 sm:col-span-2"
            >
              <div>
                <h3 id="user-profile-kit-heading" className="font-medium text-slate-100">
                  Team kit colors
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Choose the jersey and shorts colors shown for your team.
                </p>
              </div>
              <TeamKitPicker
                jerseyColor={jerseyColor}
                shortsColor={shortsColor}
                onJerseyChange={setJerseyColor}
                onShortsChange={setShortsColor}
                disabled={busy}
              />
            </section>
            <div className="flex items-center gap-4 rounded-lg border border-slate-800 bg-card p-4 sm:col-span-2">
              <img
                ref={avatarPreviewRef}
                src={profile.avatarUrl}
                alt="Profile avatar preview"
                width={128}
                height={128}
                className="hidden h-24 w-24 shrink-0 rounded-lg border border-slate-700 object-cover sm:block"
              />
              <div className="min-w-0 space-y-2">
                <Label htmlFor="user-profile-avatar">Avatar</Label>
                <ValidatedField message={avatarError} attempt={avatarAttempt}>
                  <Input
                    aria-description="Choose an image to replace your avatar. It will be centrally cropped to 128 by 128 pixels and will be saved immediately."
                    ref={fileInputRef}
                    id="user-profile-avatar"
                    type="file"
                    accept="image/*"
                    className="max-w-full text-xs"
                    disabled={busy}
                    onChange={(event) => void chooseAvatar(event.currentTarget.files?.[0])}
                  />
                </ValidatedField>
                <p className="text-xs text-slate-400" role="status">
                  {account.pending === "avatar"
                    ? "Saving avatar…"
                    : "Images are cropped to a square and saved as a small JPEG."}
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-end justify-end lg:pl-8">
            <Button
              aria-description="Review what happens when you delete your account. Deletion is only scheduled if you confirm."
              type="button"
              variant="destructive"
              disabled={busy || deletionPending}
              onClick={() =>
                setConfirmation({
                  managerProfileId: profile.id,
                  confirmationAlias: profile.alias,
                  expectedCreatedAt: profile.createdAt,
                  expectedRevision: deletionRevision,
                })
              }
            >
              Delete Account
            </Button>
          </div>

          {error && !confirmation && (
            <FloatingNotice message={error} onDismiss={() => setError(null)} />
          )}
        </div>
      </div>

      {conflict && review && (
        <OfflineDraftReview
          key={conflict}
          title={fieldLabels[conflict]}
          review={review}
          resolve={drafts[conflict].resolve}
        >
          <dl className="grid gap-3 rounded-md bg-slate-800 p-3 text-sm [overflow-wrap:anywhere]">
            <div>
              <dt className="font-semibold text-sky-200">Current</dt>
              <dd className="whitespace-pre-wrap">{profileValue(conflict, review.current)}</dd>
            </div>
            <div>
              <dt className="font-semibold text-amber-200">Offline</dt>
              <dd className="whitespace-pre-wrap">{profileValue(conflict, review.offline)}</dd>
            </div>
          </dl>
        </OfflineDraftReview>
      )}
      <Dialog
        open={Boolean(confirmation) && !deletionPending}
        onOpenChange={(open) => {
          if (!open && !isSchedulingDeletion) {
            setConfirmation(undefined);
          }
        }}
      >
        <DialogContent className="border-slate-700 bg-slate-900 text-slate-100">
          <DialogHeader>
            <DialogTitle>Please Confirm Deletion</DialogTitle>
            <DialogDescription className="text-slate-200">
              Do you really want to delete your Robo-Rugby Manager account?
            </DialogDescription>
            <p className="text-xs text-slate-400">
              Your club, profile and login will be permanently deleted on the first day of the month
              following the 32-day waiting period. You’ll be logged out immediately. Sign in again
              to undo this before deletion starts. To play again after deletion, register a new
              account.
            </p>
          </DialogHeader>
          {error && <FloatingNotice message={error} onDismiss={() => setError(null)} />}
          <DialogFooter>
            <Button
              aria-description="Close this dialog if you decided to keep your account active after all."
              type="button"
              variant="outline"
              autoFocus
              disabled={isSchedulingDeletion}
              onClick={() => setConfirmation(undefined)}
            >
              Don&apos;t Delete
            </Button>
            <Button
              aria-description="Schedule your account for permanent deletion and log out immediately. You can sign in again to cancel before deletion starts."
              type="button"
              variant="destructive"
              disabled={isSchedulingDeletion}
              onClick={() => void scheduleDeletion()}
            >
              {isSchedulingDeletion ? "Scheduling…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
