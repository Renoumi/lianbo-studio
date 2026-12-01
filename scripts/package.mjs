import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
for (const args of [
  [process.env.npm_execpath, "run", "native"],
  [process.env.npm_execpath, "run", "build"],
  [require.resolve("electron-builder/cli.js"), "--win", "nsis", "--x64"],
]) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
