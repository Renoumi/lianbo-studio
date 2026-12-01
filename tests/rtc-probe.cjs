// Captures a real OS window created for this test. No external desktop content is saved.
const { app, BrowserWindow, desktopCapturer, session } = require("electron");
const path = require("node:path");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
const timeout = setTimeout(() => {
  console.error("Probe timeout");
  app.exit(1);
}, 45000);
app
  .whenReady()
  .then(async () => {
    const source = new BrowserWindow({
      width: 730,
      height: 540,
      show: true,
      webPreferences: { backgroundThrottling: false },
    });
    await source.loadURL(
      'data:text/html,<title>Lianbo capture fixture</title><body style="background:teal"><h1>Capture probe</h1><script>setInterval(()=>document.querySelector("h1").textContent=performance.now(),32)</script>',
    );
    const win = new BrowserWindow({
      show: false,
      webPreferences: { backgroundThrottling: false },
    });
    session.defaultSession.setDisplayMediaRequestHandler(async (_, reply) => {
      const sources = await desktopCapturer.getSources({ types: ["window"] });
      const target = sources.find((s) => s.id === source.getMediaSourceId());
      reply(target ? { video: target } : {});
    });
    await win.loadFile(path.join(__dirname, "probe.html"));
    const results = await win.webContents.executeJavaScript("probe()", true);
    console.log(JSON.stringify(results));
    clearTimeout(timeout);
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
