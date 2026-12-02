// Run "host" and "viewer" on separate machines. Only the generated fixture
// window is selected; audio stays off. No IP addresses or SDP appear in results.
const { _electron: electron } = require("playwright-core");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

async function main() {
  const host = process.argv[2] === "host";
  if (!host && process.argv[2] !== "viewer")
    throw Error("Choose host or viewer");
  const apps = [];
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lianbo-wan-"));
  const title = "Lianbo WAN fixture " + randomUUID().slice(0, 8);
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  async function launch(fixture = false) {
    const app = await electron.launch({
      executablePath:
        (!fixture && process.env.LIANBO_EXE) || require("electron"),
      args: [
        ...(!fixture && process.env.LIANBO_EXE
          ? []
          : [fixture ? "tests/fixture.cjs" : "."]),
        "--user-data-dir=" + path.join(tmp, fixture ? "fixture" : "app"),
        ...(fixture ? ["--fixture-title=" + title] : []),
      ],
    });
    apps.push(app);
    const page = await app.firstWindow();
    page.setDefaultTimeout(25000);
    return { app, page };
  }
  async function stats(page) {
    return page.evaluate(async () => {
      const result = [];
      for (const pc of window.wanPeers) {
        const report = await pc.getStats();
        const rows = [...report.values()];
        const selected = rows.find(
          (s) => s.type === "transport" && s.selectedCandidatePairId,
        );
        const pair = selected && report.get(selected.selectedCandidatePairId);
        result.push({
          ice: pc.iceConnectionState,
          state: pc.connectionState,
          local: pair && report.get(pair.localCandidateId)?.candidateType,
          remote: pair && report.get(pair.remoteCandidateId)?.candidateType,
          candidates: [
            ...new Set(
              rows
                .filter((s) => s.type === "local-candidate")
                .map((s) => s.candidateType),
            ),
          ],
          requests: rows
            .filter((s) => s.type === "candidate-pair")
            .map((s) => [s.requestsSent, s.responsesReceived]),
          decoded: rows.find(
            (s) => s.type === "inbound-rtp" && s.kind === "video",
          )?.framesDecoded,
        });
      }
      return result;
    });
  }
  try {
    if (host) await launch(true);
    const { app, page } = await launch();
    await page.evaluate(() => {
      const Native = window.RTCPeerConnection;
      window.wanPeers = [];
      window.RTCPeerConnection = class extends Native {
        constructor(...args) {
          super(...args);
          window.wanPeers.push(this);
        }
      };
    });
    if (host) {
      // Keep the actual sender idle until the remote viewer is admitted and
      // its quality change has made a round trip through the room service.
      await page.evaluate(() => {
        let release;
        const waiting = new Promise((ok) => {
          release = ok;
        });
        const original = RTCPeerConnection.prototype.createOffer;
        RTCPeerConnection.prototype.createOffer = async function (...args) {
          await waiting;
          return original.apply(this, args);
        };
        window.studio.onSignal((m) => {
          if (
            m.t === "state" &&
            m.members.some((p) => p.id !== m.host && p.quality === "流畅")
          ) {
            window.remoteControlReceived = true;
            release();
          }
        });
      });
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler("copy");
        ipcMain.handle("copy", (_, v) => {
          global.testLink = v;
        });
      });
      await page.getByRole("button", { name: /创建直播/ }).click();
      await page.getByLabel("显示器或窗口").selectOption({ label: title });
      await page.getByRole("button", { name: "开始直播" }).click();
      await page.getByText("其他方式：通过公共服务交换连接信息").click();
      await page.getByRole("button", { name: "复制公共联机链接" }).click();
      await page.getByText(/公共联机链接已复制/).waitFor();
      const url = await app.evaluate(() => global.testLink);
      const linkFile = process.env.LIANBO_QA_LINK_FILE;
      assert.ok(linkFile && /^lianbo:\/\/join\//.test(url));
      await fs.writeFile(linkFile, url, { mode: 0o600 });
      console.log("Synthetic WAN host ready");
      const start = Date.now();
      let last = "";
      let confirmed = false;
      while (Date.now() - start < 13 * 60000) {
        if (await fs.stat(linkFile + ".stop").catch(() => null)) break;
        if (
          !confirmed &&
          (await page.evaluate(() => !!window.remoteControlReceived))
        ) {
          confirmed = true;
          console.log(
            "WAN_CONTROL",
            JSON.stringify({ remoteQualityReceived: true }),
          );
        }
        const current = JSON.stringify(await stats(page));
        if (current !== last && current !== "[]")
          console.log("Host measurement", current);
        last = current;
        await sleep(3000);
      }
      await page.getByRole("button", { name: "结束直播" }).click();
    } else {
      const url = process.env.LIANBO_QA_LINK;
      assert.ok(url && /^lianbo:\/\/join\//.test(url), "Test room unavailable");
      await page.getByRole("button", { name: /加入直播/ }).click();
      await page.getByLabel("直播间链接或房间号").fill(url);
      await page.getByRole("button", { name: "进入房间" }).click();
      let admitted = false;
      const measured = {
        frames: 0,
        decoded: 0,
        peakRequests: 0,
        peakResponses: 0,
      };
      try {
        await page.getByText(/已通过链接入房/).waitFor({ timeout: 60000 });
        admitted = true;
        const mediaPeersAtAdmission = (await stats(page)).length;
        console.log(
          "WAN_ADMITTED",
          JSON.stringify({ admitted, mediaPeersAtAdmission }),
        );
        assert.equal(mediaPeersAtAdmission, 0);
        await page.locator(".player").hover();
        await page.getByLabel("接收画质").selectOption("流畅");
        const start = Date.now();
        while (Date.now() - start < 90000 && measured.frames < 30) {
          for (const p of await stats(page)) {
            measured.decoded = Math.max(measured.decoded, p.decoded || 0);
            const sent = p.requests.reduce((n, [s]) => n + (s || 0), 0);
            const received = p.requests.reduce((n, [, r]) => n + (r || 0), 0);
            measured.peakRequests = Math.max(measured.peakRequests, sent);
            measured.peakResponses = Math.max(measured.peakResponses, received);
          }
          measured.frames = await page
            .locator(".player video")
            .evaluate((v) => v.getVideoPlaybackQuality().totalVideoFrames);
          if (measured.frames < 30) await sleep(1000);
        }
        assert.ok(
          measured.frames >= 30,
          "No sustained video within 90 seconds",
        );
        const peers = await stats(page);
        const video = await page.locator(".player video").evaluate((v) => ({
          width: v.videoWidth,
          height: v.videoHeight,
          frames: v.getVideoPlaybackQuality().totalVideoFrames,
        }));
        assert.ok(peers.some((p) => p.decoded > 0));
        assert.ok(
          peers
            .filter((p) => p.state === "connected")
            .every((p) => p.local !== "relay" && p.remote !== "relay"),
        );
        console.log(
          "WAN_RESULT",
          JSON.stringify({ admitted, video, peers, measured }),
        );
      } catch (err) {
        console.log(
          "WAN_FAILURE",
          JSON.stringify({
            admitted,
            measured,
            notice: await page.locator(".notice").allTextContents(),
            peers: await stats(page),
          }),
        );
        throw err;
      }
    }
  } finally {
    for (const app of apps.reverse()) await app.close().catch(() => {});
    await fs
      .rm(tmp, { recursive: true, force: true, maxRetries: 3 })
      .catch(() => {});
  }
}
main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
