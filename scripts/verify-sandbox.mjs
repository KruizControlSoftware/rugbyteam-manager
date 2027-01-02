import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  CloudFormationClient,
  DescribeStacksCommand,
  GetTemplateCommand,
  ListStackResourcesCommand,
} from "@aws-sdk/client-cloudformation";
import { IAMClient, ListRolePoliciesCommand } from "@aws-sdk/client-iam";
import { GetFunctionConfigurationCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";

export const region = "eu-central-1";

function clients() {
  const settings = { region, profile: "default", maxAttempts: 4 };
  return {
    cfn: new CloudFormationClient(settings),
    iam: new IAMClient(settings),
    lambda: new LambdaClient(settings),
    s3: new S3Client(settings),
  };
}

function read(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`Missing or invalid ${basename(file)}.`);
  }
}

// Follow only the current assembly's asset references. cdk.out also contains
// files left behind by earlier deployments, including replaced Lambda bundles.
function assembly(directory) {
  function load(file) {
    if (!file || basename(file) !== file) {
      throw new Error("Invalid CDK artifact path.");
    }
    return read(join(directory, file));
  }
  const { artifacts } = load("manifest.json");
  const roots = Object.entries(artifacts).filter(([, a]) => a.type === "aws:cloudformation:stack");
  const [name, root] = roots[0] ?? [];
  if (roots.length !== 1 || !/^amplify-rugbyteammanager-rugbytest-sandbox-[a-f0-9]+$/.test(name)) {
    throw new Error("Expected one rugbytest sandbox in the CDK assembly.");
  }
  const assets = artifacts[name + ".assets"];
  const { files } = load(assets.properties.file);
  const template = load(root.properties.templateFile);
  function child(resource) {
    const url = resource.Properties.TemplateURL["Fn::Join"]?.[1]?.at(-1);
    const id = /^\/([a-f0-9]{64})\.json$/.exec(url)?.[1];
    const file = files[id]?.source.path;
    if (!file?.endsWith(".nested.template.json")) {
      throw new Error("Unrecognised nested stack template reference.");
    }
    return load(file);
  }
  return { name, template, child };
}

function checkOutputs(stack, outputFile) {
  const outputs = Object.fromEntries(stack.Outputs.map((o) => [o.OutputKey, o.OutputValue]));
  const { auth, data, storage } = read(outputFile);
  const expected = {
    deploymentType: "sandbox",
    region,
    authRegion: auth?.aws_region,
    userPoolId: auth?.user_pool_id,
    webClientId: auth?.user_pool_client_id,
    identityPoolId: auth?.identity_pool_id,
    awsAppsyncRegion: data?.aws_region,
    awsAppsyncApiEndpoint: data?.url,
    storageRegion: storage?.aws_region,
    bucketName: storage?.bucket_name,
  };
  if (
    !data?.model_introspection?.models ||
    Object.entries(expected).some(([key, value]) => !value || outputs[key] !== value)
  ) {
    throw new Error("Amplify client outputs are incomplete or belong to a different deployment.");
  }
}

function complete(status, label) {
  if (status !== "UPDATE_COMPLETE" && status !== "CREATE_COMPLETE") {
    throw new Error(`${label} is ${status ?? "missing"}. Expected a completed creation or update.`);
  }
}

async function pages(fetch, items, next) {
  const seen = new Set();
  const values = [];
  let token;
  do {
    const page = await fetch(token);
    values.push(...page[items]);
    token = next(page);
    if (seen.has(token)) {
      throw new Error("AWS repeated a pagination token.");
    }
    seen.add(token);
  } while (token);
  return values;
}

async function packageHash(s3, account, code, signal) {
  // A CDK asset ID identifies the input directory. Lambda hashes the published ZIP.
  const bucket = code.S3Bucket?.["Fn::Sub"];
  if (
    bucket !== "cdk-hnb659fds-assets-${AWS::AccountId}-${AWS::Region}" ||
    !/^[a-f0-9]{64}\.zip$/.test(code.S3Key)
  ) {
    throw new Error("Unrecognised CDK Lambda package location.");
  }
  const object = {
    Bucket: `cdk-hnb659fds-assets-${account}-${region}`,
    Key: code.S3Key,
    ExpectedBucketOwner: account,
  };
  const head = await s3.send(new HeadObjectCommand({ ...object, ChecksumMode: "ENABLED" }), {
    abortSignal: signal,
  });
  if (head.ChecksumType === "FULL_OBJECT" && head.ChecksumSHA256) {
    return head.ChecksumSHA256;
  }
  // Multipart composite checksums cannot be compared to Lambda's CodeSha256.
  const { Body } = await s3.send(new GetObjectCommand({ ...object, IfMatch: head.ETag }), {
    abortSignal: signal,
  });
  const hash = createHash("sha256");
  for await (const chunk of Body) {
    signal.throwIfAborted();
    hash.update(chunk);
  }
  return hash.digest("base64");
}

