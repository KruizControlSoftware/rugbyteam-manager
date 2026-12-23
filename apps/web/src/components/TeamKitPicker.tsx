import { normalizeKitColor } from "@rugbyteam-manager/schemas";
import jerseyArtwork from "@/assets/rugby-jersey.svg?raw";
import shortsArtwork from "@/assets/rugby-shorts.svg?raw";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type TeamKitPickerProps = {
  jerseyColor: string;
  shortsColor: string;
  onJerseyChange: (color: string) => void;
  onShortsChange: (color: string) => void;
  disabled?: boolean;
};

export function TeamKitPicker({
  jerseyColor,
  shortsColor,
  onJerseyChange,
  onShortsChange,
  disabled,
}: TeamKitPickerProps) {
  const items = [
    { name: "Jersey", artwork: jerseyArtwork, value: jerseyColor, change: onJerseyChange },
    { name: "Shorts", artwork: shortsArtwork, value: shortsColor, change: onShortsChange },
  ];
  return (
    <div className="grid grid-cols-2 gap-2 sm:gap-4">
      {items.map(({ name, artwork, value, change }) => {
        const color = normalizeKitColor(value);
        const item = name.toLowerCase();
        const id = "user-profile-" + item + "-color";
        return (
          <div
            key={item}
            className="flex min-w-0 items-center justify-between gap-1.5 rounded-lg border border-slate-700 bg-slate-950/60 p-2 sm:justify-start sm:gap-5 sm:px-4"
          >
            <img
              src={
                "data:image/svg+xml," +
                encodeURIComponent(artwork.replaceAll("__KIT_COLOR__", color))
              }
              alt={`Rugby ${item} preview in ${color}`}
              className="w-[30%] max-w-12 shrink-0 drop-shadow-[0_6px_7px_rgba(0,0,0,0.65)]"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <Label htmlFor={id}>{name}</Label>
              <Input
                id={id}
                type="color"
                value={color}
                disabled={disabled}
                onChange={(event) => change(normalizeKitColor(event.currentTarget.value))}
                className="h-10 w-full max-w-32 cursor-pointer p-1"
                aria-label={`Choose ${item} color`}
              />
              <p className="text-[11px] font-mono text-slate-400 sm:text-xs">{color}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
