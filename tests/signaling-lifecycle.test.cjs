const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { WebSocket } = require("ws"),
  { startServer } = require("../apps/signaling/server.cjs");
async function connect(server) {
  const s = new WebSocket("ws://127.0.0.1:" + server.port + "/signal");
  await new Promise((r) => s.once("open", r));
  return s;
}
const next = (s, type) =>
  new Promise((ok, bad) => {
    const timer = setTimeout(() => {
      s.off("message", onMessage);
      bad(Error(type + " timeout"));
    }, 2000);
    function onMessage(bytes) {
      const m = JSON.parse(bytes);
      if (m.t === type) {
        clearTimeout(timer);
        s.off("message", onMessage);
        ok(m);
      }
    }
    s.on("message", onMessage);
  });
const params = {
  t: "create",
  room: "",
  name: "host",
  limit: 5,
  password: "",
  relay: false,
};
test("host grace timeout ends room and revokes resume capabilities", async (t) => {
  const server = await startServer({ port: 0, graceMs: 100 });
  t.after(() => server.close());
  const host = await connect(server),
    viewer = await connect(server);
  const h = next(host, "welcome");
  host.send(JSON.stringify(params));
  const { state, token } = await h;
  const v = next(viewer, "welcome");
  viewer.send(JSON.stringify({ ...params, t: "join", room: state.room }));
  await v;
  const ended = next(viewer, "ended");
  host.terminate();
  assert.match((await ended).reason, /超时/);
  assert.equal(server.hasRoom(state.room), false);
  const denied = next(viewer, "ended");
  viewer.send(JSON.stringify({ t: "resume", token }));
  assert.match((await denied).reason, /恢复/);
});
test("entry throttling and binary frame rejection", async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => server.close());
  const s = await connect(server);
  let response;
  for (let n = 0; n < 25; n++) {
    const r = next(s, "error");
    s.send(JSON.stringify({ ...params, t: "join", room: "MISSING" }));
    response = await r;
  }
  assert.match(response.message, /过多/);
  const closed = new Promise((r) => s.once("close", r));
  s.send(Buffer.from([1, 2, 3]));
  assert.equal(await closed, 1008);
});

test("embedded shutdown flushes the end notification to five viewers", async (t) => {
  const service = await startServer({ port: 0 });
  let closed = false;
  t.after(async () => {
    if (!closed) await service.close();
  });
  const host = await connect(service),
    welcome = next(host, "welcome");
  host.send(JSON.stringify(params));
  const { state } = await welcome;
  const viewers = [];
  for (let i = 0; i < 5; i++) {
    const s = await connect(service),
      joined = next(s, "welcome");
    s.send(JSON.stringify({ ...params, t: "join", room: state.room }));
    await joined;
    viewers.push(s);
  }
  const delivered = Promise.all(viewers.map((s) => next(s, "ended")));
  closed = true;
  await service.close("房主结束了直播");
  assert.deepEqual(
    (await delivered).map((m) => m.reason),
    Array(5).fill("房主结束了直播"),
  );
});
