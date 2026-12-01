const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { WebSocket } = require("ws"),
  { startServer } = require("../apps/signaling/server.cjs");
test("rooms, authority, capacity, lock, resume, kick and teardown", async (t) => {
  const service = await startServer({ port: 0, graceMs: 500 });
  t.after(() => service.close());
  async function connect() {
    const w = new WebSocket("ws://127.0.0.1:" + service.port + "/signal");
    await new Promise((r) => w.once("open", r));
    return w;
  }
  function ask(w, msg, type) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        w.off("message", handler);
        reject(Error("Timed out waiting for " + type));
      }, 2500);
      function handler(raw) {
        const m = JSON.parse(raw);
        if (m.t === type) {
          clearTimeout(timer);
          w.off("message", handler);
          resolve(m);
        }
      }
      w.on("message", handler);
      w.send(JSON.stringify(msg));
    });
  }
  const host = await connect(),
    guest = await connect(),
    extra = await connect();
  const create = {
    t: "create",
    room: "ROOM1234",
    password: "secret",
    name: "房主",
    relay: false,
    limit: 1,
  };
  const h = await ask(host, create, "welcome");
  const join = { ...create, t: "join" };
  assert.match((await ask(extra, create, "error")).message, /占用/);
  assert.match(
    (await ask(extra, { ...join, password: "wrong" }, "error")).message,
    /密码/,
  );
  const g = await ask(guest, join, "welcome");
  assert.match((await ask(extra, join, "error")).message, /满/);
  assert.match(
    (await ask(guest, { t: "settings", limit: 5, locked: false }, "error"))
      .message,
    /权限/,
  );
  assert.equal(
    (await ask(host, { t: "settings", limit: 5, locked: true }, "state"))
      .locked,
    true,
  );
  assert.match((await ask(extra, join, "error")).message, /接受/);
  guest.close();
  await new Promise((r) => guest.once("close", r));
  const resumed = await ask(extra, { t: "resume", token: g.token }, "welcome");
  assert.equal(resumed.id, g.id);
  const kicked = new Promise((r) =>
    extra.on("message", (raw) => {
      if (JSON.parse(raw).t === "ended") r();
    }),
  );
  host.send(JSON.stringify({ t: "kick", to: g.id }));
  await kicked;
  assert.equal(
    (await ask(extra, { t: "resume", token: g.token }, "ended")).t,
    "ended",
  );
  await ask(host, { t: "leave" }, "ended");
  assert.equal(service.hasRoom(h.state.room), false);
});
