import { describe, expect, test } from "vite-plus/test";
import { RegisterSchema, TeamOnboardingSchema } from "../src/index.ts";

describe("Rugby Team Onboarding & Auth Schemas", () => {
  test("accepts valid team name and ISO country code", () => {
    const result = TeamOnboardingSchema.safeParse({
      teamName: "Haagsche Rugby Club",
      nationality: "NL",
    });
    expect(result.success).toBe(true);
  });

  test("rejects invalid characters in team name", () => {
    const result = TeamOnboardingSchema.safeParse({
      teamName: "<script>alert(1)</script>",
      nationality: "NL",
    });
    expect(result.success).toBe(false);
  });

  test("validates matching registration passwords", () => {
    const valid = RegisterSchema.safeParse({
      email: "manager@rugby.nl",
      password: "Password1",
      confirmPassword: "Password1",
    });
    expect(valid.success).toBe(true);
  });
});
