# Periodic system-wide review

Please assess whether it is safe to resume manual testing of Rugby Team Manager. Review the whole system, with extra attention to changes since the last review, previous findings and the next planned test. Keep that test paused. Report findings and recommend fixes before making changes.

## Scope and safeguards

Record the commit, uncommitted changes, deployed version if verifiable, environment, review date and comparison baseline. Use the current project instructions, README and handoff notes. Distinguish local results from deployed behaviour.

Start with local checks and isolated test data. Use existing permissions for read-only checks. Obtain explicit authorisation before live writes, destructive tests, queue polling or replay, deployments, load tests against shared services or other cost-incurring experiments. Keep the user's tabs and game data intact. Continue independent checks if access is unavailable and identify what remains unverified.

## Review in this order

1. **Establish a reliable baseline.** Verify a reproducible installation from the lockfile. Check formatting, lint, types, IDE inspections, automated tests and production builds across every workspace. Check Amplify configuration, generated types, local synthesis and available deployment diagnostics. Investigate errors, warnings, skipped or flaky tests, deprecations and peer conflicts. Cross-check direct and transitive dependencies, including development tools and overrides, against current advisories using more than one source.

2. **Verify identity, permissions and privacy.** Confirm Amplify initialises at the application root before authentication or data loading. Check registration, verification, sign-in, session renewal and expiry, password reset, logout and account switching. Use separate sessions for two managers, an administrator and a signed-out visitor. Verify server-side ownership, role and field restrictions for reads, writes, files and live updates. Check opponent previews, youth data, drafts, logs and browser caches for unintended disclosure. Review protections against injection, identity spoofing and abuse, including input validation, output encoding, rate limits, secrets handling, least privilege and hosted browser security settings.

3. **Check data integrity and lifecycle.** Compare schema, indexes, key formats, query patterns and generated clients with the deployed resources where accessible. Test pagination, missing or delayed records, uniqueness and concurrent changes. Verify expiry, cancellation, deletion, interrupted cleanup and re-registration. Check related records, files, reservations, drafts and caches for orphans, premature deletion or data resurfacing.

4. **Verify normal game flows.** Follow a manager through onboarding, profile changes, squad management, lineup drafts and publication, training, scheduling, opponent selection, live matches, results, standings and rankings. Compare the interface, server decisions and stored outcomes. Include empty, incomplete, full and boundary cases. Check that private drafts stay separate from published data and that previews agree with final calculations.

5. **Test interruptions and concurrency.** Repeat representative operations with a lost connection, timeout, lost response after a successful write, expired session, tab closure, crash, long inactivity and simultaneous edits. Check immediate feedback, rollback, draft restoration, conflict review and the shared Retry or Reload flow. Verify that safe retries are bounded, uncertain writes are reconciled before repetition and destructive actions are never replayed automatically. Confirm each intended change takes effect once.

6. **Test scheduled work and recovery.** Use controlled dates around the training cutoff, midnight GMT, week and season boundaries, month-end and leap days. Cover delayed, failed, duplicated and out-of-order jobs. Verify training locks, partial credit, repeating drills, energy, decay, match settlement and rollover dependencies. Check that unfinished work remains protected, completed effects are never duplicated and failed work can be identified and recovered. Review backups, restoration, deployment rollback, logs, metrics, alarms and queue backlogs. Distinguish missing telemetry from a healthy run.

7. **Check usability and accessibility.** Cover every view, dialog and important loading, empty, error and disabled state. Check supported browsers, narrow and wide layouts, zoom, touch, keyboard-only operation and screen readers. Verify focus, labels, contrast, announcements, tooltip access, scrolling and alternatives to dragging. Record which combinations were actually tested.

8. **Measure performance, reliability and cost.** Compare cold, warm, idle and repeated sessions against the baseline and agreed targets. Measure response times, request counts, payload sizes, cache freshness and client and server memory growth. Check for accumulating listeners, timers, subscriptions or background work. Measure compressed JavaScript and assets on initial load and by route. Identify duplicate code and opportunities to defer downloads. Review repeated reads, polling, retries, capacity limits and AWS cost drivers at current and expected usage. Prefer local reuse when freshness, privacy and cross-tab consistency are preserved. State assumptions behind estimates.

9. **Evaluate architecture and coverage gaps.** For existing, changed and proposed features, compare the present approach with simpler alternatives and, where relevant, Step Functions, SNS, SQS, EventBridge, WebSockets or AppSync subscriptions. Explain the expected effect on reliability, latency, traffic, cost and operational complexity. Recommend a change only where the benefit justifies it. Identify any additional material risks uncovered during the review.

## Report

Lead with **Resume**, **Resume with restrictions** or **Keep testing paused** for the next planned test. Explain the decision and separately identify anything that blocks a wider rollout.

- Summarise what passed, failed, was skipped or remains unverified. Include the evidence, environment, relevant measurements and changes since the previous review.
- Combine duplicate symptoms under their root cause. For each finding, give severity, affected flow, impact, supporting evidence, recommended fix and a specific retest with its expected result. Distinguish confirmed defects from suspected risks and optional improvements.
- Finish with a prioritised action list covering what must be fixed before resuming, what can be tested safely now and what can wait. State any missing access, approvals or evidence that could change the decision.
