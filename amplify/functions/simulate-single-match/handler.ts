import { updateMatchMentors } from "./mentors";
import { latestTactics, LIVE_MATCH_WINDOW_MS } from "@rugbyteam-manager/schemas/match-tactics";
import type { SavedTactic } from "@rugbyteam-manager/schemas/match-tactics";
import { savedTactic } from "../shared/match-tactics";
import { Amplify } from "aws-amplify";
import type { GraphQLQuery } from "aws-amplify/api";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { DynamoDBClient, TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import type { TransactWriteItemsCommandInput } from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import {
  INVALID_FRIENDLY_SLOTS,
  isFriendlySlot,
  isFriendlyWeek,
  readFriendlyClaims,
} from "../shared/friendly-allowance";
import { isHigherRank } from "../shared/challenge-rankings";
import { saveMatchHistory } from "../shared/match-history";
import { requireScore } from "../shared/competition-job";
import { completeMatch } from "../shared/match-admission";
import {
  isEarlyMatch,
  isHumanParticipant,
  isLateAdHocMatch,
  POST_MATCH_RETRY_ERROR,
} from "../shared/match-settlement";
import { readPublishedLineup } from "../shared/lineup-snapshot";
import { attendedAtKickoff } from "../shared/match-attendance";
import { read } from "../shared/onboarding-store";
import { lineupPlayer } from "../shared/lineup-player";
import { listAllPages } from "../shared/list-all-pages";
import {
  effectiveMatchLineup,
  hasStartingXV,
  matchKit,
  MAX_ACTIVE_PLAYERS,
  STARTING_POSITIONS,
  getGmtWeekStartDate,
} from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/simulate-single-match";
import type { Schema } from "../../data/resource";
import {
  loadParticipants,
  participantFailure,
  verifyFixtureTeams,
  verifyKickoff,
} from "./participants";
import type { IdentifiedMatch, Participant } from "./participants";
import { withEngineLease, workerFailure } from "./engine-lease";
import { finishCommands } from "./command-close";
import { createMatchCommandInbox } from "./command-inbox";
import type { MatchCommandEnvelope } from "./command-inbox";

declare const process: { env: Record<string, string | undefined> };

// Configure inside the retry boundary. Cache a successful client only, so a
// failed cold start cannot leave a rejected promise on a warm invocation.
let client: ReturnType<typeof generateClient<Schema>>;
const lambdaClient = new LambdaClient({});
const dynamoClient = new DynamoDBClient({});

interface MatchEvent {
  matchId?: unknown;
  finalizeOnly?: boolean;
  arguments?: { matchId?: unknown };
}

function extractMatchId(event: MatchEvent): string {
  if (typeof event.matchId === "string" && event.matchId.length > 0) {
    return event.matchId;
  }
  if (typeof event.arguments?.matchId === "string" && event.arguments.matchId.length > 0) {
    return event.arguments.matchId;
  }
  throw new Error("matchId is required.");
}

function monthExpiryEpoch(month: string): number {
  const [yearText, monthText] = month.split("-");
  return Math.floor(Date.UTC(Number(yearText), Number(monthText), 1) / 1000);
}

const SAVE_PROGRESS = /* GraphQL */ `
  mutation SaveMatchProgress(
    $input: UpdateMatchSessionInput!
    $condition: ModelMatchSessionConditionInput!
  ) {
    updateMatchSession(input: $input, condition: $condition) {
      id
    }
  }
`;

// A delayed write from an interrupted invocation must never roll back a
// successor's checkpoint, reopen a finished session or undo a substitution.
async function saveProgress(
  token: string,
  input: {
    id: string;
    currentStateJson: string;
    homeTries?: number;
    awayTries?: number;
    eventSequence?: number;
    expiresAt?: number;
  },
) {
  const result = await client.graphql<GraphQLQuery<{ updateMatchSession?: { id: string } }>>({
    query: SAVE_PROGRESS,
    variables: {
      input,
      condition: { status: { eq: "live" }, engineLeaseToken: { eq: token } },
    },
  });
  if (result.errors?.length || result.data?.updateMatchSession?.id !== input.id) {
    throw new Error(result.errors?.[0]?.message ?? "Could not checkpoint match progress.");
  }
}

type StoredJsonValue = string | number | boolean | null | object;

function parseStoredJson(value: unknown): StoredJsonValue | undefined {
  if (typeof value !== "string") {
    return value === null ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      typeof value === "object"
      ? value
      : undefined;
  }
  try {
    const parsed: unknown = JSON.parse(value) as unknown;
    return parsed === null ||
      typeof parsed === "number" ||
      typeof parsed === "boolean" ||
      typeof parsed === "object" ||
      typeof parsed === "string"
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

function deterministicTryWinners(matchId: string, homeTeamId: string, awayTeamId: string) {
  let state = 2_166_136_261;
  for (const char of matchId) {
    state ^= char.charCodeAt(0);
    state = Math.imul(state, 16_777_619) >>> 0;
  }
  return Array.from({ length: 3 }, () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % 2 === 0 ? homeTeamId : awayTeamId;
  });
}

function evaluateTriggersPlaceholder() {
  // TODO, engine step 12: evaluate this team's configured triggers against the
  // authoritative field/player state and apply resulting tactics/positions.
  // Run configured triggers for both attended and unattended teams. Opening
  // or closing a viewer must never suspend triggers or clear managerStrategy.
  // Trigger storage and command authorization exist; trigger semantics do not.
}

interface Substitution {
  version: string;
  outgoing: string;
  incoming: string;
  applied: boolean;
}

function swapPlayers(team: MatchTeamState, outId: string, inId: string) {
  const outgoing = team.players.find((player) => player.playerId === outId);
  const incoming = team.players.find((player) => player.playerId === inId);
  if (!outgoing || !incoming || !outgoing.position.onField || incoming.position.onField) {
    return false;
  }
  const position = outgoing.position;
  const slot = outgoing.lineupSlot;
  outgoing.position = incoming.position;
  outgoing.lineupSlot = incoming.lineupSlot;
  incoming.position = position;
  incoming.lineupSlot = slot;
  updateMatchMentors(team.players);
  return true;
}

function applySubstitution(team: MatchTeamState, command: MatchCommandEnvelope) {
  const payload = parseStoredJson(command.payload);
  if (
    !payload ||
    typeof payload !== "object" ||
    !("outPlayerId" in payload) ||
    !("inPlayerId" in payload) ||
    typeof payload.outPlayerId !== "string" ||
    typeof payload.inPlayerId !== "string" ||
    payload.outPlayerId === payload.inPlayerId
  ) {
    return;
  }
  const { outPlayerId, inPlayerId } = payload;
  if (
    ![outPlayerId, inPlayerId].every((id) =>
      team.players.some((p) => p.playerId === id && p.status === "active"),
    )
  ) {
    return;
  }

  // A later substitution may depend on the missing one. Rewind only the
  // affected swaps, then apply that suffix in recorded order. Keep failed
  // attempts too, since an earlier swap can make a later one possible.
  const history = (team.substitutions ??= []);
  let at = history.length;
  while (at > 0 && history[at - 1].version > command.version) {
    const swap = history[--at];
    if (swap.applied) {
      swapPlayers(team, swap.incoming, swap.outgoing);
    }
  }
  history.splice(at, 0, {
    version: command.version,
    outgoing: outPlayerId,
    incoming: inPlayerId,
    applied: false,
  });
  for (let i = at; i < history.length; i++) {
    const swap = history[i];
    swap.applied = swapPlayers(team, swap.outgoing, swap.incoming);
  }
}

// Checkpoints written before per-switch versions remember the applied IDs.
// Recover each missing version before a late, older row can overwrite it.
function recoverTacticVersions(
  state: MatchInitialState,
  commands: ReadonlyArray<MatchCommandEnvelope>,
  applied: ReadonlySet<string>,
) {
  let changed = false;
  for (const team of state.teams) {
    for (const setting of team.managerStrategy ?? []) {
      if (setting.version) {
        continue;
      }
      for (let index = commands.length - 1; index >= 0; index--) {
        const command = commands[index];
        if (
          command.managerProfileId === team.teamId &&
          command.commandType === "strategy" &&
          applied.has(command.id) &&
          savedTactic(command.payload, command.version)?.switchId === setting.switchId
        ) {
          setting.version = command.version;
          changed = true;
          break;
        }
      }
    }
  }
  return changed;
}

async function applyPending(
  commands: Array<MatchCommandEnvelope>,
  state: MatchInitialState,
  token: string,
) {
  if (!commands.length) {
    return;
  }
  const applied = new Set(state.appliedCommandIds);
  let changed = recoverTacticVersions(state, commands, applied);
  for (const command of commands) {
    if (applied.has(command.id)) {
      continue;
    }
    const team = state.teams.find((candidate) => candidate.teamId === command.managerProfileId);
    if (!team || team.isBot) {
      continue;
    }
    applied.add(command.id);
    state.appliedCommandIds.push(command.id);
    changed = true;
    if (command.commandType === "strategy") {
      const setting = savedTactic(command.payload, command.version);
      if (setting) {
        team.managerStrategy = latestTactics(team.managerStrategy, [setting]);
      }
    } else if (command.commandType === "replacement") {
      applySubstitution(team, command);
    } else if (command.commandType === "trigger") {
      evaluateTriggersPlaceholder();
    }
  }
  if (changed) {
    await saveProgress(token, { id: state.matchId, currentStateJson: JSON.stringify(state) });
  }
}

async function listenUntil(
  commandInbox: ReturnType<typeof createMatchCommandInbox>,
  targetMs: number,
  state: MatchInitialState,
  token: string,
) {
  while (Date.now() < targetMs) {
    await applyPending(commandInbox.drain(), state, token);
    await commandInbox.waitUntil(targetMs);
  }
  await applyPending(commandInbox.drain(), state, token);
}

interface MatchEventPayload {
  matchId?: string;
  startedAtIso?: string;
  durationSeconds?: number;
  tryNumber?: number;
  teamId?: string;
  teamName?: string;
  homeTries?: number;
  awayTries?: number;
  homeScore?: number;
  awayScore?: number;
  minute?: number;
  completedAtIso?: string;
  homeTeamName?: string;
  awayTeamName?: string;
}

interface MatchPlayerState {
  playerId: string;
  name: string;
  status: string;
  positionGroup: string;
  lineupSlot: number | null;
  age?: number;
  attributes: { discipline?: unknown; composure?: unknown };
  position: { x: number; y: number; onField: boolean };
}

interface MatchTeamState {
  vacanciesAtKickoff?: boolean;
  teamId: string;
  teamName: string;
  isBot: boolean;
  rosterSource?: Participant["rosterSource"];
  jerseyColor: string;
  shortsColor: string;
  division: number;
  chemistry: object;
  managerStrategy: Array<SavedTactic>;
  substitutions?: Array<Substitution>;
  players: Array<MatchPlayerState>;
}

interface MatchInitialState {
  matchId: string;
  field: { length: number; width: number; unit: string };
  ball: { x: number; y: number; carrierTeamId: string | null };
  clockSeconds: number;
  teams: Array<MatchTeamState>;
  appliedCommandIds: Array<string>;
}

function safeId(value: string) {
  return encodeURIComponent(value).replaceAll("%", "_");
}

function parseCurrentMatchState(raw: unknown, matchId: string): MatchInitialState | undefined {
  const parsed = parseStoredJson(raw);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("matchId" in parsed) ||
    parsed.matchId !== matchId ||
    !("teams" in parsed) ||
    !Array.isArray(parsed.teams) ||
    !("appliedCommandIds" in parsed) ||
    !Array.isArray(parsed.appliedCommandIds)
  ) {
    return undefined;
  }
  // MatchSession is backend-only and this JSON was written by this worker.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return parsed as MatchInitialState;
}

async function getOrCreateSession(
  matchId: string,
  startedAtIso: string,
  winners: Array<string>,
  buildInitialState: () => Promise<MatchInitialState>,
) {
  const { data: current, errors } = await client.models.MatchSession.get({ id: matchId });
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load match session.");
  }
  if (current) {
    return current;
  }

  const initialState = await buildInitialState();
  const snapshot = JSON.stringify(initialState);
  // Both the original and the current snapshot live on this item. Reserve
  // 24 KiB for non-command fields, switch versions and end-of-game updates.
  // Split the remaining space so neither side can exhaust the other's share.
  const perSide = Math.max(0, (400 - 24) * 512 - Buffer.byteLength(snapshot));
  const result = await client.models.MatchSession.create({
    id: matchId,
    matchId,
    status: "live",
    startedAtIso,
    seed: winners.reduce((seed, winner) => seed + winner.length, 0),
    initialStateJson: snapshot,
    currentStateJson: snapshot,
    homeCommandBytesLeft: initialState.teams[0].isBot ? 0 : perSide,
    awayCommandBytesLeft: initialState.teams[1].isBot ? 0 : perSide,
    homeTries: 0,
    awayTries: 0,
    eventSequence: 0,
    tryWinnersJson: JSON.stringify(winners),
    expiresAt: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 35,
  });
  if (!result.errors?.length && result.data) {
    return result.data;
  }
  const recovered = await client.models.MatchSession.get({ id: matchId });
  if (recovered.errors?.length || !recovered.data) {
    throw new Error(result.errors?.[0]?.message ?? "Could not create match session.");
  }
  return recovered.data;
}

