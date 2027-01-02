# Vite+ Monorepo Starter

A starter for creating a Vite+ monorepo.

## Development

### Dependency security updates

Use Vite+ 1.12.0 or later for the global launcher. Check the launcher and
workspace versions with `vp --version`. Keep the `vite` alias in
`pnpm-workspace.yaml` aligned with the core version used by `vite-plus`.

The workspace overrides cover older transitive requests in Amplify, the web
build and developer tools. Check whether each override is still needed when
upgrading the parent package. Update GraphQL Tools schema and utilities
together. The older schema package can fail during model generation even
when the dependency audit is clean.

Keep the workspace and Amplify deployer on `tsx` 4.23.16 or later for the
private transform cache fix (CVE-2026-160213). The deployer pins an older
release, so the scoped override uses the workspace catalogue until that
pin changes. Its compatibility test loads TypeScript with the deployer's
own loader.

Keep the Amplify model and form generators on compatible releases of the
AppSync model generation plugin. The four Amplify overrides select
OpenTelemetry API 1.9.0 within their supported ranges while the tracing
SDK requires a version below 1.10. Recheck those pins when Amplify updates
its tracing SDK.

Amplify's React form generator probes `localStorage` on Node through
TypeScript VFS during CLI startup and through Prettier's TypeScript parser
when formatting forms. Keep the two scoped overrides until the generator
uses fixed releases. Check startup with `pnpm exec ampx --version` and
`pnpm exec ampx sandbox --help`. The compatibility tests also exercise
form formatting and declaration generation.

The `fetch-blob` patch uses Node's built-in `DOMException` when a file changes
during a read. Remove the patch and its matching dependency override together
when the upstream package drops the polyfill.

Run `pnpm audit deprecations` and `pnpm peers check` after dependency updates.
Run `vp test amplify/dependency-compatibility.test.mjs` to check model, query
and type generation, tracing, file reads, stack validation and file matching.
Include a full build and review generated function bundles when changing
Amplify tooling. Amplify's platform code can bring a separate copy of Zod
into those bundles.

### Frankfurt sandbox

With deployment approval and the intended AWS project selected on the default profile, run
`vp run sandbox` from the repository root. This builds the shared schemas and runs Amplify
once for `rugbytest` in `eu-central-1`. Wait for the **whole task** to finish. Amplify
can return zero after a rollback. Keep other checks out of the deployment window because
Amplify rewrites generated function environment types during synthesis.

The task requires a fresh CDK assembly and stages the generated client configuration.
It checks the root and nested stacks against the original templates, matches the client
endpoints and resources, verifies the deployed Lambda package hashes and execution roles,
and checks AppSync inline policy assignments. It accepts a matching unchanged stack.
After verification it replaces `amplify_outputs.json` and runs `vp check`.

Run **`vp run sandbox:verify`** for the same read-only AWS checks against the existing
local assembly and client configuration. This command does not build, deploy or write
outputs. It checks the last local assembly, so it cannot certify unsynthesised source
changes. Use `vp check` for offline validation when generated types are available.

Verification has a three-minute deadline. The default profile needs CloudFormation
DescribeStacks, GetTemplate and ListStackResources, Lambda GetFunctionConfiguration,
IAM ListRolePolicies and read access to the CDK asset objects. The verifier uses S3
full-object SHA-256 metadata where available and otherwise streams the ZIP to hash it.
It checks policy assignments and the templates that define the grants. It does not
perform a full IAM drift or effective permissions audit.

If deployment or verification fails, the previous local client configuration stays
in place. Inspect the root and affected nested stack events before retrying. AWS may
have completed an update even if verification failed. Check access, package hashes
and stack status first. There is no automatic redeployment or rollback by the verifier.

#### Upgrading a populated sandbox to reservation-only alias checks

New empty sandboxes need no migration. Before upgrading a populated sandbox,
keep the previous transactional alias writers in place until the checks below
pass. If an older writer can still save a profile without reserving the alias,
pause those writes first. Obtain approval for the specific target and backfill.

1. Verify the selected project, Region, stack and both table bindings. Page
   through consistent reads of profile `id`, `owner`, `alias` and reservation
   `id`, `managerProfileId`. Report counts only.
2. Require each profile ID to equal its owner's subject (before any `::`
   suffix). Check for valid aliases and unique subjects and normalized aliases
   using `aliasKey`. Stop on any mismatch, duplicate or orphaned reservation.
