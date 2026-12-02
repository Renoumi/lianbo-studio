const { contextBridge, ipcRenderer } = require("electron");
const api = {};
for (const [k, channel] of Object.entries({
  engine: "engine",
  wgcStart: "wgc-start",
  wgcFrame: "wgc-frame",
  wgcStop: "wgc-stop",
  connect: "connect",
  hostAddresses: "host-addresses",
  hostAddressLink: "host-address-link",
  addressRoom: "address-room",
  send: "signal",
  disconnect: "disconnect",
  sources: "sources",
  selectSource: "select-source",
  watchSource: "watch-source",
  audioList: "audio-list",
  audioStart: "audio-start",
  audioStop: "audio-stop",
  pin: "pin",
  copy: "copy",
  directGuest: "direct-guest",
  performance: "performance",
  exportLog: "export",
}))
  api[k] = (...args) => ipcRenderer.invoke(channel, ...args);
for (const [k, channel] of Object.entries({
  onSignal: "signal-in",
  onDirect: "direct-in",
  onDisconnect: "signal-lost",
  onPcm: "pcm",
  onAudioLost: "audio-lost",
  onSourceLost: "source-lost",
}))
  api[k] = (callback) => {
    const wrap = (_, v) => callback(v);
    ipcRenderer.on(channel, wrap);
    return () => ipcRenderer.removeListener(channel, wrap);
  };
contextBridge.exposeInMainWorld("studio", api);
