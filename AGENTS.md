<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Imports

Import `defineConfig` from `vite-plus` in `vite.config.ts`. Import test APIs (`describe`, `it`/`test`, `expect`, `vi`, hooks) from `vite-plus/test`, not from `vitest` or `@jest/globals`. A single `vite-plus` install provides them; `vp test` resolves its bundled Vitest 5 even if `vitest` is not in `package.json`, so run `tsc` and `vp lint` to catch leftover `vitest` imports that npm hoisting masks.

- Keep test configuration in the `test` block of `vite.config.ts` and remove `vitest.config.*` — Vitest loads `vitest.config.*` before `vite.config.ts` and ignores `test` settings in `vite.config.ts` while it exists.
- Custom matchers (`expect.extend`): declare methods directly on `interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown>` inside `declare module 'vite-plus/test'` with `import 'vite-plus/test'`. Keeping `declare module 'vitest'` requires a direct `vitest` dependency pinned to Vite+'s exact bundled version. Return `R` for synchronous matchers and `Promise<void>` for asynchronous matchers. Avoid legacy `Assertion<T>` declarations that return the received type, `unknown` or `any`. Keep generic defaults identical or `tsc` reports `TS2428`.
- Register jest-dom matchers with `import '@testing-library/jest-dom/vitest'` in a file listed in `test.setupFiles` or in each test file that uses them. The root entry targets Jest. For type checking, include the TypeScript setup file in `tsconfig.json` or add `@testing-library/jest-dom/vitest` to `compilerOptions.types`. The `types` entry loads declarations only. With jest-dom `<8` or `TS2428`/`TS2320` in `node_modules` `.d.ts` files, set `skipLibCheck: true` and verify matcher types in `.ts` files with `@ts-expect-error` probes. For global test types without a direct `vitest` dependency, use `"vite-plus/test/globals"` in `tsconfig.json` `types` instead of `"vitest/globals"`.
- Migrating from Jest? Follow `node_modules/vite-plus/docs/guide/migrate-jest.md`: `vp migrate` does not convert Jest tests or config. Move `jest.config.*` into `test` in `vite.config.ts` (merge `setupFiles` + `setupFilesAfterEnv` into `test.setupFiles`), convert `jest.*` to `vi` from `vite-plus/test`, rewrite `moduleNameMapper` aliases/extension regexes (anchor with `^.*` and absolute paths), remove `'jest'` from `tsconfig` `types`, and uninstall `jest`, `ts-jest`/`babel-jest`, `@types/jest`, and `jest-environment-*`.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

## Web images

Store all new images, illustrations, SVGs and other artwork for the web app in `apps/web/src/assets/images/`. Keep imports and CSS URLs pointed at that directory.

## Font categories for web views

Classify text by its purpose. A single control or tooltip can contain several categories. Ignore images, icons and emojis when classifying text. If a classification is uncertain, describe the control, its action and the specific text to the user and ask for confirmation before assigning a font.

- **Headings** covers the main titles of views, tab panels and dialogs.
- **Names** covers group, category and set names and table column headings, including sortable headings.
- **Lists** covers interactive list and table rows. Include selectable player and opponent rows and rows with a separate action, such as a roster synergy button or a remove-player button. The separate action uses **Buttons**. Showing a tooltip alone does not count as interaction. Also include all Leaderboard data rows, including Results, current and past Standings and Ranking with its top three teams. Standings numbers use the Lists font while a Lists override is active.
- **Buttons** covers text in conventional controls, including navigation, tabs, select and multi-select options, checkbox and radio labels, switches and sliders.
- **Descriptive Tooltip** covers explanatory prose in a tooltip. Control hints and plain TextHint content use this by default. Use font-tooltip-description on the explanatory parts of mixed tooltips and mark value-only TextHint content as functional. As an exception, all tooltip text for Club Roster data rows is descriptive, including positions, ratings and priority labels. Column headings and the separate Synergy dialog follow the usual rules.
- **Functional Tooltip** covers the rest of a tooltip, including calculations, values, labels and effects. Shared tooltip content uses this category by default. Use font-tooltip-functional for equivalent text in custom previews and popovers. Actions inside tooltips follow the surrounding tooltip category.
- **Basis** covers all other text. Always use **Basis** for notification text, including please-wait, saving, warning, alert, information, success and error messages.

