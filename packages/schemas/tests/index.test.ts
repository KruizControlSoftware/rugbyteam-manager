import { describe, expect, test } from "vite-plus/test";
import { RegisterSchema, SupportedLanguageSchema, TeamOnboardingSchema } from "../src/index.ts";

describe("Manager Alias & Language Schemas", () => {
  test("accepts valid alias, team name, nationality, and language", () => {
    const result = TeamOnboardingSchema.safeParse({
      alias: "Scrum_Master-2026_NL_012345678", // exact 30 chars
      teamName: "Haagsche Rugby Club",
      nationality: "NL",
      preferredLanguage: "nl",
    });
    expect(result.success).toBe(true);
  });

  test("rejects alias longer than 30 characters", () => {
    const result = TeamOnboardingSchema.safeParse({
      alias: "a".repeat(31),
      teamName: "Haagsche Rugby Club",
      nationality: "NL",
      preferredLanguage: "en",
    });
    expect(result.success).toBe(false);
  });

  test("rejects alias containing spaces, @ symbols, or special characters", () => {
    for (const badAlias of ["Scrum Master", "coach@nl", "player.one", "rugby!"]) {
      const result = TeamOnboardingSchema.safeParse({
        alias: badAlias,
        teamName: "Haagsche Rugby Club",
        nationality: "NL",
        preferredLanguage: "en",
      });
      expect(result.success).toBe(false);
    }
  });

  test("rejects invalid characters in team name", () => {
    const result = TeamOnboardingSchema.safeParse({
      alias: "Coach_NL",
      teamName: "<script>alert(1)</script>",
      nationality: "NL",
      preferredLanguage: "nl",
    });
    expect(result.success).toBe(false);
  });

  test("accepts all 6 supported UI languages and rejects unsupported ones", () => {
    for (const lang of ["en", "fr", "de", "es", "it", "nl"]) {
      expect(SupportedLanguageSchema.safeParse(lang).success).toBe(true);
    }
    expect(SupportedLanguageSchema.safeParse("pt").success).toBe(false);
    expect(SupportedLanguageSchema.safeParse("").success).toBe(false);
  });

  test("enforces matching passwords on manager registration", () => {
    const valid = RegisterSchema.safeParse({
      email: "coach@rugby.nl",
      password: "Password1",
      confirmPassword: "Password1",
    });
    const mismatch = RegisterSchema.safeParse({
      email: "coach@rugby.nl",
      password: "Password1",
      confirmPassword: "Password2",
    });
    expect(valid.success).toBe(true);
    expect(mismatch.success).toBe(false);
  });
});
