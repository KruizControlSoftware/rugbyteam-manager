import { a, defineData } from "@aws-amplify/backend";
import type { ClientSchema } from "@aws-amplify/backend";
import { createInitialSquad } from "../functions/create-initial-squad/resource";
import { createPlayer } from "../functions/create-player/resource";
import { dailyNeglectDecay } from "../functions/daily-neglect-decay/resource";
import { monthlySeasonRollover } from "../functions/monthly-season-rollover/resource";
import { initializeFirstSeason } from "../functions/initialize-first-season/resource";
import { updatePreferredMatchTime } from "../functions/update-preferred-match-time/resource";
import { dailyMatchDispatcher } from "../functions/daily-match-dispatcher/resource";
import { recordManagerHeartbeat } from "../functions/record-manager-heartbeat/resource";
import { simulateSingleMatch } from "../functions/simulate-single-match/resource";
import { recomputeLeagueStandings } from "../functions/recompute-league-standings/resource";
import { weeklyCupDraw } from "../functions/weekly-cup-draw/resource";
import { saveManagerLineup } from "../functions/save-manager-lineup/resource";
import { getManagerSeasonView } from "../functions/get-manager-season-view/resource";
import { getTodayMatchState } from "../functions/get-today-match-state/resource";
import { weeklyTrainingCycle } from "../functions/weekly-training-cycle/resource";
import { deleteManagerProfile } from "../functions/delete-manager-profile/resource";
import { scheduleProfileDeletion } from "../functions/schedule-profile-deletion/resource";
import { cancelProfileDeletion } from "../functions/cancel-profile-deletion/resource";
import { updateUserProfile } from "../functions/update-user-profile/resource";
import { deleteTrainingSchedule } from "../functions/delete-training-schedule/resource";
import { createTrainingOption } from "../functions/create-training-option/resource";
import { createTrainingSchedule } from "../functions/create-training-schedule/resource";
import { updateTrainingParticipants } from "../functions/update-training-participants/resource";
import { getMatchMenuAvailability } from "../functions/get-match-menu-availability/resource";
import { getOrderedGlobalRanking } from "../functions/get-ordered-global-ranking/resource";
import { getManagerMatchHistory } from "../functions/get-manager-match-history/resource";
import { getFriendlyMatchOptions } from "../functions/get-friendly-match-options/resource";
import { claimDailyChallenge } from "../functions/claim-daily-challenge/resource";
import { claimFriendlyMatch } from "../functions/claim-friendly-match/resource";
import { submitMatchCommand } from "../functions/submit-match-command/resource";
import { getMatchSession } from "../functions/get-match-session/resource";

// ToDo
// I tested a minimal `.secondaryIndexes((index) => [index("managerProfileId")])` declaration
// using the installed package and TypeScript 7.1.1-rc. It still fails because Amplify infers
// the index field type as `never`. So there isn’t a newer package version to try, and the
// workaround should stay for now.
//
// We can remove it once a newer Amplify release makes that minimal declaration pass `vp check`
// without a cast. The indexed query call-site casts are already removed.
/* oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Each use below names a scalar field declared in its model. */
const amplifyIndexField = (field: string): never => field as never;
// These tables are accessed by server functions using IAM schema rules only.
// A reserved Cognito group satisfies Amplify's model-level @auth requirement
// without granting access to ordinary signed-in clients.
const BACKEND_ONLY_AUTH_GROUP = "__backend_functions_only__";

// Build separate field instances for each journal while keeping their access rules identical.
function journalOwnerFields() {
  return {
    owner: a.string().authorization((allow) => [allow.owner().to(["read"])]),
    managerProfileId: a
      .id()
      .required()
      .authorization((allow) => [allow.owner().to(["read"])]),
  };
}

function journalProgressFields() {
  return {
    status: a.string().required(),
    plan: a.json().required(),
    expiresAt: a.integer(),
  };
}