const STARTER_COORDINATES: ReadonlyArray<readonly [number, number]> = [
  [34, 20],
  [36, 35],
  [34, 50],
  [40, 27],
  [40, 43],
  [45, 19],
  [46, 35],
  [45, 51],
  [50, 35],
  [56, 35],
  [64, 18],
  [59, 29],
  [59, 41],
  [64, 52],
  [70, 35],
];

interface MatchPlayerSnapshot {
  age?: number;
  id: unknown;
  name: unknown;
  status: unknown;
  positionGroup: unknown;
  lineupSlot: unknown;
  templatePosition: number | null;
  constitution: unknown;
  height: unknown;
  strength: unknown;
  speed: unknown;
  agility: unknown;
  stamina: unknown;
  handling: unknown;
  tackling: unknown;
  rucking: unknown;
  kicking: unknown;
  vision: unknown;
  composure: unknown;
  discipline: unknown;
  aggression: unknown;
  energy: unknown;
  morale: unknown;
  managerAttunement: unknown;
  playerSynergies: unknown;
}

interface MatchPlayerSource {
  age?: unknown;
  slot?: unknown;
  id?: unknown;
  name?: unknown;
  status?: unknown;
  positionGroup?: unknown;
  lineupSlot?: unknown;
  templatePosition?: unknown;
  templateApplied?: unknown;
  constitution?: unknown;
  height?: unknown;
  strength?: unknown;
  speed?: unknown;
  agility?: unknown;
  stamina?: unknown;
  handling?: unknown;
  tackling?: unknown;
  rucking?: unknown;
  kicking?: unknown;
  vision?: unknown;
  composure?: unknown;
  discipline?: unknown;
  aggression?: unknown;
  energy?: unknown;
  morale?: unknown;
  managerAttunement?: unknown;
  playerSynergies?: unknown;
}

