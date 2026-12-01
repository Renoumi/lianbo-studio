// Make the same formatter available for TypeScript, CSS and Node sources.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const result = spawnSync(
  process.execPath,
  [
    require.resolve("prettier/bin/prettier.cjs"),
    "--write",
    "apps/**/*.{cjs,tsx,ts,css,html,js}",
    "packages/**/*.{cjs,ts,tsx}",
    "tests/*.{cjs,html}",
    "scripts/*.mjs",
    "vite.config.mjs",
  ],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
