import { App, Stack } from "aws-cdk-lib";
import { CfnResolver } from "aws-cdk-lib/aws-appsync";
import { Template } from "aws-cdk-lib/assertions";
import { expect, test } from "vite-plus/test";
import { managerProfileResponse, verifyManagerProfileReads } from "./manager-profile-response";

const original = {
  apiId: "test",
  typeName: "Query",
  fieldName: "getManagerProfile",
  kind: "PIPELINE",
  pipelineConfig: { functions: ["auth", "postAuth", "data"] },
  requestMappingTemplate: "{}",
  responseMappingTemplate: "$util.toJson($ctx.prev.result)",
};

test("only changes the response after Amplify authorises the profile read", () => {
  const stack = new Stack(new App(), "Test");
  const read = new CfnResolver(stack, "Profile", original);
  const field = new CfnResolver(stack, "Projection", {
    ...original,
    typeName: "ManagerProfile",
    fieldName: "owner",
  });
  const list = new CfnResolver(stack, "Other", { ...original, fieldName: "listPlayers" });
  verifyManagerProfileReads({ read, field, list });
  const template = Template.fromStack(stack);
  template.hasResourceProperties("AWS::AppSync::Resolver", {
    TypeName: "Query",
    FieldName: "getManagerProfile",
    Kind: "PIPELINE",
    PipelineConfig: { Functions: original.pipelineConfig.functions },
    RequestMappingTemplate: original.requestMappingTemplate,
    ResponseMappingTemplate: managerProfileResponse,
  });
  expect(field.responseMappingTemplate).toBe(original.responseMappingTemplate);
  expect(list.responseMappingTemplate).toBe(original.responseMappingTemplate);
});

test.each([
  {},
  { one: { ...original }, two: { ...original } },
  { read: { ...original, kind: "UNIT" } },
  { read: { ...original, responseMappingTemplate: undefined } },
  { read: { ...original, responseMappingTemplate: "new transformer behaviour" } },
])("stops synthesis for an unrecognised profile lookup %#", (resolvers) => {
  expect(() => verifyManagerProfileReads(resolvers)).toThrow(
    "Review the generated getManagerProfile",
  );
});
