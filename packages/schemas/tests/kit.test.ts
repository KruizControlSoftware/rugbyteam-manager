import { describe, expect, test } from "vite-plus/test";
import {
  CONTRAST_KIT_COLOR,
  DEFAULT_KIT_COLOR,
  getBotKitColor,
  normalizeKitColor,
} from "../src/index.ts";

describe("team kit colors", () => {
  test("normalizes valid hex colors and defaults invalid values to white", () => {
    expect(normalizeKitColor("#a1B2c3")).toBe("#A1B2C3");
    expect(normalizeKitColor("white")).toBe(DEFAULT_KIT_COLOR);
    expect(normalizeKitColor(undefined)).toBe(DEFAULT_KIT_COLOR);
  });

  test("uses white bot kits except where a human opponent also wears white", () => {
    expect(getBotKitColor("#FFFFFF", false)).toBe(DEFAULT_KIT_COLOR);
    expect(getBotKitColor("#FFFFFF", true)).toBe(CONTRAST_KIT_COLOR);
    expect(getBotKitColor("#FF0000", true)).toBe(DEFAULT_KIT_COLOR);
    expect(getBotKitColor(undefined, true)).toBe(CONTRAST_KIT_COLOR);
  });
});
