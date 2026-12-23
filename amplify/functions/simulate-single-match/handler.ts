import { Amplify } from "aws-amplify";
import { generateClient as generateApiClient } from "aws-amplify/api";
import { generateClient } from "aws-amplify/data";
import type { GraphQLSubscription } from "aws-amplify/api";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { DynamoDBClient, TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import type { TransactWriteItemsCommandInput } from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { getBotKitColor, normalizeKitColor } from "@rugbyteam-manager/schemas";
import { env } from "$amplify/env/simulate-single-match";
import type { Schema } from "../../data/resource";

declare const process: { env: Record<string, string | undefined> };

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const apiClient = generateApiClient();
const lambdaClient = new LambdaClient({});
const dynamoClient = new DynamoDBClient({});

interface MatchEvent {
  matchId?: unknown;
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

function evaluateTriggersPlaceholder(matchId: string, managerProfileId: string) {
  // TODO, engine step 12: evaluate this team's configured triggers against the
  // authoritative field/player state and apply resulting tactics/positions.
  // Trigger storage and command authorization exist; trigger semantics do not.
  console.error("Trigger evaluation is not implemented", { matchId, managerProfileId });
}

const ALLOWED_MATCH_SWITCH_IDS = new Set([
  "blitzDefense",
  "territoryKick",
  "wideTempo",
  "pickAndGo",
  "jackalContest",
  "benchImpact",
]);

interface MatchManagerCommandPayload {
  switchId?: unknown;
  enabled?: unknown;
  outPlayerId?: unknown;
  inPlayerId?: unknown;
}

function parseManagerCommandPayload(value: unknown): MatchManagerCommandPayload | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return {
    switchId: "switchId" in value ? value.switchId : undefined,
    enabled: "enabled" in value ? value.enabled : undefined,
    outPlayerId: "outPlayerId" in value ? value.outPlayerId : undefined,
    inPlayerId: "inPlayerId" in value ? value.inPlayerId : undefined,
  };
}

function applyManagerCommand(
  state: MatchInitialState,
  managerProfileId: string,
  commandType: string,
  rawPayload: MatchManagerCommandPayload | undefined,
): boolean {
  const team = state.teams.find((candidate) => candidate.teamId === managerProfileId);
  if (!team || team.isBot || !rawPayload) {
    return false;
  }

  if (
    commandType === "strategy" &&
    typeof rawPayload.switchId === "string" &&
    ALLOWED_MATCH_SWITCH_IDS.has(rawPayload.switchId) &&
    typeof rawPayload.enabled === "boolean"
  ) {
    const setting = team.managerStrategy.find((item) => item.switchId === rawPayload.switchId);
    if (setting) {
      setting.enabled = rawPayload.enabled;
    } else {
      team.managerStrategy.push({ switchId: rawPayload.switchId, enabled: rawPayload.enabled });
    }
    return true;
  }

  if (
    commandType !== "replacement" ||
    typeof rawPayload.outPlayerId !== "string" ||
    typeof rawPayload.inPlayerId !== "string"
  ) {
    return false;
  }
  const outgoing = team.players.find((player) => player.playerId === rawPayload.outPlayerId);
  const incoming = team.players.find((player) => player.playerId === rawPayload.inPlayerId);
  if (
    !outgoing ||
    !incoming ||
    outgoing === incoming ||
    !outgoing.position.onField ||
    incoming.position.onField
  ) {
    return false;
  }
  const outgoingPosition = outgoing.position;
  const outgoingSlot = outgoing.lineupSlot;
  outgoing.position = { ...incoming.position, onField: false };
  outgoing.lineupSlot = incoming.lineupSlot;
  incoming.position = { ...outgoingPosition, onField: true };
  incoming.lineupSlot = outgoingSlot;
  return true;
}

interface MatchCommandEnvelope {
  id: string;
  managerProfileId: string;
  commandType: string;
  payload: unknown;
}

interface MatchCommandSubscriptionData {
  onCreateMatchCommand?: {
    id?: string | null;
    matchId?: string | null;
    managerProfileId?: string | null;
    commandType?: string | null;
    payload?: unknown;
  } | null;
}

class MatchCommandSubscriptionFailure {
  private error: Error | undefined;

  record(value: unknown) {
    this.error = value instanceof Error ? value : new Error("Match command connection failed.");
  }

  throwIfFailed() {
    if (this.error) {
      throw new Error(this.error.message);
    }
  }
}

const MATCH_COMMAND_SUBSCRIPTION = /* GraphQL */ `
  subscription MatchCommandForMatch($filter: ModelSubscriptionMatchCommandFilterInput) {
    onCreateMatchCommand(filter: $filter) {
      id
      matchId
      managerProfileId
      commandType
      payload
    }
  }
`;

function createMatchCommandInbox(matchId: string) {
  const pending = new Map<string, MatchCommandEnvelope>();
  let wakeWaiter: (() => void) | undefined;
  const subscriptionFailure = new MatchCommandSubscriptionFailure();
  const subscription = apiClient
    .graphql<GraphQLSubscription<MatchCommandSubscriptionData>>({
      // Amplify's model-generated subscription filter is mis-typed for this ID
      // field in the installed schema package. Keep the GraphQL input explicit.
      query: MATCH_COMMAND_SUBSCRIPTION,
      variables: { filter: { matchId: { eq: matchId } } },
    })
    .subscribe({
      next: (message) => {
        const command = message.data.onCreateMatchCommand;
        if (command?.id && command.managerProfileId) {
          pending.set(String(command.id), {
            id: String(command.id),
            managerProfileId: String(command.managerProfileId),
            commandType: String(command.commandType),
            payload: command.payload,
          });
        }
        wakeWaiter?.();
      },
      error: (error: unknown) => {
        subscriptionFailure.record(error);
        wakeWaiter?.();
      },
    });

  async function loadBacklog() {
    let page = await client.models.MatchCommand.listMatchCommandsByMatchAndTime({
      matchId,
      limit: 100,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load queued match commands.");
    }
    for (;;) {
      for (const command of page.data) {
        pending.set(String(command.id), {
          id: String(command.id),
          managerProfileId: String(command.managerProfileId),
          commandType: String(command.commandType),
          payload: command.payload,
        });
      }
      if (!page.nextToken) {
        return;
      }
      page = await client.models.MatchCommand.listMatchCommandsByMatchAndTime({
        matchId,
        limit: 100,
        nextToken: page.nextToken,
      });
      if (page.errors?.length) {
        throw new Error(page.errors[0]?.message ?? "Could not load all queued match commands.");
      }
    }
  }

  async function applyPending(state: MatchInitialState) {
    let changed = false;
    for (const command of pending.values()) {
      if (state.appliedCommandIds.includes(command.id)) {
        continue;
      }
      state.appliedCommandIds.push(command.id);
      changed = true;
      if (command.commandType === "trigger") {
        evaluateTriggersPlaceholder(matchId, command.managerProfileId);
      } else {
        applyManagerCommand(
          state,
          command.managerProfileId,
          command.commandType,
          parseManagerCommandPayload(parseStoredJson(command.payload)),
        );
      }
    }
    pending.clear();
    if (changed) {
      const saved = await client.models.MatchSession.update({
        id: matchId,
        currentStateJson: JSON.stringify(state),
      });
      if (saved.errors?.length) {
        throw new Error(saved.errors[0]?.message ?? "Could not checkpoint match commands.");
      }
    }
  }

  async function waitUntil(targetMs: number): Promise<boolean> {
    subscriptionFailure.throwIfFailed();
    if (pending.size || Date.now() >= targetMs) {
      return false;
    }
    const reachedDeadline = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(
        () => {
          wakeWaiter = undefined;
          resolve(true);
        },
        Math.max(1, targetMs - Date.now()),
      );
      wakeWaiter = () => {
        clearTimeout(timer);
        wakeWaiter = undefined;
        resolve(false);
      };
    });
    subscriptionFailure.throwIfFailed();
    return reachedDeadline;
  }

  return {
    loadBacklog,
    applyPending,
    waitUntil,
    close: () => subscription.unsubscribe(),
  };
}

