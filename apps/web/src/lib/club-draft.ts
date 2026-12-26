import {
  ClubDraftSchema,
  ClubDraftValuesSchema,
  DEFAULT_KIT_COLOR,
  DEFAULT_MATCH_TIME_GMT,
} from "@rugbyteam-manager/schemas";
import type { ClubDraftValues } from "@rugbyteam-manager/schemas";
import { z } from "zod";
import { loadAmplifyDataClient } from "./load-amplify-data-client";
import { readDraft, saveDraft } from "./onboarding-draft";
import { createDraftWriter } from "./squad-draft";

const defaults: ClubDraftValues = {
  alias: "",
  teamName: "",
  nationality: "NL",
  preferredLanguage: "en",
  kickoff: DEFAULT_MATCH_TIME_GMT,
  jerseyColor: DEFAULT_KIT_COLOR,
  shortsColor: DEFAULT_KIT_COLOR,
};
const legacyDraft = ClubDraftValuesSchema.extend({
  jerseyColor: ClubDraftValuesSchema.shape.jerseyColor.default(DEFAULT_KIT_COLOR),
  shortsColor: ClubDraftValuesSchema.shape.shortsColor.default(DEFAULT_KIT_COLOR),
});
const pendingDraft = z.object({
  base: z.string().nullable(),
  inFlight: z.string().nullable(),
  next: ClubDraftSchema,
});

function snapshot(values: ClubDraftValues) {
  const revision = crypto.getRandomValues(new Uint32Array(4)).join("-");
  return ClubDraftSchema.parse({ revision, values });
}

function parse(raw: string) {
  return ClubDraftSchema.parse(JSON.parse(raw));
}

export async function fetchClubDraft(managerProfileId: string) {
  const client = await loadAmplifyDataClient();
  const result = await client.queries.getClubDraft({ managerProfileId });
  if (result.errors?.length || typeof result.data !== "string") {
    throw new Error("Could not load your club draft.", { cause: result });
  }
  if (result.data === "null") {
    return null;
  }
  parse(result.data);
  return result.data;
}

export function createClubDraft(id: string, remote: string | null) {
  const key = "rugby:club:" + id;
  const server = remote === null ? null : parse(remote);
  const local = readDraft(key, pendingDraft);
  const legacy = remote === null ? readDraft(key, legacyDraft) : undefined;
  // A pre-upgrade tab saved defaults even if nobody touched the form.
  // Never publish that empty copy or replay an edit over a newer server revision.
  let resume;
  if (local && (local.base === remote || (remote !== null && local.inFlight === remote))) {
    resume = local.next;
  } else if (legacy && JSON.stringify(legacy) !== JSON.stringify(defaults)) {
    resume = snapshot(legacy);
  }
  const values = resume?.values ?? server?.values ?? defaults;
  let latest = resume ?? server;
  let inFlight: string | null = null;
  let complete = false;

  function cache(base: string | null) {
    saveDraft(key, { base, inFlight, next: latest });
  }

  const writer = createDraftWriter(id, remote, async (managerProfileId, previous, nextDraft) => {
    if (!nextDraft) {
      throw new Error("Missing club draft.");
    }
    inFlight = nextDraft;
    cache(previous);
    const client = await loadAmplifyDataClient();
    const result = await client.mutations.saveClubDraft({
      managerProfileId,
      expectedDraft: previous ?? "null",
      nextDraft,
    });
    if (result.errors?.length || result.data !== true) {
      throw new Error("Unable to save club draft.", { cause: result });
    }
    inFlight = null;
    // Do not remove a newer local edit made while this write was in flight.
    const cached = readDraft(key, pendingDraft);
    if (cached?.next.revision === latest?.revision) {
      if (nextDraft === JSON.stringify(latest)) {
        saveDraft(key, null);
      } else {
        cache(nextDraft);
      }
    }
  });
  if (resume) {
    writer.stage(JSON.stringify(resume));
  }

  return {
    values,
    saved: Boolean(server),
    resume: Boolean(resume),
    stage(next: ClubDraftValues) {
      if (complete || JSON.stringify(next) === JSON.stringify(latest?.values ?? defaults)) {
        return false;
      }
      latest = snapshot(next);
      cache(writer.acknowledged());
      writer.stage(JSON.stringify(latest));
      return true;
    },
    flush: () => writer.flush(),
    async beforeRegistration(next: ClubDraftValues) {
      this.stage(next);
      await writer.flush();
      return writer.acknowledged() ?? "null";
    },
    finish() {
      complete = true;
      saveDraft(key, null);
    },
  };
}
