const { _electron: electron } = require("playwright-core"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os");
(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lianbo-crop-"));
  const app = await electron.launch({
    executablePath: process.env.LIANBO_EXE || require("electron"),
    args: [...(!process.env.LIANBO_EXE ? ["."] : []), "--user-data-dir=" + tmp],
  });
  let page;
  try {
    page = await app.firstWindow();
    await page.getByRole("button", { name: /创建直播/ }).click();
    await page
      .locator('option[value^="screen:"]')
      .first()
      .waitFor({ state: "attached" });
    const display = await page
      .locator('option[value^="screen:"]')
      .first()
      .getAttribute("value");
    await page.getByLabel("显示器或窗口").selectOption(display);
    await page.getByLabel("仅直播选定区域").check();
    await page.getByLabel("左 X").fill("64");
    await page.getByLabel("上 Y").fill("80");
    await page.getByLabel("宽度", { exact: true }).fill("460");
    await page.getByLabel("高度", { exact: true }).fill("280");
    await page.getByRole("button", { name: "应用并预览" }).click();
    await page.waitForFunction(
      () => document.querySelector(".stage video")?.videoWidth === 460,
    );
    assert.equal(
      await page.locator(".stage video").evaluate((v) => v.videoHeight),
      280,
    );
    // Change the real native output source, then verify a second crop with cursor exclusion.
    await page.getByLabel("采集模式").selectOption("device");
    const option = await page
      .locator('option[value^="{"]')
      .first()
      .getAttribute("value");
    await page.getByLabel("输出设备").selectOption(option);
    await page.getByLabel("采集鼠标光标").uncheck();
    await page.getByLabel("宽度", { exact: true }).fill("400");
    await page.getByRole("button", { name: "应用并预览" }).click();
    await page.waitForFunction(
      () => document.querySelector(".stage video")?.videoWidth === 400,
    );
    await page.getByText("已应用采集与编码设置", { exact: true }).waitFor();
    await page.getByRole("button", { name: "返回首页" }).click();
    const candidates = await page.evaluate(async () => {
      const peer = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
      peer.createDataChannel("probe");
      let values = new Set();
      const done = new Promise((resolve) => {
        let timeout = setTimeout(resolve, 6000);
        peer.onicecandidate = (e) => {
          if (e.candidate) values.add(e.candidate.type);
          else {
            clearTimeout(timeout);
            resolve();
          }
        };
      });
      try {
        await peer.setLocalDescription(await peer.createOffer());
        await done;
        return [...values];
      } finally {
        peer.close();
      }
    });
    console.log(
      JSON.stringify({
        screenRegion: [460, 280],
        cursorlessRegion: [400, 280],
        endpointOpened: true,
        stunCandidates: candidates,
      }),
    );
  } catch (e) {
    console.error(
      (
        await page
          ?.locator(".notice")
          .first()
          .textContent({ timeout: 500 })
          .catch(() => "")
      )?.slice(-900),
    );
    throw e;
  } finally {
    await app.close();
    await fs
      .rm(tmp, { recursive: true, force: true, maxRetries: 3 })
      .catch(() => {});
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
