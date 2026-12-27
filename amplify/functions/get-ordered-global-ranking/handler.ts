import { listGlobalRankings } from "../shared/list-global-rankings";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/get-ordered-global-ranking";
import type { Schema } from "../../data/resource";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

type Handler = Schema["getOrderedGlobalRanking"]["functionHandler"];
export const handler = (async (event: {
  identity?: unknown;
  arguments: Parameters<Handler>[0]["arguments"];
}) => {
  const identity = event.identity;
  if (
    !identity ||
    typeof identity !== "object" ||
    !("sub" in identity) ||
    typeof identity.sub !== "string" ||
    !identity.sub
  ) {
    throw new Error("Unauthorized");
  }

  const { page, byDelta, descending } = event.arguments;
  const paged = page !== undefined && page !== null;
  if (paged && (typeof page !== "number" || !Number.isSafeInteger(page) || page < 0)) {
    throw new Error("Invalid ranking page.");
  }
  const rankings = await listGlobalRankings(client);

  rankings.sort(
    (left, right) => left.ranking - right.ranking || left.teamId.localeCompare(right.teamId),
  );
  // Page before fetching names. The compact ranking index supports both
  // numerical sorts and an exact page count even after a club leaves.
  let selected = rankings;
  let pageCount = 1;
  if (paged) {
    const podium = rankings.filter((row) => row.ranking <= 3);
    const rest = rankings.filter((row) => row.ranking > 3);
    if (podium.length > 3) {
      throw new Error("Please reload the ranking after the standings update.");
    }
    const direction = descending ? -1 : 1;
    rest.sort(
      (a, b) =>
        direction * (byDelta ? a.delta - b.delta : a.ranking - b.ranking) || a.ranking - b.ranking,
    );
    const pageSize = 25 - podium.length;
    pageCount = Math.max(1, Math.ceil(rest.length / pageSize));
    const offset = Math.min(page, pageCount - 1) * pageSize;
    selected = [...podium, ...rest.slice(offset, offset + pageSize)];
  }
  const teamNameById = new Map<string, string>();
  const profileIds = [...new Set(selected.map((row) => row.teamId))];
  const lookupChunkSize = 25;
  for (let offset = 0; offset < profileIds.length; offset += lookupChunkSize) {
    const chunk = profileIds.slice(offset, offset + lookupChunkSize);
    const profiles = await Promise.all(
      chunk.map(async (id) => {
        const { data, errors } = await client.models.ManagerProfile.get(
          { id },
          { selectionSet: ["teamName"] },
        );
        if (errors?.length) {
          throw new Error(errors[0]?.message ?? "Could not load ranked team names.");
        }
        return data && typeof data.teamName === "string" ? ([id, data.teamName] as const) : null;
      }),
    );
    for (const profile of profiles) {
      if (profile) {
        teamNameById.set(profile[0], profile[1]);
      }
    }
  }

  const rows = selected.map(({ teamId, ranking, delta }) => ({
    teamName: teamNameById.get(teamId) ?? "Unknown team",
    ranking,
    delta,
  }));
  // Preserve old clients and allow a single cached snapshot for name search and sorting.
  return paged ? { rows, pageCount } : rows;
}) satisfies Handler;
