// Exercise the clipboard invitation through independent Windows clients.
const { _electron: electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

async function main() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "lianbo-direct-"));
  const apps = [];
  const title =
    "Direct fixture " + require("node:crypto").randomUUID().slice(0, 8);
  async function launch(name, fixture = false) {
    const packaged = !fixture && process.env.LIANBO_EXE;
    const app = await electron.launch({
      executablePath: packaged || require("electron"),
      args: [
        ...(!packaged ? [fixture ? "tests/fixture.cjs" : "."] : []),
        "--user-data-dir=" + path.join(folder, name),
        ...(fixture ? ["--fixture-title=" + title] : []),
      ],
    });
    apps.push(app);
    const page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    page.on("pageerror", (err) => console.error(name, err.message));
    return { app, page };
  }
  const copy = (app) => app.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await launch("fixture", true);
    const { page: host, app: hostApp } = await launch("host");
    const { page: viewer, app: viewerApp } = await launch("viewer");
    // A direct viewer must work even when signaling socket access is unavailable.
    await viewerApp.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("connect");
      ipcMain.handle("connect", () => {
        throw Error("Independent signaling disabled in test");
      });
    });
    for (const p of [host, viewer]) {
      await p.getByRole("button", { name: "网络设置" }).click();
      await p.getByLabel("STUN 地址", { exact: false }).fill("");
      await p.getByRole("button", { name: "保存设置" }).click();
    }
    await host.getByRole("button", { name: /创建直播/ }).click();
    await host.getByLabel("显示器或窗口").selectOption({ label: title });
    await host.getByLabel("采集模式").selectOption("default");
    await host.getByRole("button", { name: "房间", exact: true }).click();
    await host.getByLabel("房间密码").fill("direct-test");
    await host.getByRole("button", { name: "开始直播" }).click();
    await host.getByTestId("room-number").waitFor();
    await viewer.getByRole("button", { name: /加入直播/ }).click();
    await viewer.getByRole("button", { name: "直连邀请" }).click();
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
    await exchange("wrong-password");
    await viewer.getByText("房间号或密码错误").waitFor();
    await exchange("direct-test");
    await viewer.waitForFunction(() => {
      const video = document.querySelector(".player video");
      return (
        video?.videoWidth > 0 &&
        video.getVideoPlaybackQuality().totalVideoFrames > 5
      );
    });
    await viewer.getByRole("button", { name: "连接诊断" }).click();
    await viewer.waitForFunction(() =>
      /host.*host/i.test(
        document.querySelector(".diagnostics")?.innerText || "",
      ),
    );
    await viewer.locator(".player").hover();
    await viewer.getByLabel("接收画质").selectOption("流畅");
    await viewer.waitForFunction(() => {
      const v = document.querySelector(".player video");
      return v.videoHeight > 0 && v.videoHeight <= 360;
    });
    await host.getByRole("button", { name: "结束直播" }).click();
    await viewer.getByText("房主结束了直播", { exact: true }).waitFor();
    console.log(
      "Direct invitation passed: clipboard exchange, invalid answer, room password, decoded frames, host/host ICE, quality change and host teardown.",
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
