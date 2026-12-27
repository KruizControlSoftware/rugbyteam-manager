import { assertServiceResult } from "@/lib/manager-data";
import type { DashboardDrafts } from "@/lib/dashboard-draft";
import { useDashboardDraft } from "@/lib/use-dashboard-draft";
import { profileChanges } from "@/lib/profile-update";
import { useDashboardWrite } from "./DashboardRefresh";
import { OfflineDraftReview } from "./OfflineDraftReview";
import { useRecovery } from "@/components/RecoveryProvider";
import { aliasTakenMessage, clubFormSchema } from "@/lib/club-validation";
import { ValidatedField } from "@/components/ui/validated-field";
import { useRef, useState } from "react";
import { fetchAuthSession, getCurrentUser } from "aws-amplify/auth";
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
  deletionRevision: number;
  deletionPending: boolean;
  onDeletionScheduled: (date: string, revision: number) => void;
}

export function UserProfileView({
  profile,
  onClose,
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
  const [isSaving, setIsSaving] = useState(false);
  const [isSavingAvatar, setIsSavingAvatar] = useState(false);
  const recover = useRecovery();
  const [error, setError] = useState<string | null>(null);
  // Capture what was displayed when the dialog opened. A background refresh
  // must never silently renew permission to delete.
  const [confirmation, setConfirmation] = useState<{
    managerProfileId: string;
    confirmationAlias: string;
    expectedRevision: number;
    expectedCreatedAt: string;
  }>();
  const [isSchedulingDeletion, setIsSchedulingDeletion] = useState(false);
  useDashboardWrite(isSaving || isSavingAvatar || isSchedulingDeletion);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const saving = useRef(false);

  function avatarSaved(image: Blob, key: string) {
    // A second selection can precede the refreshed profile from the router.
    setAvatarPreview({ image, previousKey: profile.avatarKey, key });
    window.dispatchEvent(new Event("profile-avatar-updated"));
  }

  async function chooseAvatar(file: File | undefined) {
    if (!file) {
      return;
    }
    if (saving.current) {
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
    saving.current = true;
    setIsSavingAvatar(true);
    setError(null);
    let permanentAvatarKey: string | undefined;
    let resizedAvatar: Blob | undefined;
    try {
      const currentUser = await getCurrentUser();
      const session = await fetchAuthSession();
      if (!session.identityId) {
        setError("We could not finish updating your avatar. Please try again later.");
        return;
      }
      try {
        resizedAvatar = await resizeImageTo128Jpeg(file);
      } catch {
        setAvatarError("Could not read the avatar. Please choose another image.");
        return;
      }
      const uploadedAvatarKey = `avatar-staging/${session.identityId}/${currentUser.userId}/avatar-${crypto.randomUUID()}.jpg`;
      await uploadData({
        path: uploadedAvatarKey,
        data: resizedAvatar,
        options: { contentType: "image/jpeg" },
      }).result;
      permanentAvatarKey = uploadedAvatarKey.replace(/^avatar-staging\//, "avatars/");
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.mutations.updateUserProfile({
        managerProfileId: profile.id,
        avatarKey: uploadedAvatarKey,
        expectedAvatarKey: preview?.key ?? profile.avatarKey ?? "",
      });
      assertServiceResult(errors, "Avatar save failed.", data === true);
      avatarSaved(resizedAvatar, permanentAvatarKey);
    } catch (error) {
      let avatarWasPersisted = false;
      if (permanentAvatarKey) {
        try {
          const client = await loadAmplifyDataClient();
          const { data: currentProfile, errors } = await client.models.ManagerProfile.get({
            id: profile.id,
          });
          avatarWasPersisted = !errors?.length && currentProfile?.avatarKey === permanentAvatarKey;
          // A lost reply can race the copy. Let staging expire instead of removing its source.
        } catch {
          // Retain an uncertain object rather than risk deleting the active avatar.
        }
      }
      if (avatarWasPersisted && resizedAvatar && permanentAvatarKey) {
        avatarSaved(resizedAvatar, permanentAvatarKey);
        return;
      }
      if (recover(error)) {
        return;
      }
      setError("We could not finish updating your avatar. Please try again later.");
    } finally {
      saving.current = false;
      setIsSavingAvatar(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function saveAndClose() {
    if (saving.current || review) {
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
    saving.current = true;
    setIsSaving(true);
    try {
      // Trim-only edits and explicit reversions still have to clear their draft.
      const expectedDrafts = Object.fromEntries(
        await Promise.all(
          ProfileDraftFields.map(async (field) => {
            const editor = drafts[field];
            if (!(field in changes) && editor.dirty) {
              editor.discard();
            }
            return [field, await editor.flush()] as const;
          }),
        ),
      );
      if (!hasChanges) {
        onClose();
        return;
      }
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.mutations.updateUserProfile({
        managerProfileId: profile.id,
        ...changes,
        expectedDrafts: JSON.stringify(expectedDrafts),
      });
      assertServiceResult(errors, "Could not save your profile.", data === true);
      for (const field of ProfileDraftFields) {
        if (field in changes) {
          drafts[field].finish();
        }
      }

      onClose();
    } catch (saveError) {
      if (saveError instanceof Error && saveError.message.includes(aliasTakenMessage)) {
        setAliasError(aliasTakenMessage);
      } else {
        if (recover(saveError, saveAndClose)) {
          return;
        }
        setError(saveError instanceof Error ? saveError.message : "Could not save your profile.");
      }
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  }

  async function scheduleDeletion() {
    if (!confirmation || isSchedulingDeletion || deletionPending) {
      return;
    }
    setIsSchedulingDeletion(true);
    setError(null);
    try {
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.mutations.scheduleProfileDeletion(confirmation);
      assertServiceResult(
        errors,
        "Please reload to verify the deletion status.",
        z.iso.date().safeParse(data).success,
      );
      setConfirmation(undefined);
      onDeletionScheduled(String(data), confirmation.expectedRevision + 1);
    } catch (scheduleError) {
      if (recover(scheduleError)) {
        return;
      }
      setError(
        scheduleError instanceof Error
          ? scheduleError.message
          : "Could not schedule account deletion.",
      );
    } finally {
      setIsSchedulingDeletion(false);
    }
  }

  return (
    <section
      className="fixed inset-0 z-[80] flex h-[100dvh] flex-col bg-slate-950/70 text-slate-100"
      role="dialog"
      aria-modal="true"
      aria-labelledby="user-profile-title"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-3 sm:px-6">
        <h2 id="user-profile-title" className="text-lg font-semibold sm:text-xl">
          User Profile
        </h2>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span role="status" className="text-xs text-slate-300">
            {ignored
              ? "Outdated draft skipped"
              : pending
                ? "Saving draft…"
                : dirty
                  ? "Draft saved"
                  : ""}
          </span>
          {dirty && (
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={isSaving || isSavingAvatar}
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
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Save changes and close User Profile"
            disabled={isSaving || isSavingAvatar}
            onClick={() => void saveAndClose()}
          >
            {isSaving || isSavingAvatar ? (
              <span className="text-xs">Saving</span>
            ) : (
              <X aria-hidden="true" />
            )}
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-5xl gap-6 px-4 pt-section pb-10 sm:px-8 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div className="grid content-start gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="user-profile-alias">Alias</Label>
              <ValidatedField message={errorsByField?.alias?.[0] ?? aliasError} attempt={attempt}>
                <Input
                  id="user-profile-alias"
                  maxLength={30}
                  value={alias}
                  disabled={isSaving || isSavingAvatar}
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
                  id="user-profile-team"
                  maxLength={32}
                  value={teamName}
                  disabled={isSaving || isSavingAvatar}
                  onChange={(event) => setTeamName(event.currentTarget.value)}
                />
              </ValidatedField>
            </div>
            <div className="space-y-2">
              <Label htmlFor="user-profile-nationality">Nationality</Label>
              <Select
                value={nationality}
                disabled={isSaving || isSavingAvatar}
                onValueChange={setNationality}
              >
                <ValidatedField message={errorsByField?.nationality?.[0]} attempt={attempt}>
                  <SelectTrigger id="user-profile-nationality" className="w-full">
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
                disabled={isSaving || isSavingAvatar}
                onValueChange={(value) => {
                  const parsed = SupportedLanguageSchema.safeParse(value);
                  if (parsed.success) {
                    setPreferredLanguage(parsed.data);
                  }
                }}
              >
                <ValidatedField message={errorsByField?.preferredLanguage?.[0]} attempt={attempt}>
                  <SelectTrigger id="user-profile-language" className="w-full">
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
                disabled={isSaving || isSavingAvatar}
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
                    ref={fileInputRef}
                    id="user-profile-avatar"
                    type="file"
                    accept="image/*"
                    className="max-w-full text-xs"
                    disabled={isSaving || isSavingAvatar}
                    onChange={(event) => void chooseAvatar(event.currentTarget.files?.[0])}
                  />
                </ValidatedField>
                <p className="text-xs text-slate-400">
                  Images are cropped to a square and saved as a small JPEG.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-end justify-end lg:pl-8">
            <Button
              type="button"
              variant="destructive"
              disabled={isSaving || isSavingAvatar || isSchedulingDeletion || deletionPending}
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

          {error && (
            <p
              className="rounded-md border border-red-500/40 bg-red-950/40 p-3 text-sm text-red-200 lg:col-span-2"
              role="alert"
            >
              {error}
            </p>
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
              following the 32-day waiting period. You can undo this until deletion starts. To play
              again after deletion, register a new account.
            </p>
          </DialogHeader>
          {error && (
            <p className="text-sm text-red-300" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              autoFocus
              disabled={isSchedulingDeletion}
              onClick={() => setConfirmation(undefined)}
            >
              Don&apos;t Delete
            </Button>
            <Button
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
