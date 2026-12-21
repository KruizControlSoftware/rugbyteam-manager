import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";

type DataClient = ReturnType<typeof generateClient<Schema>>;

const CONDITIONAL_PREFERENCE_UPDATE = `
  mutation ApplyDuePreferredMatchTime(
    $input: UpdateManagerProfileInput!
    $condition: ModelManagerProfileConditionInput
  ) {
    updateManagerProfile(input: $input, condition: $condition) {
      id
      preferredMatchTimeGmt
      pendingPreferredMatchTimeGmt
      preferredMatchTimeEffectiveDateGmt
    }
  }
`;

const CONDITIONAL_MATCH_TIME_UPDATE = `
  mutation ConditionalScheduledKickoffUpdate(
    $input: UpdateMatchInput!
    $condition: ModelMatchConditionInput
  ) {
    updateMatch(input: $input, condition: $condition) {
      id
      status
      matchTimeGmt
    }
  }
`;

export async function applyDuePreferredMatchTime(
  client: DataClient,
  managerProfileId: string,
  todayGmt: string,
): Promise<string | undefined> {
  const { data: profile, errors } = await client.models.ManagerProfile.get({
    id: managerProfileId,
  });
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load a pending kickoff preference.");
  }
  const pendingTime = profile?.pendingPreferredMatchTimeGmt;
  const effectiveDate = profile?.preferredMatchTimeEffectiveDateGmt;
  if (
    typeof pendingTime !== "string" ||
    typeof effectiveDate !== "string" ||
    effectiveDate > todayGmt
  ) {
    return undefined;
  }

  const updateScheduledFixtures = async (targetTime: string): Promise<void> => {
    for (const [side, fetchPage] of [
      [
        "home",
        (nextToken?: string) =>
          client.models.Match.listMatchesByHomeTeamAndDate({
            homeTeamId: managerProfileId,
            matchDateGmt: { ge: todayGmt },
            limit: 100,
            nextToken,
          }),
      ],
      [
        "away",
        (nextToken?: string) =>
          client.models.Match.listMatchesByAwayTeamAndDate({
            awayTeamId: managerProfileId,
            matchDateGmt: { ge: todayGmt },
            limit: 100,
            nextToken,
          }),
      ],
    ] as const) {
      let nextToken: string | undefined;
      const seenTokens = new Set<string>();
      do {
        const page = await fetchPage(nextToken);
        if (page.errors?.length) {
          throw new Error(page.errors[0]?.message ?? `Could not load ${side}-side fixtures.`);
        }
        for (const match of page.data) {
          const ownsHomeSide =
            side === "home" && String(match.homeTeamId ?? "") === managerProfileId;
          const ownsAwayVsBot =
            side === "away" &&
            Boolean(match.homeIsBot) &&
            String(match.awayTeamId ?? "") === managerProfileId;
          if (match.status !== "scheduled" || (!ownsHomeSide && !ownsAwayVsBot)) {
            continue;
          }
          const updated = await client.graphql({
            query: CONDITIONAL_MATCH_TIME_UPDATE,
            variables: {
              input: { id: String(match.id), matchTimeGmt: targetTime },
              condition: { status: { eq: "scheduled" } },
            },
          });
          if ("errors" in updated && updated.errors?.length) {
            const latestMatch = await client.models.Match.get({ id: String(match.id) });
            if (latestMatch.errors?.length) {
              throw new Error(
                latestMatch.errors[0]?.message ?? "Could not verify a scheduled kickoff update.",
              );
            }
            if (
              latestMatch.data?.status !== "scheduled" ||
              latestMatch.data.matchTimeGmt === targetTime
            ) {
              continue;
            }
            throw new Error(
              updated.errors[0]?.message ?? "Could not update a scheduled kickoff time.",
            );
          }
        }
        nextToken = page.nextToken ?? undefined;
        if (nextToken && seenTokens.has(nextToken)) {
          throw new Error("Kickoff fixture lookup returned a repeated continuation token.");
        }
        if (nextToken) {
          seenTokens.add(nextToken);
        }
      } while (nextToken);
    }
  };

  // Update fixtures first. If any write fails, the pending value remains on the
  // profile and the next weekly rollover retry can safely repeat these writes.
  await updateScheduledFixtures(pendingTime);

  const applied = await client.graphql({
    query: CONDITIONAL_PREFERENCE_UPDATE,
    variables: {
      input: {
        id: managerProfileId,
        preferredMatchTimeGmt: pendingTime,
        pendingPreferredMatchTimeGmt: null,
        preferredMatchTimeEffectiveDateGmt: null,
      },
      condition: {
        and: [
          { pendingPreferredMatchTimeGmt: { eq: pendingTime } },
          { preferredMatchTimeEffectiveDateGmt: { eq: effectiveDate } },
        ],
      },
    },
  });
  if ("errors" in applied && applied.errors?.length) {
    const { data: latest, errors: latestErrors } = await client.models.ManagerProfile.get({
      id: managerProfileId,
    });
    if (latestErrors?.length) {
      throw new Error(
        latestErrors[0]?.message ?? "Could not verify the kickoff preference update.",
      );
    }
    if (latest?.preferredMatchTimeGmt === pendingTime && !latest.pendingPreferredMatchTimeGmt) {
      return pendingTime;
    }
    if (!latest) {
      return undefined;
    }

    // A user can replace a pending preference while this weekly job is
    // running. Restore fixtures to the still-active preference so a stale
    // pending value cannot leak into this week's matches.
    await updateScheduledFixtures(String(latest.preferredMatchTimeGmt ?? pendingTime));
    if (
      typeof latest.pendingPreferredMatchTimeGmt === "string" &&
      typeof latest.preferredMatchTimeEffectiveDateGmt === "string" &&
      latest.preferredMatchTimeEffectiveDateGmt <= todayGmt
    ) {
      throw new Error(applied.errors[0]?.message ?? "Could not apply the kickoff preference.");
    }
    return undefined;
  }
  return pendingTime;
}