async function listenUntil(
  commandInbox: ReturnType<typeof createMatchCommandInbox>,
  targetMs: number,
  state: MatchInitialState,
) {
  while (Date.now() < targetMs) {
    await commandInbox.applyPending(state);
    const reachedEngineTick = await commandInbox.waitUntil(targetMs);
    if (reachedEngineTick) {
      // Reconcile at the engine tick as well as on the initial subscribe. This
      // closes the brief connection-setup race and recovers any missed push event.
      // The full engine should do this catch-up at its regular simulation cycle.
      await commandInbox.loadBacklog();
    }
  }
  await commandInbox.applyPending(state);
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

interface MatchStrategySetting {
  switchId: string;
  enabled: boolean;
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
  managerStrategy: Array<MatchStrategySetting>;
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

function parseCurrentMatchState(raw: unknown, fallback: MatchInitialState): MatchInitialState {
  const parsed = parseStoredJson(raw);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("matchId" in parsed) ||
    parsed.matchId !== fallback.matchId ||
    !("teams" in parsed) ||
    !Array.isArray(parsed.teams) ||
    !("appliedCommandIds" in parsed) ||
    !Array.isArray(parsed.appliedCommandIds)
  ) {
    return fallback;
  }
  // MatchSession is backend-only and this JSON was written by this worker.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return parsed as MatchInitialState;
}

async function getOrCreateSession(
  matchId: string,
  startedAtIso: string,
  winners: Array<string>,
  initialState: MatchInitialState,
) {
  const { data: current, errors } = await client.models.MatchSession.get({ id: matchId });
  if (errors?.length) {
    throw new Error(errors[0]?.message ?? "Could not load match session.");
  }
  if (current) {
    return current;
  }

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
  leagueLevel: number | null;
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

function placePlayer(slot: number | null, homeSide: boolean) {
  if (slot !== null && slot >= 1 && slot <= 15) {
    const [homeX, y] = STARTER_COORDINATES[slot - 1] ?? [50, 35];
    return { x: homeSide ? homeX : 100 - homeX, y, onField: true };
  }
  const benchIndex = Math.max(0, (slot ?? 16) - 16);
  return { x: homeSide ? 3 : 97, y: 15 + benchIndex * 4, onField: false };
}

async function listHumanPlayers(managerProfileId: string) {
  const players: Array<MatchPlayerSnapshot> = [];
  let page = await client.models.Player.listPlayersByManagerProfileId({
    managerProfileId,
    limit: 100,
  });
  if (page.errors?.length) {
    throw new Error(page.errors[0]?.message ?? "Could not load match roster.");
  }
  players.push(...page.data.map(readPlayerSnapshot));
  while (page.nextToken) {
    page = await client.models.Player.listPlayersByManagerProfileId({
      managerProfileId,
      limit: 100,
      nextToken: page.nextToken,
    });
    if (page.errors?.length) {
      throw new Error(page.errors[0]?.message ?? "Could not load full match roster.");
    }
    players.push(...page.data.map(readPlayerSnapshot));
  }
  return players;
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
  let roster: Array<MatchPlayerSnapshot> = [];
  if (rosterIsBot) {
    const { data: bot, errors } = await client.models.BotTeam.get({ id: teamId });
    if (errors?.length) {
      throw new Error(errors[0]?.message ?? "Could not load bot roster.");
    }
    const raw = parseStoredJson(bot?.roster);
    if (Array.isArray(raw)) {
      roster = raw.filter(isMatchPlayerSource).map(readPlayerSnapshot);
    }
  } else {
    const players = await listHumanPlayers(teamId);
    roster = players;
  }
  return {
    teamId,
    teamName,
    isBot: botControlled || !profile || Boolean(profile.deletionDate),
    ...kit,
    division: Number(profile?.leagueLevel ?? 1),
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
    players: roster.map((player) => {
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
    }),
  };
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
  if (created.errors?.length) {
    const recovered = await client.models.MatchLiveEvent.get({ id });
    if (recovered.errors?.length || !recovered.data) {
      throw new Error(created.errors[0]?.message ?? "Could not publish match event.");
    }
  }
}

async function createHistory(match: Schema["Match"]["type"], teamId: string, isHome: boolean) {
  const opponentName = isHome ? String(match.awayTeamName) : String(match.homeTeamName);
  const teamName = isHome ? String(match.homeTeamName) : String(match.awayTeamName);
  const score = isHome ? Number(match.homeScore) : Number(match.awayScore);
  const opponentScore = isHome ? Number(match.awayScore) : Number(match.homeScore);
  const id = `history-${safeId(String(match.id))}-${safeId(teamId)}`;
  const created = await client.models.MatchHistory.create({
    id,
    matchHistoryPartition: "GLOBAL",
    managerProfileId: teamId,
    seasonMonth: String(match.seasonMonth),
    competitionType: String(match.competitionType),
    leagueLevel: match.competitionType === "league" ? match.leagueLevel : null,
    cupLevel: match.cupLevel,
    cupRound: match.cupRound,
    matchDateGmt: String(match.matchDateGmt),
    matchTimeGmt: String(match.matchTimeGmt ?? "19:00"),
    teamName,
    opponentTeamName: opponentName,
    isHome,
    teamScore: score,
    opponentScore,
    opponentIsBot: Boolean(isHome ? match.awayIsBot : match.homeIsBot),
    expiresAt: monthExpiryEpoch(String(match.seasonMonth)),
  });
  if (created.errors?.length) {
    const recovered = await client.models.MatchHistory.get({ id });
    if (recovered.errors?.length || !recovered.data) {
      throw new Error(created.errors[0]?.message ?? "Could not persist match history.");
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
        challengerRank === opponentRank
      ) {
        throw new Error("Challenge teams do not have distinct global ranking positions.");
      }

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

    actions.push({
      Update: {
        TableName: sessionTableName,
        Key: { id: { S: String(match.id) } },
        UpdateExpression: "SET #settledAt = :settledAt",
        ConditionExpression: "attribute_not_exists(#settledAt)",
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
    let claims: Array<FriendlyClaimRecord>;
    try {
      const raw: unknown = JSON.parse(
        String(latest.data.friendlyMatchClaimsJson ?? "[]"),
      ) as unknown;
      if (!Array.isArray(raw)) {
        throw new Error("invalid");
      }
      const rawItems: Array<unknown> = Array.from(raw, (item: unknown) => item);
      claims = rawItems.filter(isFriendlyClaimRecord);
    } catch {
      throw new Error("The weekly friendly claim data is invalid.");
    }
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
    const oldJson = String(latest.data.friendlyMatchClaimsJson ?? "[]");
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

export const handler = async (event: MatchEvent) => {
  const matchId = extractMatchId(event);
  const { data: match, errors: matchErrors } = await client.models.Match.get({ id: matchId });
  if (matchErrors?.length) {
    throw new Error(matchErrors[0]?.message ?? "Could not load match.");
  }
  if (!match) {
    return { matchId, status: "not_found" };
  }

  const homeTeamId = String(match.homeTeamId);
  const awayTeamId = String(match.awayTeamId);
  const teamIds = [...new Set([homeTeamId, awayTeamId])];
  const profileResults = await Promise.all(
    teamIds.map((id) => client.models.ManagerProfile.get({ id })),
  );
  const profileError = profileResults.find((result) => result.errors?.length)?.errors?.[0];
  if (profileError) {
    throw new Error(profileError.message ?? "Could not load match participants.");
  }
  const owners = profileResults.flatMap((result) =>
    result.data?.owner ? [String(result.data.owner)] : [],
  );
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
                leagueLevel:
                  typeof result.data.leagueLevel === "number" ? result.data.leagueLevel : null,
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
  const humanHomeJerseyColor = normalizeKitColor(homeProfile?.jerseyColor);
  const humanHomeShortsColor = normalizeKitColor(homeProfile?.shortsColor);
  const humanAwayJerseyColor = normalizeKitColor(awayProfile?.jerseyColor);
  const humanAwayShortsColor = normalizeKitColor(awayProfile?.shortsColor);
  const homeKit = {
    jerseyColor: homeBotControlled
      ? getBotKitColor(humanAwayJerseyColor, !awayBotControlled)
      : humanHomeJerseyColor,
    shortsColor: homeBotControlled
      ? getBotKitColor(humanAwayShortsColor, !awayBotControlled)
      : humanHomeShortsColor,
  };
  const awayKit = {
    jerseyColor: awayBotControlled
      ? getBotKitColor(humanHomeJerseyColor, !homeBotControlled)
      : humanAwayJerseyColor,
    shortsColor: awayBotControlled
      ? getBotKitColor(humanHomeShortsColor, !homeBotControlled)
      : humanAwayShortsColor,
  };
  const initialState = {
    matchId,
    field: { length: 100, width: 70, unit: "relative-units" },
    ball: { x: 50, y: 35, carrierTeamId: null },
    clockSeconds: 240,
    appliedCommandIds: [] as Array<string>,
    teams: [
      await loadTeamSnapshot(
        homeTeamId,
        String(match.homeTeamName),
        Boolean(match.homeIsBot) && !profileById.has(homeTeamId),
        homeBotControlled,
        true,
        profileById,
        homeKit,
      ),
      await loadTeamSnapshot(
        awayTeamId,
        String(match.awayTeamName),
        Boolean(match.awayIsBot) && !profileById.has(awayTeamId),
        awayBotControlled,
        false,
        profileById,
        awayKit,
      ),
    ],
  };
  const startIso = String(match.liveStartedAtIso ?? new Date().toISOString());
  if (
    match.status !== "completed" &&
    (match.status !== "live" ||
      Boolean(match.homeIsBot) !== homeBotControlled ||
      Boolean(match.awayIsBot) !== awayBotControlled)
  ) {
    const started = await client.models.Match.update({
      id: matchId,
      status: "live",
      liveStartedAtIso: startIso,
      homeIsBot: homeBotControlled,
      awayIsBot: awayBotControlled,
    });
    if (started.errors?.length) {
      throw new Error(started.errors[0]?.message ?? "Could not start match.");
    }
  }

  const plannedWinners = deterministicTryWinners(matchId, homeTeamId, awayTeamId);
  const session = await getOrCreateSession(matchId, startIso, plannedWinners, initialState);
  if (session.status === "completed") {
    return { matchId, status: "completed" };
  }
  const engineLeaseToken = await acquireEngineLease(matchId);
  if (!engineLeaseToken) {
    return { matchId, status: "already_running" };
  }
  const liveState = parseCurrentMatchState(session.currentStateJson, initialState);
  if (!session.currentStateJson) {
    const initialized = await client.models.MatchSession.update({
      id: matchId,
      currentStateJson: JSON.stringify(liveState),
    });
    if (initialized.errors?.length) {
      throw new Error(initialized.errors[0]?.message ?? "Could not initialize live match state.");
    }
  }
  const commandInbox = createMatchCommandInbox(matchId);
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
    const homeScore = homeTries * 5;
    const awayScore = awayTries * 5;
    const completed = await client.models.Match.update({
      id: matchId,
      homeScore,
      awayScore,
      homeIsBot: homeBotControlled,
      awayIsBot: awayBotControlled,
      status: "completed",
      expiresAt: expiry,
    });
    if (completed.errors?.length) {
      const recovered = await client.models.Match.get({ id: matchId });
      if (
        recovered.errors?.length ||
        recovered.data?.status !== "completed" ||
        recovered.data.homeScore !== homeScore ||
        recovered.data.awayScore !== awayScore
      ) {
        throw new Error(completed.errors[0]?.message ?? "Could not finalize match result.");
      }
    }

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
      await createHistory(finalMatch, teamId, teamId === homeTeamId);
    }
    await finalizeAdHocClaim(finalMatch);
    await settleChallengeRanking(finalMatch);
    await publishMatchEvent(
      matchId,
      4,
      "completed",
      {
        matchId,
        homeScore,
        awayScore,
        homeTeamName: String(match.homeTeamName),
        awayTeamName: String(match.awayTeamName),
        completedAtIso: new Date().toISOString(),
      },
      owners,
      expiry,
    );
    const sessionUpdated = await client.models.MatchSession.update({
      id: matchId,
      status: "completed",
      homeTries,
      awayTries,
      eventSequence: 4,
      tryWinnersJson: JSON.stringify(winners),
      currentStateJson: JSON.stringify(liveState),
      completedAtIso: new Date().toISOString(),
      engineLeaseUntilEpochSeconds: 0,
      expiresAt: expiry,
    });
    if (sessionUpdated.errors?.length) {
      throw new Error(
        sessionUpdated.errors[0]?.message ?? "Could not mark match session complete.",
      );
    }

    // Keep the existing settlement timing: pre-16:00 matches settle both human
    // teams immediately after full time; the daily job handles later matches.
    if (String(match.matchTimeGmt ?? "19:00") < "16:00") {
      for (const teamId of accountTeamIds) {
        const settlement = await lambdaClient.send(
          new InvokeCommand({
            FunctionName: env.DAILY_NEGLECT_DECAY_FUNCTION_NAME,
            InvocationType: "RequestResponse",
            Payload: new TextEncoder().encode(
              JSON.stringify({ managerProfileId: teamId, trigger: "post-match", matchId }),
            ),
          }),
        );
        if (settlement.FunctionError) {
          throw new Error(`Post-match settlement failed for ${teamId}.`);
        }
      }
    }

    return { matchId, status: "completed", homeScore, awayScore };
  } finally {
    commandInbox.close();
  }
};