// The bot roster arrives as JSON while human players arrive as Amplify objects;
// read only the explicit allowlisted fields into a new snapshot at this boundary.
function isMatchPlayerSource(value: unknown): value is MatchPlayerSource {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPlayerSnapshot(player: MatchPlayerSource): MatchPlayerSnapshot {
  return {
    id: player.id,
    age: typeof player.age === "number" ? player.age : undefined,
    name: player.name,
    status: player.status,
    positionGroup: player.positionGroup,
    lineupSlot: player.lineupSlot,
    templatePosition:
      player.templateApplied !== false && typeof player.templatePosition === "number"
        ? player.templatePosition
        : null,
    constitution: player.constitution,
    height: player.height,
    strength: player.strength,
    speed: player.speed,
    agility: player.agility,
    stamina: player.stamina,
    handling: player.handling,
    tackling: player.tackling,
    rucking: player.rucking,
    kicking: player.kicking,
    vision: player.vision,
    composure: player.composure,
    discipline: player.discipline,
    aggression: player.aggression,
    energy: player.energy,
    morale: player.morale,
    managerAttunement: player.managerAttunement,
    playerSynergies: player.playerSynergies,
  };
}

async function loadBotRoster(teamId: string): Promise<Array<MatchPlayerSnapshot>> {
  const { data: bot, errors } = await client.models.BotTeam.get({ id: teamId }).catch(
    (error: unknown) => {
      throw participantFailure(error);
    },
  );
  if (errors?.length || bot?.id !== teamId) {
    throw participantFailure(errors);
  }
  const rows = parseStoredJson(bot.roster);
  if (!Array.isArray(rows) || rows.length !== MAX_ACTIVE_PLAYERS) {
    throw new Error("Incomplete bot roster.");
  }

  // BotTeam stores the original slot, without a Player record. Use that
  // immutable slot for identity, never the array index or current field position.
  const slots = new Set<number>();
  const ids = new Set<string>();
  return rows.map((row: unknown) => {
    if (!isMatchPlayerSource(row)) {
      throw new Error("Invalid bot roster entry.");
    }
    const slot = row.lineupSlot ?? row.slot;
    if (
      typeof slot !== "number" ||
      !Number.isInteger(slot) ||
      slot < 1 ||
      slot > MAX_ACTIVE_PLAYERS ||
      slots.has(slot)
    ) {
      throw new Error("Invalid or duplicate bot roster slot.");
    }
    const id = typeof row.id === "string" && row.id.trim() ? row.id : `bot:${teamId}:${slot}`;
    if (ids.has(id)) {
      throw new Error("Duplicate bot roster identity.");
    }
    slots.add(slot);
    ids.add(id);
    return { ...readPlayerSnapshot(row), id, lineupSlot: slot };
  });
}

function placePlayer(slot: number, homeSide: boolean) {
  if (slot >= 1 && slot <= 15) {
    const [homeX, y] = STARTER_COORDINATES[slot - 1] ?? [50, 35];
    // Mirroring the centre spot would put both scrum-halves on the ball.
    const x = homeX === 50 ? 49 : homeX;
    return { x: homeSide ? x : 100 - x, y, onField: true };
  }
  // An attended, incomplete side may have more than ten off-field players.
  const benchIndex = slot - 16;
  return {
    x: homeSide ? 3 : 97,
    y: 15 + (benchIndex % 10) * 4 + Math.floor(benchIndex / 10),
    onField: false,
  };
}

async function listHumanPlayers(managerProfileId: string, match: IdentifiedMatch, isBot: boolean) {
  const { players } = await readPublishedLineup(managerProfileId, () =>
    listAllPages(
      (nextToken) =>
        client.models.Player.listPlayersByManagerProfileId({
          managerProfileId,
          limit: 100,
          nextToken,
        }),
      "Could not load the complete match roster.",
    ),
  );
  // Only scheduled games have a pre-kick-off Watch window. An instant
  // challenge or friendly starts before its viewer can open the window.
  const eligible = players.map(lineupPlayer).filter((player) => player.status === "active");
  const leaveVacancies =
    !isBot &&
    !hasStartingXV(eligible) &&
    (match.competitionType === "league" || match.competitionType === "cup") &&
    (await attendedAtKickoff(match, managerProfileId, String(match.liveStartedAtIso ?? "")));
  if (leaveVacancies) {
    return { roster: eligible.map((player) => readPlayerSnapshot(player.row)), leaveVacancies };
  }
  // Only the session owns temporary replacements. Recovery reuses this snapshot.
  const roster = effectiveMatchLineup(eligible).map(({ player, lineupSlot }) => ({
    ...readPlayerSnapshot(player.row),
    lineupSlot,
  }));
  return { roster, leaveVacancies };
}

async function loadTeamSnapshot(
  { id: teamId, name: teamName, profile, isBot, rosterSource }: Participant,
  homeSide: boolean,
  match: IdentifiedMatch,
): Promise<MatchTeamState> {
  const { roster, leaveVacancies } = profile
    ? await listHumanPlayers(teamId, match, isBot)
    : { roster: await loadBotRoster(teamId), leaveVacancies: false };
  return {
    // A late viewer also needs the warning if there were too few eligible players.
    ...(!isBot &&
      (leaveVacancies || roster.length < STARTING_POSITIONS.length) && {
        vacanciesAtKickoff: true,
      }),
    teamId,
    teamName,
    rosterSource,
    isBot,
    ...matchKit(isBot, profile ?? undefined),
    division: Number(profile?.division ?? 1),
    chemistry: profile
      ? {
          scrumCohesion: profile.scrumCohesion,
          lineoutSynchronisation: profile.lineoutSynchronisation,
          halfbackLink: profile.halfbackLink,
          defensiveLineChemistry: profile.defensiveLineChemistry,
          setPieceRoutines: profile.setPieceRoutines,
          phasePlayStructure: profile.phasePlayStructure,
        }
      : {},
    // Future engine integration: load persisted manager focus/strategy/triggers here.
    // These are client-only today and must become server-owned match inputs.
    managerStrategy: [],
    players: placeRoster(roster, homeSide),
  };
}

function placeRoster(
  roster: Array<MatchPlayerSnapshot>,
  homeSide: boolean,
): Array<MatchPlayerState> {
  // Extra seats affect rendering only. Unassigned players keep their null slot.
  let nextSeat = MAX_ACTIVE_PLAYERS + 1;
  const players = roster.map((player) => {
    const slot = typeof player.lineupSlot === "number" ? player.lineupSlot : null;
    const position = placePlayer(slot ?? nextSeat++, homeSide);
    return {
      playerId: String(player.id ?? ""),
      age: player.age,
      name: String(player.name ?? "Player"),
      status: String(player.status ?? "active"),
      positionGroup: String(player.positionGroup ?? ""),
      lineupSlot: slot,
      attributes: {
        // Keep the original template with the player. Only the slot moves on
        // substitution or replay. Calculate Quality on demand from both.
        templatePosition: player.templatePosition,
        constitution: player.constitution,
        height: player.height,
        strength: player.strength,
        speed: player.speed,
        agility: player.agility,
        stamina: player.stamina,
        handling: player.handling,
        tackling: player.tackling,
        rucking: player.rucking,
        kicking: player.kicking,
        vision: player.vision,
        composure: player.composure,
        discipline: player.discipline,
        aggression: player.aggression,
        energy: player.energy,
        morale: player.morale,
        managerAttunement: player.managerAttunement,
        playerSynergies: parseStoredJson(player.playerSynergies),
      },
      position,
    };
  });
  updateMatchMentors(players);
  return players;
}

async function publishMatchEvent(
  matchId: string,
  sequence: number,
  eventType: string,
  payload: MatchEventPayload,
  owners: Array<string>,
  expiresAt: number,
): Promise<void> {
  if (owners.length === 0) {
    return;
  }
  const id = `event-${safeId(matchId)}-${String(sequence).padStart(3, "0")}`;
  const created = await client.models.MatchLiveEvent.create({
    id,
    matchId,
    sequence,
    eventType,
    payload: JSON.stringify(payload),
    owners,
    expiresAt,
  });
  if (created.errors?.length || !created.data) {
    const recovered = await client.models.MatchLiveEvent.get({ id });
    if (
      recovered.errors?.length ||
      recovered.data?.matchId !== matchId ||
      recovered.data.sequence !== sequence
    ) {
      throw new Error(created.errors?.[0]?.message ?? "Could not publish match event.");
    }
  }
}

const UPDATE_PROFILE = /* GraphQL */ `
  mutation FinalizeMatchProfile(
    $input: UpdateManagerProfileInput!
    $condition: ModelManagerProfileConditionInput
  ) {
    updateManagerProfile(input: $input, condition: $condition) {
      id
      dailyChallengeGmtDate
      dailyChallengeStatus
      friendlyMatchGmtWeek
      friendlyMatchClaimsJson
    }
  }
`;

/**
 * Challenge ranking movement is a match-settlement side effect. A challenge
 * winner trades rank with the opponent; a tie or loss leaves both positions
 * unchanged. The two ranking writes and the MatchSession idempotency marker are
 * committed atomically so an engine retry cannot apply the swap twice.
 */
async function settleChallengeRanking(match: Schema["Match"]["type"]) {
  if (match.competitionType !== "challenge") {
    return;
  }

  const challengerTeamId = String(match.initiatorTeamId ?? "");
  const homeTeamId = String(match.homeTeamId ?? "");
  const awayTeamId = String(match.awayTeamId ?? "");
  if (!challengerTeamId || !homeTeamId || !awayTeamId || homeTeamId === awayTeamId) {
    throw new Error("Challenge match is missing distinct teams or its challenger.");
  }
  const opponentTeamId =
    challengerTeamId === homeTeamId
      ? awayTeamId
      : challengerTeamId === awayTeamId
        ? homeTeamId
        : "";
  if (!opponentTeamId) {
    throw new Error("The challenge initiator is not a participant in this match.");
  }

  const { data: session, errors: sessionErrors } = await client.models.MatchSession.get({
    id: String(match.id),
  });
  if (sessionErrors?.length || !session) {
    throw new Error(
      sessionErrors?.[0]?.message ?? "Could not load challenge match settlement state.",
    );
  }
  if (session.challengeRankingSettledAtIso) {
    return;
  }

  const challengerWon =
    (challengerTeamId === homeTeamId && Number(match.homeScore) > Number(match.awayScore)) ||
    (challengerTeamId === awayTeamId && Number(match.awayScore) > Number(match.homeScore));
  const rankingTableName = process.env["GLOBAL_RANKING_TABLE_NAME"];
  const sessionTableName = process.env["MATCH_SESSION_TABLE_NAME"];
  if (!rankingTableName || !sessionTableName) {
    throw new Error("Challenge ranking settlement tables are not configured.");
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const nowIso = new Date().toISOString();
    const actions: NonNullable<TransactWriteItemsCommandInput["TransactItems"]> = [];

    let homeDelta = 0;
    if (challengerWon) {
      const [challenger, opponent] = await Promise.all([
        client.models.GlobalRanking.get({ id: challengerTeamId }),
        client.models.GlobalRanking.get({ id: opponentTeamId }),
      ]);
      if (challenger.errors?.length || opponent.errors?.length) {
        throw new Error(
          challenger.errors?.[0]?.message ??
            opponent.errors?.[0]?.message ??
            "Could not load challenge rankings.",
        );
      }
      const challengerRank = challenger.data?.ranking;
      const opponentRank = opponent.data?.ranking;
      if (
        typeof challengerRank !== "number" ||
        typeof opponentRank !== "number" ||
        !Number.isSafeInteger(challengerRank) ||
        challengerRank < 1 ||
        !Number.isSafeInteger(opponentRank) ||
        opponentRank < 1 ||
        challengerRank === opponentRank
      ) {
        throw new Error("Challenge teams do not have distinct global ranking positions.");
      }

      // A legacy claim or a changed ranking must never move a winning
      // challenger down. Record the settlement even when no swap is due.
      if (isHigherRank(opponentRank, challengerRank)) {
        homeDelta = (challengerTeamId === homeTeamId ? 1 : -1) * (challengerRank - opponentRank);
        actions.push(
          {
            Update: {
              TableName: rankingTableName,
              Key: { id: { S: challengerTeamId } },
              UpdateExpression: "SET #ranking = :newRank, #delta = :delta",
              ConditionExpression: "#ranking = :oldRank",
              ExpressionAttributeNames: { "#ranking": "ranking", "#delta": "delta" },
              ExpressionAttributeValues: {
                ":oldRank": { N: String(challengerRank) },
                ":newRank": { N: String(opponentRank) },
                ":delta": { N: String(challengerRank - opponentRank) },
              },
            },
          },
          {
            Update: {
              TableName: rankingTableName,
              Key: { id: { S: opponentTeamId } },
              UpdateExpression: "SET #ranking = :newRank, #delta = :delta",
              ConditionExpression: "#ranking = :oldRank",
              ExpressionAttributeNames: { "#ranking": "ranking", "#delta": "delta" },
              ExpressionAttributeValues: {
                ":oldRank": { N: String(opponentRank) },
                ":newRank": { N: String(challengerRank) },
                ":delta": { N: String(opponentRank - challengerRank) },
              },
            },
          },
        );
      }
    }

    actions.push({
      Update: {
        TableName: sessionTableName,
        Key: { id: { S: String(match.id) } },
        UpdateExpression: "SET #settledAt = :settledAt, challengeHomeDelta = :homeDelta",
        ConditionExpression: "attribute_exists(id) AND attribute_not_exists(#settledAt)",
        ExpressionAttributeNames: { "#settledAt": "challengeRankingSettledAtIso" },
        ExpressionAttributeValues: {
          ":settledAt": { S: nowIso },
          ":homeDelta": { N: String(homeDelta) },
        },
      },
    });

    try {
      await dynamoClient.send(new TransactWriteItemsCommand({ TransactItems: actions }));
      return;
    } catch (error) {
      // The response can be lost after DynamoDB commits. Read the marker before
      // retrying, and only recalculate rank positions after a confirmed conflict.
      const latestSession = await client.models.MatchSession.get({ id: String(match.id) });
      if (latestSession.errors?.length) {
        throw new Error(
          latestSession.errors[0]?.message ?? "Could not verify challenge settlement.",
          { cause: error },
        );
      }
      if (latestSession.data?.challengeRankingSettledAtIso) {
        return;
      }
      if (attempt === 4) {
        throw error;
      }
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 50 * (attempt + 1));
      });
    }
  }
}