// Validate a stable root before and after the nested reads. A genuine no-op
// may have an old LastUpdatedTime. Matching the entire template tree binds it
// to the requested build without assuming any timestamp must advance.
export async function verifySandbox(
  directory,
  outputFile,
  aws = clients(),
  signal = AbortSignal.timeout(180_000),
) {
  const local = assembly(directory);
  const options = { abortSignal: signal };
  const roles = new Map();
  const functions = [];
  const visited = new Set();

  async function describe(name) {
    signal.throwIfAborted();
    const { Stacks } = await aws.cfn.send(new DescribeStacksCommand({ StackName: name }), options);
    if (Stacks?.length !== 1 || !Stacks[0].StackId) {
      throw new Error("Missing or ambiguous CloudFormation stack.");
    }
    signal.throwIfAborted();
    const stack = Stacks[0];
    complete(stack.StackStatus, stack.StackName);
    return stack;
  }

  const root = await describe(local.name);
  const account = root.StackId.split(":")[4];
  if (
    root.ParentId ||
    root.StackName !== local.name ||
    !root.StackId.startsWith(`arn:aws:cloudformation:${region}:${account}:stack/${local.name}/`)
  ) {
    throw new Error("Unexpected Frankfurt sandbox identity.");
  }
  checkOutputs(root, outputFile);

  async function inspect(stack, template) {
    const StackName = stack.StackId;
    if (visited.has(StackName)) {
      throw new Error("Duplicate nested stack.");
    }
    visited.add(StackName);
    const { TemplateBody } = await aws.cfn.send(
      new GetTemplateCommand({ StackName, TemplateStage: "Original" }),
      options,
    );
    if (!isDeepStrictEqual(JSON.parse(TemplateBody), template)) {
      throw new Error(
        `CloudFormation template differs from the intended build for ${stack.StackName}.`,
      );
    }
    const resources = await pages(
      (NextToken) => aws.cfn.send(new ListStackResourcesCommand({ StackName, NextToken }), options),
      "StackResourceSummaries",
      (page) => page.NextToken,
    );
    const byId = new Map(resources.map((row) => [row.LogicalResourceId, row]));
    function physical(id, type) {
      const row = byId.get(id);
      if (row?.ResourceType !== type || !row.PhysicalResourceId) {
        throw new Error(`Missing deployed resource ${id}.`);
      }
      complete(row.ResourceStatus, id);
      return row.PhysicalResourceId;
    }

    for (const [id, resource] of Object.entries(template.Resources)) {
      const { Type, Properties } = resource;
      if (Type === "AWS::CloudFormation::Stack") {
        const name = physical(id, Type);
        const child = await describe(name);
        if (
          child.StackId !== name ||
          child.ParentId !== StackName ||
          child.RootId !== root.StackId
        ) {
          throw new Error(`Unexpected parent for nested stack ${id}.`);
        }
        await inspect(child, local.child(resource));
      } else if (Type === "AWS::Lambda::Function") {
        const roleId = Properties.Role["Fn::GetAtt"]?.[0];
        const role = physical(roleId, "AWS::IAM::Role");
        functions.push({ id, role, name: physical(id, Type), code: Properties.Code });
      } else if (Type === "AWS::IAM::Policy" && id.startsWith("GraphqlAccessPolicy")) {
        physical(id, Type);
        // The global ranking role is passed in from a sibling stack.
        const ref = Properties.Roles[0].Ref;
        const role =
          stack.Parameters?.find((p) => p.ParameterKey === ref)?.ParameterValue ??
          physical(ref, "AWS::IAM::Role");
        if (Properties.Roles.length !== 1 || roles.has(role) || !Properties.PolicyName) {
          throw new Error(`Invalid AppSync grant binding for ${id}.`);
        }
        roles.set(role, Properties.PolicyName);
      }
    }
  }

  await inspect(root, local.template);
  if (visited.size < 2 || !functions.length || !roles.size) {
    throw new Error("Incomplete sandbox stack tree, functions or grants.");
  }
  for (const { id, role, name, code } of functions) {
    signal.throwIfAborted();
    const fn = await aws.lambda.send(
      new GetFunctionConfigurationCommand({ FunctionName: name }),
      options,
    );
    if (
      fn.State !== "Active" ||
      fn.LastUpdateStatus !== "Successful" ||
      fn.Role !== `arn:aws:iam::${account}:role/${role}`
    ) {
      throw new Error(`Lambda ${id} is not ready or uses the wrong execution role.`);
    }
    if (fn.CodeSha256 !== (await packageHash(aws.s3, account, code, signal))) {
      throw new Error(`Lambda checksum mismatch for ${id}.`);
    }
    const names = await pages(
      (Marker) => aws.iam.send(new ListRolePoliciesCommand({ RoleName: role, Marker }), options),
      "PolicyNames",
      (page) => {
        if (page.IsTruncated && !page.Marker) {
          throw new Error("Incomplete IAM policy list.");
        }
        return page.IsTruncated ? page.Marker : undefined;
      },
    );
    const policies = names.filter((policy) => policy.startsWith("GraphqlAccessPolicy"));
    if (!isDeepStrictEqual(policies, roles.has(role) ? [roles.get(role)] : [])) {
      throw new Error(`Unexpected AppSync policy assignment for ${id}.`);
    }
  }
  const bound = new Set(functions.map((fn) => fn.role));
  if ([...roles.keys()].some((role) => !bound.has(role))) {
    throw new Error("AppSync policy assigned outside the deployed functions.");
  }
  const final = await describe(local.name);
  if (
    final.StackId !== root.StackId ||
    final.LastUpdatedTime?.getTime() !== root.LastUpdatedTime?.getTime()
  ) {
    throw new Error("Sandbox changed during verification.");
  }
  return { stacks: visited.size, functions: functions.length, grants: roles.size };
}
