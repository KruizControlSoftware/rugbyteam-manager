import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { defineConfig } from "vite-plus";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {},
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
  },
});