async function finalizeAdHocClaim(match: Schema["Match"]["type"]) {
  const initiatorTeamId = String(match.initiatorTeamId ?? "");
  if (
    !initiatorTeamId ||
    (match.competitionType !== "friendly" && match.competitionType !== "challenge")
  ) {
    return;
  }
  const { data: profile, errors } = await client.models.ManagerProfile.get({ id: initiatorTeamId });
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not finalize match claim.");
  }
  if (!profile || profile.id !== initiatorTeamId) {
    throw participantFailure();
  }

  if (match.competitionType === "challenge") {
    if (
      profile.dailyChallengeGmtDate !== match.matchDateGmt ||
      profile.dailyChallengeStatus === "played"
    ) {
      return;
    }
    if (profile.dailyChallengeStatus !== "claimed") {
      throw new Error("The initiating challenge claim is no longer active.");
    }
    const result = await client.graphql({
      query: UPDATE_PROFILE,
      variables: {
        input: { id: initiatorTeamId, dailyChallengeStatus: "played" },
        condition: {
          and: [
            { dailyChallengeGmtDate: { eq: String(match.matchDateGmt) } },
            { dailyChallengeStatus: { eq: "claimed" } },
            { dailyChallengeOpponentTeamId: { eq: String(match.awayTeamId) } },
          ],
        },
      },
    });
    if ("errors" in result && result.errors?.length) {
      const latest = await client.models.ManagerProfile.get({ id: initiatorTeamId });
      if (latest.errors?.length || latest.data?.dailyChallengeStatus !== "played") {
        throw new Error(result.errors[0]?.message ?? "Could not mark challenge claim complete.");
      }
    }
    return;
  }

  const slot = match.initiatorFriendlySlot ?? null;
  const week = match.initiatorFriendlyWeek ?? null;
  if (slot === null && week === null) {
    return; // Legacy fixtures without weekly slots.
  }
  if (
    !isFriendlySlot(slot) ||
    (initiatorTeamId !== match.homeTeamId && initiatorTeamId !== match.awayTeamId) ||
    !isFriendlyWeek(week) ||
    typeof match.matchDateGmt !== "string" ||
    week !== getGmtWeekStartDate(new Date(match.matchDateGmt))
  ) {
    throw new Error(INVALID_FRIENDLY_SLOTS);
  }
  const opponentId = initiatorTeamId === match.homeTeamId ? match.awayTeamId : match.homeTeamId;
  let latest = profile;
  for (let attempt = 0; ; attempt++) {
    // A delayed result must never mark a newer week's same-numbered slot.
    if (latest.friendlyMatchGmtWeek !== week) {
      if (
        isFriendlyWeek(latest.friendlyMatchGmtWeek) &&
        latest.friendlyMatchGmtWeek > week &&
        latest.friendlyMatchGmtWeek <= getGmtWeekStartDate()
      ) {
        return;
      }
      throw new Error(INVALID_FRIENDLY_SLOTS);
    }
    const oldJson = latest.friendlyMatchClaimsJson;
    const claims = readFriendlyClaims(oldJson);
    const claim = claims[slot - 1];
    if (!claim || claim.opponentTeamId !== opponentId) {
      throw new Error("The initiating friendly claim is missing or has changed.");
    }
    if (claim.status === "played") {
      return;
    }
    if (attempt === 3) {
      throw new Error("Could not mark the friendly claim complete after concurrent updates.");
    }
    const nextClaims = claims.map((item) =>
      item.slot === slot ? { ...item, status: "played" } : item,
    );
    const result = await client.graphql({
      query: UPDATE_PROFILE,
      variables: {
        input: {
          id: initiatorTeamId,
          friendlyMatchGmtWeek: week,
          friendlyMatchClaimsJson: JSON.stringify(nextClaims),
        },
        condition: {
          and: [
            { friendlyMatchGmtWeek: { eq: week } },
            { friendlyMatchClaimsJson: { eq: oldJson } },
          ],
        },
      },
    });
    if (!("errors" in result) || !result.errors?.length) {
      return;
    }
    const recovered = await client.models.ManagerProfile.get({ id: initiatorTeamId });
    if (recovered.errors?.length || !recovered.data) {
      throw new Error(result.errors[0]?.message ?? "Could not recover the friendly claim update.");
    }
    // Revalidate the whole record, including the opponent, on a lost response.
    latest = recovered.data;
  }
}

