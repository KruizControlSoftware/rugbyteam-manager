import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { runSandbox } from "./sandbox.mjs";
import { verifySandbox, region } from "./verify-sandbox.mjs";

const temporary = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const account = "123456789012";
const stackName = "amplify-rugbyteammanager-rugbytest-sandbox-abc123";
const rootId = `arn:aws:cloudformation:${region}:${account}:stack/${stackName}/root`;
const childId = rootId + "-nested";
const grant = "GraphqlAccessPolicyTest";
const role = "TestRole";
const key = "a".repeat(64);
const config = {
  auth: {
    aws_region: region,
    user_pool_id: "pool",
    user_pool_client_id: "client",
    identity_pool_id: "identity",
  },
  data: { aws_region: region, url: "api", model_introspection: { models: { Player: {} } } },
  storage: { aws_region: region, bucket_name: "bucket" },
};

const save = (path, data) => writeFileSync(path, JSON.stringify(data));

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "sandbox-test-"));
  temporary.push(cwd);
  const cdk = join(cwd, ".amplify/artifacts/cdk.out");
  mkdirSync(cdk, { recursive: true });
  const outputs = join(cwd, "amplify_outputs.json");
  save(outputs, config);
  const manifest = {
    artifacts: {
      [stackName]: { type: "aws:cloudformation:stack", properties: { templateFile: "root.json" } },
      [stackName + ".assets"]: { properties: { file: "assets.json" } },
    },
  };
  const files = { [key]: { source: { path: "app.nested.template.json" } } };
  save(join(cdk, "assets.json"), { files });
  const templates = {
    [rootId]: {
      Resources: {
        App: {
          Type: "AWS::CloudFormation::Stack",
          Properties: {
            TemplateURL: { "Fn::Join": ["", ["https://example.test", "/" + key + ".json"]] },
          },
        },
      },
    },
    [childId]: {
      Resources: {
        Role: { Type: "AWS::IAM::Role" },
        Worker: {
          Type: "AWS::Lambda::Function",
          Properties: {
            Code: {
              S3Bucket: { "Fn::Sub": "cdk-hnb659fds-assets-${AWS::AccountId}-${AWS::Region}" },
              S3Key: key + ".zip",
            },
            Role: { "Fn::GetAtt": ["Role", "Arn"] },
          },
        },
        [grant]: {
          Type: "AWS::IAM::Policy",
          Properties: { Roles: [{ Ref: "Role" }], PolicyName: grant },
        },
      },
    },
  };
  save(join(cdk, "root.json"), templates[rootId]);
  save(join(cdk, "app.nested.template.json"), templates[childId]);
  const root = {
    StackId: rootId,
    StackName: stackName,
    StackStatus: "UPDATE_COMPLETE",
    LastUpdatedTime: new Date("2026-01-01"),
    Outputs: Object.entries({
      deploymentType: "sandbox",
      region,
      authRegion: region,
      userPoolId: "pool",
      webClientId: "client",
      identityPoolId: "identity",
      awsAppsyncRegion: region,
      awsAppsyncApiEndpoint: "api",
      storageRegion: region,
      bucketName: "bucket",
    }).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })),
  };
  const child = {
    StackId: childId,
    StackName: "App",
    ParentId: rootId,
    RootId: rootId,
    StackStatus: "CREATE_COMPLETE",
  };
  const resources = Object.fromEntries(
    Object.entries(templates).map(([id, t]) => [
      id,
      Object.entries(t.Resources).map(([logical, resource]) => ({
        LogicalResourceId: logical,
        ResourceType: resource.Type,
        ResourceStatus: "CREATE_COMPLETE",
        PhysicalResourceId: { App: childId, Role: role }[logical] ?? logical,
      })),
    ]),
  );
  const fn = {
    State: "Active",
    LastUpdateStatus: "Successful",
    Role: `arn:aws:iam::${account}:role/${role}`,
    CodeSha256: createHash("sha256").update("archive").digest("base64"),
  };
  const policies = [grant];
  const head = { ChecksumType: "FULL_OBJECT", ChecksumSHA256: fn.CodeSha256, ETag: "current" };
  const send = vi.fn(async (command) => {
    const { StackName, NextToken, Marker } = command.input;
    switch (command.constructor.name) {
      case "DescribeStacksCommand":
        return { Stacks: [StackName === stackName ? root : child] };
      case "GetTemplateCommand":
        return { TemplateBody: JSON.stringify(templates[StackName]) };
      case "ListStackResourcesCommand":
        return NextToken
          ? { StackResourceSummaries: resources[StackName] }
          : { StackResourceSummaries: [], NextToken: "more" };
      case "GetFunctionConfigurationCommand":
        return fn;
      case "HeadObjectCommand":
        expect(command.input).toMatchObject({
          Bucket: `cdk-hnb659fds-assets-${account}-${region}`,
          ExpectedBucketOwner: account,
          ChecksumMode: "ENABLED",
          Key: key + ".zip",
        });
        return head;
      case "GetObjectCommand":
        expect(command.input.IfMatch).toBe("current");
        return { Body: ["arch", "ive"] };
      case "ListRolePoliciesCommand":
        return Marker
          ? { PolicyNames: policies }
          : { PolicyNames: ["Other"], IsTruncated: true, Marker: "more" };
      default:
        throw new Error("Unexpected AWS request");
    }
  });
  const client = { send };
  const aws = { cfn: client, lambda: client, s3: client, iam: client };
  const synth = () => save(join(cdk, "manifest.json"), manifest);
  const deploy = vi.fn((dir) => {
    synth();
    save(join(dir, "amplify_outputs.json"), config);
    return { status: 0 };
  });
  const verify = (dir, file) => verifySandbox(dir, file, aws);
  const run = (mode = "deploy") => runSandbox(mode, deploy, verify, cwd);
  return {
    cwd,
    cdk,
    outputs,
    deploy,
    run,
    root,
    child,
    fn,
    head,
    resources,
    policies,
    templates,
    send,
    synth,
    aws,
    manifest,
  };
}

