import { normalizeKitColor } from "@rugbyteam-manager/schemas";
import { useId, useRef } from "react";
import jerseyArtwork from "#/assets/images/rugby-jersey.svg?raw";
import shortsArtwork from "#/assets/images/rugby-shorts.svg?raw";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type TeamKitPickerProps = {
  jerseyColor: string;
  shortsColor: string;
  onJerseyChange: (color: string) => void;
  onShortsChange: (color: string) => void;
  disabled?: boolean;
};

function KitColorControl({
  name,
  color,
  change,
  disabled,
}: {
  name: string;
  color: string;
  change: (color: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);

  function openPicker() {
    const input = picker.current;
    if (input?.showPicker) {
      input.showPicker();
    } else {
      input?.click();
    }
  }

  return (
    <div className="min-w-0 flex-1 space-y-1">
      <Label htmlFor={id}>{name}</Label>
      <div className="relative w-full max-w-32">
        {/* Keep the native swatch. Use a single button as the tab stop even when Safari skips color inputs. */}
        <Input
          ref={picker}
          type="color"
          tabIndex={-1}
          aria-hidden="true"
          value={color}
          disabled={disabled}
          onChange={(event) => change(normalizeKitColor(event.currentTarget.value))}
          className="pointer-events-none block h-10 w-full p-1"
        />
        <button
          aria-description={
            name === "Jersey"
              ? "Choose the colour of your team’s jerseys."
              : "Choose the colour of your team’s shorts."
          }
          id={id}
          type="button"
          disabled={disabled}
          aria-label={`Choose ${name.toLowerCase()} color`}
          aria-describedby={`${id}-value`}
          onClick={openPicker}
          className="absolute inset-0 cursor-pointer rounded-md bg-transparent hover:ring-2 hover:ring-sky-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 disabled:cursor-not-allowed"
        />
      </div>
      <p id={`${id}-value`} className="text-2xs font-mono text-slate-400 sm:text-xs">
        {color}
      </p>
    </div>
  );
}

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
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7.875rem),1fr))] gap-2 sm:gap-4">
      {items.map(({ name, artwork, value, change }) => {
        const color = normalizeKitColor(value);
        const item = name.toLowerCase();
        return (
          <div
            key={item}
            className="flex min-w-0 items-center justify-between gap-1.5 rounded-lg border border-slate-700 bg-card-deep p-2 sm:justify-start sm:gap-5 sm:px-4"
          >
            <img
              src={
                "data:image/svg+xml," +
                encodeURIComponent(artwork.replaceAll("__KIT_COLOR__", color))
              }
              alt={`Rugby ${item} preview in ${color}`}
              width={64}
              height={64}
              className="aspect-square h-auto w-2/5 max-w-16 shrink-0 object-contain drop-shadow-[0_3px_3px_rgba(0,0,0,0.55)]"
            />
            <KitColorControl name={name} color={color} change={change} disabled={disabled} />
          </div>
        );
      })}
    </div>
  );
}
