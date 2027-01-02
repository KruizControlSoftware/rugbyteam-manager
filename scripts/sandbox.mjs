import { spawnSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { region, verifySandbox } from "./verify-sandbox.mjs";

const assembly = ".amplify/artifacts/cdk.out";
const outputs = "amplify_outputs.json";

function manifestVersion(directory) {
  const stat = statSync(join(directory, "manifest.json"), { bigint: true, throwIfNoEntry: false });
  return stat && `${stat.ino}:${stat.ctimeNs}`;
}

function deploy(outDir) {
  return spawnSync(
    "pnpm",
    [
      "exec",
      "ampx",
      "sandbox",
      "--identifier",
      "rugbytest",
      "--profile",
      "default",
      "--once",
      "--outputs-out-dir",
      outDir,
    ],
    { stdio: "inherit", env: { ...process.env, AWS_REGION: region } },
  );
}

// Amplify can emit failedDeployment and still exit zero. Only its success
// handler writes a populated client configuration into this fresh directory.
export async function runSandbox(mode, run = deploy, verify = verifySandbox, cwd = ".") {
  const directory = join(cwd, assembly);
  const target = join(cwd, outputs);
  if (mode === "verify") {
    return verify(directory, target);
  }
  if (mode !== "deploy") {
    throw new Error("Choose deploy or verify.");
  }
  const previous = manifestVersion(directory);
  const staging = mkdtempSync(join(cwd, "amplify_outputs-"));
  try {
    const { error, status, signal } = run(staging);
    if (error || status !== 0) {
      throw new Error(`Amplify did not finish normally (${error?.code ?? signal ?? status}).`);
    }
    const current = manifestVersion(directory);
    if (!current || current === previous) {
      throw new Error("Amplify did not produce a fresh CDK assembly.");
    }
    const candidate = join(staging, outputs);
    const result = await verify(directory, candidate);
    if (current !== manifestVersion(directory)) {
      throw new Error("The CDK assembly changed during verification.");
    }
    renameSync(candidate, target);
    return result;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// Some Node releases have no import.meta.main. The CLI must never silently skip the checks.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { stacks, functions, grants } = await runSandbox(process.argv[2]);
    process.stdout.write(
      `Verified Frankfurt rugbytest against the CDK assembly. ${stacks} stacks, ${functions} Lambda hashes, ${grants} GraphQL grants.\n`,
    );
  } catch (error) {
    // AWS errors can include identifiers or request details.
    const reason = error.$metadata ? error.name : error.message;
    console.error(`Frankfurt rugbytest verification failed. ${reason}`);
    console.error("Check CloudFormation before retrying. No automatic redeployment was attempted.");
    process.exitCode = 1;
  }
}
