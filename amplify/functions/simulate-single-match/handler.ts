import { latestTactics } from "@rugbyteam-manager/schemas/match-tactics";
import type { SavedTactic } from "@rugbyteam-manager/schemas/match-tactics";
import { savedTactic } from "../shared/match-tactics";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { DynamoDBClient, TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import type { TransactWriteItemsCommandInput } from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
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
import { lineupPlayer } from "../shared/lineup-player";
import { listAllPages } from "../shared/list-all-pages";
import { effectiveMatchLineup, matchKit, MAX_ACTIVE_PLAYERS } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/simulate-single-match";
import type { Schema } from "../../data/resource";
import { createMatchCommandInbox } from "./command-inbox";
import type { MatchCommandEnvelope } from "./command-inbox";

declare const process: { env: Record<string, string | undefined> };

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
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

const CLAIM_ENGINE_LEASE = /* GraphQL */ `
  mutation ClaimMatchEngineLease(
    $input: UpdateMatchSessionInput!
    $condition: ModelMatchSessionConditionInput
  ) {
    updateMatchSession(input: $input, condition: $condition) {
      id
      engineLeaseToken
      engineLeaseUntilEpochSeconds
    }
  }
`;

async function acquireEngineLease(matchId: string): Promise<string | null> {
  const nowEpoch = Math.floor(Date.now() / 1000);
  const token = `${nowEpoch}-${Math.random().toString(36).slice(2)}`;
  const result = await client.graphql({
    query: CLAIM_ENGINE_LEASE,
    variables: {
      input: {
        id: matchId,
        engineLeaseToken: token,
        // Lambda is limited to six minutes; this lease leaves a recovery gap.
        engineLeaseUntilEpochSeconds: nowEpoch + 420,
      },
      condition: {
        or: [
          { engineLeaseUntilEpochSeconds: { attributeExists: false } },
          { engineLeaseUntilEpochSeconds: { le: nowEpoch } },
        ],
      },
    },
  });
  if (!("errors" in result) || !result.errors?.length) {
    return token;
  }

  const recovered = await client.models.MatchSession.get({ id: matchId });
  if (recovered.errors?.length || !recovered.data) {
    throw new Error(result.errors[0]?.message ?? "Could not inspect match-engine lease.");
  }
  if (recovered.data.engineLeaseToken === token) {
    return token;
  }
  const leaseUntil = Number(recovered.data.engineLeaseUntilEpochSeconds ?? 0);
  if (leaseUntil > nowEpoch) {
    return null;
  }
  throw new Error(result.errors[0]?.message ?? "Could not acquire the match-engine lease.");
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

async function applyPending(commands: Array<MatchCommandEnvelope>, state: MatchInitialState) {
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
    const saved = await client.models.MatchSession.update({
      id: state.matchId,
      currentStateJson: JSON.stringify(state),
    });
    if (saved.errors?.length) {
      throw new Error(saved.errors[0]?.message ?? "Could not checkpoint match commands.");
    }
  }
}

async function listenUntil(
  commandInbox: ReturnType<typeof createMatchCommandInbox>,
  targetMs: number,
  state: MatchInitialState,
) {
  while (Date.now() < targetMs) {
    await applyPending(commandInbox.drain(), state);
    await commandInbox.waitUntil(targetMs);
  }
  await applyPending(commandInbox.drain(), state);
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
  attributes: object;
  position: { x: number; y: number; onField: boolean };
}

interface MatchTeamState {
  teamId: string;
  teamName: string;
  isBot: boolean;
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
  const result = await client.models.MatchSession.create({
    id: matchId,
    matchId,
    status: "live",
    startedAtIso,
    seed: winners.reduce((seed, winner) => seed + winner.length, 0),
    initialStateJson: JSON.stringify(initialState),
    currentStateJson: JSON.stringify(initialState),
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

interface MatchTeamProfile {
  id: string;
  jerseyColor: string | null;
  shortsColor: string | null;
  deletionDate: string | null;
  division: number | null;
  scrumCohesion: number | null;
  lineoutSynchronisation: number | null;
  halfbackLink: number | null;
  defensiveLineChemistry: number | null;
  setPieceRoutines: number | null;
  phasePlayStructure: number | null;
}

interface MatchPlayerSnapshot {
  id: unknown;
  name: unknown;
  status: unknown;
  positionGroup: unknown;
  lineupSlot: unknown;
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
  slot?: unknown;
  id?: unknown;
  name?: unknown;
  status?: unknown;
  positionGroup?: unknown;
  lineupSlot?: unknown;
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

interface FriendlyClaimRecord {
  slot: unknown;
  status: unknown;
}

function isFriendlyClaimRecord(value: unknown): value is FriendlyClaimRecord {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "slot" in value &&
    "status" in value
  );
}

function isClaimStatus(
  value: FriendlyClaimRecord,
  slot: number | null | undefined,
  status: string,
): boolean {
  return (
    "slot" in value &&
    typeof value.slot === "number" &&
    value.slot === slot &&
    "status" in value &&
    typeof value.status === "string" &&
    value.status === status
  );
}

// The bot roster arrives as JSON while human players arrive as Amplify objects;
// read only the explicit allowlisted fields into a new snapshot at this boundary.
function isMatchPlayerSource(value: unknown): value is MatchPlayerSource {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPlayerSnapshot(player: MatchPlayerSource): MatchPlayerSnapshot {
  return {
    id: player.id,
    name: player.name,
    status: player.status,
    positionGroup: player.positionGroup,
    lineupSlot: player.lineupSlot,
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
  const { data: bot, errors } = await client.models.BotTeam.get({ id: teamId });
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load bot roster.");
  }
  const rows = parseStoredJson(bot?.roster);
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

function placePlayer(slot: number | null, homeSide: boolean) {
  if (slot !== null && slot >= 1 && slot <= 15) {
    const [homeX, y] = STARTER_COORDINATES[slot - 1] ?? [50, 35];
    // Mirroring the centre spot would put both scrum-halves on the ball.
    const x = homeX === 50 ? 49 : homeX;
    return { x: homeSide ? x : 100 - x, y, onField: true };
  }
  const benchIndex = Math.max(0, (slot ?? 16) - 16);
  return { x: homeSide ? 3 : 97, y: 15 + benchIndex * 4, onField: false };
}

async function listHumanPlayers(managerProfileId: string) {
  const players = await listAllPages(
    (nextToken) =>
      client.models.Player.listPlayersByManagerProfileId({
        managerProfileId,
        limit: 100,
        nextToken,
      }),
    "Could not load the complete match roster.",
  );
  // Resolve only when creating the session. A retry resumes its saved positions.
  return effectiveMatchLineup(players.map(lineupPlayer)).map(({ player, lineupSlot }) => ({
    ...readPlayerSnapshot(player.row),
    lineupSlot,
  }));
}

async function loadTeamSnapshot(
  teamId: string,
  teamName: string,
  rosterIsBot: boolean,
  botControlled: boolean,
  homeSide: boolean,
  profileById: ReadonlyMap<string, MatchTeamProfile>,
  kit: { jerseyColor: string; shortsColor: string },
): Promise<MatchTeamState> {
  const profile = profileById.get(teamId);
  const roster = rosterIsBot ? await loadBotRoster(teamId) : await listHumanPlayers(teamId);
  return {
    teamId,
    teamName,
    isBot: botControlled || !profile || Boolean(profile.deletionDate),
    ...kit,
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
  return roster.map((player) => {
    const slot = typeof player.lineupSlot === "number" ? player.lineupSlot : null;
    return {
      playerId: String(player.id ?? ""),
      name: String(player.name ?? "Player"),
      status: String(player.status ?? "active"),
      positionGroup: String(player.positionGroup ?? ""),
      lineupSlot: slot,
      attributes: {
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
      position: placePlayer(slot, homeSide),
    };
  });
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
        UpdateExpression: "SET #settledAt = :settledAt",
        ConditionExpression: "attribute_exists(id) AND attribute_not_exists(#settledAt)",
        ExpressionAttributeNames: { "#settledAt": "challengeRankingSettledAtIso" },
        ExpressionAttributeValues: { ":settledAt": { S: nowIso } },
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
  if (!initiatorTeamId) {
    return;
  }
  const { data: profile, errors } = await client.models.ManagerProfile.get({ id: initiatorTeamId });
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not finalize match claim.");
  }
  if (!profile) {
    return;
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

  if (match.competitionType !== "friendly" || typeof match.initiatorFriendlySlot !== "number") {
    return;
  }
  const week = String(match.initiatorFriendlyWeek ?? "");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const latest = await client.models.ManagerProfile.get({ id: initiatorTeamId });
    if (latest.errors?.length || !latest.data) {
      throw new Error(latest.errors?.[0]?.message ?? "Could not load weekly friendly claims.");
    }
    if (latest.data.friendlyMatchGmtWeek !== week) {
      return;
    }
    const oldJson = String(latest.data.friendlyMatchClaimsJson ?? "[]");
    const raw = parseStoredJson(oldJson);
    if (!Array.isArray(raw)) {
      throw new Error("The weekly friendly claim data is invalid.");
    }
    const claims = raw.filter(isFriendlyClaimRecord);
    const claim = claims.find((item) => item.slot === match.initiatorFriendlySlot);
    if (!claim || (claim.status !== "claimed" && claim.status !== "played")) {
      throw new Error("The initiating friendly claim is missing.");
    }
    if (claim.status === "played") {
      return;
    }
    const nextClaims = claims.map((item) =>
      item.slot === match.initiatorFriendlySlot ? { ...item, status: "played" } : item,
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
    const current: unknown = JSON.parse(String(recovered.data.friendlyMatchClaimsJson ?? "[]"));
    if (
      Array.isArray(current) &&
      current.some(
        (item) =>
          isFriendlyClaimRecord(item) &&
          isClaimStatus(
            item,
            typeof match.initiatorFriendlySlot === "number"
              ? match.initiatorFriendlySlot
              : undefined,
            "played",
          ),
      )
    ) {
      return;
    }
  }
  throw new Error("Could not mark the friendly claim complete after concurrent updates.");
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

async function loadParticipants(teamIds: Array<string>) {
  const profiles = await Promise.all(teamIds.map((id) => client.models.ManagerProfile.get({ id })));
  const error = profiles.find((result) => result.errors?.length)?.errors?.[0];
  if (error) {
    throw new Error(error.message ?? "Could not load match participants.");
  }
  const owners = profiles.flatMap((result) =>
    result.data?.owner ? [String(result.data.owner)] : [],
  );
  return { profiles, owners };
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

async function recoverFullTime(match: Match, teamIds: Array<string>) {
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
  const { owners } = await loadParticipants(teamIds);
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

export const handler = async (event: MatchEvent) => {
  const matchId = extractMatchId(event);
  const { data: match, errors: matchErrors } = await client.models.Match.get({ id: matchId }).catch(
    (error: unknown) => {
      throw postMatchFailure(error);
    },
  );
  if (matchErrors?.length) {
    throw postMatchFailure(matchErrors);
  }
  if (!match) {
    return { matchId, status: "not_found" };
  }
  if (event.finalizeOnly && match.status !== "completed") {
    throw postMatchFailure(new Error("Waiting for the committed result."));
  }

  // Only the dispatcher or an atomic ad hoc claim may open a game.
  if (match.status !== "live" && match.status !== "completed") {
    return { matchId, status: "not_started" };
  }
  const homeTeamId = String(match.homeTeamId);
  const awayTeamId = String(match.awayTeamId);
  const teamIds = [...new Set([homeTeamId, awayTeamId])];
  if (match.status === "completed") {
    if (match.competitionType === "cup") {
      requireScore(match);
    }
    // The score transaction also released both clubs. Never reopen the engine
    // or settle the outgoing slot again, even if the session still says live.
    await finishMatch(match, teamIds, () => recoverFullTime(match, teamIds));
    return { matchId, status: "completed" };
  }
  if (isLateAdHocMatch(match)) {
    // Admission has reserved both teams. Wait for both daily journals before
    // reading chemistry or players, even when resuming an interrupted start.
    const humanIds = teamIds.filter((id) => isHumanParticipant(match, id));
    await Promise.all(humanIds.map((id) => settleParticipant(matchId, id, "pre-match")));
  }
  const { profiles: profileResults, owners } = await loadParticipants(teamIds);
  const profileById = new Map(
    profileResults.flatMap((result) =>
      result.data
        ? [
            [
              String(result.data.id),
              {
                id: String(result.data.id),
                jerseyColor:
                  typeof result.data.jerseyColor === "string" ? result.data.jerseyColor : null,
                shortsColor:
                  typeof result.data.shortsColor === "string" ? result.data.shortsColor : null,
                deletionDate:
                  typeof result.data.deletionDate === "string" ? result.data.deletionDate : null,
                division: typeof result.data.division === "number" ? result.data.division : null,
                scrumCohesion:
                  typeof result.data.scrumCohesion === "number" ? result.data.scrumCohesion : null,
                lineoutSynchronisation:
                  typeof result.data.lineoutSynchronisation === "number"
                    ? result.data.lineoutSynchronisation
                    : null,
                halfbackLink:
                  typeof result.data.halfbackLink === "number" ? result.data.halfbackLink : null,
                defensiveLineChemistry:
                  typeof result.data.defensiveLineChemistry === "number"
                    ? result.data.defensiveLineChemistry
                    : null,
                setPieceRoutines:
                  typeof result.data.setPieceRoutines === "number"
                    ? result.data.setPieceRoutines
                    : null,
                phasePlayStructure:
                  typeof result.data.phasePlayStructure === "number"
                    ? result.data.phasePlayStructure
                    : null,
              },
            ] as const,
          ]
        : [],
    ),
  );

  const accountTeamIds = teamIds.filter((teamId) => profileById.has(teamId));
  const homeBotControlled =
    Boolean(match.homeIsBot) ||
    !profileById.has(homeTeamId) ||
    Boolean(profileById.get(homeTeamId)?.deletionDate);
  const awayBotControlled =
    Boolean(match.awayIsBot) ||
    !profileById.has(awayTeamId) ||
    Boolean(profileById.get(awayTeamId)?.deletionDate);
  const homeProfile = profileById.get(homeTeamId);
  const awayProfile = profileById.get(awayTeamId);
  const homeKit = matchKit(homeBotControlled, homeProfile);
  const awayKit = matchKit(awayBotControlled, awayProfile);
  const homeBotRoster = Boolean(match.homeIsBot) && !homeProfile;
  const awayBotRoster = Boolean(match.awayIsBot) && !awayProfile;
  const buildInitialState = async (): Promise<MatchInitialState> => ({
    matchId,
    field: { length: 100, width: 70, unit: "relative-units" },
    ball: { x: 50, y: 35, carrierTeamId: null },
    clockSeconds: 240,
    appliedCommandIds: [] as Array<string>,
    teams: [
      await loadTeamSnapshot(
        homeTeamId,
        String(match.homeTeamName),
        homeBotRoster,
        homeBotControlled,
        true,
        profileById,
        homeKit,
      ),
      await loadTeamSnapshot(
        awayTeamId,
        String(match.awayTeamName),
        awayBotRoster,
        awayBotControlled,
        false,
        profileById,
        awayKit,
      ),
    ],
  });
  const startIso = String(match.liveStartedAtIso ?? new Date().toISOString());
  const plannedWinners = deterministicTryWinners(matchId, homeTeamId, awayTeamId);
  const session = await getOrCreateSession(matchId, startIso, plannedWinners, buildInitialState);
  if (session.status === "completed") {
    if (isEarlyMatch(match)) {
      // The fixture read preceded the terminal session update. Re-read it on
      // retry so settlement only uses the confirmed, completed fixture.
      throw postMatchFailure(new Error("Waiting for the completed fixture."));
    }
    return { matchId, status: "completed" };
  }
  const engineLeaseToken = await acquireEngineLease(matchId);
  if (!engineLeaseToken) {
    return { matchId, status: "already_running" };
  }
  const checkpoint = parseCurrentMatchState(session.currentStateJson, matchId);
  const liveState = checkpoint ?? (await buildInitialState());
  let initialize = !checkpoint;
  // Old sessions stored every generated bot player with an empty identity and
  // no slot. Repair only that team's players, never replay a valid kickoff.
  for (const team of liveState.teams) {
    const home = team.teamId === homeTeamId;
    const generated = home ? homeBotRoster : team.teamId === awayTeamId && awayBotRoster;
    if (
      generated &&
      team.players.every((player) => player.playerId === "" && player.lineupSlot === null)
    ) {
      team.players = placeRoster(await loadBotRoster(team.teamId), home);
      initialize = true;
    }
  }
  if (initialize) {
    const initialized = await client.models.MatchSession.update({
      id: matchId,
      currentStateJson: JSON.stringify(liveState),
    });
    if (initialized.errors?.length) {
      throw new Error(initialized.errors[0]?.message ?? "Could not initialize live match state.");
    }
  }
  const commandInbox = createMatchCommandInbox(
    client,
    matchId,
    !homeBotControlled || !awayBotControlled,
  );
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
      { matchId, startedAtIso: String(session.startedAtIso), durationSeconds: 240 },
      owners,
      expiry,
    );

    let homeTries = Number(session.homeTries ?? 0);
    let awayTries = Number(session.awayTries ?? 0);
    let eventSequence = Number(session.eventSequence ?? 0);
    const alreadyPublished = Math.max(0, eventSequence);
    for (let tryIndex = 0; tryIndex < winners.length; tryIndex += 1) {
      await listenUntil(commandInbox, startMs + (tryIndex + 1) * 60_000, liveState);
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
      const persisted = await client.models.MatchSession.update({
        id: matchId,
        status: "live",
        homeTries,
        awayTries,
        eventSequence: Math.max(alreadyPublished, sequence),
        tryWinnersJson: JSON.stringify(winners),
        currentStateJson: JSON.stringify(liveState),
        expiresAt: expiry,
      });
      if (persisted.errors?.length) {
        throw new Error(persisted.errors[0]?.message ?? "Could not checkpoint match progress.");
      }
      eventSequence = Math.max(eventSequence, sequence);
    }

    await listenUntil(commandInbox, startMs + 240_000, liveState);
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
      homeIsBot: homeBotControlled,
      awayIsBot: awayBotControlled,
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
        homeIsBot: homeBotControlled,
        awayIsBot: awayBotControlled,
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
};
