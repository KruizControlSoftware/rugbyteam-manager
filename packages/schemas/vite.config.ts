import { defineConfig } from "vite-plus";

export default defineConfig({
  // Build each public entry independently. A change to draft validation
  // shouldn't change the bundle of every worker that uses the core schemas.
  pack: {
    deps: {
      // tsdown <0.23 compatibility: resolve external dependency subpaths.
      // Remove to preserve subpath imports as written (the new default).
      // https://tsdown.dev/options/dependencies#deps-resolvedepsubpath
      resolveDepSubpath: true,
      neverBundle: ["@rugbyteam-manager/schemas"],
    },
    entry: ["src/index.ts", "src/dashboard-drafts.ts", "src/match-tactics.ts"],
    dts: true,
    clean: true,
    exports: true,
  },
});
