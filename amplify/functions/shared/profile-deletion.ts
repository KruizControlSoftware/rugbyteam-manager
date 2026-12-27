import { z } from "zod";
import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { aliasKey } from "./manager-alias";

type Client = ReturnType<typeof generateClient<Schema>>;
const stale = "The deletion request was updated elsewhere. Please reload.";
const expected = z.object({
  managerProfileId: z.string().min(1),
  expectedCreatedAt: z.string().min(1),
  expectedRevision: z.int().min(0).max(2_147_483_646),
});
const schedule = expected.extend({ confirmationAlias: z.string().trim().min(1) });
const undo = expected.extend({ expectedDate: z.iso.date() });

const changeDeletion = `
  mutation ChangeProfileDeletion(
    $input: UpdateManagerProfileInput!
    $condition: ModelManagerProfileConditionInput!
  ) {
    updateManagerProfile(input: $input, condition: $condition) {
      id
      deletionRevision
      deletionDate
    }
  }
`;

function nextDeletionDate() {
  const end = new Date(Date.now() + 32 * 86_400_000);
  return new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 1))
    .toISOString()
    .slice(0, 10);
}

// Both transitions advance the same counter. Never substitute a later read's
// revision for the one the manager actually confirmed, even for the same date.
export async function changeProfileDeletion(
  client: Client,
  event: { identity?: unknown; arguments: unknown },
  action: "schedule" | "undo",
) {
  const caller = z.object({ sub: z.string().min(1) }).safeParse(event.identity);
  if (!caller.success) {
    throw new Error("Unauthorized");
  }
  const input = (action === "schedule" ? schedule : undo).safeParse(event.arguments);
  if (!input.success) {
    throw new Error(stale);
  }
  const { managerProfileId: id, expectedCreatedAt, expectedRevision } = input.data;
  const { data: profile, errors } = await client.models.ManagerProfile.get(
    { id },
    {
      selectionSet: [
        "id",
        "owner",
        "createdAt",
        "alias",
        "deletionRevision",
        "deletionDate",
        "orphanedAt",
        "deletionStartedAt",
      ],
    },
  );
  if (errors?.length) {
    throw new Error("Please reload to check the deletion status.", { cause: { errors } });
  }
  const { sub } = caller.data;
  if (
    !profile ||
    typeof profile.owner !== "string" ||
    !(profile.owner === sub || profile.owner.startsWith(sub + "::"))
  ) {
    throw new Error("Manager profile unavailable. Please reload.");
  }
  const currentDate = "expectedDate" in input.data ? input.data.expectedDate : null;
  if (
    typeof profile.alias !== "string" ||
    profile.createdAt !== expectedCreatedAt ||
    (profile.deletionRevision ?? 0) !== expectedRevision ||
    (profile.deletionDate ?? null) !== currentDate ||
    profile.deletionStartedAt ||
    profile.orphanedAt ||
    ("confirmationAlias" in input.data &&
      aliasKey(profile.alias) !== aliasKey(input.data.confirmationAlias))
  ) {
    throw new Error(stale);
  }

  const deletionDate = action === "schedule" ? nextDeletionDate() : null;
  const deletionRevision = expectedRevision + 1;
  const revisionCondition = { deletionRevision: { eq: expectedRevision } };
  // The permanent cleanup claim and Undo both require an unclaimed profile.
  // Check creation time too, since the same login can later found another club.
  let result;
  try {
    result = await client.graphql({
      query: changeDeletion,
      variables: {
        input: { id, deletionDate, deletionRevision },
        condition: {
          and: [
            { owner: { eq: profile.owner } },
            { createdAt: { eq: expectedCreatedAt } },
            { deletionStartedAt: { attributeExists: false } },
            { orphanedAt: { attributeExists: false } },
            expectedRevision === 0
              ? {
                  or: [
                    { deletionRevision: { attributeExists: false } },
                    { deletionRevision: { attributeType: "_null" } },
                    revisionCondition,
                  ],
                }
              : revisionCondition,
            ...(currentDate === null
              ? [{ alias: { eq: profile.alias } }, { deletionDate: { attributeExists: false } }]
              : [{ deletionDate: { eq: currentDate } }]),
          ],
        },
      },
    });
  } catch (error) {
    throw new Error("Please reload to verify the deletion status.", { cause: error });
  }
  if ("errors" in result && result.errors?.length) {
    const conflict = result.errors.some((e) =>
      /ConditionalCheckFailed|conditional request failed/i.test(e.message),
    );
    throw new Error(conflict ? stale : "Please reload to verify the deletion status.", {
      cause: result,
    });
  }
  // An ambiguous response needs a fresh read by the UI, never a repeated write.
  const saved = z
    .object({
      data: z.object({
        updateManagerProfile: z.object({
          id: z.literal(id),
          deletionRevision: z.literal(deletionRevision),
          deletionDate: z.literal(deletionDate),
        }),
      }),
    })
    .safeParse(result);
  if (!saved.success) {
    throw new Error("Please reload to verify the deletion status.");
  }
  return deletionDate;
}