3. For each missing reservation, transact a condition check on the unchanged
   profile owner and original alias with a put of the normalized alias key and
   profile ID conditioned on `attribute_not_exists(id)`. Stop and recheck on a
   conflict. Never replace another manager's claim or rewrite profiles.
4. Repeat the checks. Deploy only once every profile has exactly its own
   reservation. Repeat this verification if restoring either table from backup.

Registration looks up the signed-in manager by key. Both registration and
renaming claim the new alias in the same transaction as the profile write.
Permanent profile removal records the current and pending avatar paths after
claiming the profile. Cleanup checks both paths on other profiles before
deleting a file. If a legacy path lacks the owner's subject, stop and verify
its ownership independently. Keep the deletion journal for a safe retry.
Never infer ownership from a filename or remove a shared file manually.

The global ranking reads the ranking index to count and sort entries. Numeric
pages need names for at most 25 clubs, including the featured three. Name
sorting and search request the full list and filter it in the browser. The
daily cache is optional and a dashboard refresh can request fresh data.

The Friendly selector searches and sorts eligible clubs on the server and
returns up to 25 names and ranks per page. Opening or reactivating it reads
the ranking and active-squad indexes. Ranked clubs missing from the squad
index are checked in batches of up to 100. Only the compact directory can
be reused for up to 15 seconds on the same worker while browsing. Every
page checks the requesting club, weekly allowance and current fixtures.
Preview and match creation independently verify the selected opponent.
The Challenge selector still filters its five candidates locally.

Both lists return an opaque opponent reference scoped to the requesting
club. Pass it back as `expectedOpponentRef` with the name and rank for
preview and confirmation. A changed rank holder requires a new selection,
even when both clubs have the same name. The server independently checks
eligibility and reserves the actual clubs and ranks in the existing
transaction. Recovery of a committed match uses the recorded opponent.

For live Friendly and Challenge matches, the claim response includes the
fixture’s original `liveStartedAtIso`, including on a retry. The dashboard
uses that UTC instant for the competition date, kick-off minute and initial
countdown. The Live Match Window displays the kick-off in local time.

Outgoing Friendlies use slots 1 through 5 in order, starting each Monday
at 00:00 GMT. Only the last slot may be awaiting a result. A deleted
opponent still counts towards the limit. The menu, opponent list, match
preview, confirmation and full-time worker validate the same records.
When the last slot is taken after listing, a direct Friendly preview returns
`{ "kind": "limit", "matchesRemaining": 0 }`, just like a limit at confirmation.
The client uses these fields to close the preview. If the records are
inconsistent, System Status explains why Friendlies are unavailable.
The worker preserves the records for recovery. A delayed result cannot
use a slot from a later week.

#### Amplify root authorization diagnostics

The transformer bundled with `@aws-amplify/graphql-api-construct@1.22.5`
warns about an empty parent object before checking the authorization rule.
The version-specific pnpm patch in `patches/` skips that diagnostic only for
Lambda queries and mutations with a single authenticated Cognito user pool
rule. These rely on the caller's identity. Keep ownership, participation and
administrator checks in the handlers. The patch changes no access rules.

On an Amplify upgrade, check whether the upstream transformer still warns on
these operations. If fixed, remove the patch and its `patchedDependencies`
entry, refresh the lockfile with `vp install` and review
`amplify/data/root-authorization.test.mjs` against the new transformer.
Compare the generated AppSync schema, authorization templates and IAM policies
before deploying.

### Local development commands

- Check everything is ready:

```bash
vp run ready
```

- Run the tests:

```bash
vp run -r test
```

- Build the monorepo:

```bash
vp run -r build
```

- Run the development server:

```bash
vp run dev
```

## Training settlement and the rolling week

Signing in on a training day at or after 16:00 GMT asks the server to settle
the authenticated club’s training. Existing match triggers share the same daily
journal. A club can still start a match after signing in, so the server defers
any match-dependent rest bonus until it can check the closed day.

At midnight GMT, past days stay on their original dates and remain read-only
until the club's processing date and every affected drill confirm progress.
The planner then shows next week's dates and edits only the repeats. A stale
request cannot change a past booking, even during a delayed rollover. The
weekly checkpoint also prevents last week's drills being treated as upcoming
bookings on Monday.

