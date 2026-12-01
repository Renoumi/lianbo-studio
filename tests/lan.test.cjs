const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { WebSocket } = require("ws"),
  {
    hostLan,
    discover,
    availableCode,
    pinnedOptions,
  } = require("../apps/desktop/lan.cjs");
test("WSS LAN discovery, certificate pinning and room join", async (t) => {
  const lan = await hostLan();
  t.after(() => lan.close());
  async function open(endpoint) {
    const s = new WebSocket(
      endpoint.url,
      pinnedOptions(endpoint.url, endpoint.pin),
    );
    await new Promise((ok, bad) => {
      s.once("open", ok);
      s.once("error", bad);
    });
    return s;
  }
  const host = await open(lan);
  const enter = (s, m) =>
    new Promise((ok, bad) => {
      s.once("message", (buf) => {
        const m = JSON.parse(buf);
        if (m.t === "welcome") ok(m);
        else bad(Error(m.message));
      });
      s.send(JSON.stringify(m));
    });
  const params = {
    t: "create",
    room: "LANPROBE",
    name: "Test",
    limit: 2,
    password: "",
    relay: false,
  };
  await enter(host, params);
  await assert.rejects(availableCode("LANPROBE"), /占用/);
  const found = await discover("LANPROBE");
  assert.equal(found.pin, lan.pin);
  const viewer = await open(found);
  assert.equal(
    (await enter(viewer, { ...params, t: "join" })).state.members.length,
    2,
  );
  await assert.rejects(open({ ...found, pin: "00" }));
});
