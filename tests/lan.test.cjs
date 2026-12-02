const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { WebSocket } = require("ws"),
  {
    hostLan,
    discover,
    availableCode,
    pinnedOptions,
  } = require("../apps/desktop/lan.cjs");
const {
  makeAddressLink,
  parseAddressLink,
  addressCandidate,
} = require("../apps/desktop/address-link.cjs");
test("direct invitations bind a literal host, port and certificate", () => {
  const pin = Array(32).fill("AB").join(":");
  for (const [ip, host] of [
    ["192.0.2.18", "192.0.2.18"],
    ["2001:db8::18", "[2001:db8::18]"],
  ]) {
    const url = makeAddressLink("ROOM123", ip, 43918, pin);
    assert.deepEqual(parseAddressLink(url), {
      room: "ROOM123",
      address: ip,
      url: "wss://" + host + ":43918/signal",
      pin,
    });
    assert.throws(() => parseAddressLink(url.slice(0, -1)));
    assert.throws(() => parseAddressLink(url.replace("43918", "65536")));
    const sample =
      "candidate:123 1 udp 2113937151 example.local 43920 typ host generation 0";
    assert.ok(addressCandidate(sample, ip).includes(ip + " 43920 typ host"));
    assert.equal(
      addressCandidate(sample.replace("43920", "9000"), ip),
      undefined,
    );
  }
  assert.throws(() => makeAddressLink("ROOM123", "224.0.0.1", 43918, pin));
});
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
