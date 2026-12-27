# Release audit for 0.0.19

26 December 2026 · Commit `8813710` · Frankfurt rugbytest

**Fix the daily settlement and lineup write paths first.** Local failure tests reproduced
state loss, partial saves, double booking and duplicate results. None of these tests
used live records. Operational checks alone would have missed these problems.

This was a review. No deployment, resource provisioning, live game reads or writes,
registration, forced failures in AWS, changes to application code or commit. The tree
already had a version bump to 0.0.20 and the generated handoff. The source matched
0.0.19. The deployed functions predate that commit. Deployment health and matching
indexes do not establish that the exact source revision is live.

## What failed in local tests

I ran the actual handlers or shared functions with synthetic inputs and in-memory
service responses. Each case below is a regression test to retain with its fix.

| Priority             | Observed result                                                                                                                                                                                                                                                                       | Required behaviour                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 · Daily settlement | A pending 23 December plan replayed over a manager already processed on 24 December. Scrum Cohesion fell from 70 to 41 and the date moved back to 23 December. A response with a continuation token resulted in just one page read for both pending journals and profiles.            | Older plans cannot write over later state. Process every page, including empty filtered pages with a continuation token.                   |
| 1 · Lineup           | One failed player write in the second batch left 19 of 25 assignments persisted despite the reported failure. A clean retry finished all 25.                                                                                                                                          | Either the entire old lineup or the entire new lineup survives. Reject a stale edit even if the submitting tab missed an update.           |
| 1 · Ad hoc matches   | Two concurrent friendly starts with different initiating teams and the same opponent both passed availability checks. The shared start function created two live matches and requested two workflow starts.                                                                           | Exactly one accepted start for that opponent. A retry of the winning request returns the same match without consuming another slot.        |
| 2 · Training         | The server accepted two two-day drills in the same lane starting Monday and Tuesday. Repeating the same slot and exercise with a different participant returned success while retaining the original participant. The current placement UI initially sends an empty participant list. | Reserve all occupied days and lanes together. Only an identical saved request counts as a successful retry.                                |
| 2 · Recent Matches   | The query returned two rows for one completed game represented in both current fixtures and saved history.                                                                                                                                                                            | Return one row per manager and match before and after month-end, even on a retry. Preserve distinct games with identical teams and scores. |

### Fixes and further checks

1. **Daily processing** — `amplify/functions/daily-neglect-decay/handler.ts` lines
   195–218, 545–585 and 590–720. The recovery branch checks date equality. A later
   marker falls through to applying the old plan. Player and profile writes lack a
   condition tying them to the expected revision. Serialize work per manager and
   guard writes against stale state, including month-end changes. Reconcile superseded
   journals separately. Check errors on the initial journal read. Paginate plan
   inputs too, and query the relevant training week directly. Test interruption
   after the player writes, before the completion marker, and across midnight.
2. **Lineup** — `amplify/functions/save-manager-lineup/handler.ts` lines 12–86 and
   `apps/web/src/components/MatchdayLineupPitch.tsx` lines 30–51 and 220–254.
   The handler checks ownership, duplicate assignments and slot ranges. It reads
   one roster page, accepts a subset of owned players without checking A-side status
   and writes groups of ten. Validate the complete eligible roster and enforce the
   editor's completion rules on the server. Use a conditional [DynamoDB transaction](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html)
   including a lineup revision and deletion guard. Reconcile a lost acknowledgement
   before retrying. Test two tabs saving different valid orders at the same time.
3. **Match admission** — `amplify/functions/shared/match-availability.ts` lines 39–60
   and `shared/start-ad-hoc-match.ts` lines 51–104. The last availability read and
   creation are separate. Match-specific IDs protect retries of one request.
   Reserve both participants conditionally with the game and outgoing claim.
   Release reservations on completion with recovery for interrupted workflows.
   Test simultaneous friendlies, challenges and scheduled kick-off.
4. **Training and preferences** — `amplify/functions/create-training-schedule/handler.ts`
   lines 57–166 ties uniqueness to the start cell. Its rollback can delete by key
   after a failed verification read, even after recovering a previously saved row.
   Reconcile uncertain outcomes and condition cleanup on the exact revision created.
   In `update-training-participants/handler.ts` lines 123–133 the condition protects
   cleanup but does not check the old participant list. The pending time write in
   `update-preferred-match-time/handler.ts` lines 55–62 also lacks an expected
   revision. Test concurrent edits around weekly rollover.
5. **History** — `simulate-single-match/handler.ts` lines 804–835 and 1400,
   `monthly-season-rollover/handler.ts` lines 299–340 and 1116–1166, and
   `get-manager-match-history/handler.ts` lines 78–156 under `amplify/functions`.
   The two writers use different IDs for the same manager and match. The reader
   concatenates history and completed fixtures. Use one canonical identity, support
   existing keys during transition and page the returned history. Verify legacy
   rows before considering any cleanup. No migration was attempted.

## Deployment and diagnostics

The AWS MCP script tool failed, so the checks used the installed SDK after approved
browser sign-in. The local API endpoint, user pool, application client, identity
pool and storage bucket matched resources in the selected Frankfurt stack.

- The root stack was `UPDATE_COMPLETE`. All 1,206 resource entries reported successful
  creation or update. All 36 Lambda functions were active with successful last
  updates. All three state machines were active.
