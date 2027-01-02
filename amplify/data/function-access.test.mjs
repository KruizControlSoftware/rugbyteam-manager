import { readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { App, Stack } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { GraphqlApi } from "aws-cdk-lib/aws-appsync";
import { Policy, PolicyStatement, Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { buildSync } from "esbuild";
import { expect, test } from "vite-plus/test";
import { dataFields, restrictDataAccess } from "./function-access";

// Check the bundled code, since shared helpers contain operations that are
// removed from some handlers. This inventory never feeds the policy generator.
function calls(entry) {
  const bundle = buildSync({
    entryPoints: [entry],
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    target: "node22",
    write: false,
  }).outputFiles[0].text;
  const fields = new Set();
  function add(model, operation) {
    if (operation === "list") {
      fields.add("list" + model + "s");
    } else if (operation.startsWith("list")) {
      fields.add(operation);
    } else {
      fields.add(operation + model);
    }
  }
  for (const [, model, operation] of bundle.matchAll(/\.models\.(\w+)\.(\w+)/g)) {
    add(model, operation);
  }
  // MatchHistory is accessed via a local model alias.
  for (const [, alias, model] of bundle.matchAll(/const (\w+) = \w+\.models\.(\w+);/g)) {
    const operations = new RegExp(
      String.raw`\b` + alias + String.raw`\.(get|list|update|delete|create)\(`,
      "g",
    );
    for (const [, operation] of bundle.matchAll(operations)) {
      add(model, operation);
    }
  }
  for (const [, field] of bundle.matchAll(
    /(?:mutation|query|subscription) \w+\([^{}]+\{\s*(\w+)\(/g,
  )) {
    fields.add(field);
  }
  // The legacy journal scrubber interpolates the model into a raw mutation.
  for (const [, model] of bundle.matchAll(/updateLegacyPlan\(\s*"(\w+)"/g)) {
    add(model, "update");
  }
  return fields;
}

test("each worker has exactly the AppSync operations used by its entry point", () => {
  const directory = fileURLToPath(new URL("../functions/", import.meta.url));
  const expected = {};
  for (const folder of readdirSync(directory)) {
    const entry = directory + folder + "/handler.ts";
    if (!existsSync(entry)) {
      continue;
    }
    const fields = calls(entry);
    if (fields.size) {
      expected[folder.replaceAll(/-(\w)/g, (_, c) => c.toUpperCase())] = fields;
    }
  }
  expect(Object.keys(dataFields)).toHaveLength(Object.keys(expected).length);
  for (const [name, fields] of Object.entries(dataFields)) {
    expect(new Set(fields), name).toEqual(expected[name]);
    expect(fields, name).toHaveLength(expected[name].size);
  }
}, 30_000);

function policyFixture(numbered = false) {
  const stack = new Stack(new App(), "Access");
  const api = GraphqlApi.fromGraphqlApiAttributes(stack, "Api", {
    graphqlApiId: "example",
    graphqlApiArn: "arn:aws:appsync:eu-central-1:123456789012:apis/example",
  });
  const functions = {};
  // Deliberately attach grants in a different order than the allowlist.
  let index = 0;
  for (const name of Object.keys(dataFields).reverse()) {
    const role = new Role(stack, name, { assumedBy: new ServicePrincipal("lambda.amazonaws.com") });
    functions[name] = { resources: { lambda: { role } } };
    new Policy(stack, "GraphqlAccessPolicy" + (numbered ? ++index : name), {
      roles: [role],
      policyName: numbered ? undefined : name,
      statements: [
        new PolicyStatement({
          actions: ["appsync:GraphQL"],
          resources: [api.arn + "/types/Query/*"],
        }),
        new PolicyStatement({
          actions: ["s3:GetObject"],
          resources: ["arn:aws:s3:::example/schema.json"],
        }),
      ],
    });
  }
  return { stack, api, functions };
}

test("synthesized grants follow the role and preserve only named fields and schema access", () => {
  const { stack, api, functions } = policyFixture();
  restrictDataAccess(api, functions);
  const policies = Template.fromStack(stack).findResources("AWS::IAM::Policy");
  expect(Object.keys(policies)).toHaveLength(Object.keys(dataFields).length);
  for (const { Properties } of Object.values(policies)) {
    const { PolicyName, PolicyDocument } = Properties;
    const resources = dataFields[PolicyName].map((field) => {
      const root = field.startsWith("on")
        ? "Subscription"
        : /^(get|list)/.test(field)
          ? "Query"
          : "Mutation";
      return api.arn + "/types/" + root + "/fields/" + field;
    });
    expect(PolicyDocument.Statement).toEqual([
      { Action: "appsync:GraphQL", Effect: "Allow", Resource: resources },
      { Action: "s3:GetObject", Effect: "Allow", Resource: "arn:aws:s3:::example/schema.json" },
    ]);
  }
});

test("removing the heartbeat grant keeps numbered inline policies on their original roles", () => {
  const { stack, api, functions } = policyFixture(true);
  restrictDataAccess(api, functions);
  const policies = Template.fromStack(stack).findResources("AWS::IAM::Policy");
  expect(policies).not.toHaveProperty("GraphqlAccessPolicy18FCD93E11");
  for (const [id, name] of [
    ["GraphqlAccessPolicy17AAB787CC", "initializeFirstSeason"],
    ["GraphqlAccessPolicy1918E4C6AC", "simulateSingleMatch"],
    ["GraphqlAccessPolicy2335B71D75", "deleteManagerProfile"],
    ["GraphqlAccessPolicy301764015A", "updateTrainingParticipants"],
  ]) {
    expect(policies[id].Properties.PolicyName).toBe(id);
    expect(policies[id].Properties.Roles).toEqual([
      stack.resolve(functions[name].resources.lambda.role.roleName),
    ]);
  }
});

test("sharing an execution role fails closed", () => {
  const { api, functions } = policyFixture();
  functions.createPlayer = functions.deleteManagerProfile;
  expect(() => restrictDataAccess(api, functions)).toThrow(/shared execution role/);
});

test("an unrecognized Amplify policy layout blocks synthesis", () => {
  const { stack, api, functions } = policyFixture();
  stack.node.tryRemoveChild("GraphqlAccessPolicycreatePlayer");
  expect(() => restrictDataAccess(api, functions)).toThrow(/Unmatched backend/);
});
