import { defineConfig, normalizePath, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath, URL } from "node:url";

function disableE2eClientConnection(): Plugin {
  const client = normalizePath(fileURLToPath(import.meta.resolve("vite/dist/client/client.mjs")));
  const connect = "transport.connect(createHMRHandler(handleMessage));";
  return {
    name: "acgn-e2e-no-hmr-connection",
    enforce: "post",
    transform(code, id) {
      if (normalizePath(id) !== client) return;
      // Vite 8 still loads its client for CSS even with the WS server disabled.
      // Keep the client's style helpers and remove only its connection startup.
      if (!code.includes(connect)) this.error("Vite's dev client changed. Check the E2E-only HMR configuration.");
      return { code: code.replace(connect, ""), map: null };
    },
  };
}

export default defineConfig(({ command, isPreview }) => {
  const e2eCache = command === "serve" && !isPreview ? process.env.ACGN_E2E_VITE_CACHE : undefined;
  return {
    plugins: [vue(), ...(e2eCache ? [disableE2eClientConnection()] : [])],
    cacheDir: e2eCache,
    // Android's OS version does not determine its independently updated WebView.
    // Keep emitted syntax usable by older installations; runtime APIs are guarded.
    build: { target: "chrome87" },
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    optimizeDeps: {
      entries: ["index.html"],
    },
    server: {
      host: "127.0.0.1",
      port: 1420,
      strictPort: true,
      ...(e2eCache ? { hmr: false, ws: false } : {}),
      watch: {
        ignored: ["**/.work/**", "**/src-tauri/**", "**/release/**", "**/Data/**", "**/Incoming/**", "**/Library/**", "**/Backups/**"],
      },
    },
  };
});