async function settleParticipant(
  matchId: string,
  managerProfileId: string,
  trigger: "pre-match" | "post-match",
) {
  const result = await lambdaClient.send(
    new InvokeCommand({
      FunctionName: env.DAILY_NEGLECT_DECAY_FUNCTION_NAME,
      InvocationType: "RequestResponse",
      Payload: new TextEncoder().encode(JSON.stringify({ managerProfileId, trigger, matchId })),
    }),
  );
  if (result.FunctionError || result.StatusCode !== 200) {
    throw new Error(`Daily settlement failed (${trigger}).`);
  }
}

type Match = Schema["Match"]["type"];
type ScoredMatch = Match & { homeScore: number; awayScore: number };

function postMatchFailure(cause: unknown) {
  const error = new Error("Could not finish post-match processing.", { cause });
  error.name = POST_MATCH_RETRY_ERROR;
  return error;
}

async function closeSession(
  match: ScoredMatch,
  owners: Array<string>,
  expiresAt: number,
  checkpoint?: {
    homeTries: number;
    awayTries: number;
    tryWinnersJson: string;
    currentStateJson: string;
  },
) {
  const completedAtIso = match.status === "completed" ? match.updatedAt : new Date().toISOString();
  await publishMatchEvent(
    match.id,
    4,
    "completed",
    {
      matchId: match.id,
      homeScore: match.homeScore,
      awayScore: match.awayScore,
      homeTeamName: String(match.homeTeamName),
      awayTeamName: String(match.awayTeamName),
      completedAtIso,
    },
    owners,
    expiresAt,
  );
  const result = await client.models.MatchSession.update({
    id: match.id,
    ...checkpoint,
    status: "completed",
    eventSequence: 4,
    completedAtIso,
    engineLeaseUntilEpochSeconds: 0,
    expiresAt,
  });
  if (result.errors?.length || result.data?.status !== "completed") {
    throw new Error(result.errors?.[0]?.message ?? "Could not mark match session complete.");
  }
}

