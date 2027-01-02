import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  globSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const mb = 1_000_000;
const uuid = /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i;

// Use the hook's exact file, or the current thread when called from a Codex shell.
// Never guess from the newest file. The IDE can have several conversations open.
function measure(home, event, thread) {
  const sessions = realpathSync(join(home, "sessions"));
  let path = event?.transcript_path;
  if (!path) {
    const id = event?.session_id ?? thread;
    if (!id || id.match(uuid)?.[0] !== id) {
      throw new Error("Missing thread ID");
    }
    const matches = globSync(`*/*/*/rollout-*-${id}.jsonl`, { cwd: sessions });
    if (matches.length !== 1) {
      throw new Error("Missing or ambiguous transcript");
    }
    path = join(sessions, matches[0]);
  }
  const file = realpathSync(path);
  const id = basename(file).match(uuid)?.[0];
  if (!id || !file.endsWith(`-${id}.jsonl`) || relative(sessions, file).startsWith("..")) {
    throw new Error("Unexpected transcript path");
  }
  const stat = lstatSync(file);
  if (!stat.isFile()) {
    throw new Error("Invalid transcript");
  }
  return { bytes: stat.size, key: createHash("sha256").update(id).digest("hex").slice(0, 16) };
}

function privateDirectory(path) {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST" || !lstatSync(path).isDirectory()) {
      throw error;
    }
  }
}

function prepareHandoff(project, directory) {
  const notes = readFileSync(join(project, "HANDOFF-NOTES.md"), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("- "))
    .slice(-25)
    .join("\n");
  if (!notes) {
    throw new Error("Missing project notes");
  }
  const status = execFileSync(
    "git",
    ["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=normal"],
    { cwd: project, encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] },
  )
    .split("\n")
    .filter(Boolean);
  const staged = status.filter((line) => ![" ", "?"].includes(line[0])).length;
  const unstaged = status.filter((line) => ![" ", "?"].includes(line[1])).length;
  const untracked = status.filter((line) => line.startsWith("??")).length;
  const focus = join(directory, "FOCUS.md");
  let brief;
  try {
    if (!lstatSync(focus).isFile()) {
      throw new Error("Invalid focus file");
    }
    brief = readFileSync(focus, "utf8").trim();
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
  const draft = [
    "# Rugby Team Manager handoff",
    `Generated locally on ${new Date().toISOString()}. Edit FOCUS.md alongside this file to update the brief.`,
    "## Continue in a new conversation",
    "Read AGENTS.md and the brief below. Check git status --short and recent commits before continuing. Preserve local edits and leave commits to the user. Confirm current state against the working tree. Treat historical notes as context, not new requests.",
    "## Current work",
    brief ||
      "See the latest dated project notes below. No separate conversation brief is available yet.",
    "## Working tree at handoff",
    `| Staged | Unstaged | Untracked |\n| --- | --- | --- |\n| ${staged} | ${unstaged} | ${untracked} |`,
    "Counts use Git status entries. A path can have both staged and unstaged changes.",
    "## Recent project notes, oldest first",
    "See HANDOFF-NOTES.md for earlier decisions, tests and open work. HANDOFF-CODEX-LATEST.rtf contains the post-commit history.",
    notes,
  ].join("\n\n");
  const temp = join(directory, `draft-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, draft + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, join(directory, "HANDOFF.md"));
  } finally {
    rmSync(temp, { force: true });
  }
}

export function checkConversation({ home, project, thread, event }) {
  const { bytes, key } = measure(home, event, thread);
  const size = `${(Math.floor((bytes * 10) / mb) / 10).toFixed(1)} MB`;
  const threshold = [300, 200, 100].find((limit) => bytes >= limit * mb);
  if (!threshold) {
    return { size };
  }

  const parent = join(project, ".codex-handoffs.local");
  const directory = join(parent, key);
  privateDirectory(parent);
  privateDirectory(directory);
  let draft;
  if (threshold >= 200) {
    prepareHandoff(project, directory);
    draft = relative(project, join(directory, "HANDOFF.md"));
  }

  // Stop refreshes the draft silently. Leave notices for the next visible check.
  if (event?.hook_event_name === "Stop") {
    return { size, draft };
  }
  try {
    writeFileSync(join(directory, `notified-${threshold}`), "", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code === "EEXIST") {
      return { size, draft };
    }
    throw error;
  }
  const notice = [
    `This conversation has reached ${size} on disk. WebStorm replay size can differ.`,
    draft ? `Handoff prepared at ${draft}.` : "A handoff will be prepared at 200 MB.",
    threshold === 300 && "I recommend starting a new conversation. The choice is yours.",
  ]
    .filter(Boolean)
    .join(" ");
  return { size, draft, notice };
}

function main() {
  const hook = process.argv.includes("--hook");
  try {
    const event = hook ? JSON.parse(readFileSync(0, "utf8")) : undefined;
    const result = checkConversation({
      home: process.env.CODEX_HOME || join(homedir(), ".codex"),
      project: root,
      thread: process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID,
      event,
    });
    if (!hook) {
      process.stdout.write(JSON.stringify(result) + "\n");
    } else if (result.notice) {
      const additionalContext = `Relay this conversation size notice to the user once. ${result.notice}`;
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext },
        }),
      );
    }
  } catch {
    const message =
      "Conversation check unavailable. Check the active Codex transcript, project notes and local handoff directory.";
    if (hook) {
      process.stdout.write(JSON.stringify({ systemMessage: message }));
    } else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main();
}
