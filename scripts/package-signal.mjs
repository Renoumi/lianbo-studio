import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
const root = process.cwd(),
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "lianbo-signaling-"));
const pkg = JSON.parse(
  await fs.readFile("apps/signaling/package.json", "utf8"),
);
const ws = JSON.parse(
  await fs.readFile("node_modules/ws/package.json", "utf8"),
);
if (ws.version !== pkg.dependencies.ws)
  throw Error("Root and standalone ws versions must match");
try {
  for (const file of [
    "apps/signaling/package.json",
    "apps/signaling/package-lock.json",
    "apps/signaling/start.cjs",
    "apps/signaling/server.cjs",
    "packages/protocol/wire.cjs",
    ".dockerignore",
    "deploy/Dockerfile",
    "deploy/compose.yaml",
    "deploy/Caddyfile",
    "deploy/turn/compose.yaml",
    "deploy/turn/turnserver.conf.example",
    "docs/DEPLOYMENT.md",
  ]) {
    await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fs.copyFile(file, path.join(dir, file));
  }
  await fs.cp(
    "node_modules/ws",
    path.join(dir, "apps/signaling/node_modules/ws"),
    { recursive: true },
  );
  await fs.mkdir("release", { recursive: true });
  const out = path.join(
    root,
    "release",
    "Lianbo-Signaling-" + pkg.version + ".tgz",
  );
  const packed = spawnSync("tar", ["-czf", out, "-C", dir, "."], {
    stdio: "inherit",
  });
  if (packed.status !== 0) throw Error("Archive failed");
  console.log(out);
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}
