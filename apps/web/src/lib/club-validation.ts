import { TeamOnboardingSchema } from "@rugbyteam-manager/schemas";

// Club creation trims the team name before sending it to the server.
export const clubFormSchema = TeamOnboardingSchema.extend({
  teamName: TeamOnboardingSchema.shape.teamName.refine(
    (name) => name.trim().length >= 3,
    "Team name must be at least 3 characters",
  ),
});

export const aliasTakenMessage = "That manager alias is already taken. Please choose another.";
