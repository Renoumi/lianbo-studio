import { spawnSync } from "node:child_process";
const manager = process.env.npm_execpath;
for (const task of ["native", "build", "start"]) {
  const result = spawnSync(process.execPath, [manager, "run", task], {
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
