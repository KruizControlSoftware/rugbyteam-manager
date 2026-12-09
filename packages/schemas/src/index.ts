import { z } from "zod";

export const LoginSchema = z.object({
  email: z.string().email("Enter a valid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

export const RegisterSchema = z
  .object({
    email: z.string().email("Enter a valid email address"),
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
  email: z.string().email("Enter a valid email address"),
  code: z.string().length(6, "Enter the 6-digit verification code"),
  newPassword: z.string().min(8, "Minimum 8 characters"),
});

export const SupportedLanguageSchema = z.enum(["en", "fr", "de", "es", "it", "nl"]);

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

export type LoginInput = z.infer<typeof LoginSchema>;
export type RegisterInput = z.infer<typeof RegisterSchema>;
export type ResetPasswordInput = z.infer<typeof ResetPasswordSchema>;
export type SupportedLanguage = z.infer<typeof SupportedLanguageSchema>;
export type TeamOnboardingInput = z.infer<typeof TeamOnboardingSchema>;

export * from "./player.ts";
