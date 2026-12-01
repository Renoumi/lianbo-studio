import { defineConfig } from "vite";
export default defineConfig({
  root: "apps/desktop",
  publicDir: "public",
  base: "./",
  build: { outDir: "../../dist", emptyOutDir: true, target: "chrome140" },
});
