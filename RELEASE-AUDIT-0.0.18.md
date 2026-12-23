# Release audit for 0.0.18

23 December 2026 · Frankfurt rugbytest · before the fresh first-user walkthrough

The new sandbox was reserved for the user's walkthrough. The audit used read-only
operational diagnostics, simulated signed-in sessions and an approved backend update.
No test user was registered and no game data was read or written during the audit.
The earlier Test 25b report describes the retired sandbox.

## What changed

- The browser can read its own players and manager profile. Server mutations control
  changes. Monthly rollover journals are backend-only. Squad and skill saves compare
  the acknowledged draft, owner, phase, roster count and deletion state in a transaction.
  A lock requires 35 distinct owned players with the correct split. Skill submission
  recomputes the budget from the roster, sets server timestamps and freezes a revision.
  Reopening a submitted revision continues setup. A lost reply can be recognized by
  rereading the committed state. The saved generation request survives registration.
- Onboarding stops on repeated page tokens. When the expected roster size is known,
  an incomplete index read is retried and then rejected. This also protects the Team
  Skills pool from being calculated on a partial squad.
- Initial avatar uploads use the same staged replacement flow as Profile. Permanent
  reads are scoped to the storage identity. The server checks ownership, key format,
  content type, size and source version before copying. The cleanup marker precedes
  the copy. A failed copy can be cleaned on retry. Staging has a one-day expiry rule.
  The client no longer attempts a compensating delete on an uncertain registration.
  Profile reference checks retain only matching keys. The bitmap closes on drawing
  errors and mounted previews own the lifetime of their object URLs.
- Scheduled cleanup remains responsible for removing old fixtures and bots. Their
  expiry fallback starts on day eight of the next month to leave seven days for
  archival retries. This cannot protect an archive delayed longer than that window.
- Phone checks exposed overflow in Team Skills, Squad and Lineup. Rows now wrap or
  shrink on narrow screens. Bench numbers appear once all starters are assigned.

## Verification evidence

- Local formatting, lint, type checks, tests, recursive workspace tests, build and
  whitespace checks. The root suite passed 153 tests and includes workspace tests. Do not sum the counts.
- Local backend synthesis and inspection of generated AppSync mutation authorization,
  Lambda request mapping and identity-scoped storage permissions. Six direct player and
  profile write resolvers lack a user-pool owner grant. Three state machine definitions
  matched the prior synthesis. The generated progress request carries identity and
  field name to the handler.
- Root configuration loads before the lazy data client. The running local application
  returned the sign-in form on a signed-out visit to the protected Team Skills route.
  Router and client tests used simulated sessions, owner filtering and paginated data.
  Both club registration buttons were exercised in a local browser harness. Automatic
  creation reached an editable full squad despite a simulated partial first read.
- A temporary browser harness mounted application routes with mocked service responses.
  At 320, 375, 640, 768 and 1280 CSS pixels the document fit the viewport in 16 states
  per width, including a run with unbroken 32-character club and 30-character player
  names. States covered login, registration, password reset, club, squad, skills, Home,
  Schedule, Profile, four Planning tabs and three Leaderboard tabs. Four unmount cycles
  per width for squad, skills and Home each left zero tracked intervals and simulated
  match subscriptions. This measures specific resources, not total heap retention.
- Read-only diagnostics from sandbox creation at 17:25 UTC to 20:01 UTC showed zero
  recorded AppSync 4xx and 5xx errors. Eleven selected functions had no invocation
  samples or matching log groups. There is no live Lambda memory trend to interpret.
- After the approved deployment the same sandbox reported UPDATE_COMPLETE. All 27
  stacks were in completed states, 19 tables and their indexes active, 36 functions
  active with successful last updates, three workflows active and three schedules enabled.
  The live schema included the new progress mutation. The initial local check after
  deployment flagged a React effect in an avatar preview edited during rollout. It was
  replaced with a ref cleanup callback. Checks, tests and build passed again against
  the regenerated types. Five sequential browser selections each yielded a single
  128-pixel preview. All five object URLs were revoked by unmount.
- The deployment emitted 25 instances of the Amplify root-field authorization advisory.
  Keep the authenticated entry gates and explicit checks in handlers. The advisory
  concerns use of a source object on a root field. Check ownership from the signed-in
  identity and the saved record. The TypeScript Go and Node localStorage experimental
  warnings are separate toolchain messages. No warning filter was added.
- The handoff hook was exercised in an isolated repository with two commits, Unicode,
  braces, backslashes, retained local changes and a duplicate replay.

## Still to verify

1. Run the first-user Safari walkthrough in the fresh sandbox. Confirm real Cognito
   session restoration, AppSync owner reads, avatar access and setup through Dashboard.
   Repeat with a second user. Check private data isolation, cross-window conflicts,
   offline retries and the final lock in normal UI use. Do not use the historical
   walkthrough as evidence for this sandbox.
2. Unsynced keystrokes and a selected avatar can be lost when a browser dies. Local
   club drafts require accessible browser storage. A failed optional avatar can be
   replaced in Profile. A failed server save must never be treated as a saved draft.
   Alias checks now run on the server across pages, but they cannot guarantee unique
   aliases under simultaneous registrations. A transactional reservation would be
   needed for strict uniqueness across registration, rename and deletion.
3. Exercise deletion, interrupted rollover, retries after cleanup, concurrent training
   updates, and populated season and live match flows with disposable authorized data.
   Inspect aggregate memory, error counts and retention after representative traffic.
   No live crash injection, long-running heap profile or exhaustive security review
   was performed. The static theme initializer is constant and reviewed kit colors
   are constrained. Avatar type and size checks do not decode the file server-side.
4. Check actual Safari keyboard and zoom behavior, touch, overlays, live matches, admin
   tools, long translated text, populated rankings and season boundaries including DST.
   Page width alone cannot verify all text, focus order, clipping or color contrast.