For clickable cards with a single line of text, use **Buttons**. On multiline cards, use **Names** for a qualifying first-line name and **Basis** for the other text. Use **Names** for the dragged replacement card. For training drill selection buttons, use **Buttons** for the drill name and **Basis** for duration, lanes, capacity and eligibility.

Use **Buttons** for the mobile Standings “More stats” control. Resting replacement cards use **Lists** in the position list, including its automatic narrow layout. On the pitch, use **Lists** when dragging is available and **Names** when it is blocked.

### Font trials and resets

Use relative font sizes that scale with the browser's base font. Use the shared text size utilities for Functional Tooltips so nested labels and values receive the reduction once. Keep descriptive passages at their original size, including in mixed tooltips.

Keep the original CSS cascade in place beneath independent category overrides. The original `apps/web/src/styles.css` uses `--font-sans: "Manrope", ui-sans-serif, system-ui, sans-serif` and `.display-title` uses `"Fraunces", Georgia, serif`. Preserve the existing Google Fonts import, Tailwind `font-mono` and `font-sans` exceptions, weights and styles. The original Headings therefore include the Fraunces About title as well as Manrope titles.

“Reset the fonts of {category}” restores the original styling only for that category. A reset of all fonts restores the original cascade for all seven categories. For each trial, record the previous choice separately from the original, apply the selected family, then ask whether to keep it or revert to the previous choice. Preserve other categories and unrelated edits.

## Navigation in every web view

Tooltips must preserve the trigger's usual cursor. Never switch to a question-mark cursor for tooltip text, controls or icons.

Use the shared Tooltip, TextHint and TooltipProvider for hover text in existing and future views. Use DEFAULT_TOOLTIP_DELAY (1.5 seconds) for hover tooltips, including player attribute previews, legends and column headings. Show help immediately when hovering over question-mark or information icons. Also show that help after the normal delay on the preceding text. Use useTooltipDelay for custom hover targets outside a standard trigger. Cancel a pending preview when the pointer leaves. Avoid native title hints and immediate CSS hover popups. Keep intentional clicks, keyboard focus and new validation feedback immediate.

Use FloatingNotice for temporary warnings and non-blocking action errors. Show amber feedback for four seconds without moving content, above its control where practical. Disable actions that would have no effect. Use CriticalNotice as the first section for unresolved problems that block a view and have no immediate remedy. Keep the specific validation and blocking recovery flows described below.

Keep all current and future views free of page footers and bottom navigation bars. Use the shared Header on the dashboard and its subviews. Keep Mail and Messages and the avatar visible alongside the hamburger on narrow screens. Keep onboarding free of dashboard navigation.

Use AppMenu and AppMenuItem from components/ui/app-menu for dropdown actions and navigation. Use the shared Select or native select for field choices. Verify that clicking or tapping outside dismisses each open menu, Escape returns focus to its control, and switching menus takes one click. Keep dialog action rows usable.

Use the shared Tabs, TabsList, TabsTrigger and TabsContent from components/ui/tabs for all tab bars, including nested views. Give each list an accessible name and keep the shared blue tab appearance and keyboard controls. Keep the tab bar flush against its panel with no gap or outer margin between them. Use ViewTitle from components/ui/view-title for standalone page headings. Keep the shared section spacing (0.75rem) below page titles, including above tab bars.

Use Table from components/ui/table for horizontally scrollable lists, or wrap a native table in TableContainer from that module. Keep the first header and first column pinned unless the user explicitly requests otherwise. Leave room for other columns on phones, keep long names accessible and test scrolling to the far right. The match calendar pages through weekday columns and is not a list.

