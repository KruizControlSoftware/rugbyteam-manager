import { useEffect, useMemo, useRef, useState } from "react";
import { fetchAuthSession, getCurrentUser } from "aws-amplify/auth";
import { uploadData } from "aws-amplify/storage";
import { X } from "lucide-react";
import { normalizeKitColor, SupportedLanguageSchema } from "@rugbyteam-manager/schemas";
import type { SupportedLanguage } from "@rugbyteam-manager/schemas";
import jerseyArtwork from "@/assets/rugby-jersey.svg?raw";
import shortsArtwork from "@/assets/rugby-shorts.svg?raw";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { resizeImageTo128Jpeg } from "@/lib/avatar";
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

interface UserProfileViewProps {
  profile: {
    id: string;
    alias: string;
    teamName: string;
    jerseyColor: string;
    shortsColor: string;
    nationality: string;
    preferredLanguage: SupportedLanguage;
    avatarKey?: string;
    avatarUrl: string;
  };
  onClose: () => void;
  onDeletionScheduled: () => void;
}

export function UserProfileView({ profile, onClose, onDeletionScheduled }: UserProfileViewProps) {
  const [alias, setAlias] = useState(profile.alias);
  const [teamName, setTeamName] = useState(profile.teamName);
  const [jerseyColor, setJerseyColor] = useState(() => normalizeKitColor(profile.jerseyColor));
  const [shortsColor, setShortsColor] = useState(() => normalizeKitColor(profile.shortsColor));
  const [nationality, setNationality] = useState(profile.nationality);
  const [preferredLanguage, setPreferredLanguage] = useState(profile.preferredLanguage);
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState(profile.avatarUrl);
  const [isSaving, setIsSaving] = useState(false);
  const [isSavingAvatar, setIsSavingAvatar] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isSchedulingDeletion, setIsSchedulingDeletion] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const objectUrlRef = useRef<string | null>(null);
  const avatarOperationInFlightRef = useRef(false);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
    };
  }, []);

  const isDirty = useMemo(
    () =>
      alias !== profile.alias ||
      teamName !== profile.teamName ||
      jerseyColor !== normalizeKitColor(profile.jerseyColor) ||
      shortsColor !== normalizeKitColor(profile.shortsColor) ||
      nationality !== profile.nationality ||
      preferredLanguage !== profile.preferredLanguage,
    [
      alias,
      jerseyColor,
      nationality,
      preferredLanguage,
      profile.alias,
      profile.jerseyColor,
      profile.nationality,
      profile.preferredLanguage,
      profile.shortsColor,
      profile.teamName,
      shortsColor,
      teamName,
    ],
  );

  async function chooseAvatar(file: File | undefined) {
    if (!file) {
      return;
    }
    if (avatarOperationInFlightRef.current || isSavingAvatar || isSaving) {
      return;
    }
    if (!file.type.startsWith("image/")) {
      setError("We are sorry, but this opertion failed. Please, try again later");
      return;
    }
    avatarOperationInFlightRef.current = true;
    setIsSavingAvatar(true);
    setError(null);
    let uploadedAvatarKey: string | undefined;
    let previewUrl: string | undefined;
    try {
      const currentUser = await getCurrentUser();
      const session = await fetchAuthSession();
      if (!session.identityId) {
        throw new Error("Could not determine the authenticated storage identity.");
      }
      const resizedAvatar = await resizeImageTo128Jpeg(file);
      previewUrl = URL.createObjectURL(resizedAvatar);
      uploadedAvatarKey = `avatar-staging/${session.identityId}/${currentUser.userId}/avatar-${crypto.randomUUID()}.jpg`;
      await uploadData({
        path: uploadedAvatarKey,
        data: resizedAvatar,
        options: { contentType: "image/jpeg" },
      }).result;
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.mutations.updateUserProfile({
        managerProfileId: profile.id,
        avatarKey: uploadedAvatarKey,
      });
      if (errors?.length || data !== true) {
        throw new Error(errors?.[0]?.message ?? "Avatar save failed.");
      }
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
      objectUrlRef.current = previewUrl;
      setAvatarPreviewUrl(previewUrl);
      previewUrl = undefined;
      window.dispatchEvent(new Event("profile-avatar-updated"));
    } catch {
      let avatarWasPersisted = false;
      if (uploadedAvatarKey) {
        try {
          const client = await loadAmplifyDataClient();
          const { data: currentProfile, errors } = await client.models.ManagerProfile.get({
            id: profile.id,
          });
          const permanentAvatarKey = uploadedAvatarKey.replace(/^avatar-staging\//, "avatars/");
          avatarWasPersisted = !errors?.length && currentProfile?.avatarKey === permanentAvatarKey;
          if (!avatarWasPersisted) {
            const { remove } = await import("aws-amplify/storage");
            await remove({ path: uploadedAvatarKey });
          }
        } catch {
          // Retain an uncertain object rather than risk deleting the active avatar.
        }
      }
      if (avatarWasPersisted && previewUrl) {
        if (objectUrlRef.current) {
          URL.revokeObjectURL(objectUrlRef.current);
        }
        objectUrlRef.current = previewUrl;
        setAvatarPreviewUrl(previewUrl);
        previewUrl = undefined;
      }
      setError("We are sorry, but this opertion failed. Please, try again later");
    } finally {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
      avatarOperationInFlightRef.current = false;
      setIsSavingAvatar(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function saveAndClose() {
    if (isSaving || isSavingAvatar) {
      return;
    }
    setError(null);
    if (!isDirty) {
      onClose();
      return;
    }
    setIsSaving(true);
    try {
      const client = await loadAmplifyDataClient();
      const updateInput = {
        managerProfileId: profile.id,
        alias: alias.trim(),
        teamName: teamName.trim(),
        jerseyColor,
        shortsColor,
        nationality,
        preferredLanguage,
      };
      const { data, errors } = await client.mutations.updateUserProfile(updateInput);
      if (errors?.length || data !== true) {
        throw new Error(errors?.[0]?.message ?? "Could not save your profile.");
      }

      onClose();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save your profile.");
    } finally {
      setIsSaving(false);
    }
  }

  async function scheduleDeletion() {
    setIsSchedulingDeletion(true);
    setError(null);
    try {
      const client = await loadAmplifyDataClient();
      const { data, errors } = await client.mutations.scheduleProfileDeletion({
        managerProfileId: profile.id,
        confirmationAlias: profile.alias,
      });
      if (errors?.length || typeof data !== "string") {
        throw new Error(errors?.[0]?.message ?? "Could not schedule account deletion.");
      }
      window.dispatchEvent(new CustomEvent("rugbyteam:profile-deletion-date", { detail: data }));
      setIsDeleteDialogOpen(false);
      onDeletionScheduled();
    } catch (scheduleError) {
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
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-5xl gap-6 p-4 pb-8 sm:p-8 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div className="grid content-start gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="user-profile-alias">Alias</Label>
              <Input
                id="user-profile-alias"
                value={alias}
                disabled={isSaving || isSavingAvatar}
                onChange={(event) => setAlias(event.currentTarget.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="user-profile-team">Team</Label>
              <Input
                id="user-profile-team"
                value={teamName}
                disabled={isSaving || isSavingAvatar}
                onChange={(event) => setTeamName(event.currentTarget.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="user-profile-nationality">Nationality</Label>
              <Select
                value={nationality}
                disabled={isSaving || isSavingAvatar}
                onValueChange={setNationality}
              >
                <SelectTrigger id="user-profile-nationality" className="w-full">
                  <SelectValue />
                </SelectTrigger>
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
                <SelectTrigger id="user-profile-language" className="w-full">
                  <SelectValue />
                </SelectTrigger>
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
              className="space-y-4 rounded-lg border border-slate-800 bg-slate-900 p-4 sm:col-span-2"
            >
              <div>
                <h3 id="user-profile-kit-heading" className="font-medium text-slate-100">
                  Team kit colors
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Choose the jersey and shorts colors shown for your team.
                </p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex min-w-0 items-center gap-4 rounded-md border border-slate-800 bg-slate-950/60 p-3">
                  <div
                    role="img"
                    aria-label={`Rugby jersey preview in ${jerseyColor}`}
                    className="shrink-0 drop-shadow-[0_6px_7px_rgba(0,0,0,0.65)]"
                    dangerouslySetInnerHTML={{
                      __html: jerseyArtwork.replaceAll(
                        "__KIT_COLOR__",
                        normalizeKitColor(jerseyColor),
                      ),
                    }}
                  />
                  <div className="min-w-0 space-y-2">
                    <Label htmlFor="user-profile-jersey-color">Jersey</Label>
                    <Input
                      id="user-profile-jersey-color"
                      type="color"
                      value={jerseyColor}
                      disabled={isSaving || isSavingAvatar}
                      onChange={(event) =>
                        setJerseyColor(normalizeKitColor(event.currentTarget.value))
                      }
                      className="h-11 w-24 cursor-pointer p-1"
                      aria-label="Choose jersey color"
                    />
                    <p className="text-xs font-mono text-slate-400">{jerseyColor}</p>
                  </div>
                </div>
                <div className="flex min-w-0 items-center gap-4 rounded-md border border-slate-800 bg-slate-950/60 p-3">
                  <div
                    role="img"
                    aria-label={`Rugby shorts preview in ${shortsColor}`}
                    className="shrink-0 drop-shadow-[0_6px_7px_rgba(0,0,0,0.65)]"
                    dangerouslySetInnerHTML={{
                      __html: shortsArtwork.replaceAll(
                        "__KIT_COLOR__",
                        normalizeKitColor(shortsColor),
                      ),
                    }}
                  />
                  <div className="min-w-0 space-y-2">
                    <Label htmlFor="user-profile-shorts-color">Shorts</Label>
                    <Input
                      id="user-profile-shorts-color"
                      type="color"
                      value={shortsColor}
                      disabled={isSaving || isSavingAvatar}
                      onChange={(event) =>
                        setShortsColor(normalizeKitColor(event.currentTarget.value))
                      }
                      className="h-11 w-24 cursor-pointer p-1"
                      aria-label="Choose shorts color"
                    />
                    <p className="text-xs font-mono text-slate-400">{shortsColor}</p>
                  </div>
                </div>
              </div>
            </section>
            <div className="flex items-center gap-4 rounded-lg border border-slate-800 bg-slate-900 p-4 sm:col-span-2">
              <img
                src={avatarPreviewUrl}
                alt="Profile avatar preview"
                width={128}
                height={128}
                className="hidden h-24 w-24 shrink-0 rounded-lg border border-slate-700 object-cover sm:block"
              />
              <div className="min-w-0 space-y-2">
                <Label htmlFor="user-profile-avatar">Avatar</Label>
                <Input
                  ref={fileInputRef}
                  id="user-profile-avatar"
                  type="file"
                  accept="image/*"
                  className="max-w-full text-xs"
                  disabled={isSaving || isSavingAvatar}
                  onChange={(event) => void chooseAvatar(event.currentTarget.files?.[0])}
                />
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
              disabled={isSaving || isSavingAvatar || isSchedulingDeletion}
              onClick={() => setIsDeleteDialogOpen(true)}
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

      <Dialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
        <DialogContent className="border-slate-700 bg-slate-900 text-slate-100">
          <DialogHeader>
            <DialogTitle>Please Confirm Deletion</DialogTitle>
            <DialogDescription className="text-slate-200">
              Do you really want to delete your Rugby Team Manager account?
            </DialogDescription>
            <p className="text-xs text-slate-400">
              You will have two finished seasons the time to cancel this decision...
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
              onClick={() => setIsDeleteDialogOpen(false)}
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
