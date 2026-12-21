import { defineConfig } from "vite";
import { version } from "./package.json";
import react from "@vitejs/plugin-react";
import { offlineShell } from "./pwa/plugin";
export default defineConfig({
  define: {
    "import.meta.env.APP_VERSION": JSON.stringify(version),
    "import.meta.env.RELEASE_DATE": JSON.stringify(new Date().toISOString().slice(0, 10)),
  },
  plugins: [react(), offlineShell()],
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:4317", ws: true }, "/auth": { target: "http://127.0.0.1:4317" } },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
