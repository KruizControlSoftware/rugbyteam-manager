import { defineConfig, lazyPlugins } from "vite-plus";
import { devtools } from "@tanstack/devtools-vite";

import { tanstackStart } from "@tanstack/react-start/plugin/vite";

import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

const nitroNodeModulesPattern = /node_modules[/\\](?!(?:nitro|nitro-nightly)[/\\])[^.]/;

function getNitroLibraryChunkName(id: string): string | undefined {
  const packageName = id.match(
    /.*(?:[/\\])node_modules(?:[/\\])(?<name>@[^/\\]+[/\\][^/\\]+|[^/\\.][^/\\]*)/,
  )?.groups?.name;
  if (!packageName) {
    return undefined;
  }
  return `_libs/${packageName.endsWith("-nightly") ? packageName.slice(0, -8) : packageName}`;
}

function getBrowserLibraryChunkName(id: string): string | undefined {
  const packageName = id.match(
    /.*(?:[/\\])node_modules(?:[/\\])(?<name>@[^/\\]+[/\\][^/\\]+|[^/\\.][^/\\]*)/,
  )?.groups?.name;
  if (!packageName) {
    return undefined;
  }
  const normalizedName = packageName.replaceAll(/[^a-zA-Z0-9_-]/g, "-");
  return `vendor-${normalizedName}`;
}

const config = defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: lazyPlugins(() => [
    devtools(),
    nitro({
      rollupConfig: { external: [/^@sentry\//] },
      rolldownConfig: {
        onLog(level, log, defaultHandler) {
          if (log.code === "MISSING_CODE_SPLITTING_GROUP_DEBUG_NAME") {
            return;
          }
          defaultHandler(level, log);
        },
        onwarn(warning, defaultHandler) {
          if (warning.code === "MODULE_LEVEL_DIRECTIVE") {
            return;
          }
          defaultHandler(warning);
        },
        output: {
          codeSplitting: {
            groups: [
              {
                test: nitroNodeModulesPattern,
                name: getNitroLibraryChunkName,
                debugName: "Nitro dependency chunks",
              },
            ],
          },
        },
      },
    }),
    tailwindcss(),
    tanstackStart({
      router: { quoteStyle: "double", semicolons: true },
    }),
    viteReact(),
    babel({ presets: [reactCompilerPreset()] }),
  ]),
  lint: {
    overrides: [
      {
        files: ["src/routes/**/*.{ts,tsx}"],
        rules: {
          "typescript/only-throw-error": "off",
          "@typescript-eslint/only-throw-error": "off",
        },
      },
    ],
    rules: {
      "import/no-namespace": "off",
      "typescript/only-throw-error": "off",
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Keep the generated API schema independently cacheable. The
            // root still imports it synchronously before auth and data access.
            {
              test: /[/\\]amplify_outputs\.json(?:\?.*)?$/,
              name: "amplify-outputs",
              debugName: "Amplify browser configuration",
            },
            {
              test: nitroNodeModulesPattern,
              name: getBrowserLibraryChunkName,
              debugName: "Browser dependency chunks",
            },
          ],
        },
      },
      onLog(level, log, defaultHandler) {
        if (log.code === "MISSING_CODE_SPLITTING_GROUP_DEBUG_NAME") {
          return;
        }
        defaultHandler(level, log);
      },
      onwarn(warning, defaultHandler) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") {
          return;
        }
        defaultHandler(warning);
      },
    },
  },
});

export default config;
