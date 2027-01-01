import { spawnSync } from "node:child_process";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";

// Resolve through Amplify so these tests exercise the transitive dependencies
// selected by pnpm, including the security overrides in pnpm-workspace.yaml.
const cli = createRequire(
  createRequire(import.meta.url).resolve("@aws-amplify/backend-cli/package.json"),
);
const config = createRequire(cli.resolve("@aws-amplify/client-config"));
const forms = createRequire(cli.resolve("@aws-amplify/form-generator"));
const reactGenerator = createRequire(forms.resolve("@aws-amplify/codegen-ui-react"));
const renderer = reactGenerator.resolve("./lib/react-studio-template-renderer-helper");

test("Amplify starts its form generator and formats TypeScript without probing Node localStorage", () => {
  // The renderer loads VFS on import and the TypeScript parser on first use.
  // Run both in a fresh Node process, outside the test runner's module cache.
  const start = spawnSync(
    process.execPath,
    ["--eval", 'require(process.argv[1]).formatCode("const id: number = 1;")', renderer],
    { encoding: "utf8" },
  );
  expect(start.status, start.stderr).toBe(0);
  expect(start.stderr).not.toContain("localStorage");
});

test("Amplify's form generator emits JavaScript and TypeScript declarations", () => {
  const { transpile, defaultRenderConfig } = reactGenerator(renderer);
  const { ScriptKind } = reactGenerator("./lib/react-render-config");
  const { componentText, declaration } = transpile(
    "export function label(player: string): string { return player; }",
    { ...defaultRenderConfig, script: ScriptKind.JS, renderTypeDeclarations: true },
  );
  expect(componentText).toContain("function label(player)");
  expect(declaration).toContain("export declare function label(player: string): string;");
});

test("Amplify validates stack output records and their nested values", () => {
  const { backendOutputStackMetadataSchema } = config("@aws-amplify/backend-output-schemas");
  const metadata = { data: { version: "1", stackOutputs: ["ApiEndpoint"] } };
  expect(backendOutputStackMetadataSchema.parse(metadata)).toEqual(metadata);
  expect(
    backendOutputStackMetadataSchema.safeParse({ data: { version: "1", stackOutputs: [7] } })
      .success,
  ).toBe(false);
});

test("Amplify generates TypeScript models and GraphQL documents", async () => {
  const modelGenerator = createRequire(config.resolve("@aws-amplify/model-generator"));
  const { generateModels, generateStatements, generateTypes } = modelGenerator(
    "@aws-amplify/graphql-generator",
  );
  const models = await generateModels({
    schema: "type Player @model { id: ID!, name: String! }",
    target: "typescript",
  });
  expect(models["schema.ts"]).toContain("Player");
  const schema = "type Player { id: ID!, name: String! } type Query { getPlayer(id: ID!): Player }";
  const statements = generateStatements({ schema, target: "graphql" });
  expect(statements["queries.graphql"]).toContain("query GetPlayer");
  const types = await generateTypes({
    schema,
    target: "typescript",
    queries: statements["queries.graphql"],
  });
  expect(types["API.ts"]).toContain("export type GetPlayerQueryVariables");
  expect(types["API.ts"]).toContain("export type GetPlayerQuery =");
});

test("Amplify's tracing SDK preserves the active span across asynchronous work", async () => {
  const { context, trace } = cli("@opentelemetry/api");
  const { AsyncLocalStorageContextManager } = cli("@opentelemetry/context-async-hooks");
  const { BasicTracerProvider } = cli("@opentelemetry/sdk-trace-base");
  const manager = new AsyncLocalStorageContextManager().enable();
  const provider = new BasicTracerProvider();
  const span = provider.getTracer("test").startSpan("generate");
  try {
    await manager.with(trace.setSpan(context.active(), span), async () => {
      await Promise.resolve();
      expect(trace.getSpan(manager.active())).toBe(span);
    });
  } finally {
    span.end();
    manager.disable();
    await provider.shutdown();
  }
});

test("Amplify's fetch stack reports changed files with a native DOMException", async () => {
  const fetch = createRequire(forms.resolve("node-fetch"));
  const { blobFrom } = fetch("fetch-blob/from.js");
  const directory = await mkdtemp(join(tmpdir(), "fetch-blob-"));
  try {
    const file = join(directory, "input.txt");
    await writeFile(file, "original");
    await utimes(file, 1, 1);
    const blob = await blobFrom(file);
    expect(await blob.text()).toBe("original");
    await utimes(file, 2, 2);
    const read = blob.text();
    await expect(read).rejects.toBeInstanceOf(DOMException);
    await expect(read).rejects.toMatchObject({ name: "NotReadableError" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Amplify's deployer loads TypeScript through the workspace tsx release", async () => {
  const deployer = createRequire(cli.resolve("@aws-amplify/backend-deployer"));
  const workspace = createRequire(import.meta.url);
  expect(deployer("tsx/package.json").version).toBe(workspace("tsx/package.json").version);
  const { tsImport } = deployer("tsx/esm/api");
  const entry = new URL("./functions/shared/match-settlement.ts", import.meta.url);
  const loaded = await tsImport(entry.href, import.meta.url);
  expect(loaded.isHumanParticipant({ homeTeamId: "club", homeIsBot: false }, "club")).toBe(true);
});

test("Amplify sandbox and deployer match the backend entry point", async () => {
  const sandbox = createRequire(cli.resolve("@aws-amplify/sandbox"));
  const deployer = createRequire(cli.resolve("@aws-amplify/backend-deployer"));
  const { glob } = sandbox("glob");
  const { minimatch } = deployer("minimatch");
  const entries = await glob("amplify/*.ts", { cwd: new URL("../", import.meta.url) });
  expect(entries).toContain("amplify/backend.ts");
  expect(minimatch("amplify/backend.ts", "amplify/**/*.ts")).toBe(true);
});
