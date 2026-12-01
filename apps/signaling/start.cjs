const { startServer } = require("./server.cjs");
startServer({
  host: process.env.HOST || "0.0.0.0",
  trustProxy: process.env.TRUST_PROXY === "1",
  port: Number(process.env.PORT || 8787),
})
  .then((s) => {
    console.log("Lianbo signaling listening on port", s.port);
    for (const signal of ["SIGINT", "SIGTERM"])
      process.once(signal, () => s.close().then(() => process.exit(0)));
  })
  .catch((e) => {
    console.error("Signaling startup failed:", e.code || e.name);
    process.exit(1);
  });