The midnight workflow starts with the previous GMT day's training and losses.
It retries failed pages with the original date. Monthly rollover, weekly
training, standings and Cup jobs wait for successful completion of all pages.
If a page still fails after retries, inspect the failed workflow and its queue
before advancing any dependent job. The separate 23:59 schedule is retired.

After the cutoff and confirmed processing in every lane, released weekdays
show next week’s dates. Booking into a released column edits only next week.
An unfinished current drill remains visible on its remaining days. Explicitly
stopping it can forfeit benefits. The planner uses recorded days to calculate
partial credit and never charges the same energy twice.

When a new booking displaces an automatic repeat, the planner looks for the
same set of free lanes from the first clash through the repeat’s final day.
This includes days still hidden in the rolling view. A move keeps earlier
days and participants in place. If no such set exists, the planner removes
the entire repeat from next week. This week’s training continues unchanged.

## Checking failed match and season jobs

The `MidnightSeasonJobsStack` defines ten CloudWatch alarms in Frankfurt.
Open **CloudWatch → Alarms → All alarms** and filter by the names below.
CloudFormation adds a stack prefix and a suffix. The alarms run in AWS even
when the app is closed. They have no automatic recovery actions or external
recipients. Use **History** to see short-lived alerts that have already cleared.

| Alarm                                             | What needs attention                                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `MidnightWorkflowFailure`, `MatchWorkflowFailure` | A workflow failed, timed out or was aborted. Inspect the failed state and retries.                                              |
| `MidnightStartMissing`                            | No midnight start by 03:15 GMT. Check the scheduler, its target and the failure queue.                                          |
| `MidnightSuccessMissing`                          | No successful midnight completion by 05:15 GMT. Verify the execution for the expected scheduled date.                           |
| `MatchDispatchMissing`, `MatchDispatcherFailure`  | No dispatcher invocation by 15 minutes past the hour, or Lambda reported an error, throttle or dropped asynchronous event.      |
| `FailureNotificationDelivery`                     | EventBridge failed to forward a workflow failure or used its fallback queue. Check target and queue permissions.                |
| `NewJobFailureMessage`                            | A new message reached the job-failure queue, even if it already had a backlog.                                                  |
| `JobFailureBacklog`, `DeliveryFailureBacklog`     | At least one message was visible in the corresponding queue. An existing backlog can trigger this immediately after deployment. |

Failure and queue alarms use five-minute metrics. For the three missing-run
alarms, a zero or missing count in the last completed
[wall clock window](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/alarm-evaluation-window.html)
is a breach. The deadlines allow three hours for scheduler retries, two more
for execution and 15 minutes for reporting. Each alarm reevaluates its
completed day or hour until the next boundary. Missing data on a sparse error
metric alone cannot confirm a healthy run. Metrics are scoped to a workflow
or function and include manual calls. Verify the scheduled time in execution
history before declaring recovery. Never run a job to clear an alarm.

Both queues retain messages for 14 days. After an alarm or a deployment,
check the following without changing game data.

1. In the AWS Management Console, select Frankfurt (`eu-central-1`). Open
   CloudFormation, find the `rugbytest` sandbox and follow the nested
   `MidnightSeasonJobsStack` link. Under **Resources**, follow each SQS queue's
   physical link. This avoids guessing generated names.
2. In **Monitoring**, check the time range and the
   [SQS metrics](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-available-cloudwatch-metrics.html)
   `ApproximateNumberOfMessagesVisible`, `ApproximateNumberOfMessagesNotVisible`
   and `ApproximateAgeOfOldestMessage`. Missing samples do not establish success.
   Checking the metrics requires no message polling, deletion or redrive.
3. `MidnightJobFailureQueue` receives failed midnight scheduler deliveries and
   notifications of failed, timed-out or aborted match and midnight workflows.
   `FailedEventDeliveryQueue` receives failures delivering those workflow
   notifications. Check the EventBridge rule's failed invocations and the
   Scheduler's target errors if an expected run is absent.
