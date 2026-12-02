// Exercise the clipboard invitation through independent Windows clients.
const { _electron: electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

async function main() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "lianbo-direct-"));
  const apps = [];
  const addressMode = !!process.env.LIANBO_ADDRESS;
  const tunnelUdp = Number(process.env.LIANBO_TUNNEL_UDP);
  const linkMode = addressMode || !!process.env.LIANBO_LINK;
  const title =
    "Direct fixture " + require("node:crypto").randomUUID().slice(0, 8);
  async function launch(name, fixture = false) {
    const packaged = !fixture && process.env.LIANBO_EXE;
    const app = await electron.launch({
      executablePath:
        (name === "viewer" && process.env.LIANBO_VIEWER_EXE) ||
        packaged ||
        require("electron"),
      args: [
        ...(!packaged && !(name === "viewer" && process.env.LIANBO_VIEWER_EXE)
          ? [fixture ? "tests/fixture.cjs" : "."]
          : []),
        "--user-data-dir=" + path.join(folder, name),
        ...(fixture ? ["--fixture-title=" + title] : []),
      ],
    });
    apps.push(app);
    const page = await app.firstWindow();
    if (!fixture)
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler("copy");
        ipcMain.handle("copy", (_, s) => {
          global.testCopy = s;
        });
      });
    page.setDefaultTimeout(20000);
    page.on("pageerror", (err) => console.error(name, err.message));
    return { app, page };
  }
  const copy = (app) => app.evaluate(() => global.testCopy);
  try {
    await launch("fixture", true);
    const { page: host, app: hostApp } = await launch("host");
    const { page: viewer, app: viewerApp } = await launch("viewer");
    // A direct viewer must work even when signaling socket access is unavailable.
    if (!addressMode)
      await viewerApp.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler("connect");
        ipcMain.handle("connect", () => {
          throw Error("Independent signaling disabled in test");
        });
      });
    if (addressMode) {
      for (const p of [host, viewer])
        await p.route("https://**/*", (route) => route.abort());
      await host.evaluate(() => {
        const proto = RTCPeerConnection.prototype,
          describe = proto.setRemoteDescription;
        proto.setRemoteDescription = function (d) {
          return describe.call(this, {
            ...d,
            sdp: d.sdp
              .split("\r\n")
              .filter((l) => !l.startsWith("a=candidate:"))
              .join("\r\n"),
          });
        };
        proto.addIceCandidate = () => Promise.resolve();
      });
      // Simulate a routed network without multicast DNS. The viewer can use
      // only the numeric UDP candidate at the address in the invitation.
      await viewer.evaluate((tunnelPort) => {
        const proto = RTCPeerConnection.prototype;
        const describe = proto.setRemoteDescription,
          add = proto.addIceCandidate;
        const usable = (c) =>
          tunnelPort
            ? c.startsWith("candidate:frp1 ") &&
              Number(c.split(" ")[5]) === tunnelPort
            : /^candidate:d\S* 1 udp \d+ [\da-fA-F:.]+ /i.test(c);
        proto.setRemoteDescription = function (d) {
          return describe.call(this, {
            ...d,
            sdp: d.sdp
              .split("\r\n")
              .filter(
                (l) => !l.startsWith("a=candidate:") || usable(l.slice(2)),
              )
              .join("\r\n"),
          });
        };
        proto.addIceCandidate = function (c) {
          return !c?.candidate || usable(c.candidate)
            ? add.call(this, c)
            : Promise.resolve();
        };
      }, tunnelUdp);
    }
    for (const p of [host, viewer]) {
      await p.getByRole("button", { name: "网络设置" }).click();
      await p.getByLabel("STUN 地址", { exact: false }).fill("");
      if (
        process.env.LIANBO_TEST_TURN_URL &&
        (p === host || process.env.LIANBO_MUTUAL)
      ) {
        await p.getByLabel("允许本次会话通过 TURN 中继媒体").check();
        await p
          .getByLabel("TURN 地址", { exact: true })
          .fill(process.env.LIANBO_TEST_TURN_URL);
        await p
          .getByLabel("TURN 用户名")
          .fill(process.env.LIANBO_TEST_TURN_USER);
        await p
          .getByLabel("TURN 密钥")
          .fill(process.env.LIANBO_TEST_TURN_PASSWORD);
      }
      await p.evaluate((blockMedia) => {
        const Native = window.RTCPeerConnection;
        window.testConnections = [];
        window.RTCPeerConnection = class extends Native {
          constructor(config) {
            const hasTurn = config?.iceServers?.some((s) =>
              /turns?:/.test(String(s.urls)),
            );
            super(
              hasTurn || blockMedia
                ? { ...config, iceTransportPolicy: "relay" }
                : config,
            );
            window.testConnections.push(this);
          }
        };
      }, !!process.env.LIANBO_BLOCK_MEDIA);
      await p.getByRole("button", { name: "保存设置" }).click();
    }
    await host.getByRole("button", { name: /创建直播/ }).click();
    await host.getByLabel("显示器或窗口").selectOption({ label: title });
    await host
      .getByLabel("采集模式")
      .selectOption(tunnelUdp ? "none" : "default");
    await host.getByRole("button", { name: "房间", exact: true }).click();
    await host.getByLabel("房间密码").fill("direct-test");
    await host.getByRole("button", { name: "开始直播" }).click();
    await host.getByTestId("room-number").waitFor();
    await viewer.getByRole("button", { name: /加入直播/ }).click();
    if (!linkMode) {
      await host.getByText("手动交换邀请与应答").click();
      await viewer.getByRole("button", { name: "直连邀请" }).click();
    }
    const invite = host.getByRole("button", { name: "生成并复制直连邀请" });
    const answer = viewer.getByRole("button", { name: "生成并复制应答" });
    const accept = host.getByRole("button", { name: "确认直连" });
    async function exchange(password) {
      await invite.click();
      await host.getByText(/直连邀请已复制/).waitFor();
      const offer = await copy(hostApp);
      assert.match(offer, /^LB1-I\./);
      await viewer.getByLabel("房主的直连邀请").fill(offer);
      await viewer.getByLabel("房间密码").fill(password);
      await answer.click();
      await viewer.getByText(/应答已复制/).waitFor();
      const code = await copy(viewerApp);
      assert.match(code, /^LB1-A\./);
      await host.getByLabel("粘贴观众的应答").fill(offer);
      await accept.click();
      await host.getByText("请粘贴观众复制的完整应答").waitFor();
      const other = JSON.parse(Buffer.from(code.slice(6), "base64").toString());
      other.id = require("node:crypto").randomUUID();
      const mismatched =
        "LB1-A." + Buffer.from(JSON.stringify(other)).toString("base64");
      await host.getByLabel("粘贴观众的应答").fill(mismatched);
      await accept.click();
      await host.getByText("应答不属于这份邀请，请核对后重试").waitFor();
      await host.getByLabel("粘贴观众的应答").fill(code);
      await accept.click();
    }
    if (linkMode) {
      if (tunnelUdp) {
        await host.getByLabel("使用 SakuraFrp 等端口隧道").check();
        await host
          .getByLabel("观众可访问的房主 IP")
          .fill(process.env.LIANBO_TUNNEL_IP);
        const local = await hostApp.evaluate(async ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
            "window.studio.hostAddresses()",
          ),
        );
        await host
          .getByLabel("房间隧道公网 TCP 端口")
          .fill(process.env.LIANBO_TUNNEL_TCP || String(local.port));
        await host.getByLabel("媒体隧道公网 UDP 端口").fill(String(tunnelUdp));
        await host
          .getByLabel("媒体隧道本地 UDP 端口")
          .fill(process.env.LIANBO_TUNNEL_LOCAL || "43920");
      }
      if (!addressMode)
        await host.getByText("其他方式：通过公共服务交换连接信息").click();
      await host
        .getByRole("button", {
          name: addressMode ? "复制直播间链接" : "复制公共联机链接",
        })
        .click();
      try {
        await host
          .getByText(addressMode ? /直播间链接已复制/ : /公共联机链接已复制/)
          .waitFor();
      } catch (err) {
        console.error("Host:", await host.locator(".notice").allTextContents());
        throw err;
      }
      const url = await copy(hostApp);
      assert.match(
        url,
        addressMode ? /^lianbo:\/\/direct\// : /^lianbo:\/\/join\//,
      );
      if (process.env.LIANBO_NO_HOST_OFFER) {
        await host.evaluate(() => {
          RTCPeerConnection.prototype.createOffer = async () => {
            throw Error("Test host media publishing disabled");
          };
        });
      }
      await viewer.getByLabel("直播间链接或房间号").fill(url);
      if (process.env.LIANBO_RETRY_PASSWORD) {
        await viewer.getByLabel("房间密码").fill("wrong-password");
        await viewer.getByRole("button", { name: "进入房间" }).click();
        await viewer.getByText("房间号或密码错误", { exact: true }).waitFor();
      }
      await viewer.getByLabel("房间密码").fill("direct-test");
      await viewer.getByRole("button", { name: "进入房间" }).click();
      if (process.env.LIANBO_NO_HOST_OFFER) {
        await viewer.getByRole("heading", { name: "已进入直播间" }).waitFor();
        await viewer.getByText("已通过链接入房", { exact: false }).waitFor();
        await host.getByRole("heading", { name: "观众 · 1 在线" }).waitFor();
        const active = await viewer.evaluate(
          () =>
            window.testConnections.filter((p) => p.connectionState !== "closed")
              .length,
        );
        assert.equal(
          active,
          0,
          "Viewer admission must not need a media connection",
        );
        await host.getByRole("button", { name: "结束直播" }).click();
        await viewer.getByText("房主结束了直播", { exact: true }).waitFor();
        console.log(
          "Viewer entered with no host media offer and zero active viewer PeerConnections.",
        );
        return;
      }
      if (process.env.LIANBO_BLOCK_MEDIA) {
        await viewer.getByText(/已通过链接入房/).waitFor({ timeout: 45000 });
        await viewer.getByText(/正在建立媒体连接/).waitFor();
        assert.equal(
          await viewer.locator(".player video").evaluate((v) => v.videoWidth),
          0,
        );
        await host.getByRole("button", { name: "结束直播" }).click();
        await viewer.getByText("房主结束了直播", { exact: true }).waitFor();
        console.log(
          "Link admission and room end passed with media deliberately blocked.",
        );
        return;
      }
      try {
        await viewer
          .getByRole("heading", { name: "正在观看" })
          .waitFor({ timeout: 100000 });
      } catch (err) {
        console.error(
          "Viewer:",
          await viewer.locator(".notice").allTextContents(),
        );
        throw err;
      }
    } else {
      await exchange("wrong-password");
      await viewer.getByText("房间号或密码错误").waitFor();
      await exchange("direct-test");
    }
    await viewer.waitForFunction(
      (minimum) => {
        const video = document.querySelector(".player video");
        return (
          video?.videoWidth > 0 &&
          video.getVideoPlaybackQuality().totalVideoFrames >= minimum
        );
      },
      tunnelUdp ? 30 : 6,
    );
    if (addressMode) {
      const ip = new URL(await copy(hostApp)).searchParams.get("host");
      const path = await viewer.evaluate(async (ip) => {
        const pc = window.testConnections.find(
          (p) => p.connectionState === "connected",
        );
        const report = await pc.getStats();
        const transport = [...report.values()].find(
          (r) => r.type === "transport" && r.selectedCandidatePairId,
        );
        const pair = report.get(transport.selectedCandidatePairId);
        const target = report.get(pair.remoteCandidateId);
        const video = [...report.values()].find(
          (s) => s.type === "inbound-rtp" && s.kind === "video",
        );
        return {
          matches: target.address === ip,
          port: target.port,
          protocol: target.protocol,
          frames: video.framesDecoded,
        };
      }, ip);
      assert.ok(
        path.matches &&
          (tunnelUdp
            ? path.port === tunnelUdp
            : path.port >= 43920 && path.port <= 43951) &&
          path.protocol === "udp" &&
          path.frames > 0,
        JSON.stringify(path),
      );
      console.log("Selected fixed-address UDP route", JSON.stringify(path));
    }
    await viewer.getByRole("button", { name: "连接诊断" }).click();
    await viewer
      .waitForFunction(
        ({ relay, tunnel }) =>
          (relay
            ? /relay.*relay/i
            : tunnel
              ? /(?:host|prflx).*↔.*(?:host|prflx)/i
              : /host.*host/i
          ).test(document.querySelector(".diagnostics")?.innerText || ""),
        { relay: !!process.env.LIANBO_MUTUAL, tunnel: !!tunnelUdp },
      )
      .catch(async (e) => {
        console.error(
          "Diagnostic panel:",
          await viewer.locator(".diagnostics").allTextContents(),
        );
        throw e;
      });
    if (linkMode) {
      for (const p of [host, viewer]) {
        const pcs = await p.evaluate(() =>
          window.testConnections
            .filter((pc) => pc.connectionState === "connected")
            .map((pc) =>
              pc
                .getConfiguration()
                .iceServers.some((s) => /turns?:/.test(String(s.urls))),
            ),
        );
        assert.equal(pcs.length, 1);
        assert.ok(pcs.every((turn) => turn === !!process.env.LIANBO_MUTUAL));
        if (addressMode)
          assert.ok(
            await p.evaluate(() =>
              window.testConnections
                .filter((pc) => pc.connectionState === "connected")
                .every((pc) => pc.getConfiguration().iceServers.length === 0),
            ),
          );
      }
    }
    await viewer.locator(".player").hover();
    await viewer.getByLabel("接收画质").selectOption("流畅");
    await viewer.waitForFunction(() => {
      const v = document.querySelector(".player video");
      return v.videoHeight > 0 && v.videoHeight <= 360;
    });
    await host.getByRole("button", { name: "结束直播" }).click();
    await viewer.getByText("房主结束了直播", { exact: true }).waitFor();
    console.log(
      (addressMode
        ? "Direct IP link (external HTTPS and mDNS unavailable)"
        : linkMode
          ? "Shared room link"
          : "Manual invitation") +
        " passed: room password, decoded video, measured ICE path, quality change and host teardown.",
    );
  } finally {
    for (const app of apps.reverse()) await app.close().catch(() => {});
    await fs
      .rm(folder, { recursive: true, force: true, maxRetries: 3 })
      .catch(() => {});
  }
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