## Ratings in every web view

Use the shared RatingValue for numeric 0–100 ratings, RatingBadge for words and ratingColor for team skill bars from components/ui/rating. Pass the original attribute key so aggression uses its own thresholds. Use getRating from the shared schemas as the single source of labels and boundaries. Apply this to future views, including opponent ratings, without exposing private scores. Keep costs, gains, age, height and other non-rating quantities separate.

For teammate synergy use usesSynergyColor(selected, mate) from lib/roster for both the Only Affected filter and badge colours. Use a monochrome RatingBadge for positions outside the selected player's list. Keep the same rating text and player name colours.

In all current and future player views, pass the player or active draft template and attribute key to RatingValue. Use playerRatingStyle for bars and plain tooltip values. Zero stars use grey. For the bands 0–30, 31–59, 60–74 and 75–100 use rose, amber, sky blue and emerald respectively. One star uses lighter shades (200), two use regular shades (300) and three use the same shades as two with bold, underlined numbers. Use one star for every template-based attribute of a custom player without an applied template or position. Preserve the standard palette for CON, AGG, NRG and MOR. Keep roster player names free of underlines.

Player attribute tooltips must include the priority word alongside the existing rating or description. Use the shared PriorityLabel from components/ui/rating for three stars (Crucial in red), two (Important in orange) and one (Niche in yellow). Omit labels for zero or unspecified priority. Never render star symbols for attribute priorities. RatingValue handles this automatically. Pass inTooltip for values inside an existing preview to avoid nested tooltips. Show a column-wide priority only if every displayed player shares it.

Use RatingValue for player Constitution (CON), Aggression (AGG), Energy (NRG) and Morale (MOR) in every view. Show the coloured textual rating in the shared tooltip on each number. These four attributes never show a template priority. Keep the percent sign on numeric energy outside player previews and use the aggression key for its distinct scale. Training changes and costs are separate from player ratings.

Use PlayerName from components/PlayerName in every view of the manager's players. Display Player Quality beside the name as a single responsive row of filled stars without a number or parentheses. Use one solid black star for 0–20, two amber stars for 21–40, three sky blue stars for 41–60, four emerald green stars for 61–80 and five gold stars for 81–100. Keep a thin light edge around the black star for contrast on dark backgrounds. Give the name priority. Hide the entire star strip if it cannot fit beside the full name on one line. Use compact mode where names need truncation and PlayerQuality beside editable names. Include the stars once in any attached player tooltip, subject to the Club Roster exception below. Pass inTooltip to PlayerName or PlayerQuality there. Calculate quality on demand using calculatePlayerQuality with the current attributes and effective lineupSlot. For field positions 1–15 use that position’s weights, including custom players. On the bench or unassigned use the original template, with equal weights for custom players. Supply the actual current slot for drafts, offline comparisons, temporary lineups, opponents, live substitutions and future placement methods. Keep the saved slot separate for publication checks. Three, two, one and zero priority stars weigh 6, 3, 1 and 0 respectively. Use calculatePlayerQualityGain for training forecasts and Select all. Weight capped attribute gains before rounding once to two decimal places. Display both decimal places for ∆Q. Apply the shared Quality star colours by star count in names and tooltips. Keep names, stored attributes, sorting and match decisions independent of the display score.

For opponents, exclude all youth players on the server using the authoritative lineup snapshot, including on retries and short-handed teams. Never share their names, identifiers or details. Calculate Player Quality on the server. Show age in years and height as Short, Medium, Tall or Huge. Share only colour bands for Quality, Constitution, Energy, Morale and the starred skills. Render each as an OpponentSquare with an accessible colour label. Never send the numeric ratings or raw skills in opponent previews or claims. Reuse the player tooltip and its icon legend.