- For the 24 hours ending 26 December at 01:52:16 UTC, five simulator executions
  and one midnight workflow started and succeeded. The table waiter had no starts.
  CloudWatch aggregate queries covered 19 matching Lambda log groups, with data
  from ten functions and 1,403 memory reports. There were no uppercase WARN
  markers or Lambda REPORT error or timeout markers. The one uppercase ERROR
  marker matched the injury placeholder in `daily-neglect-decay/handler.ts:655`.
  Move that expected message to informational logging and omit the manager ID.
  The counts do not cover every service or every way an error can be logged.
  No raw log messages were retrieved.
- Peak reported memory was about 34% of the allocation. This bounded sample
  cannot establish long-term memory stability or behaviour of inactive functions.
  Profile warm invocations under sustained load, especially rollover, global rankings
  and match history. These paths can assemble large collections in memory.
- All **20 tables and 24 global secondary indexes** were active. Local synthesis
  matched deployed primary keys, index names, key components, key types and
  projection types. The client declares 23 named indexes. The additional index
  backs the ManagerProfile to Player relationship. Both Player indexes use
  managerProfileId. Review their cost before changing either dependency.
  All four match creation paths use `shared/match-index.ts` for the composite
  division and competition key. The stored non-league division is zero. Actual
  record contents and historical index completeness were outside the approval.

## Recovery, cleanup and security review

- The root imports Amplify configuration before creating a data client. Protected
  loading runs in the browser and the owner check follows paginated reads.
  The production build displayed Login for a signed-out request to the Squad view.
  Automated tests exercised simulated signed-in loading, routing and failed reads.
  No new live Cognito sign-in or private data query was performed.
- Onboarding has revisioned drafts and transactional saves. Dashboard refresh
  detects some conflicting edits, but `use-dashboard-draft.ts` holds unsaved
  profile and lineup state in React memory. A closed window or crash can lose
  those edits. The unsubmitted avatar intentionally stays local. Decide whether
  to add draft recovery for dashboard edits or warn before leaving.
- Deletion uses claims and leases, a retry journal, live-match guards, paginated
  cleanup and avatar cleanup keys. Staged avatars have a one-day lifecycle rule.
  Eleven tables have expiry enabled. [DynamoDB expiry is asynchronous](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html).
  Monthly explicit match cleanup and history backfill omit friendly fixtures.
  Finalization does write friendly history. Verify recovery when finalization fails
  before that write. MatchHistory has no active TTL despite one writer setting
  expiresAt. Retain the requested history while defining a retention policy.
  Abandoned club drafts have no automatic expiry. Decide how long recovery should
  remain available before adding one.
- Several monthly phase and completion writes do not inspect returned service
  errors, including lines 986, 999, 1443, 1540, 1613 and 1624. Check each outcome.
  Test a lost reply after archive creation, partial cleanup, player aging and
  fixture creation. Include deletion during a live game and a failed avatar delete.
  The day-eight fixture expiry fallback limits how long archive recovery can wait.
- Local synthesis succeeded with **27 repeated root-field authorization warnings**.
  The schema has 27 authenticated custom operations. Authentication alone does
  not decide record ownership. Keep operation-specific identity, ownership and
  participant checks, and verify permissions with two isolated users. See
  [Amplify authorization guidance](https://docs.amplify.aws/react/build-a-backend/data/customize-authz/).
  Reviewed controls include owner-read models, identity-scoped avatar paths,
  an admin check for catalog edits and a restricted opponent lineup projection.
  The explicit HTML script insertion uses a constant theme initializer. This
  review does not certify the absence of injection or impersonation risks.
  Review broad backend grants and concurrent alias uniqueness before wider access.

## Local validation and remaining tests

- `vp check` passed on 230 files. `vp test` passed all 365 tests. Recursive
  uncached tests and builds passed across four workspaces. Counts overlap.
  Whitespace checks passed. Separate warnings covered Node test storage,
  experimental TypeScript Go and a 507 kB client chunk before gzip. The stadium
  image is about 3.29 MB. Measure first paint on a slow phone.
- The isolated browser exercised authentication tabs, club setup, squad, Team Skills,
  dashboard, schedule, profile, roster, messages, account, both opponent selectors,
  Planning and Leaderboard tabs at 320, 375, 640, 768 and 1280 pixels wide.
  Further checks included About, Review Fixtures, both recovery dialogs and a
  simulated live cup match. No document-wide horizontal overflow was observed.
  Some roster name controls had content wider than their available space.
  Confirm the full names remain accessible on touch screens.
- Across four unmounts per width for squad onboarding, skills and home, the
  tracked interval and subscription counts returned to zero. The live match test
  repeated five times per width, with one interval and one mock subscription
  returning to zero each time. This does not measure retained heap, detached DOM,
  timers outside the instrumentation or real socket behaviour.
- Next, retain regression tests for the five failures above. Use isolated data
  for interrupted writes, concurrent sessions and deletion. Repeat the real cup
  Watch, timer, live score, reconnect and final-result checks. Check Safari with
  the keyboard open, landscape, zoom, long names and populated lists and dialogs.
  Manual Test 229 remains pending. No lineup was saved during this audit.