async function recoverFullTime(match: IdentifiedMatch) {
  const session = await client.models.MatchSession.get({ id: match.id });
  if (session.errors?.length) {
    throw new Error("Could not check the full-time notification.", { cause: session.errors });
  }
  // Never recreate an expired session or replay simulation, claims or rankings.
  if (!session.data || session.data.status === "completed") {
    return;
  }
  const { homeScore, awayScore } = match;
  if (typeof homeScore !== "number" || typeof awayScore !== "number") {
    throw new Error("The completed match has no saved score.");
  }
  const { owners, sides } = await loadParticipants(client, match);
  await verifyKickoff(
    client,
    sides,
    parseCurrentMatchState(session.data.initialStateJson, match.id)?.teams,
    parseCurrentMatchState(session.data.currentStateJson, match.id)?.teams,
  );

  // The final try checkpoint is already stored. Repair just the terminal event
  // and status, using the same event key as the original worker.
  await closeSession(
    { ...match, homeScore, awayScore },
    owners,
    Number(
      match.expiresAt ?? session.data.expiresAt ?? monthExpiryEpoch(String(match.seasonMonth)),
    ),
  );
}

async function notifyCompetition(match: Match) {
  const variable =
    match.competitionType === "league"
      ? "RESULT_STANDINGS_FUNCTION"
      : match.competitionType === "cup" && match.cupRound !== 4
        ? "RESULT_CUP_FUNCTION"
        : null;
  if (!variable || match.seasonMonth !== new Date().toISOString().slice(0, 7)) {
    return;
  }
  const target = process.env[variable];
  if (!target) {
    throw new Error("Missing competition result destination.");
  }
  // Send only the key and day. The receiving worker verifies the persisted
  // result and all other fixtures before it can update a table or draw.
  const response = await lambdaClient.send(
    new InvokeCommand({
      FunctionName: target,
      InvocationType: "Event",
      Payload: new TextEncoder().encode(
        JSON.stringify({ result: { id: match.id, day: match.matchDateGmt } }),
      ),
    }),
  );
  if (response.StatusCode !== 202) {
    throw new Error("Competition result could not be queued.");
  }
}