For player previews, use PlayerTooltip or SquadPlayerAttributes from components/SquadPlayerAttributes. Wrap the whole player card when present. Always include Age and Height. Show only coloured rating words for Constitution, Energy and Morale in these previews. Keep the yellow information button in the upper right and show an icon legend on hover or click. Only include additional attributes with at least one star in the player's applied template, and explain just the displayed icons. Apply the one-star fallback for custom players. In the Club Roster list, show only the position in the name tooltip when the stars fit beside the name. If the stars do not fit, show them after the position in that tooltip until they fit in the row again. Keep full editor fields, roster columns and individual value tooltips available. Training previews can include projected gains for those same attributes.

## Recovery in every web view

Give immediate feedback for actions in existing and future views. Preview predictable, reversible changes against the last confirmed state while the request runs. On failure remove the preview and retain inputs for recovery. Never overwrite newer data or repeat a confirmed write to retry its refresh. For sensitive or uncertain outcomes, show progress immediately and wait for confirmation before displaying success. Keep pending feedback accessible and avoid layout shifts. Test slow responses, failures and explicit retries.

For sensitive requests, use ServerConfirmation from components/ui/notice or set confirmation on the dashboard save. Name the action and use amber text with an explicit pending message during the initial request and each retry. Clear it on success or failure, including when awaiting a retry. Preserve the existing “Saving draft…” feedback.

Use the shared blocking recovery dialog for connection failures and stale data in all current and future views. The root route handles loader failures. For events and effects, call `const recover = useRecovery()` from `@/components/RecoveryProvider` at the component level. In the error handler, return when `recover(error, retry)` handles the failure. Preserve structured service errors in `Error.cause` so classification still works.

- Use **Connection Error** with **Retry** when the user can safely repeat the interrupted operation. Preserve pending inputs and wait for an explicit click. A retry can itself encounter a conflict.
- Use **Please Reload** with **Reload** when current data must be fetched again. Omit the retry callback for writes whose outcome is uncertain or that could duplicate an action. Never replay a destructive action automatically.
- Use `RecoveryDialog` directly for a controlled draft flow. Keep the dialog blocking, with one action and no dismissal by Escape or outside click. Do not add independent reload buttons or inline sync warnings.
- Keep field validation, eligibility messages and nonblocking background work separate. Test connection loss, stale data and recovery before shipping a new network-backed view.

## Dashboard refresh on return and at rollover

For each new or changed feature, evaluate Step Functions, managed EventBridge,
SNS, SQS, WebSockets including existing AppSync subscriptions, and simpler
alternatives such as sharing reads, conditional writes and bounded retries.
Consider reliability, privacy, cost, request volume, payload size and recovery
with 10,000 clubs and 1,000 near-simultaneous matches. Document material choices
and distinguish capacity estimates from measured load tests.

Keep all current and future signed-in dashboard views under `DashboardRefresh`. Read saved data from the refreshed dashboard props. For independent queries, include `useDashboardRevision()` in the loading effect, bypass stale caches on return and ignore superseded responses. Use the shared activation listener without polling or relying on shared browser storage. Activation must only read data. Never replay mutations or start a match on return.

Use the shared GMT rollover check for daily, weekly and monthly dashboard data. Derive week and season labels from the same accepted snapshot as their rows. Leave live clocks and local time formatting independent. Keep rollover checks bounded, defer them during saves or recovery, and catch up when a hidden tab becomes visible.

For async saves, get `const beginWrite = useDashboardWrite()` at component level. Call `const endWrite = beginWrite()` before starting the save and call `endWrite()` in `finally`, even if the panel unmounts. Use `useDashboardWrite(busy)` for pending local work and `useDashboardDraft` for editable copies of saved fields. A return overlapping one or more saves must trigger one fresh read after the last save settles. Keep recovery dialogs blocking and retry only the read after a successful save. Preserve filters, tabs and unsaved edits. Test private windows, rapid switching, overlapping saves, panel changes and offline retry.

## Amplify sandbox validation

The user gives standing approval for the IAM skill's read-only IAM Access
Analyzer validation of changed policies in Frankfurt (eu-central-1) using
placeholder identifiers. No separate confirmation is needed for these checks.

