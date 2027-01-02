import { fileURLToPath } from "node:url";
import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { defineConfig } from "vite-plus";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./apps/web/src", import.meta.url)),
    },
  },
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    // Match the line width used by TanStack Router's built-in formatter.
    overrides: [{ files: ["apps/web/src/routeTree.gen.ts"], options: { printWidth: 80 } }],
  },
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: [
      ...cloudflare.ignorePatterns,
      "**/routeTree.gen.ts",
      "**/.output/**",
      "**/dist/**",
    ],
    options: { typeCheck: true },
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: {
      "no-console": ["error", { allow: ["error"] }],
      "typescript/no-non-null-assertion": "off",
      "vite-plus/prefer-vite-plus-imports": "error",
      "import/no-namespace": "off",
      "typescript/only-throw-error": "off",
    },
    overrides: [
      {
        files: ["**/routes/**/*.{ts,tsx}"],
        rules: {
          "typescript/only-throw-error": "off",
        },
      },
    ],
  },
  build: {
    rolldownOptions: {
      onwarn(warning, defaultHandler) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") {
          return;
        }
        defaultHandler(warning);
      },
    },
  },
  run: {
    cache: true,
    tasks: {
      sandbox: {
        cache: false,
        // Amplify replaces $amplify/env files during synthesis. Only check the finished types.
        command:
          "vp run -F @rugbyteam-manager/schemas build && node scripts/sandbox.mjs deploy && vp check",
      },
      "sandbox:verify": {
        cache: false,
        command: "node scripts/sandbox.mjs verify",
      },
    },
  },
});
