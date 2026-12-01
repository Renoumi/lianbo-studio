const { app, BrowserWindow } = require("electron");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.whenReady().then(async () => {
  const w = new BrowserWindow({
    width: 1300,
    height: 850,
    webPreferences: { backgroundThrottling: false },
  });
  await w.loadFile(require("node:path").join(__dirname, "fixture.html"));
  const title = process.argv.find((a) => a.startsWith("--fixture-title="));
  if (title) w.setTitle(title.slice(16));
});