async function finishMatch(match: Match, teamIds: Array<string>, notify: () => Promise<void>) {
  // The fixture result is committed. A failed notification or participant must
  // not prevent the other club from completing its own idempotent daily work.
  const results = await Promise.allSettled([
    notify(),
    notifyCompetition(match).catch(() => {
      // This work has an independent, scheduled fallback. Never replay a
      // match or block its terminal event because the early pass was missed.
      console.error("Competition notification failed. Scheduled reconciliation remains due.");
    }),
    ...(isEarlyMatch(match) ? teamIds : []).flatMap((id) =>
      isHumanParticipant(match, id) ? [settleParticipant(match.id, id, "post-match")] : [],
    ),
  ]);
  const failure = results.find((result) => result.status === "rejected");
  if (failure) {
    throw postMatchFailure(failure.reason);
  }
}

async function prepareMatch(matchId: string, finalizeOnly = false) {
  if (!client) {
    const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
    Amplify.configure(resourceConfig, libraryOptions);
    client = generateClient<Schema>();
  }
  const { data: match, errors: matchErrors } = await client.models.Match.get({ id: matchId }).catch(
    (error: unknown) => {
      throw postMatchFailure(error);
    },
  );
  if (matchErrors?.length) {
    throw postMatchFailure(matchErrors);
  }
  if (match && match.id !== matchId) {
    throw new Error("Unexpected match identity.");
  }
  if (!match || (match.status !== "live" && match.status !== "completed")) {
    // Admission commits before dispatch. Confirm an apparent no-op against
    // the table, but never start play or settle a score from a status alone.
    const stored = await read("Match", matchId, ["status"]);
    if (!stored) {
      return { status: "not_found" } as const;
    }
    if (stored.status?.S === "scheduled" && !finalizeOnly) {
      return { status: "not_started" } as const;
    }
    if (stored.status?.S === "completed" || finalizeOnly) {
      throw postMatchFailure(new Error("Waiting for the committed result."));
    }
    throw new Error("Waiting for the admitted fixture.");
  }
  if (finalizeOnly && match.status !== "completed") {
    throw postMatchFailure(new Error("Waiting for the committed result."));
  }
  verifyFixtureTeams(match);
  if (match.status === "completed") {
    return { status: "completed", match } as const;
  }
  const { homeTeamId, awayTeamId } = match;
  if (isLateAdHocMatch(match)) {
    // Admission has reserved both teams. Wait for both daily journals before
    // reading chemistry or players, even when resuming an interrupted start.
    const humanIds = [homeTeamId, awayTeamId].filter((id) => isHumanParticipant(match, id));
    const settlements = await Promise.allSettled(
      humanIds.map((id) => settleParticipant(matchId, id, "pre-match")),
    );
    const failure = settlements.find((result) => result.status === "rejected");
    if (failure) {
      throw failure.reason;
    }
  }
  const participants = await loadParticipants(client, match);
  const { sides } = participants;
  const buildInitialState = async (): Promise<MatchInitialState> => ({
    matchId,
    field: { length: 100, width: 70, unit: "relative-units" },
    ball: { x: 50, y: 35, carrierTeamId: null },
    clockSeconds: 240,
    appliedCommandIds: [] as Array<string>,
    teams: [
      await loadTeamSnapshot(sides[0], true, match),
      await loadTeamSnapshot(sides[1], false, match),
    ],
  });
  const startIso = String(match.liveStartedAtIso ?? new Date().toISOString());
  const plannedWinners = deterministicTryWinners(matchId, homeTeamId, awayTeamId);
  const session = await getOrCreateSession(matchId, startIso, plannedWinners, buildInitialState);
  if (session.status === "completed") {
    // The fixture read preceded the terminal session update. A retry must
    // see the committed result before attempting any outstanding work.
    throw postMatchFailure(new Error("Waiting for the completed fixture."));
  }
  if (
    session.status !== "live" ||
    session.id !== matchId ||
    session.matchId !== matchId ||
    !session.updatedAt
  ) {
    throw new Error("Could not verify the live match session.");
  }
  return { status: "live", match, session, participants, buildInitialState } as const;
}

