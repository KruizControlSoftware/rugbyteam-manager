import { createRequire } from "node:module";
import { afterEach, expect, test, vi } from "vite-plus/test";

// Exercise the transformer bundled by the installed API construct. Amplify
// ships more than one copy, so resolve the same chain as defineData.
let load = createRequire(import.meta.url);
for (const name of [
  "@aws-amplify/backend",
  "@aws-amplify/backend-data",
  "@aws-amplify/data-construct",
  "@aws-amplify/graphql-api-construct",
  "@aws-amplify/graphql-auth-transformer",
]) {
  load = createRequire(load.resolve(name));
}
const { AuthTransformer } = load("./graphql-auth-transformer");
const { parse } = load("graphql");

function transform(root, rules, { lambda = true, userPool = true } = {}) {
  const transformer = new AuthTransformer();
  transformer.configuredAuthProviders = { hasUserPools: userPool, hasApiKey: true, hasOIDC: true };
  const handler = lambda ? '@function(name: "FnTest")' : "";
  const schema = parse(`type ${root} { sample: String ${handler} @auth(rules: [${rules}]) }`);
  const parent = schema.definitions[0];
  const field = parent.fields[0];
  const directive = field.directives.find((item) => item.name.value === "auth");
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  transformer.field(parent, field, directive, {
    dataSourceStrategies: {},
    output: {
      getQueryTypeName: () => "Query",
      getMutationTypeName: () => "Mutation",
      getSubscriptionTypeName: () => "Subscription",
    },
    transformParameters: {},
  });
  return warnings;
}

afterEach(() => vi.restoreAllMocks());

test.each(["Query", "Mutation"])("signed-in Lambda %s uses identity without a parent", (root) => {
  expect(transform(root, "{allow: private}")).not.toHaveBeenCalled();
});

test.each([
  ["Query", "{allow: owner}", true],
  ["Mutation", "{allow: private}, {allow: owner}", true],
  ["Query", '{allow: groups, groupsField: "members"}', true],
  ["Mutation", "{allow: public}", true],
  ["Query", "{allow: private, provider: oidc}", true],
  ["Subscription", "{allow: private}", true],
  ["Query", "{allow: private}", false],
])("retain the root diagnostic for %s %s (Lambda %s)", (root, rules, lambda) => {
  expect(transform(root, rules, { lambda })).toHaveBeenCalledWith(
    expect.stringContaining("Be careful when using @auth directives"),
  );
});

test("a missing user pool still fails provider validation", () => {
  expect(() => transform("Query", "{allow: private}", { userPool: false })).toThrow(
    /no Cognito User Pools/,
  );
});