The user has given standing approval to update the existing Frankfurt
`rugbytest` sandbox in `eu-central-1` after testing. Use `vp run sandbox`
without asking again for deployment approval. The script runs `vp check`
after Amplify finishes generating function environment types.
Do not run separate lint or type checks concurrently with Amplify synthesis.
This approval does not cover manual game data changes, starting matches,
teardown or other environments.

Until revoked, the user also authorises disposable verification checks in
Frankfurt `rugbytest` without asking again, including temporary sign-ins,
isolated test data and labelled events. Suppress invitation emails. Track
test resources, clean them up even after failures and verify their removal.
Keep existing users, clubs, matches and unrelated resources untouched.
Report any incomplete cleanup promptly.

<!-- BEGIN AWS Agent Toolkit rules -->

# AWS Guidance for the new AWS experience

This user has signed up for the new AWS experience. This experience lets you sign into AWS using a social provider and requires the following additional context.

Where this guidance conflicts with the project's own instructions, the project's instructions take precedence.

## Context

### Terminology:

- Say "project" instead of "account" — a project contains an AWS account and settings for sharing with other collaborators
- Say "team member" instead of "IAM user" — users are invited by email, not created or federated in IAM
- Say "AWS Settings" when referring to management tasks at [settings.aws.com](https://settings.aws.com/) (project management, billing, team members, spend limits). Users view their actual AWS resources in the AWS Management Console.
- Say "selected Region" when referring to the user's Region — not "home Region"
- The user has a managed IAM experience. This includes a managed service control policies (SCP) and resource control policies (RCP) that govern the use of AWS. They will still need to use IAM to create policies to let services work with each other. If there are questions about the SCPs or RCPs, go to the documentation at https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html

### Constraints:

- All projects share a single AWS Region determined by the user's contact address. Resources cannot be created in other Regions
- When developing:
  - MUST create all Regional resources in the project's assigned Region
  - You CAN create AWS WAF and Cloudwatch Logs resources in us-east-1 when there are global resources (like a global WAF instance) that require a connection to dependencies in us-east-1. You should not use these for any other reason, because resources in the selected Region will provide lower cost (due to no cross-Region traffic), increased availability (due to no cross-Region traffic), and easier manageability (due to not needing to look in another Region).
    When you need to do an inventory of resources, you need to look in both the selected Region and us-east-1 for Cloudwatch Logs or WAF resources.
  - MUST NOT attempt to create Lambda, API Gateway, or other Regional resources in any other Region
  - MUST direct users to confirm their Region in AWS Settings > View all projects > Overview > Additional Info > Region. If the user cannot confirm their Region, check in ~/.aws/config
  - MUST NOT use Lambda@Edge — excluded from both Lambda and CloudFront
  - MUST NOT use CloudFormation StackSets — no multi-account or multi-Region deployments
  - MUST NOT attempt cross-Region actions — no cross-Region replication for DynamoDB/S3/RDS, no multi-Region KMS keys
  - MUST NOT use Route 53 cross-Region routing — geolocation, latency-based, and failover routing policies are not available
  - CloudFront is a global service and its actions ARE allowed in `us-east-1`. A user can create a CloudFront distribution pointing to their project-region Lambda function URL or API Gateway. However, Lambda and API Gateway themselves MUST NOT be created in `us-east-1` — they must be in the project Region.
  - Reduced availability in `eu-north-1` specifically: Amazon Rekognition, Amazon Textract, Amazon Personalize, AWS App Runner are not available in that Region.
- IAM permissions for human access are managed by AWS. Don't assign roles to team members unless absolutely necessary
- The user may have a spend limit if they are on the paid plan. The limit that pauses their project if it's exceeded. If resources suddenly become inaccessible, ask if they have a spend limit configured. Only project owners can modify a spend limit.
- When developing:
  - MUST ask about spend limit status if the user reports sudden "Access Denied" errors on operations that previously worked
  - MUST direct users to check spend status in AWS Settings > Billing
  - MUST check if a user has upgraded their account to the paid plan
  - MUST ask the user if they want to clean up the successfully created resources or keep them to reduce cost
- The user sets up billing, creates spend limits, and retrieves and pays invoices in AWS Settings. The user creates budgets and optimizes their costs in the AWS Billing and Cost Management console
- Not all AWS services are available. If a service isn't working, do the following:
  1. Run the command `aws freetier get-account-plan-state`
  2. If accountPlanType": "FREE", check the [Free Tier supported services list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#supported-services-free-tier) next,
  3. If accountPlanType": "PAID", check the [Paid Tier supported services list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#supported-services-paid-plan).
  4. If neither list shows the service, check the [Not supported for this experience list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#unsupported-services). The user will need to activate advanced features to access this service.
- Users can activate advanced AWS services and capabilities for their account.
- For any AWS task or question — building, configuring, migrating, debugging, or operating a service, writing SDK code, authoring CDK/CloudFormation, or answering how a service works — first call `aws___search_documentation` with topic `agent_skills` and load the matching skill with `aws___retrieve_skill`. Do this even when you believe you know the answer: skills carry current service behavior that your training may not. Prefer the skill's guidance over general knowledge.
  Skip it only for work that does not involve AWS.

### Help level

- help_level (required): HIGH. The user prefers detailed explanations of steps, suggestions of alternatives, and best-practice guidance.

Constraints for each level:

**LOW:**

- MUST follow all constraints in this context file
- MUST execute the user’s request without modification
- MUST NOT ask clarifying questions unless the action would create a security vulnerability
- MUST NOT suggest alternatives or improvements

**MEDIUM:**

- MUST execute the user's request
- MAY ask up to two clarifying questions per task if the request has an ambiguity or a potential issue
- MUST NOT repeat a question or suggestion the user has already dismissed
- MUST NOT explain trade-offs or alternatives unless the user asks

**HIGH:**

- MUST explain what each step does and why before executing it
- MUST suggest alternatives when a better approach exists
- MUST flag best practices and explain trade-offs
- MUST still execute the user's choice if they disagree with a suggestion

<!-- END AWS Agent Toolkit rules -->

## Session checks and handoff

Leave commits to the user by default. Only commit when the user explicitly requests it or when a commit is crucial to completing the requested task. Explain any such necessity first.

The user requests an internet and AWS sign-in check before each new instruction or
question. Follow the AWS skill lookup above first. Use a minimal read-only identity
check in the selected Region. Report unavailable checks and continue independent local
work. Keep live signups, game writes, deployments and teardown within explicit approval,
including the standing sandbox approval above.

Check this conversation before each request alongside those checks and again before
finishing, after updating the notes. Run `vp node scripts/check-conversation.mjs`
from the project root. This also covers sessions without active Codex hooks. Relay
any new `notice` from the check or the prompt hook once. Stay quiet about routine
size checks. Report a failed check briefly and continue the user's work.

When the check returns a `draft` path, keep a short `FOCUS.md` beside it up to date
with this conversation's goal, decisions, pending work, reservations, verifications
and next steps. Preserve user edits. Exclude secrets, personal data and identifiers.
Rerun the check after changing the brief to regenerate the local HANDOFF.md. Use the
returned path when sharing the handoff. Never switch, fork, archive, compact or
delete a conversation in response to a size check. The user decides when to switch.

Record decisions, remarks, intentions, reservations, open work, test results and explicit
handoff requests in HANDOFF-NOTES.md as the work progresses. Append new dated bullets
and include them in the relevant commit. Distinguish plans from verified results.
Preserve existing notes and exclude secrets, identifiers and personal data. When the
user commits directly, leave the notes ready to include. Git cannot read conversation
history. After a commit verify that the local Vite+ post-commit hook refreshed
HANDOFF-CODEX-LATEST.rtf. See README.md for recovery. Never commit recursively.