export const handler = async (event: MatchEvent) => {
  const matchId = extractMatchId(event);
  const prepared = await prepareMatch(matchId, event.finalizeOnly).catch((error: unknown) => {
    throw workerFailure(error);
  });
  if (prepared.status === "not_found" || prepared.status === "not_started") {
    return { matchId, status: prepared.status };
  }
  const { match } = prepared;
  const { homeTeamId, awayTeamId } = match;
  if (prepared.status === "completed") {
    if (match.competitionType === "cup") {
      requireScore(match);
    }
    // The score transaction also released both clubs. Never reopen the engine
    // or settle the outgoing slot again, even if the session still says live.
    await finishMatch(match, [homeTeamId, awayTeamId], () => recoverFullTime(match));
    return { matchId, status: "completed" };
  }
  const { session, participants, buildInitialState } = prepared;
  const { sides, accountTeamIds, owners } = participants;
  return withEngineLease(dynamoClient, matchId, session.updatedAt, async (engineLeaseToken) => {
    const checkpoint = parseCurrentMatchState(session.currentStateJson, matchId);
    const original = parseCurrentMatchState(session.initialStateJson, matchId);
    // Only legacy sessions without either snapshot need to rebuild the lineup.
    const liveState = checkpoint ?? original ?? (await buildInitialState());
    await verifyKickoff(client, sides, original?.teams, liveState.teams);
    const [home, away] = liveState.teams;
    let initialize = !checkpoint;
    // Old sessions stored every generated bot player with an empty identity and
    // no slot. Repair only that team's players, never replay a valid kickoff.
    for (const [i, team] of liveState.teams.entries()) {
      const generated = sides[i].rosterSource === "generated";
      if (
        generated &&
        team.players.every((player) => player.playerId === "" && player.lineupSlot === null)
      ) {
        team.players = placeRoster(await loadBotRoster(team.teamId), i === 0);
        initialize = true;
      }
    }
    if (initialize) {
      await saveProgress(engineLeaseToken, {
        id: matchId,
        currentStateJson: JSON.stringify(liveState),
      });
    }
    const acceptsCommands = liveState.teams.some((team) => !team.isBot);
    const commandInbox = createMatchCommandInbox(client, matchId, acceptsCommands);
    try {
      await commandInbox.loadBacklog();
      const parsedWinners: unknown = JSON.parse(String(session.tryWinnersJson ?? "[]")) as unknown;
      const winners = Array.isArray(parsedWinners)
        ? parsedWinners.filter((winner): winner is string => typeof winner === "string")
        : [];
      if (winners.length !== 3 || winners.some((id) => id !== homeTeamId && id !== awayTeamId)) {
        throw new Error("The match session contains an invalid placeholder try plan.");
      }

      const startMs = new Date(String(session.startedAtIso)).getTime();
      if (!Number.isFinite(startMs)) {
        throw new Error("Match start time is invalid.");
      }
      const expiry = Math.max(
        Number(session.expiresAt ?? monthExpiryEpoch(String(match.seasonMonth))),
        Math.floor(Date.now() / 1000) + 3600,
      );
      await publishMatchEvent(
        matchId,
        0,
        "started",
        {
          matchId,
          startedAtIso: String(session.startedAtIso),
          durationSeconds: LIVE_MATCH_WINDOW_MS / 1000,
        },
        owners,
        expiry,
      );

      let homeTries = Number(session.homeTries ?? 0);
      let awayTries = Number(session.awayTries ?? 0);
      const alreadyPublished = Math.max(0, Number(session.eventSequence ?? 0));
      for (let tryIndex = 0; tryIndex < winners.length; tryIndex += 1) {
        await listenUntil(
          commandInbox,
          startMs + (tryIndex + 1) * 60_000,
          liveState,
          engineLeaseToken,
        );
        // TODO, engine steps 5–9: replace the random winner plan with the full
        // intent/reaction/field-resolution cycle. Step 5 selects one of 13 actions
        // using strategy, focus, field geometry, relative player attributes and
        // chemistry, pressure, and Fog of War versus Opportunity Checks. Step 6
        // evaluates the other players' actions. Step 7 resolves provisional field
        // and attribute changes. Step 8 collects nearby defender/attacker reactions.
        // Step 9 resolves the authoritative final score, field, and player state.
        const sequence = tryIndex + 1;
        const winnerTeamId = winners[tryIndex];
        const homeWinner = winnerTeamId === homeTeamId;
        if (homeWinner) {
          homeTries = Math.max(
            homeTries,
            winners.slice(0, tryIndex + 1).filter((id) => id === homeTeamId).length,
          );
        } else {
          awayTries = Math.max(
            awayTries,
            winners.slice(0, tryIndex + 1).filter((id) => id === awayTeamId).length,
          );
        }

        if (alreadyPublished < sequence) {
          await publishMatchEvent(
            matchId,
            sequence,
            "try",
            {
              matchId,
              tryNumber: sequence,
              teamId: winnerTeamId,
              teamName: String(homeWinner ? match.homeTeamName : match.awayTeamName),
              homeTries,
              awayTries,
              homeScore: homeTries * 5,
              awayScore: awayTries * 5,
              minute: sequence,
            },
            owners,
            expiry,
          );
        }
        await saveProgress(engineLeaseToken, {
          id: matchId,
          homeTries,
          awayTries,
          eventSequence: Math.max(alreadyPublished, sequence),
          currentStateJson: JSON.stringify(liveState),
          expiresAt: expiry,
        });
      }

      await listenUntil(commandInbox, startMs + LIVE_MATCH_WINDOW_MS, liveState, engineLeaseToken);
      if (acceptsCommands) {
        try {
          await finishCommands(
            dynamoClient,
            matchId,
            engineLeaseToken,
            commandInbox,
            liveState.appliedCommandIds,
            () => applyPending(commandInbox.drain(), liveState, engineLeaseToken),
          );
        } catch (error) {
          throw postMatchFailure(error);
        }
      }
      // A valid three-try plan always has a winner. In the full engine, keep
      // a tied Cup match live past regulation until either side scores, then
      // finalize immediately. Reject invalid checkpoints before any final writes.
      const { homeScore, awayScore } = requireScore({
        competitionType: match.competitionType,
        status: "completed",
        homeScore: homeTries * 5,
        awayScore: awayTries * 5,
      });
      const finalMatch = {
        ...match,
        homeScore,
        awayScore,
        homeIsBot: home.isBot,
        awayIsBot: away.isBot,
      };
      const report = {
        kind: "placeholder-match-report",
        matchId,
        generatedBy: "server-authoritative-four-minute-placeholder",
        tryWinners: winners,
        homeTries,
        awayTries,
        homeScore,
        awayScore,
      };
      const simulation = await client.models.MatchSimulation.create({
        id: matchId,
        matchId,
        result: JSON.stringify(report),
        expiresAt: expiry,
      });
      if (simulation.errors?.length) {
        const recovered = await client.models.MatchSimulation.get({ id: matchId });
        if (recovered.errors?.length || !recovered.data) {
          throw new Error(simulation.errors[0]?.message ?? "Could not persist the match report.");
        }
      }
      for (const teamId of accountTeamIds) {
        await saveMatchHistory(client, teamId, finalMatch);
      }
      await finalizeAdHocClaim(finalMatch);
      await settleChallengeRanking(finalMatch);
      // Keep the game live and resumable until the claim and ranking have settled.
      try {
        await completeMatch({ id: matchId, homeTeamId, awayTeamId }, accountTeamIds, {
          homeScore,
          awayScore,
          homeIsBot: home.isBot,
          awayIsBot: away.isBot,
          expiresAt: expiry,
        });
      } catch (error) {
        // Even the verification read can fail after a successful transaction.
        // Let the workflow re-read the fixture before attempting any further work.
        throw postMatchFailure(error);
      }
      const notify = () =>
        closeSession(finalMatch, owners, expiry, {
          homeTries,
          awayTries,
          tryWinnersJson: JSON.stringify(winners),
          currentStateJson: JSON.stringify(liveState),
        });
      await finishMatch(finalMatch, accountTeamIds, notify);

      return { matchId, status: "completed", homeScore, awayScore };
    } finally {
      commandInbox.close();
    }
  });
};
