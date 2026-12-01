// Run against the upstream Caddy executable, using only loopback and a test CA.
const fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  net = require("node:net"),
  tls = require("node:tls"),
  { spawn } = require("node:child_process");
const { generate } = require("selfsigned"),
  { WebSocket } = require("ws"),
  assert = require("node:assert/strict");
const { startServer } = require("../apps/signaling/server.cjs");
(async () => {
  const exe = process.env.CADDY_EXE || "caddy",
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lianbo-gateway-")),
    signal = await startServer({ port: 0, trustProxy: true });
  let child, client;
  try {
    const listener = net.createServer();
    await new Promise((ok) => listener.listen(0, "127.0.0.1", ok));
    const port = listener.address().port;
    await new Promise((ok) => listener.close(ok));
    const cert = await generate([{ name: "commonName", value: "localhost" }], {
      algorithm: "sha256",
      extensions: [
        { name: "subjectAltName", altNames: [{ type: 7, ip: "127.0.0.1" }] },
      ],
    });
    await fs.writeFile(path.join(tmp, "cert.pem"), cert.cert);
    await fs.writeFile(path.join(tmp, "key.pem"), cert.private);
    let config = await fs.readFile("deploy/Caddyfile", "utf8");
    config =
      "{\n admin off\n auto_https disable_redirects\n}\n" +
      config
        .replace(
          "{$SIGNAL_DOMAIN} {",
          "https://127.0.0.1:" +
            port +
            " {\n bind 127.0.0.1\n tls cert.pem key.pem",
        )
        .replace("signal:8787", "127.0.0.1:" + signal.port);
    await fs.writeFile(path.join(tmp, "Caddyfile"), config);
    child = spawn(
      exe,
      ["run", "--config", "Caddyfile", "--adapter", "caddyfile"],
      {
        cwd: tmp,
        windowsHide: true,
        stdio: "ignore",
        env: { ...process.env, XDG_DATA_HOME: tmp, XDG_CONFIG_HOME: tmp },
      },
    );
    const exited = new Promise((ok) => {
      child.once("exit", ok);
      child.once("error", ok);
    });
    for (let n = 0; n < 60; n++) {
      try {
        await new Promise((ok, bad) => {
          const s = tls.connect(
            { host: "127.0.0.1", port, ca: cert.cert },
            () => {
              s.end();
              ok();
            },
          );
          s.once("error", bad);
        });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    client = new WebSocket("wss://127.0.0.1:" + port + "/signal", {
      ca: cert.cert,
    });
    await new Promise((ok, bad) => {
      client.once("open", ok);
      client.once("error", bad);
    });
    const welcome = new Promise((ok) =>
      client.once("message", (b) => ok(JSON.parse(b))),
    );
    client.send(
      JSON.stringify({
        t: "create",
        room: "GATEWAY",
        name: "host",
        password: "",
        limit: 5,
        relay: false,
      }),
    );
    assert.equal((await welcome).state.room, "GATEWAY");
    console.log("WSS /signal upgrade through deployment gateway: passed");
    client.terminate();
    child.kill();
    await exited;
  } finally {
    client?.terminate();
    child?.kill();
    await signal.close();
    await fs
      .rm(tmp, { recursive: true, force: true, maxRetries: 3 })
      .catch(() => {});
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
