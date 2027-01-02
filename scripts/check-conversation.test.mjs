import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vite-plus/test";
import { checkConversation } from "./check-conversation.mjs";

const temporary = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const thread = "00000000-0000-7000-8000-000000000001";
const second = "00000000-0000-7000-8000-000000000002";
const mb = 1_000_000;

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "conversation test "));
  temporary.push(dir);
  const project = join(dir, "project");
  const home = join(dir, "codex");
  const day = join(home, "sessions", "2027", "01", "02");
  mkdirSync(day, { recursive: true });
  mkdirSync(join(project, "scripts"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: project });
  const notes = join(project, "HANDOFF-NOTES.md");
  writeFileSync(notes, "- Verified project notes\n");
  writeFileSync(join(project, ".gitignore"), "*.local\n");
  function rollout(id, bytes) {
    const path = join(day, `rollout-2027-01-02T10-00-00-${id}.jsonl`);
    writeFileSync(path, "private chat text");
    // Sparse fixtures exercise the exact boundaries without copying real transcripts.
    truncateSync(path, bytes);
    return path;
  }
  const check = (args = {}) => checkConversation({ home, project, thread, ...args });
  return { home, project, notes, rollout, check };
}

test("warns once at each decimal threshold and leaves all session files untouched", () => {
  const { project, rollout, check } = fixture();
  const transcript = rollout(thread, 100 * mb - 1);
  rollout(second, 400 * mb);
  expect(check()).toEqual({ size: "99.9 MB" });
  expect(existsSync(join(project, ".codex-handoffs.local"))).toBe(false);
  truncateSync(transcript, 100 * mb);
  expect(check().notice).toContain("100.0 MB");
  expect(check().notice).toBeUndefined();
  truncateSync(transcript, 200 * mb - 1);
  expect(check().draft).toBeUndefined();
  truncateSync(transcript, 200 * mb);
  const { draft, notice } = check();
  expect(notice).toContain(draft);
  expect(check().notice).toBeUndefined();
  truncateSync(transcript, 300 * mb - 1);
  expect(check().notice).toBeUndefined();
  truncateSync(transcript, 300 * mb);
  expect(check().notice).toContain("recommend starting a new conversation");
  expect(check().notice).toBeUndefined();
  expect(statSync(transcript).size).toBe(300 * mb);
  const other = check({ thread: second });
  expect(other.notice).toContain("400.0 MB");
  expect(other.draft).not.toBe(draft);
});

test("refreshes current notes and a private brief, preserving the last good draft on failure", () => {
  const { project, notes, rollout, check } = fixture();
  rollout(thread, 205 * mb);
  const before = execFileSync("git", ["status", "--porcelain"], { cwd: project, encoding: "utf8" });
  const untracked = before.split("\n").filter((line) => line.startsWith("??")).length;
  const path = join(project, check().draft);
  const brief = join(dirname(path), "FOCUS.md");
  writeFileSync(brief, "Keep Test 337 postponed.");
  writeFileSync(notes, Array.from({ length: 28 }, (_, i) => `- Decision ${i}\n`).join(""));
  expect(check().notice).toBeUndefined();
  const content = readFileSync(path, "utf8");
  expect(content).toContain("Keep Test 337 postponed.");
  expect(content).toContain("- Decision 27");
  expect(content).not.toContain("- Decision 0");
  expect(content).not.toContain(thread);
  expect(content).not.toContain("private chat text");
  expect(content).toContain(`| 0 | 0 | ${untracked} |`);
  expect(execFileSync("git", ["status", "--porcelain"], { cwd: project, encoding: "utf8" })).toBe(
    before,
  );
  expect(readFileSync(brief, "utf8")).toBe("Keep Test 337 postponed.");
  writeFileSync(notes, "");
  expect(() => check()).toThrow();
  expect(readFileSync(path, "utf8")).toBe(content);
  writeFileSync(notes, "- Retried");
  check();
  expect(readFileSync(path, "utf8")).toContain("Retried");
});

test("refuses ambiguous, missing or external paths and redirected output", () => {
  const { project, home, rollout, check } = fixture();
  expect(() => check()).toThrow();
  const file = rollout(thread, 201 * mb);
  const elsewhere = join(home, `rollout-outside-${thread}.jsonl`);
  writeFileSync(elsewhere, "");
  expect(() => check({ event: { transcript_path: elsewhere } })).toThrow();
  expect(() => check({ thread: "*" })).toThrow();
  writeFileSync(join(dirname(file), `rollout-duplicate-${thread}.jsonl`), "");
  expect(() => check()).toThrow();
  symlinkSync(home, join(project, ".codex-handoffs.local"), "dir");
  expect(() => check({ event: { transcript_path: file } })).toThrow();
});

test("configured hooks work from a subdirectory, stay nonblocking and share warnings with the shell", () => {
  const { project, home, notes, rollout, check } = fixture();
  const { hooks } = JSON.parse(
    readFileSync(new URL("../.codex/hooks.json", import.meta.url), "utf8"),
  );
  const script = fileURLToPath(new URL("./check-conversation.mjs", import.meta.url));
  copyFileSync(script, join(project, "scripts", "check-conversation.mjs"));
  const transcript = rollout(thread, 310 * mb);
  const call = (name, path = transcript) => {
    const { command } = hooks[name][0].hooks[0];
    return execFileSync("sh", ["-c", command], {
      cwd: join(project, "scripts"),
      env: { ...process.env, CODEX_HOME: home, CODEX_THREAD_ID: second },
      input: JSON.stringify({ hook_event_name: name, transcript_path: path, session_id: thread }),
      encoding: "utf8",
    });
  };
  expect(call("Stop")).toBe("");
  const { hookSpecificOutput } = JSON.parse(call("UserPromptSubmit"));
  expect(hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
  expect(hookSpecificOutput.additionalContext).toContain("recommend starting");
  expect(call("UserPromptSubmit", null)).toBe("");
  const { draft, notice } = check();
  expect(notice).toBeUndefined();
  writeFileSync(notes, "- Final check passed");
  expect(call("Stop")).toBe("");
  expect(readFileSync(join(project, draft), "utf8")).toContain("Final check passed");
  expect(JSON.parse(call("Stop", "/missing")).systemMessage).toContain("unavailable");
});
