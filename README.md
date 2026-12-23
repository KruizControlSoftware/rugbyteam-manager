# Vite+ Monorepo Starter

A starter for creating a Vite+ monorepo.

## Development

### Frankfurt sandbox

With deployment approval and the intended AWS project selected on the default profile, run
`vp run sandbox` from the repository root. This deploys or updates `rugbytest` in
`eu-central-1` once and then runs `vp check`. Keep other checks out of the deployment
window. Amplify rewrites the generated function environment types during synthesis.
Use `vp check` alone for local validation when the generated types are available.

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
