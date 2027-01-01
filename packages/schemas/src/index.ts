import { z } from "zod";
import { KitColorSchema } from "./kit.ts";
import { MatchTimeGmtSchema } from "./season.ts";

const emailSchema = z.email({
  error: (issue) => (issue.code === "invalid_format" ? "Enter a valid email address" : undefined),
});

export const LoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(8, "Password must be at least 8 characters"),
});

export const RegisterSchema = z
  .object({
    email: emailSchema,
    password: z
      .string()
      .min(8, "Minimum 8 characters")
      .regex(/[A-Z]/, "Must include at least one uppercase letter")
      .regex(/[0-9]/, "Must include at least one number"),
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

export const ResetPasswordSchema = z.object({
  email: emailSchema,
  code: z.string().length(6, "Enter the 6-digit verification code"),
  newPassword: z.string().min(8, "Minimum 8 characters"),
});

export const SupportedLanguageSchema = z.enum(["en", "fr", "de", "es", "it", "nl"]);
// Keep incomplete edits (including spaces) verbatim. Registration validates final names separately.
export const ClubDraftValuesSchema = z.strictObject({
  alias: z.string().max(30),
  teamName: z.string().max(32),
  nationality: z.string().regex(/^[A-Z]{2}$/),
  preferredLanguage: SupportedLanguageSchema,
  kickoff: MatchTimeGmtSchema.unwrap(),
  jerseyColor: KitColorSchema,
  shortsColor: KitColorSchema,
});
export type ClubDraftValues = z.infer<typeof ClubDraftValuesSchema>;
export const ClubDraftSchema = z.strictObject({
  revision: z.string().min(1).max(128),
  values: ClubDraftValuesSchema,
});

export const TeamOnboardingSchema = z.object({
  alias: z
    .string()
    .min(3, "Alias must be at least 3 characters")
    .max(30, "Alias cannot exceed 30 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Only letters, numbers, hyphens (-), and underscores (_) allowed"),
  teamName: z
    .string()
    .min(3, "Team name must be at least 3 characters")
    .max(32, "Team name cannot exceed 32 characters")
    .regex(/^[a-zA-Z0-9\s'-]+$/, "Only letters, numbers, spaces, hyphens, and apostrophes allowed"),
  nationality: z.string().length(2, "Select a valid 2-letter country code"),
  preferredLanguage: SupportedLanguageSchema,
  avatarKey: z.string().optional(),
});

export const TeamSkillKeySchema = z.enum([
  "scrumCohesion",
  "lineoutSynchronisation",
  "halfbackLink",
  "defensiveLineChemistry",
  "setPieceRoutines",
  "phasePlayStructure",
]);

export type TeamSkillKey = z.infer<typeof TeamSkillKeySchema>;

// Onboarding grants these levels for free. Later training and decay still use the full range.
export const INITIAL_TEAM_SKILL_VALUE = 40;

export interface TeamSkillRule {
  label: string;
  category: "Connection & Chemistry" | "Tactical Routine Mastery";
  description: string;
  min: 0;
  max: 100;
  initialValue: typeof INITIAL_TEAM_SKILL_VALUE;
  pointCost: number;
}

export const TEAM_SKILL_RULES: Record<TeamSkillKey, TeamSkillRule> = {
  scrumCohesion: {
    label: "Scrum Cohesion",
    category: "Connection & Chemistry",
    description: "Shared synergy of the Tight Five. Dictates the baseline force push.",
    min: 0,
    max: 100,
    initialValue: INITIAL_TEAM_SKILL_VALUE,
    pointCost: 60,
  },
  lineoutSynchronisation: {
    label: "Line-out Synchronisation",
    category: "Connection & Chemistry",
    description: "Hookers throwing synergy + Locks jumping/lifting timing.",
    min: 0,
    max: 100,
    initialValue: INITIAL_TEAM_SKILL_VALUE,
    pointCost: 40,
  },
  halfbackLink: {
    label: "Halfback Link",
    category: "Connection & Chemistry",
    description:
      "Chemistry between Scrum-half (9) and Fly-half (10). Dictates ball distribution speed.",
    min: 0,
    max: 100,
    initialValue: INITIAL_TEAM_SKILL_VALUE,
    pointCost: 60,
  },
  defensiveLineChemistry: {
    label: "Defensive Line Chemistry",
    category: "Connection & Chemistry",
    description: "How well the team moves as a cohesive, connected wall to prevent gaps.",
    min: 0,
    max: 100,
    initialValue: INITIAL_TEAM_SKILL_VALUE,
    pointCost: 80,
  },
  setPieceRoutines: {
    label: "Set-Piece Routines",
    category: "Tactical Routine Mastery",
    description: "Mastery of pre-planned plays (e.g., 5m Maul Drive, Inside-Switch Move).",
    min: 0,
    max: 100,
    initialValue: INITIAL_TEAM_SKILL_VALUE,
    pointCost: 80,
  },
  phasePlayStructure: {
    label: "Phase Play Structure",
    category: "Tactical Routine Mastery",
    description:
      "Familiarity with structural systems (e.g., 1-3-3-1 pod system or 15-man wide play).",
    min: 0,
    max: 100,
    initialValue: INITIAL_TEAM_SKILL_VALUE,
    pointCost: 80,
  },
};

export const TeamChemistryInputSchema = z.object({
  scrumCohesion: z.number().int().min(0).max(100),
  lineoutSynchronisation: z.number().int().min(0).max(100),
  halfbackLink: z.number().int().min(0).max(100),
  defensiveLineChemistry: z.number().int().min(0).max(100),
  setPieceRoutines: z.number().int().min(0).max(100),
  phasePlayStructure: z.number().int().min(0).max(100),
});

export type TeamChemistryInput = z.infer<typeof TeamChemistryInputSchema>;

export function calculateTeamSkillsPointsSpent(skills: TeamChemistryInput): number {
  let total = 0;
  for (const key of TeamSkillKeySchema.options) {
    const { initialValue, pointCost } = TEAM_SKILL_RULES[key];
    total += Math.max(0, skills[key] - initialValue) * pointCost;
  }
  return total;
}

export type LoginInput = z.infer<typeof LoginSchema>;
export type RegisterInput = z.infer<typeof RegisterSchema>;
export type ResetPasswordInput = z.infer<typeof ResetPasswordSchema>;
export type SupportedLanguage = z.infer<typeof SupportedLanguageSchema>;
export type TeamOnboardingInput = z.infer<typeof TeamOnboardingSchema>;

export * from "./player.ts";
export * from "./opponent-player.ts";
export * from "./match-lineup.ts";
export { replacementOrder, matchReplacementPositions } from "./replacement-priorities.ts";
export * from "./tactical-units.ts";
export * from "./training-effects.ts";
export * from "./training.ts";
export * from "./season.ts";
export * from "./retention.ts";
export * from "./daily-projection.ts";
export * from "./kit.ts";
export * from "./player-names.ts";

export * from "./club-status.ts";