test("a successful fresh synthesis with an unchanged deployed stack can publish outputs", async () => {
  const f = fixture();
  writeFileSync(f.outputs, "previous");
  await expect(f.run()).resolves.toEqual({ stacks: 2, functions: 1, grants: 1 });
  expect(f.deploy).toHaveBeenCalledTimes(1);
  expect(f.send.mock.calls.some(([cmd]) => cmd.constructor.name === "GetObjectCommand")).toBe(
    false,
  );
  expect(JSON.parse(readFileSync(f.outputs, "utf8"))).toEqual(config);
  expect(readdirSync(f.cwd).sort()).toEqual([".amplify", "amplify_outputs.json"]);
});

test("a composite checksum requires hashing the same published ZIP", async () => {
  const f = fixture();
  f.head.ChecksumType = "COMPOSITE";
  f.head.ChecksumSHA256 = "multipart";
  await expect(f.run()).resolves.toMatchObject({ functions: 1 });
  expect(f.send.mock.calls.some(([cmd]) => cmd.constructor.name === "GetObjectCommand")).toBe(true);
});

test("read-only verification accepts a matching assembly and never invokes Amplify", async () => {
  const f = fixture();
  f.synth();
  await expect(f.run("verify")).resolves.toMatchObject({ stacks: 2 });
  expect(f.deploy).not.toHaveBeenCalled();
  await expect(f.run("unknown")).rejects.toThrow("Choose deploy or verify");
  expect(f.deploy).not.toHaveBeenCalled();
});

