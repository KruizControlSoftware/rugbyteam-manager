import { z } from "zod";

export const DEFAULT_KIT_COLOR = "#FFFFFF";
export const ROBOT_KIT_COLOR = "#C0C0C0";

export const KitColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Select a valid kit color.");
export type KitColor = z.infer<typeof KitColorSchema>;

export function normalizeKitColor(value: unknown): KitColor {
  return typeof value === "string" && KitColorSchema.safeParse(value).success
    ? value.toUpperCase()
    : DEFAULT_KIT_COLOR;
}

export function matchKit(
  botControlled: boolean,
  profile?: { jerseyColor?: unknown; shortsColor?: unknown },
) {
  return {
    jerseyColor: botControlled ? ROBOT_KIT_COLOR : normalizeKitColor(profile?.jerseyColor),
    shortsColor: botControlled ? ROBOT_KIT_COLOR : normalizeKitColor(profile?.shortsColor),
  };
}
