import type { generateClient } from "aws-amplify/data";
import type { Schema } from "../../data/resource";
import { readMatchOwners } from "../shared/match-owners";

type Client = ReturnType<typeof generateClient<Schema>>;
type Match = Schema["Match"]["type"];

export function participantFailure(cause?: unknown) {
  return new Error("Could not verify the match participants.", { cause });
}

export type IdentifiedMatch = Match & {
  homeTeamId: string;
  awayTeamId: string;
  homeTeamName: string;
  awayTeamName: string;
};

// Check both sides before either club's settlement is invoked.
export function verifyFixtureTeams(match: Match): asserts match is IdentifiedMatch {
  if (
    typeof match.homeTeamId !== "string" ||
    !match.homeTeamId ||
    typeof match.awayTeamId !== "string" ||
    !match.awayTeamId ||
    match.homeTeamId === match.awayTeamId ||
    typeof match.homeTeamName !== "string" ||
    typeof match.awayTeamName !== "string" ||
    [match.homeIsBot, match.awayIsBot].some(
      (bot) => bot !== null && bot !== undefined && typeof bot !== "boolean",
    )
  ) {
    throw participantFailure();
  }
}

// A fixture's bot flag describes control. Clubs awaiting deletion still have
// a manager, a real squad, a private history and a reservation to release.
async function participant(client: Client, match: IdentifiedMatch, home: boolean) {
  const id = home ? match.homeTeamId : match.awayTeamId;
  const name = home ? match.homeTeamName : match.awayTeamName;
  const bot = home ? match.homeIsBot : match.awayIsBot;
  const { data: profile, errors } = await client.models.ManagerProfile.get(
    { id },
    {
      selectionSet: [
        "id",
        "owner",
        "isSquadInitialized",
        "deletionDate",
        "deletionStartedAt",
        "jerseyColor",
        "shortsColor",
        "division",
        "scrumCohesion",
        "lineoutSynchronisation",
        "halfbackLink",
        "defensiveLineChemistry",
        "setPieceRoutines",
        "phasePlayStructure",
      ],
    },
  );
  if (errors?.length) {
    throw participantFailure(errors);
  }
  if (!profile) {
    // Both ad hoc slots are reserved against manager profiles. Only a
    // scheduled bot can use a generated roster, verified before kick-off.
    if (!bot || (match.competitionType !== "league" && match.competitionType !== "cup")) {
      throw participantFailure();
    }
    return {
      id,
      name,
      profile: null,
      owner: null,
      isBot: true,
      rosterSource: "generated" as const,
    };
  }
  if (
    profile.id !== id ||
    typeof profile.owner !== "string" ||
    !profile.owner.trim() ||
    profile.isSquadInitialized !== true ||
    profile.deletionStartedAt
  ) {
    throw participantFailure();
  }
  return {
    id,
    name,
    profile,
    owner: profile.owner,
    isBot: Boolean(bot || profile.deletionDate),
    rosterSource: "club" as const,
  };
}

export type Participant = Awaited<ReturnType<typeof participant>>;

export async function loadParticipants(client: Client, match: IdentifiedMatch) {
  const sides = await Promise.all([
    participant(client, match, true),
    participant(client, match, false),
  ]).catch((error: unknown) => {
    throw participantFailure(error);
  });
  const clubs = sides.filter((side) => side.rosterSource === "club");
  const accountTeamIds = clubs.map((club) => club.id);
  const owners = await readMatchOwners(accountTeamIds);
  for (const [i, club] of clubs.entries()) {
    // AppSync can project either component of a combined owner. Only the
    // stored owner may be used for a notification or a subscription.
    const stored = owners[i];
    if (club.owner !== stored && club.owner !== club.id && stored !== club.id + "::" + club.owner) {
      throw participantFailure();
    }
  }
  return { sides, accountTeamIds, owners };
}

interface SavedSide {
  teamId: string;
  isBot: boolean;
  rosterSource?: Participant["rosterSource"];
}

// Preserve kick-off control even if a manager scheduled or cancelled deletion
// while a worker was restarting. Current command authorization is independent.
export async function verifyKickoff(
  client: Client,
  sides: ReadonlyArray<Participant>,
  initial?: Array<SavedSide>,
  current?: Array<SavedSide>,
) {
  for (const teams of [initial, current]) {
    if (
      teams &&
      (teams.length !== 2 ||
        sides.some(
          (side, i) =>
            side.id !== teams[i]?.teamId ||
            (teams[i].rosterSource !== undefined && teams[i].rosterSource !== side.rosterSource),
        ))
    ) {
      throw participantFailure();
    }
  }
  for (const [i, side] of sides.entries()) {
    const original = initial?.[i];
    const checkpoint = current?.[i];
    const control = original?.isBot ?? checkpoint?.isBot ?? side.isBot;
    if (typeof control !== "boolean" || (!control && !side.profile)) {
      throw participantFailure();
    }
    // Older sessions did not distinguish a real club on autopilot from
    // a generated team. Require positive evidence before omitting history.
    if (!side.profile && !(original?.rosterSource ?? checkpoint?.rosterSource)) {
      const result = await client.models.BotTeam.get({ id: side.id }, { selectionSet: ["id"] });
      if (result.errors?.length || result.data?.id !== side.id) {
        throw participantFailure(result.errors);
      }
    }
    if (checkpoint) {
      checkpoint.isBot = control;
    }
  }
}
