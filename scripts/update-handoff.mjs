import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync, statSync } from "node:fs";
import { pid } from "node:process";

const file = "HANDOFF-CODEX-LATEST.rtf";
const anchor = String.raw`{\*\comment handoff-log}`;
function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trimEnd();
}

// RTF uses signed UTF-16 code units, including both halves of a surrogate pair.
function plain(value) {
  return value.replaceAll(/\r\n?/g, "\n").replaceAll(/[\\{}]|[^\u0020-\u007e]/g, (character) => {
    if (character === "\n") {
      return String.raw`\line `;
    }
    const code = character.charCodeAt(0);
    if (code < 32) {
      return " ";
    }
    if (code <= 126) {
      return "\\" + character;
    }
    return String.raw`\u` + (code > 32_767 ? code - 65_536 : code) + "?";
  });
}

function update() {
  const [hash, parents, date, message] = git(
    "show",
    "-s",
    "--format=%H%x00%P%x00%cs%x00%B",
    "HEAD",
  ).split("\0");
  const marker = String.raw`{\*\comment commit-` + hash + "}";
  // Preserve the original byte encoding and any uncommitted edits to the handoff.
  const source = readFileSync(file, "latin1");
  if (source.includes(marker)) {
    return;
  }
  if (
    !source.startsWith(String.raw`{\rtf`) ||
    !source.trimEnd().endsWith("}") ||
    source.split(anchor).length !== 2
  ) {
    throw new Error("Missing or ambiguous handoff insertion point. The RTF was left intact.");
  }
  const diff = parents
    ? ["diff", parents.split(" ")[0], hash]
    : ["diff-tree", "--root", "--no-commit-id", "-r", hash];
  const names = git(...diff, "--name-status", "--no-ext-diff", "--").replaceAll("\t", " ");
  const notes = git(...diff, "--no-ext-diff", "--unified=0", "--", "HANDOFF-NOTES.md")
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++ "))
    .map((line) => line.slice(1))
    .join("\n")
    .trim();
  const paragraph = String.raw`\pard\plain\f0\fs20\cf1\sa90 `;
  const entry = [
    marker,
    paragraph +
      String.raw`\keepn\b\cf2 ` +
      plain(date + "    /    " + hash.slice(0, 10)) +
      String.raw`\par`,
    paragraph + plain(message) + String.raw`\par`,
    notes && paragraph + plain(notes) + String.raw`\par`,
    names && paragraph + String.raw`\fs16\cf3 ` + plain(names) + String.raw`\par`,
  ]
    .filter(Boolean)
    .join("\n");
  const output = source.replace(anchor, () => anchor + "\n" + entry);
  const temp = file + "." + pid + ".tmp";
  writeFileSync(temp, output, { encoding: "latin1", flag: "wx", mode: statSync(file).mode });
  if (readFileSync(file, "latin1") !== source) {
    throw new Error("Handoff changed during update. Rerun after saving.");
  }
  renameSync(temp, file);
}
update();
