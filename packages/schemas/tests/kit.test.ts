import { describe, expect, test } from "vite-plus/test";
import { DEFAULT_KIT_COLOR, matchKit, normalizeKitColor } from "../src/index.ts";

describe("team kit colors", () => {
  test("normalizes valid hex colors and defaults invalid values to white", () => {
    expect(normalizeKitColor("#a1B2c3")).toBe("#A1B2C3");
    expect(normalizeKitColor("white")).toBe(DEFAULT_KIT_COLOR);
    expect(normalizeKitColor(undefined)).toBe(DEFAULT_KIT_COLOR);
  });

  test("robot control always uses silver, including teams with saved human colors", () => {
    const silver = { jerseyColor: "#C0C0C0", shortsColor: "#C0C0C0" };
    expect(matchKit(true)).toEqual(silver);
    const human = { jerseyColor: "#FFFFFF", shortsColor: "#123456" };
    expect(matchKit(true, human)).toEqual(silver);
    expect(matchKit(false, human)).toEqual(human);
    expect(matchKit(false, { jerseyColor: "#ABCdef" })).toEqual({
      jerseyColor: "#ABCDEF",
      shortsColor: "#FFFFFF",
    });
  });
});