test.each([
  [
    "root rollback",
    (f) => {
      f.root.StackStatus = "UPDATE_ROLLBACK_COMPLETE";
    },
    /UPDATE_ROLLBACK_COMPLETE/,
  ],
  [
    "unfinished deployment",
    (f) => {
      f.root.StackStatus = "UPDATE_IN_PROGRESS";
    },
    /UPDATE_IN_PROGRESS/,
  ],
  [
    "failed child",
    (f) => {
      f.child.StackStatus = "CREATE_FAILED";
    },
    /CREATE_FAILED/,
  ],
  [
    "wrong parent",
    (f) => {
      f.child.ParentId = "other";
    },
    /Unexpected parent/,
  ],
  [
    "missing resource",
    (f) => {
      f.resources[childId].splice(1, 1);
    },
    /Missing deployed resource/,
  ],
  [
    "partial update",
    (f) => {
      f.resources[childId][1].ResourceStatus = "UPDATE_FAILED";
    },
    /UPDATE_FAILED/,
  ],
  [
    "previous successful template",
    (f) => {
      f.templates[childId].Resources.Worker.Properties.Timeout = 30;
    },
    /template differs/,
  ],
  [
    "wrong function code",
    (f) => {
      f.fn.CodeSha256 = "different";
    },
    /checksum mismatch/,
  ],
  [
    "unfinished function",
    (f) => {
      f.fn.LastUpdateStatus = "InProgress";
    },
    /not ready/,
  ],
  [
    "wrong role",
    (f) => {
      f.fn.Role = "another";
    },
    /wrong execution role/,
  ],
  [
    "missing policy",
    (f) => {
      f.policies.pop();
    },
    /policy assignment/,
  ],
  [
    "unexpected policy",
    (f) => {
      f.policies.push(grant + "2");
    },
    /policy assignment/,
  ],
  [
    "output mismatch",
    (f) => {
      f.root.Outputs.find((o) => o.OutputKey === "userPoolId").OutputValue = "other";
    },
    /client outputs/,
  ],
  [
    "access denied",
    (f) => {
      f.send.mockRejectedValueOnce(new Error("Access denied"));
    },
    /Access denied/,
  ],
  [
    "missing status",
    (f) => {
      f.send.mockResolvedValueOnce({ Stacks: [] });
    },
    /Missing or ambiguous/,
  ],
  [
    "concurrent update",
    (f) => {
      f.send.mockResolvedValueOnce({
        Stacks: [{ ...f.root, LastUpdatedTime: new Date("2025-01-01") }],
      });
    },
    /changed during/,
  ],
])(
  "a zero exit still fails on %s and keeps the previous outputs",
  async (_scenario, change, reason) => {
    const f = fixture();
    writeFileSync(f.outputs, "previous");
    change(f);
    await expect(f.run()).rejects.toThrow(reason);
    expect(f.deploy).toHaveBeenCalledTimes(1);
    expect(readFileSync(f.outputs, "utf8")).toBe("previous");
    expect(readdirSync(f.cwd).sort()).toEqual([".amplify", "amplify_outputs.json"]);
  },
);

test("a stale assembly cannot stand in for the current attempt", async () => {
  const f = fixture();
  f.synth();
  f.deploy.mockReturnValueOnce({ status: 0 });
  await expect(f.run()).rejects.toThrow("fresh CDK assembly");
  expect(f.send).not.toHaveBeenCalled();
});

test("the actual launcher exits nonzero when the one-shot CLI returns zero without synthesising", () => {
  const f = fixture();
  // The only executable on this child's PATH is a local stub. Never launch a real deployment.
  writeFileSync(
    join(f.cwd, "pnpm"),
    `#!/bin/sh
test "$AWS_REGION" = "eu-central-1" || exit 2
case "$*" in
  "exec ampx sandbox --identifier rugbytest --profile default --once --outputs-out-dir amplify_outputs-"*) exit 0 ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 },
  );
  const script = fileURLToPath(new URL("./sandbox.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "deploy"], {
    cwd: f.cwd,
    env: { PATH: f.cwd },
    encoding: "utf8",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("fresh CDK assembly");
  expect(readdirSync(f.cwd).sort()).toEqual([".amplify", "amplify_outputs.json", "pnpm"]);
});

test("a failed output generator cannot reuse the previous client configuration", async () => {
  const f = fixture();
  f.deploy.mockImplementationOnce((dir) => {
    f.synth();
    writeFileSync(join(dir, "amplify_outputs.json"), "{}");
    return { status: 0 };
  });
  await expect(f.run()).rejects.toThrow("incomplete");
  expect(JSON.parse(readFileSync(f.outputs, "utf8"))).toEqual(config);
});

test.each([{ status: 1 }, { status: null, signal: "SIGTERM" }, { error: { code: "ENOENT" } }])(
  "propagates process failure %o",
  async (result) => {
    const f = fixture();
    f.deploy.mockReturnValueOnce(result);
    await expect(f.run()).rejects.toThrow("Amplify did not finish normally");
    expect(f.send).not.toHaveBeenCalled();
  },
);

test("an expired verification deadline cannot report success", async () => {
  const f = fixture();
  f.synth();
  await expect(
    verifySandbox(f.cdk, f.outputs, f.aws, AbortSignal.abort(new Error("timeout"))),
  ).rejects.toThrow("timeout");
  expect(f.send).not.toHaveBeenCalled();
});

test("an assembly for a different sandbox is rejected before making requests", async () => {
  const f = fixture();
  f.manifest.artifacts.other = f.manifest.artifacts[stackName];
  delete f.manifest.artifacts[stackName];
  await expect(f.run()).rejects.toThrow("Expected one rugbytest sandbox");
  expect(f.send).not.toHaveBeenCalled();
});
