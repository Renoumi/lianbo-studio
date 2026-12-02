// Real Windows capture and separate Electron app processes. No fake-device flags.
const { _electron: electron } = require("playwright-core"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  assert = require("node:assert/strict");
const { WebSocket, WebSocketServer } = require("ws"),
  { startServer } = require("../apps/signaling/server.cjs");
const output = path.resolve("artifacts"),
  apps = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lianbo-test-")),
    signal = await startServer({ port: 0 });
  const proxy = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((ok) => proxy.once("listening", ok));
  let online = true;
  proxy.on("connection", (s) => {
    if (!online) {
      s.close();
      return;
    }
    const u = new WebSocket("ws://127.0.0.1:" + signal.port + "/signal");
    const pending = [];
    u.on("open", () => {
      for (const b of pending) u.send(b, { binary: false });
    });
    s.on("message", (b) => {
      if (u.readyState === 1) u.send(b, { binary: false });
      else pending.push(b);
    });
    u.on("message", (b) => {
      if (s.readyState === 1) s.send(b, { binary: false });
    });
    s.on("close", () => u.terminate());
    u.on("close", () => s.terminate());
    u.on("error", () => {});
    s.on("error", () => {});
  });
  const fixtureTitle =
    "Lianbo Fixture " + require("node:crypto").randomUUID().slice(0, 8);
  const gate = process.env.LIANBO_IMPAIR
    ? await require("./turn-gate.cjs").createTurnGate(
        process.env.LIANBO_TEST_TURN_URL,
      )
    : null;
  const turnUrl = gate?.url || process.env.LIANBO_TEST_TURN_URL;
  const evidence = {};
  const appFor = new WeakMap();
  let current;
  async function launch(label, fixture = false) {
    const packaged = process.env.LIANBO_EXE && !fixture;
    const a = await electron.launch({
      executablePath: packaged
        ? path.resolve(process.env.LIANBO_EXE)
        : require("electron"),
      args: [
        ...(!packaged ? [fixture ? "tests/fixture.cjs" : "."] : []),
        ...(fixture ? ["--fixture-title=" + fixtureTitle] : []),
        "--user-data-dir=" + path.join(tmp, label),
      ],
      timeout: 20000,
    });
    apps.push(a);
    const p = await a.firstWindow();
    p.setDefaultTimeout(15000);
    if (!fixture) {
      await p.evaluate((forceRelay) => {
        const Native = window.RTCPeerConnection;
        window.testPeers = [];
        window.RTCPeerConnection = class extends Native {
          constructor(...args) {
            if (
              forceRelay &&
              args[0]?.iceServers?.some((s) => /turns?:/.test(String(s.urls)))
            )
              args[0] = { ...args[0], iceTransportPolicy: "relay" };
            super(...args);
            window.testPeers.push(this);
          }
        };
      }, !!turnUrl);
    }
    p.on("pageerror", (e) => console.error("Renderer:", label, e.message));
    appFor.set(p, a);
    return { a, p };
  }
  async function network(p, enableTurn = false) {
    if (process.env.LIANBO_LAN) return;
    await p.getByRole("button", { name: "网络设置" }).click();
    await p.getByLabel("房间发现").selectOption("public");
    await p
      .getByLabel("信令服务器地址")
      .fill("ws://127.0.0.1:" + proxy.address().port + "/signal");
    await p.getByLabel("STUN 地址", { exact: false }).fill("");
    if (turnUrl && enableTurn) {
      await p.getByLabel("允许本次会话通过 TURN 中继媒体").check();
      await p.getByLabel("TURN 地址", { exact: true }).fill(turnUrl);
      await p.getByLabel("TURN 用户名").fill(process.env.LIANBO_TEST_TURN_USER);
      await p
        .getByLabel("TURN 密钥")
        .fill(process.env.LIANBO_TEST_TURN_PASSWORD);
    }
    await p.getByText("保存设置", { exact: true }).click();
  }
  async function waitText(p, text) {
    await p.getByText(text, { exact: true }).first().waitFor();
  }
  async function size(p, height) {
    await p.waitForFunction(
      (h) => {
        const v = document.querySelector(".player video");
        return (
          v &&
          v.readyState >= 2 &&
          (h ? v.videoHeight <= h && v.videoHeight > 0 : v.videoHeight > 480)
        );
      },
      height,
      { timeout: 22000 },
    );
    return p
      .locator(".player video")
      .evaluate((v) => [v.videoWidth, v.videoHeight]);
  }
  async function viewer(n, code) {
    const { p } = await launch("viewer" + n);
    current = p;
    await network(p, n === 1);
    await p.getByRole("button", { name: /加入直播/ }).click();
    await p.getByLabel("直播间链接或房间号", { exact: true }).fill(code);
    await p.getByLabel("观众昵称").fill("验收" + n);
    await p.getByLabel("房间密码").fill("test-pass");
    await p.getByRole("button", { name: "进入房间" }).click();
    await waitText(p, "正在观看");
    await size(p, 0);
    await p.locator(".player").hover();
    await p.getByRole("button", { name: "静音", exact: true }).click();
    return p;
  }
  try {
    await fs.mkdir(output, { recursive: true });
    const fixture = await launch("fixture", true);
    if (process.env.LIANBO_SOAK_SECONDS)
      await fixture.a.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setFullScreen(true),
      );
    const { p: host, a: hostApp } = await launch("host");
    current = host;
    await host.getByRole("heading", { name: "私人直播间" }).waitFor();
    await host.screenshot({ path: path.join(output, "home.png") });
    await network(host, true);
    await host.getByRole("button", { name: /创建直播/ }).click();
    await host
      .locator("option")
      .filter({ hasText: fixtureTitle })
      .first()
      .waitFor({ state: "attached" });
    const source = await host
      .locator("option")
      .filter({ hasText: fixtureTitle })
      .first()
      .getAttribute("value");
    await host.getByLabel("显示器或窗口").selectOption(source);
    if (process.env.LIANBO_PROCESS) {
      await host.getByLabel("采集模式").selectOption("process");
      const pid = await fixture.a.evaluate(() => process.pid);
      await host.getByLabel("目标进程").selectOption(String(pid));
    } else await host.getByLabel("采集模式").selectOption("default");
    if (process.env.LIANBO_SOAK_SECONDS) {
      await host.getByRole("button", { name: "编码", exact: true }).click();
      await host.getByLabel("帧率上限").selectOption("60");
      await host.getByLabel("视频上限").fill("9000");
    }
    await host.getByRole("button", { name: "房间", exact: true }).click();
    await host.getByLabel("房间密码").fill("test-pass");
    await host.getByRole("button", { name: "开始直播" }).click();
    await host.getByTestId("room-number").waitFor();
    const code = await host.getByTestId("room-number").innerText();
    const a = await viewer(1, code),
      b = await viewer(2, code);
    current = a;
    await b.locator(".player").hover();
    await b.getByLabel("接收画质").selectOption("原画");
    const extras = [];
    for (let i = 3; i <= Number(process.env.VIEWERS || 2); i++)
      extras.push(await viewer(i, code));
    evidence.viewers = 2 + extras.length;
    evidence.turnConfigured = await a.evaluate(() =>
      window.testPeers
        .filter((p) => p.remoteDescription)
        .some((p) =>
          p
            .getConfiguration()
            .iceServers.some((s) => String(s.urls).includes("turn:")),
        ),
    );
    assert.equal(evidence.turnConfigured, !!turnUrl);
    const iceUser = await a.evaluate(
      () =>
        window.testPeers
          .find((p) => p.remoteDescription)
          .remoteDescription.sdp.match(/a=ice-ufrag:([^\r\n]+)/)[1],
    );
    await a.evaluate(() => window.studio.send({ t: "restart" }));
    await a.waitForFunction(
      (u) =>
        window.testPeers
          .find((p) => p.remoteDescription)
          .remoteDescription.sdp.match(/a=ice-ufrag:([^\r\n]+)/)[1] !== u,
      iceUser,
    );
    evidence.iceRestart = true;
    evidence.audioPeak = await a.evaluate(async () => {
      const v = document.querySelector("video"),
        ctx = new AudioContext({ sampleRate: 48000 });
      try {
        const src = ctx.createMediaStreamSource(
            new MediaStream(v.srcObject.getAudioTracks()),
          ),
          an = ctx.createAnalyser();
        an.fftSize = 2048;
        src.connect(an);
        await ctx.resume();
        await new Promise((r) => setTimeout(r, 400));
        const data = new Float32Array(an.fftSize);
        an.getFloatTimeDomainData(data);
        return Math.max(...data.map(Math.abs));
      } finally {
        await ctx.close();
      }
    });
    assert.ok(evidence.audioPeak > 0.00002, "No decoded audio energy");

    if (process.env.LIANBO_SOAK_SECONDS) {
      evidence.performance = await require("./performance.cjs").measure(
        b,
        hostApp,
        Number(process.env.LIANBO_SOAK_SECONDS),
      );
      await fs.writeFile(
        path.join(output, "performance.json"),
        JSON.stringify(evidence.performance, null, 2),
      );
    }
    await a.locator(".player").hover();
    await a.getByLabel("接收画质").selectOption("流畅");
    evidence.low = await size(a, 360);
    evidence.original = await size(b, 0);
    await a.getByRole("button", { name: "连接诊断" }).click();
    await sleep(2400);
    const getStats = () =>
      a
        .locator(".diagnostics dl>div")
        .evaluateAll((rows) =>
          Object.fromEntries(
            rows.map((r) => [
              r.children[0].textContent,
              r.children[1].textContent,
            ]),
          ),
        );
    evidence.receive = await getStats();
    evidence.route = await a.locator(".diagnostics h4").innerText();
    assert.equal(evidence.receive["ICE 类型"].includes("relay"), !!turnUrl);
    assert.ok(+evidence.receive["音频 (kbps)"] > 0, "no audio RTP");
    assert.ok(+evidence.receive["视频 (kbps)"] > 0, "no video RTP");
    const outputSelect = a.locator(".output select"),
      outputId = await outputSelect
        .locator("option")
        .nth(2)
        .getAttribute("value");
    if (outputId) {
      await outputSelect.selectOption(outputId);
      await a.waitForFunction(
        (id) => document.querySelector(".player video").sinkId === id,
        outputId,
      );
      evidence.outputDevice = true;
    }
    await b.getByRole("button", { name: "连接诊断" }).click();
    await sleep(1500);
    evidence.originalStats = await b
      .locator(".diagnostics dl>div")
      .evaluateAll((rows) =>
        Object.fromEntries(
          rows.map((r) => [
            r.children[0].textContent,
            r.children[1].textContent,
          ]),
        ),
      );
    assert.ok(!evidence.originalStats["ICE 类型"].includes("relay"));
    await b.locator(".player").hover();
    await b.getByRole("button", { name: "全屏", exact: true }).click();
    await b.waitForFunction(() => !!document.fullscreenElement);
    await b.evaluate(() => document.exitFullscreen());
    await b.locator(".player").hover();
    await b.getByRole("button", { name: "置顶", exact: true }).click();
    evidence.alwaysOnTop = await appFor
      .get(b)
      .evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isAlwaysOnTop(),
      );
    assert.ok(evidence.alwaysOnTop);
    await b.getByRole("button", { name: "置顶", exact: true }).click();
    const pip = b.getByRole("button", { name: "画中画", exact: true });
    if (await pip.isEnabled()) {
      await b.locator(".player").hover();
      await pip.click();
      await b.waitForFunction(() => !!document.pictureInPictureElement);
      await b.evaluate(() => document.exitPictureInPicture());
      evidence.pictureInPicture = true;
    }
    evidence.fullscreen = true;
    const frames = () =>
      b
        .locator("video")
        .evaluate((v) => v.getVideoPlaybackQuality().totalVideoFrames);
    if (!process.env.LIANBO_LAN) {
      const before = await frames();
      online = false;
      for (const sock of proxy.clients) sock.terminate();
      await sleep(2300);
      evidence.framesWhileSignalingOffline = (await frames()) - before;
      assert.ok(evidence.framesWhileSignalingOffline > 0);
      online = true;
      await host.waitForFunction(
        () =>
          (document.body.innerText.includes("信令在线") &&
            document.body.innerText.includes("2 在线")) ||
          (document.body.innerText.includes("信令在线") &&
            document.body.innerText.includes("5 在线")),
      );
      evidence.resume = true;
    }
    if (gate) {
      const decoded = () =>
        a
          .locator("video")
          .evaluate((v) => v.getVideoPlaybackQuality().totalVideoFrames);
      gate.blocked = true;
      try {
        await sleep(1600);
        const before = await decoded(),
          directBefore = await frames();
        await sleep(4500);
        evidence.framesDuringPacketLoss = (await decoded()) - before;
        evidence.droppedPackets = gate.drops;
        evidence.directFramesDuringRelayOutage =
          (await frames()) - directBefore;
        assert.ok(
          evidence.droppedPackets > 0 &&
            evidence.framesDuringPacketLoss <= 2 &&
            evidence.directFramesDuringRelayOutage > 0,
        );
      } finally {
        gate.blocked = false;
      }
      const last = await decoded();
      await a.waitForFunction(
        (n) =>
          document.querySelector("video").getVideoPlaybackQuality()
            .totalVideoFrames >
          n + 8,
        last,
        { timeout: 25000 },
      );
      evidence.mediaRecovered = true;
    }
    await a.locator(".player").hover();
    await a.getByLabel("接收画质").selectOption("仅音频");
    await sleep(1500);
    let f = await a
      .locator("video")
      .evaluate((v) => v.getVideoPlaybackQuality().totalVideoFrames);
    await sleep(1800);
    evidence.audioOnlyNewFrames =
      (await a
        .locator("video")
        .evaluate((v) => v.getVideoPlaybackQuality().totalVideoFrames)) - f;
    assert.ok(evidence.audioOnlyNewFrames <= 2);
    await a.locator(".player").hover();
    await a.getByLabel("接收画质").selectOption("高清");
    await size(a, 720);
    current = host;
    await host.getByRole("button", { name: "编码", exact: true }).click();
    await host.getByLabel("输出分辨率").selectOption("480");
    await host.getByRole("button", { name: "应用编码设置" }).click();
    evidence.dynamic = await size(b, 480);
    const h264 = host.getByLabel("视频编码").locator('option[value="H264"]');
    if (await h264.count()) {
      await host.getByLabel("视频编码").selectOption("H264");
      await host.getByRole("button", { name: "应用编码设置" }).click();
      await b.getByText("video/H264", { exact: true }).waitFor();
      evidence.h264 = true;
    }
    await host.getByRole("button", { name: "暂停直播", exact: true }).click();
    await host.getByRole("button", { name: "恢复直播" }).click();
    await host.getByRole("button", { name: "采集", exact: true }).click();
    const altTitle = fixtureTitle + " secondary";
    const secondId = await fixture.a.evaluate(
      async ({ BrowserWindow }, title) => {
        const w = new BrowserWindow({
          width: 440,
          height: 320,
          webPreferences: { backgroundThrottling: false },
        });
        await w.loadURL(
          'data:text/html,<body style="background:navy;color:white">Second capture fixture</body>',
        );
        w.setTitle(title);
        return w.id;
      },
      altTitle,
    );
    await host.getByRole("button", { name: "刷新来源" }).click();
    const alt = await host
      .locator("option")
      .filter({ hasText: altTitle })
      .getAttribute("value");
    await host.getByLabel("显示器或窗口").selectOption(alt);
    await host.getByRole("button", { name: "应用并预览" }).click();
    await b.waitForFunction(() => {
      const h = document.querySelector(".player video").videoHeight;
      return h > 0 && h < 350;
    });
    const peersBefore = await host.evaluate(
      () =>
        window.testPeers.filter((pc) => pc.connectionState === "connected")
          .length,
    );
    await fixture.a.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).close(),
      secondId,
    );
    await host
      .getByText(/窗口已关闭|采集中断|采集已中断|采集源已关闭/)
      .first()
      .waitFor();
    await host.getByLabel("显示器或窗口").selectOption(source);
    await host.getByLabel("采集鼠标光标").uncheck();
    await host.getByRole("button", { name: "应用并预览" }).click();
    await waitText(host, "已应用采集与编码设置");
    evidence.cursorless = true;
    assert.equal(
      await host.evaluate(
        () =>
          window.testPeers.filter((pc) => pc.connectionState === "connected")
            .length,
      ),
      peersBefore,
    );
    evidence.liveSourceSwitch = true;
    evidence.closedWindowPaused = true;
    await host.getByRole("button", { name: "房间", exact: true }).click();
    await host.screenshot({ path: path.join(output, "host.png") });
    await fixture.a.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].minimize(),
    );
    await host
      .getByText(/窗口已最小化|原生采集中断/)
      .first()
      .waitFor();
    evidence.minimize = true;
    await host.getByRole("button", { name: "移出" }).first().click();
    await waitText(a, "房主已将你移出房间");
    const logPath = path.join(tmp, "metrics.json");
    await hostApp.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = async () => ({ filePath: f, canceled: false });
    }, logPath);
    await host.getByRole("button", { name: "导出日志" }).click();
    let logRows;
    for (let n = 0; n < 30 && !logRows; n++) {
      try {
        logRows = JSON.parse(await fs.readFile(logPath, "utf8"));
      } catch {
        await sleep(100);
      }
    }
    assert.ok(logRows?.length);
    assert.ok(
      !JSON.stringify(logRows).includes("candidate:") &&
        !JSON.stringify(logRows).includes("test-pass"),
    );
    evidence.exportedRows = logRows.length;
    await host.getByRole("button", { name: "结束直播" }).click();
    await Promise.all(
      [b, ...extras].map((viewer) => waitText(viewer, "房主结束了直播")),
    );
    evidence.viewersNotifiedOnEnd = 1 + extras.length;
    evidence.teardown = true;
    await host.waitForFunction(() =>
      window.testPeers.every(
        (p) =>
          p.connectionState === "closed" &&
          p
            .getSenders()
            .every((s) => !s.track || s.track.readyState === "ended"),
      ),
    );
    evidence.sendersReleased = true;
    console.log(JSON.stringify(evidence, null, 2));
    await fs.writeFile(
      path.join(
        output,
        turnUrl
          ? "e2e-relay.json"
          : process.env.LIANBO_LAN
            ? "e2e-lan.json"
            : "e2e-results.json",
      ),
      JSON.stringify(evidence, null, 2),
    );
  } catch (err) {
    if (current)
      console.error(
        "Visible application state:",
        (
          await current
            .locator(".notice")
            .first()
            .textContent({ timeout: 500 })
            .catch(() => "")
        ).slice(-2400),
      );
    throw err;
  } finally {
    gate?.close();
    for (const a of apps.reverse()) await a.close().catch(() => {});
    for (const s of proxy.clients) s.terminate();
    await new Promise((r) => proxy.close(r));
    await signal.close();
    await fs
      .rm(tmp, { recursive: true, force: true, maxRetries: 3 })
      .catch(() => {});
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