const schema = a
  .schema({
    ManagerProfile: a
      .model({
        managerProfilePartition: a
          .string()
          .default("GLOBAL")
          .authorization((allow) => [allow.owner().to(["read"])]),
        owner: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        alias: a.string().required(),
        teamName: a.string().required(),
        jerseyColor: a
          .string()
          .default("#FFFFFF")
          .authorization((allow) => [allow.owner().to(["read"])]),
        shortsColor: a
          .string()
          .default("#FFFFFF")
          .authorization((allow) => [allow.owner().to(["read"])]),
        nationality: a.string().required(),
        preferredLanguage: a.string().required(),
        // Chosen once during onboarding so future invitations never interrupt kickoff.
        squadState: a.string().default("inactive"),
        previousDivision: a.integer().authorization((allow) => [allow.owner().to(["read"])]),
        previousDivisionSeasonMonth: a
          .string()
          .authorization((allow) => [allow.owner().to(["read"])]),
        avatarKey: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        budget: a.integer().default(500_000),
        isPlayersLocked: a.boolean().default(false),
        onboardingPlayerDraft: a.string(),
        // Private working copies only. Never read these as published settings or match state.
        aliasEditDraft: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        teamNameEditDraft: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        nationalityEditDraft: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        preferredLanguageEditDraft: a
          .string()
          .authorization((allow) => [allow.owner().to(["read"])]),
        jerseyColorEditDraft: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        shortsColorEditDraft: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        lineupEditDraft: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        // The player transaction owns this count. Readers can detect a lagging player index.
        rosterCount: a.integer().authorization((allow) => [allow.owner().to(["read"])]),
        isSquadInitialized: a.boolean().default(false),
        scrumCohesion: a.integer().default(0),
        lineoutSynchronisation: a.integer().default(0),
        halfbackLink: a.integer().default(0),
        defensiveLineChemistry: a.integer().default(0),
        setPieceRoutines: a.integer().default(0),
        phasePlayStructure: a.integer().default(0),
        lastTrainedSkills: a.json(),
        players: a.hasMany("Player", "managerProfileId"),
        currentWeek: a.integer().default(1),
        // The weekly transaction writes this GMT Monday alongside the new schedule.
        lastTrainingWeekStart: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        currentTrainingDay: a.integer().default(1),
        lineupRevision: a.integer().authorization((allow) => [allow.owner().to(["read"])]),
        trainingRevision: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        pendingTrainingRest: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        pendingTrainingCredits: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        nextTrainingPlan: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        lastProcessedGmtDate: a.string(), // e.g. '2026-12-13' (0:00 GMT daily check)
        lastDecayCheckedGmtDate: a.string(),
        division: a.integer().default(1), // 1 = Highest Tier
        lastMonthlyRolloverMonth: a.string(), // e.g. '2026-12'
        preferredMatchTimeGmt: a.string().default("19:00"), // 'HH:mm' in 24h GMT
        kickoffRevision: a.integer().authorization((allow) => [allow.owner().to(["read"])]),
        pendingPreferredMatchTimeGmt: a
          .string()
          .authorization((allow) => [allow.owner().to(["read"])]),
        preferredMatchTimeEffectiveDateGmt: a
          .string()
          .authorization((allow) => [allow.owner().to(["read"])]),
        lastActiveAtIso: a.string(), // ISO timestamp updated by dashboard heartbeat
        avatarCleanupKey: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        avatarUpdateLeaseToken: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        avatarUpdateLeaseUntilEpochSeconds: a
          .integer()
          .authorization((allow) => [allow.owner().to(["read"])]),
        // Missing on existing profiles until their next Schedule or Undo.
        deletionRevision: a.integer().authorization((allow) => [allow.owner().to(["read"])]),
        deletionDate: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        // Confirmed loss of the original login. Only a trusted recovery process
        // may defer this deletion or arrange a verified transfer before cleanup.
        orphanedAt: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        deletionStartedAt: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        // This is a daily idempotency claim only. The fake match score and event log
        // remain client-only until the real match engine owns match creation/results.
        // Game-engine migration: move the unique profile/date key to the persisted Match
        // record, keep its conditional create/retry contract, then remove these claim fields.
        dailyChallengeGmtDate: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        dailyChallengeOpponentTeamId: a.id().authorization((allow) => [allow.owner().to(["read"])]),
        dailyChallengeOpponentName: a
          .string()
          .authorization((allow) => [allow.owner().to(["read"])]),
        dailyChallengeOpponentDivision: a
          .integer()
          .authorization((allow) => [allow.owner().to(["read"])]),
        dailyChallengeOpponentBotControlled: a
          .boolean()
          .authorization((allow) => [allow.owner().to(["read"])]),
        dailyChallengeOpponentRanking: a
          .integer()
          .authorization((allow) => [allow.owner().to(["read"])]),
        dailyChallengeSeed: a.integer().authorization((allow) => [allow.owner().to(["read"])]),
        dailyChallengeStatus: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        // Server-owned weekly friendly-match slots; retain at most five opponent/seed
        // snapshots and status values, never a fake score or simulation event log.
        // Game-engine migration: key persisted Match records by profile + GMT week +
        // slot, keep the same atomic claim/retry contract, and remove these profile fields.
        friendlyMatchGmtWeek: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        friendlyMatchClaimsJson: a.string().authorization((allow) => [allow.owner().to(["read"])]),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("squadState")).queryField("listManagersBySquadState"),
        index(amplifyIndexField("managerProfilePartition"))
          .sortKeys([amplifyIndexField("deletionDate")])
          .queryField("listManagersByPartitionAndDeletionDate"),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner").to(["read"])]),

    GlobalRanking: a
      .model({
        teamId: a.id().required(),
        ranking: a.integer().required(),
        delta: a.integer().default(0),
        globalRankingPartition: a.string().default("GLOBAL"),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("globalRankingPartition"))
          .sortKeys([amplifyIndexField("ranking")])
          .queryField("listGlobalRankingsByGlobalRankingPartition"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    ProfileDeletionRun: a
      .model({
        profileDeletionRunPartition: a.string().default("GLOBAL"),
        owner: a.string().required(),
        ownerSub: a.string().required(),
        managerProfileId: a.id().required(),
        avatarKey: a.string(),
        avatarCleanupKey: a.string(),
        status: a.string().required(),
        deletionDate: a.string(),
        cleanupLeaseToken: a.string(),
        cleanupLeaseUntilEpochSeconds: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("ownerSub")).queryField("listProfileDeletionRunsByOwnerSub"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    Player: a
      .model({
        playerPartition: a
          .string()
          .default("GLOBAL")
          .authorization((allow) => [allow.owner().to(["read"])]),
        owner: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        managerProfileId: a
          .id()
          .required()
          .authorization((allow) => [allow.owner().to(["read"])]),
        managerProfile: a.belongsTo("ManagerProfile", "managerProfileId"),
        name: a.string().required(),
        status: a.string().required(),
        positionGroup: a.string().required(),
        templatePosition: a.integer().authorization((allow) => [allow.owner().to(["read"])]),
        templateApplied: a.boolean().authorization((allow) => [allow.owner().to(["read"])]),
        lineupSlot: a.integer(),
        age: a.integer().required(),
        constitution: a.integer().required(),
        height: a.integer().required(),
        strength: a.integer().required(),
        speed: a.integer().required(),
        agility: a.integer().required(),
        stamina: a.integer().required(),
        handling: a.integer().required(),
        tackling: a.integer().required(),
        rucking: a.integer().required(),
        kicking: a.integer().required(),
        vision: a.integer().required(),
        composure: a.integer().required(),
        discipline: a.integer().required(),
        aggression: a.integer().required(),
        energy: a.integer().required(),
        morale: a.integer().required(),
        availableTrainingPoints: a.integer().required(),
        managerAttunement: a
          .integer()
          .default(50)
          .validate((value) => value.gte(0).lte(100)),
        playerSynergies: a.json(),
        lastTrainedAttributes: a.json(),
        lastTrainedSynergies: a.json(),
        lastRolloverMonth: a.string(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("managerProfileId")).queryField("listPlayersByManagerProfileId"),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner").to(["read"])]),

    getClubDraft: a
      .query()
      .arguments({ managerProfileId: a.id().required() })
      .returns(a.string())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(createInitialSquad)),

    saveClubDraft: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        expectedDraft: a.string().required(),
        nextDraft: a.string().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(createInitialSquad)),

    registerTeam: a
      .mutation()
      .arguments({
        managerProfileId: a.id(),
        expectedDraft: a.string(),
        alias: a.string().required(),
        teamName: a.string().required(),
        nationality: a.string().required(),
        preferredLanguage: a.string().required(),
        preferredMatchTimeGmt: a.string().required(),
        jerseyColor: a.string(),
        shortsColor: a.string(),
        autoGenerateSquad: a.boolean(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(createInitialSquad)),

    saveOnboardingProgress: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        action: a.string().required(),
        expectedDraft: a.string().required(),
        nextDraft: a.string().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(createPlayer)),

    generateInitialSquad: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        expectedDraft: a.string().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(createPlayer)),

    createCustomPlayer: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        playerId: a.id(),
        expectedCount: a.integer().required(),
        expectedDraft: a.string().required(),
        name: a.string().required(),
        status: a.string().required(),
        positionGroup: a.string().required(),
        templatePosition: a.integer(),
        templateApplied: a.boolean(),
        age: a.integer().required(),
        constitution: a.integer().required(),
        height: a.integer().required(),
        strength: a.integer().required(),
        speed: a.integer().required(),
        agility: a.integer().required(),
        stamina: a.integer().required(),
        handling: a.integer().required(),
        tackling: a.integer().required(),
        rucking: a.integer().required(),
        kicking: a.integer().required(),
        vision: a.integer().required(),
        composure: a.integer().required(),
        discipline: a.integer().required(),
      })
      .returns(a.ref("Player"))
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(createPlayer)),

    getManagerLineup: a
      .query()
      .arguments({ managerProfileId: a.id().required() })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(saveManagerLineup)),

    saveManagerLineup: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        assignments: a.json().required(),
        expectedRevision: a.integer().required(),
        expectedDraft: a.string(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(saveManagerLineup)),

    TrainingOption: a
      .model({
        trainingOptionPartition: a
          .string()
          .default("GLOBAL")
          .authorization((allow) => [allow.owner().to(["read"])]),
        owner: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        managerProfileId: a
          .id()
          .required()
          .authorization((allow) => [allow.owner().to(["read"])]),
        name: a.string().required(),
        description: a.string().required(),
        level: a.string().required(), // 'Team' | 'Group' | 'Individual'
        eligible: a.string().required(), // 'active' | 'all'
        tacticalUnits: a.string().required().array(),
        maxParticipants: a.integer().required(), // 1..25 or 1..35
        durationDays: a.integer().required(), // 1..5
        trainingLanes: a.integer().required(), // 1..3
        teamBenefit: a.json().required(),
        playerBenefit: a.json().required(),
        isActive: a.boolean().default(true),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("managerProfileId")).queryField(
          "listTrainingOptionsByManagerProfileId",
        ),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner").to(["read"])]),

    TrainingSchedule: a
      .model({
        trainingSchedulePartition: a
          .string()
          .default("GLOBAL")
          .authorization((allow) => [allow.owner().to(["read"])]),
        owner: a.string().authorization((allow) => [allow.owner().to(["read"])]),
        managerProfileId: a
          .id()
          .required()
          .authorization((allow) => [allow.owner().to(["read"])]),
        trainingOptionId: a
          .id()
          .required()
          .authorization((allow) => [allow.owner().to(["read"])]),
        exerciseName: a.string().required(),
        weekNumber: a.integer().required(),
        startDay: a.integer().required(), // 1..5
        laneIndex: a.integer().required(), // 0..2
        durationDays: a.integer().required(), // 1..5
        trainingLanes: a.integer().required(), // 1..3
        participantIds: a.json().required(), // string[]
        originalStartDay: a.integer(),
        originalDurationDays: a.integer(),
        laneMasks: a.string(),
        daysCompleted: a.integer().default(0),
        appliedTeamGains: a.json(),
        status: a.string().default("scheduled"),
        cleanupStartedAt: a.datetime(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("managerProfileId"))
          .sortKeys([amplifyIndexField("weekNumber")])
          .queryField("listTrainingSchedulesByManagerAndWeek"),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner").to(["read"])]),

    DailySettlement: a
      .model({
        dailySettlementPartition: a
          .string()
          .default("GLOBAL")
          .authorization((allow) => [allow.owner().to(["read"])]),
        ...journalOwnerFields(),
        gmtDate: a.string().required(),
        ...journalProgressFields(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("status"))
          .sortKeys([amplifyIndexField("gmtDate")])
          .queryField("listDailySettlementsByStatusAndDate"),
        index(amplifyIndexField("managerProfileId"))
          .sortKeys([amplifyIndexField("status")])
          .queryField("listDailySettlementsByManagerAndStatus"),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner").to(["read"])]),

    WeeklyCycleRun: a
      .model({
        weeklyCycleRunPartition: a
          .string()
          .default("GLOBAL")
          .authorization((allow) => [allow.owner().to(["read"])]),
        ...journalOwnerFields(),
        weekStartGmt: a.string().required(),
        ...journalProgressFields(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("status"))
          .sortKeys([amplifyIndexField("weekStartGmt")])
          .queryField("listWeeklyCycleRunsByStatusAndWeek"),
        index(amplifyIndexField("managerProfileId"))
          .sortKeys([amplifyIndexField("status")])
          .queryField("listWeeklyCycleRunsByManagerAndStatus"),
      ])
      .authorization((allow) => [allow.ownerDefinedIn("owner").to(["read"])]),

    MonthlyRolloverRun: a
      .model({
        monthlyRolloverRunPartition: a.string().default("GLOBAL"),
        owner: a.string(),
        month: a.string().required(),
        phase: a.string().required(),
        managerIndexBackfilledAt: a.integer(),
        expiresAt: a.integer(),
      })
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    LeagueStanding: a
      .model({
        leagueStandingPartition: a.string().default("GLOBAL"),
        seasonMonth: a.string().required(),
        division: a.integer().required(),
        teamId: a.string().required(),
        teamName: a.string().required(),
        isBot: a.boolean().required(),
        rank: a.integer().required(),
        played: a.integer().required(),
        won: a.integer().required(),
        drawn: a.integer().required(),
        lost: a.integer().required(),
        pointsFor: a.integer().required(),
        pointsAgainst: a.integer().required(),
        bonusPoints: a.integer().required(),
        tablePoints: a.integer().required(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("seasonMonth"))
          .sortKeys([amplifyIndexField("division")])
          .queryField("listStandingsBySeasonAndDivision"),
        index(amplifyIndexField("teamId")).queryField("listStandingsByTeamId"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    BotTeam: a
      .model({
        botTeamPartition: a.string().default("GLOBAL"),
        seasonMonth: a.string().required(), // e.g. '2026-12'
        division: a.integer().required(),
        name: a.string().required(),
        roster: a.json().required(), // 25 virtual players: 15 starters and 10 replacements
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("seasonMonth"))
          .sortKeys([amplifyIndexField("division")])
          .queryField("listBotsBySeasonAndDivision"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    MatchSimulation: a
      .model({
        matchSimulationPartition: a.string().default("GLOBAL"),
        matchId: a.id().required(),
        result: a.json().required(),
        expiresAt: a.integer(),
      })
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    // Server-owned durable state lets a retried worker resume the same match.
    MatchSession: a
      .model({
        matchSessionPartition: a.string().default("GLOBAL"),
        matchId: a.id().required(),
        status: a.enum(["starting", "live", "completed", "failed"]),
        startedAtIso: a.string().required(),
        completedAtIso: a.string(),
        seed: a.integer().required(),
        initialStateJson: a.json().required(),
        currentStateJson: a.json(),
        homeTries: a.integer().default(0),
        awayTries: a.integer().default(0),
        eventSequence: a.integer().default(0),
        tryWinnersJson: a.string().default("[]"),
        // Per-side storage remaining for receipts and checkpointed commands.
        homeCommandBytesLeft: a.integer(),
        awayCommandBytesLeft: a.integer(),
        homeInstructionAt: a.string(),
        awayInstructionAt: a.string(),
        engineLeaseToken: a.string(),
        engineLeaseUntilEpochSeconds: a.integer(),
        challengeRankingSettledAtIso: a.string(),
        challengeHomeDelta: a.integer(),
        expiresAt: a.integer(),
      })
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    // Amplify Data delivers these owner-scoped creates over its managed WebSocket.
    // A row is copied once per participant and visible only to those two accounts.
    MatchLiveEvent: a
      .model({
        matchLiveEventPartition: a.string().default("GLOBAL"),
        matchId: a.id().required(),
        sequence: a.integer().required(),
        eventType: a.string().required(),
        payload: a.json().required(),
        owners: a.string().array().required(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("matchId"))
          .sortKeys([amplifyIndexField("sequence")])
          .queryField("listMatchLiveEventsByMatchAndSequence"),
      ])
      .authorization((allow) => [
        allow.ownersDefinedIn("owners").to(["read"]),
        allow.groups([BACKEND_ONLY_AUTH_GROUP]),
      ]),

    // Client commands are accepted only through submitMatchCommand. The worker
    // consumes them at the next engine cycle; trigger evaluation is a no-op hook
    // until the full simulation engine is implemented.
    MatchCommand: a
      .model({
        matchCommandPartition: a.string().default("GLOBAL"),
        matchId: a.id().required(),
        managerProfileId: a.id().required(),
        commandId: a.string().required(),
        commandType: a.enum(["strategy", "replacement", "trigger"]),
        payload: a.json().required(),
        submittedAtIso: a.string().required(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("matchId"))
          .sortKeys([amplifyIndexField("submittedAtIso")])
          .queryField("listMatchCommandsByMatchAndTime"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    Match: a
      .model({
        matchPartition: a.string().default("GLOBAL"),
        seasonMonth: a.string().required(),
        competitionType: a.string().required(), // 'league' | 'cup' | 'challenge' 'friendly'
        division: a.integer(), // for league matches
        cupLevel: a.integer(), // 1 = Top 16 cup, 2 = Next 16, etc.
        cupRound: a.integer(), // 1 = R16, 2 = QF, 3 = SF, 4 = Final
        matchDateGmt: a.string().required(), // 'YYYY-MM-DD'
        matchTimeGmt: a.string().default("19:00"), // 'HH:mm' in 24h GMT
        homeTeamId: a.string().required(), // managerProfileId or botTeamId
        homeTeamName: a.string().required(),
        homeIsBot: a.boolean().default(false),
        awayTeamId: a.string().required(),
        awayTeamName: a.string().required(),
        awayIsBot: a.boolean().default(false),
        initiatorTeamId: a.id(),
        initiatorFriendlySlot: a.integer(),
        initiatorFriendlyWeek: a.string(),
        // Set by the server for friendly/challenge matches to preserve incoming vs
        // outgoing notification semantics; null for scheduled competitions.
        initiatedByHomeTeam: a.boolean(),
        homeScore: a.integer(),
        awayScore: a.integer(),
        status: a.enum(["scheduled", "live", "completed"]),
        liveStartedAtIso: a.string(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("status"))
          .sortKeys([amplifyIndexField("matchDateGmt")])
          .queryField("listMatchesByStatusAndDate"),
        index(amplifyIndexField("seasonMonth"))
          .sortKeys([amplifyIndexField("competitionType")])
          .queryField("listMatchesBySeasonAndCompetition"),
        index(amplifyIndexField("seasonMonth"))
          .sortKeys([amplifyIndexField("division"), amplifyIndexField("competitionType")])
          .queryField("listMatchesBySeasonDivisionAndCompetition"),
        index(amplifyIndexField("cupLevel"))
          .sortKeys([amplifyIndexField("seasonMonth")])
          .queryField("listMatchesByCupLevelAndSeason"),
        index(amplifyIndexField("homeTeamId"))
          .sortKeys([amplifyIndexField("matchDateGmt")])
          .queryField("listMatchesByHomeTeamAndDate"),
        index(amplifyIndexField("awayTeamId"))
          .sortKeys([amplifyIndexField("matchDateGmt")])
          .queryField("listMatchesByAwayTeamAndDate"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    SeasonArchive: a
      .model({
        seasonArchivePartition: a.string().default("GLOBAL"),
        seasonMonth: a.string().required(), // e.g. '2026-11'
        division: a.integer().required(),
        standings: a.json().required(), // Compact sorted array of final league table rows
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("division"))
          .sortKeys([amplifyIndexField("seasonMonth")])
          .queryField("listArchivesByDivisionAndSeason"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    MatchHistory: a
      .model({
        matchHistoryPartition: a.string().default("GLOBAL"),
        managerProfileId: a.id().required(),
        seasonMonth: a.string().required(),
        competitionType: a.string().required(),
        division: a.integer(),
        cupLevel: a.integer(),
        cupRound: a.integer(),
        matchDateGmt: a.string().required(),
        matchTimeGmt: a.string().required(),
        teamName: a.string().required(),
        opponentTeamName: a.string().required(),
        isHome: a.boolean().required(),
        teamScore: a.integer().required(),
        opponentScore: a.integer().required(),
        opponentIsBot: a.boolean().required(),
        expiresAt: a.integer(),
        historyExpiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [
        index(amplifyIndexField("managerProfileId"))
          .sortKeys([amplifyIndexField("matchDateGmt")])
          .queryField("listMatchHistoryByManagerAndDate"),
      ])
      .authorization((allow) => [allow.groups([BACKEND_ONLY_AUTH_GROUP])]),

    initializeFirstSeason: a
      .mutation()
      .arguments({
        submittedRevision: a.string().required(),
        expectedLineupDraft: a.string().required(),
        managerProfileId: a.id().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(initializeFirstSeason)),

    updatePreferredMatchTime: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        preferredMatchTimeGmt: a.string().required(),
        expectedRevision: a.integer().required(),
        expectedEffectiveDateGmt: a.date().required(),
      })
      .returns(a.string())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(updatePreferredMatchTime)),

    recordManagerHeartbeat: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
      })
      .returns(a.string())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(recordManagerHeartbeat)),

    getManagerSeasonView: a
      .query()
      .arguments({
        managerProfileId: a.id().required(),
        seasonMonth: a.string().required(),
        division: a.integer().required(),
        archiveSeasonMonth: a.string(),
        purpose: a.string(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(getManagerSeasonView)),

    getTodayMatchState: a
      .query()
      .arguments({ managerProfileId: a.id().required(), gmtDate: a.string().required() })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(getTodayMatchState)),

    getMatchMenuAvailability: a
      .query()
      .arguments({ managerProfileId: a.id().required() })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(getMatchMenuAvailability)),

    getOrderedGlobalRanking: a
      .query()
      .arguments({ page: a.integer(), byDelta: a.boolean(), descending: a.boolean() })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(getOrderedGlobalRanking)),

    getManagerMatchHistory: a
      .query()
      .arguments({ managerProfileId: a.id().required(), beforeDate: a.date() })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(getManagerMatchHistory)),

    getFriendlyMatchOptions: a
      .query()
      .arguments({
        managerProfileId: a.id().required(),
        mode: a.string().required(),
        claimedMatchId: a.id(),
        page: a.integer(),
        search: a.string(),
        sortBy: a.string(),
        reuseDirectory: a.boolean(),
        ranking: a.integer(),
        expectedTeamName: a.string(),
        expectedOpponentRef: a.string(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(getFriendlyMatchOptions)),

    claimDailyChallenge: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        action: a.string().required(),
        challengeDateGmt: a.string(),
        ranking: a.integer(),
        expectedTeamName: a.string(),
        expectedOpponentRef: a.string(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(claimDailyChallenge)),

    claimFriendlyMatch: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        action: a.string().required(),
        slot: a.integer().required(),
        ranking: a.integer(),
        expectedTeamName: a.string(),
        expectedOpponentRef: a.string(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(claimFriendlyMatch)),

    submitMatchCommand: a
      .mutation()
      .arguments({
        matchId: a.id().required(),
        managerProfileId: a.id().required(),
        commandId: a.string().required(),
        commandType: a.string().required(),
        payload: a.json().required(),
      })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(submitMatchCommand)),

    getActiveMatchSession: a
      .query()
      .arguments({ matchId: a.id().required(), managerProfileId: a.id().required() })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(getMatchSession)),

    scheduleProfileDeletion: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        confirmationAlias: a.string().required(),
        expectedRevision: a.integer().required(),
        expectedCreatedAt: a.string().required(),
      })
      .returns(a.string())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(scheduleProfileDeletion)),

    cancelProfileDeletion: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        expectedDate: a.string().required(),
        expectedRevision: a.integer().required(),
        expectedCreatedAt: a.string().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(cancelProfileDeletion)),

    saveDashboardDraft: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        expectedCreatedAt: a.string().required(),
        field: a.string().required(),
        expectedDraft: a.string(),
        nextDraft: a.string().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(updateUserProfile)),

    updateUserProfile: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        alias: a.string(),
        expectedAlias: a.string(),
        teamName: a.string(),
        expectedTeamName: a.string(),
        nationality: a.string(),
        expectedNationality: a.string(),
        preferredLanguage: a.string(),
        expectedPreferredLanguage: a.string(),
        jerseyColor: a.string(),
        expectedJerseyColor: a.string(),
        shortsColor: a.string(),
        expectedShortsColor: a.string(),
        avatarKey: a.string(),
        expectedAvatarKey: a.string(),
        expectedDrafts: a.string(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(updateUserProfile)),

    settleTrainingOnLogin: a
      .mutation()
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(dailyNeglectDecay)),

    removeOwnedTrainingSchedule: a
      .mutation()
      .arguments({
        settledTrainingDate: a.date(),
        managerProfileId: a.id().required(),
        trainingScheduleId: a.id().required(),
        expectedRevision: a.string().required(),
        expectedUpdatedAt: a.datetime().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(deleteTrainingSchedule)),

    createTrainingOptionForManager: a
      .mutation()
      .arguments({
        managerProfileId: a.id().required(),
        optionId: a.id(),
        name: a.string().required(),
        description: a.string().required(),
        level: a.string().required(),
        eligible: a.string().required(),
        tacticalUnits: a.string().required().array(),
        maxParticipants: a.integer().required(),
        durationDays: a.integer().required(),
        trainingLanes: a.integer().required(),
        teamBenefit: a.json().required(),
        playerBenefit: a.json().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(createTrainingOption)),

    createTrainingScheduleForManager: a
      .mutation()
      .arguments({
        settledTrainingDate: a.date(),
        expectedRevision: a.string().required(),
        managerProfileId: a.id().required(),
        trainingOptionId: a.id().required(),
        exerciseName: a.string().required(),
        weekNumber: a.integer().required(),
        startDay: a.integer().required(),
        laneIndex: a.integer().required(),
        durationDays: a.integer().required(),
        trainingLanes: a.integer().required(),
        participantIds: a.json().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(createTrainingSchedule)),

    updateTrainingParticipants: a
      .mutation()
      .arguments({
        settledTrainingDate: a.date(),
        expectedRevision: a.string().required(),
        expectedUpdatedAt: a.datetime().required(),
        managerProfileId: a.id().required(),
        trainingScheduleId: a.id().required(),
        participantIds: a.json().required(),
      })
      .returns(a.boolean())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(updateTrainingParticipants)),
  })
  .authorization((allow) => [
    allow.resource(createPlayer),
    allow.resource(createInitialSquad),
    allow.resource(saveManagerLineup),
    allow.resource(getManagerSeasonView),
    allow.resource(getTodayMatchState),
    allow.resource(getMatchMenuAvailability),
    allow.resource(getOrderedGlobalRanking),
    allow.resource(getManagerMatchHistory),
    allow.resource(getFriendlyMatchOptions),
    allow.resource(claimDailyChallenge),
    allow.resource(claimFriendlyMatch),
    allow.resource(submitMatchCommand),
    allow.resource(getMatchSession),
    allow.resource(dailyNeglectDecay),
    allow.resource(weeklyTrainingCycle),
    allow.resource(monthlySeasonRollover),
    allow.resource(initializeFirstSeason),
    allow.resource(recordManagerHeartbeat),
    allow.resource(simulateSingleMatch),
    allow.resource(dailyMatchDispatcher),
    allow.resource(recomputeLeagueStandings),
    allow.resource(weeklyCupDraw),
    allow.resource(deleteManagerProfile),
    allow.resource(scheduleProfileDeletion),
    allow.resource(cancelProfileDeletion),
    allow.resource(updateUserProfile),
    allow.resource(deleteTrainingSchedule),
    allow.resource(createTrainingOption),
    allow.resource(createTrainingSchedule),
    allow.resource(updateTrainingParticipants),
  ]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "userPool",
  },
});