4. Cross-check **Step Functions → Executions** for the relevant UTC window
   even when the queues are empty. [Workflow status events are best effort](https://docs.aws.amazon.com/step-functions/latest/dg/eventbridge-integration.html).
   Locate the match workflow in the data stack and the midnight workflow in
   the midnight stack. Check the failed state, its retries and any later success.
   Keep execution inputs, game records and raw errors private.
5. Record the UTC time, task and outcome. Investigate unresolved failures before
   the next draw or cleanup. Verify the saved result and season before any
   authorized recovery. Never replay a match or a season job from a queue notice
   alone. A closed month's draw and standings writes are rejected.

### Home, match results and incident checks

Home counts the current division, the club's Cup bracket and its own
Challenges and Friendlies. Days and Monday-based weeks use the GMT game
calendar within the season. Fixture times and the season boundary appear in
local time. Friendly slots reset weekly. Today's denominator adds today's
outgoing matches back to the remaining slots. Incoming matches spend none.
Position changes use the same Championship order before and after the
period. Changes wait for all its division scores and published ranks. An
absent Challenge rank change remains unconfirmed, including older matches
that have no saved change.

System Status describes evidence available to this club. A result becomes
overdue two minutes after the expected four-minute game. An interrupted
request can have succeeded on the server. A recovered connection alone does
not prove its outcome. The dashboard keeps the last clearance per symptom
in memory for up to an hour. It never names another manager as the cause.
Refresh Data requests a guarded read. It never repeats a write.
Use the operator queue and workflow checks above for failures outside the
club's view. Keep queue contents and execution details out of the browser.

Leaderboard opens on Results. The club's completed current fixtures and
confirmed live scores are used immediately. Two earlier calendar months are
available when the club has results. Keep the history query, archive writes,
retention and deletion safeguards even though the old Recent Matches panel
is gone. Match announcements, reconnects and tab activation share the
existing refresh guards. Future reads of other clubs' scores are scheduled
around expected finishes. A new full-time signal can arrive before the
fixture index updates.

Use the existing AppSync WebSocket connection for live notices. Keep
command acceptance and the per-side 15-second cooldown in the same
transaction. The match engine's internal triggers do not use this command
writer. Keep workflow retries in Step Functions and timed recovery in
EventBridge Scheduler. SNS fan-out, a queue per browser or another socket
would still need authenticated reads after a missed delivery. Do not
replay an uncertain instruction on reconnect.

Before load testing 10,000 clubs and 1,000 overlapping games, verify regional
concurrency headroom for workers and other functions. Measure match dispatch
delay, runtime, notification traffic, throttling, ranking and opponent reads,
and recovery of delayed results. A match currently holds one worker for up
to four minutes of play plus setup and completion. A staged load test should
use a disposable environment and a separately agreed budget.

### Championship tie-breaks

Live and final tables compare table points, points difference, points scored
and wins, in that order, highest first. A remaining tie uses a fixed draw for
the season. Each club's draw value comes from the season month and permanent
club ID. The lowest value wins. Reordering fixtures, renaming a club or
retrying rollover leaves the draw unchanged. Rollover uses the month being
closed and keeps any already archived places. If the ordering rules change,
update the version in `divisionVersion` so the next normal standings run
rechecks tables even when the scores have stayed the same.

### When standings or the next Cup round lag behind full time

After committing a Championship score, the match worker queues an update for
that division. The worker verifies the source result and writes the standings
and their input version in one transaction. The open Standings tab uses the
participant's full-time event to fetch the table again. It checks briefly for
delayed results and refreshes on return to the tab. A different club's match
does not send a participant event to the viewer.

The last Cup result due that day can advance complete brackets. The final has
no subsequent draw. The usual overnight standings job and Monday Cup draw
remain recovery paths. Unchanged standings and already drawn rounds avoid
repeat writes. If a match has a confirmed score, check the relevant competition
worker and scheduled recovery before considering manual intervention. An
asynchronous notification failure alone need not fail the match workflow.

After the final Championship result in each division, the standings worker
also prepares totals in a private, expiring entry in the existing monthly
journal. Rollover checks the full previous season and reuses the totals only
when the fixture versions match. Otherwise it reads the division independently.
Final ranks, archiving, deletion, promotions, player changes and new fixtures
still depend on the month boundary and current membership.

### When a month is waiting for results

The monthly job checks the previous season before final standings, due
profile deletion, squad changes and new fixtures. It requests recovery from the existing
dispatcher for overdue or live games. A saved result with an open session uses a
separate full-time repair. The next attempt checks the results again before
proceeding. The existing monthly retries wait 45, 90, 180 and 360 seconds.

If retries run out, check the executions and queues above promptly. Scheduled
fixture and bot expiry can start on the eighth day of the new month at 00:00 UTC.
Missing or invalid scores, a drop in fixture counts while waiting, differences
between championship indexes and late results after archiving require investigation.
Preserve the journal and source records. Check the original fixture, session,
both clubs' saved history and any existing archive before authorizing a retry.
Never infer a score from an unfinished game or clear a checkpoint to force progress.

### When a club leaves

The monthly job saves the final division tables before removing clubs. For
each completed fixture it verifies or writes the participating managers'
history before pruning that fixture. A missing or conflicting result stops
the job. Retries reuse the saved standings, including the original ranks
used to calculate morale. A club replacing a bot mid-season does not inherit
the bot's results. Opponents keep the points they earned against that bot.

Complete due profile deletions before the new Championship and Cup draws.
Historical tables show a deleted manager's club as **Former club** with the
same place and statistics. Bot names remain in the table under archive-only
keys. Recent matches retain the names and scores recorded at match time
through their normal expiry. Neither a retired bot roster nor a manager
profile is needed to display another club's saved results.

## Permanent account deletion and registering again

The game uses one scheduled path for deleting an account, its profile and
the linked Cognito login. For a voluntary request the manager can undo it
until cleanup claims it. The normal due date is the first UTC month boundary
after the 32-day waiting period. Keep result snapshots and standing positions.

The cleanup worker verifies the profile key and owner against the deletion
journal. It removes the club data and any verified avatars before calling
[Cognito AdminDeleteUser](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_AdminDeleteUser.html)
with the original subject in this project's user pool. A missing login on
retry is safe. Other failures leave the journal in place. Never retry by
email, alias or a replacement profile's ID.

The last transaction replaces the leased journal with a 48-hour block
in the setup draft table. It retains only the original subject key, a
retirement flag and an expiry. Registration and draft writes check both
rows so old sessions cannot recreate the club. The interval exceeds
[Cognito's maximum access token lifetime](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-access-token.html).
The expiry is independent of when DynamoDB physically removes the marker.
A new login receives its own subject and can start over immediately.

Use `clubScope` for browser state after registration. The subject and
original profile creation timestamp separate drafts, match caches and
review flags. Setup before registration uses the authenticated subject.
A verified retirement clears that subject's copies in the current browser.
A disconnected device can retain old bytes, but a new club never loads them.
Older unscoped offline edits are ineligible for automatic recovery. Server
drafts for current clubs remain available.

### A login removed outside the game

`ReconcileManagerLogins` runs once at the end of the midnight workflow.
It reads only subject IDs from [Cognito ListUsers](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_ListUsers.html)
and club IDs from the alias reservations. Keep the one-reservation-per-profile
invariant described above, including during migrations. An incomplete club with
a profile is covered. Pre-registration drafts retain their normal expiry.

The DynamoDB scan requests only `managerProfileId`. The IAM attribute condition
must also include the table’s partition key `id`. When checking permissions,
simulate both attributes together and verify that an unrestricted scan is denied.

An omitted subject is only a candidate. The worker checks the profile owner
and original subject, then requires an explicit `UserNotFoundException` from
[AdminGetUser](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_AdminGetUser.html).
Disabled users, rejected requests and timeouts never prove deletion.
Failure of one candidate does not skip the others. See the midnight failure
queue if retries are exhausted. The job adds no browser traffic. The list
and reservation reads scale with the directory and club counts. Individual
lookups can contribute to active-user billing.

The worker sets `orphanedAt` once, advances `deletionRevision` and uses
the existing `deletionDate` index. The deadline is the first instant of the
next UTC month unless less than 72 hours remain, in which case it moves one
more month. Time runs from confirmed absence, which may be later than removal.
For example, confirmation at 00:00 GMT on December 29 gives January 1.
One second later gives February 1. A previously requested voluntary deletion
also gets this protection if the login disappears before cleanup claims it.
Cleanup verifies the subject again before starting. An interrupted, already
claimed deletion resumes through its journal.

### Future support recovery

The club retains its original key, owner and alias while awaiting cleanup.
An obsolete login session cannot cancel an orphan retirement. There is no
public recovery endpoint. A new login with the same email has no claim on
the old club.

For a verified support case, before cleanup starts, a trusted operator can
defer the deadline to a later first of the month. Use a single conditional
update requiring the original profile key, owner, creation time, orphan
timestamp, deletion date and revision to match and `deletionStartedAt` to be
absent. Advance the revision in the same update. Preserve `orphanedAt`.
Re-read and verify the deadline. Stop on conflict or a cleanup claim.
Repeated checks respect the deferral. It keeps the club under the normal
pending-deletion rules.

The support process and verified ownership transfer remain future work.
Registration and the browser's route checks both use the Cognito subject
as the profile key. Changing only the owner would leave the club invisible
to the new login and ownership of dependent data inconsistent. Plan that
migration together with profile lookup, drafts, permissions, avatar access
and the retirement checks. Never infer ownership from a reused email or alias.

## Draft and recent match retention

Unregistered club setup expires 30 days after the last saved edit. Opening
the form does not extend the deadline. The server treats an expired draft as
absent and rejects edits and registration based on its old revision. A fresh
draft can replace an expired row immediately. Successful registration consumes
the draft in the same transaction. The browser drops expired pending edits
when setup reopens and clears obsolete setup data once it confirms the club.
Squad, Team Skills, profile and lineup drafts stay with the manager.

Recent matches covers the current UTC month and the preceding two calendar
months. A December result remains visible through the last day of February.
Both writers calculate `historyExpiresAt` from the original match date. Keep
the legacy `MatchHistory.expiresAt` field inactive because some older records
used the start of the very next month. Final season standings and the recovery
window for original fixtures are separate.

The read paths enforce these limits while [DynamoDB TTL](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)
removes expired rows asynchronously. For an existing installation, verify the
two TTL fields after deployment. Only assign missing deadlines after confirming
the target project and tables. Allow 30 full days for undated setup drafts.
For each historical result verify the recorded date and season still agree,
then condition the update on the same date, season, existing key and missing
deadline. Neither migration requires a recurring scan or a manual delete.

## Local handoff updates

The Vite+ post-commit hook adds the commit date, short hash, message, changed paths
and new lines committed in `HANDOFF-NOTES.md` to `HANDOFF-CODEX-LATEST.rtf`.
Record the conversation context in those notes before committing. Keep private data
out of commit messages and notes. The hook runs locally without a chat or AWS call.
It leaves the refreshed RTF as a working copy change for the next commit.
It never stages files or creates a second commit.

The normal prepare script installs the Vite+ hook dispatcher. If hooks were disabled
or the checkout lacks the dispatcher, run `vp config` and check that
`git config core.hooksPath` returns `.vite-hooks/_`. Run
`vp exec node scripts/update-handoff.mjs` to replay the current commit once. Repeating
this command is safe. Preserve the hidden handoff-log comment when editing the RTF.

### Conversation size and local drafts

The project checks the current Codex conversation at prompt submission and at the
end of a turn. These are decimal file sizes. WebStorm Air measures the replay
separately and can hit its 128 MiB limit earlier or later. A large single turn can
also cross a threshold between checks. Only you decide when to change conversations.

| Saved conversation | Action                                              |
| ------------------ | --------------------------------------------------- |
| Below 100 MB       | No warning or draft                                 |
| 100 MB             | Warn once about growth                              |
| 200 MB             | Prepare a local handoff and share its path          |
| 300 MB             | Recommend switching and keep refreshing the handoff |

The monitor uses file metadata. It never reads transcript contents, sends data to
a service or changes a chat. Each conversation has a separate Git-ignored folder
under `.codex-handoffs.local/`. The highest applicable warning appears once.
The end-of-turn hook refreshes the draft silently. If a threshold is crossed then,
the next prompt or explicit check reports it.

From 200 MB onward, `HANDOFF.md` combines the latest 25 project note bullets,
working-tree counts and the conversation's `FOCUS.md` brief when available.
Edit the brief for corrections. The generated draft is replaced on each check.
Keep sensitive information out of both the brief and the project notes.
To continue, open a fresh Codex chat in the same project and ask it to read the
reported handoff path and verify the current working tree. The original stays intact.

Codex requires project trust and a one-time review of the two commands in
`.codex/hooks.json`. In the Codex CLI at the repository root, review the project
and use `/hooks` to review the UserPromptSubmit and Stop hooks. Reopen the session
if it predates the configuration. The project instructions also request
`vp node scripts/check-conversation.mjs` inside the active Codex shell for clients
without hooks. This prints the size, any new warning and the draft path when ready.
An ordinary terminal without a Codex thread ID cannot identify the active chat.
