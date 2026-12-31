/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

const host = process.env.TAURI_DEV_HOST;

// Tauri expects a fixed port and fails if it is taken.
export default defineConfig({
  plugins: [solid()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        // Big libraries in their own cached chunks; screens not on the first frame are lazy (see App.tsx).
        manualChunks(id) {
          // CodeMirror core only: language packs stay lazy (src/editor/languages.ts).
          if (/node_modules[\/](@codemirror[\/](state|view|language|commands|search|autocomplete|merge|lint)|@lezer[\/](common|highlight|lr)|codemirror[\/]|crelt|style-mod|w3c-keyname)/.test(id)) return "codemirror";
          if (/node_modules[\/]@xterm/.test(id)) return "xterm";
          if (/node_modules[\/]solid-js/.test(id)) return "solid";
          if (/src[\/]i18n[\/]/.test(id)) return "i18n-tr";
          return undefined;
        },
      },
    },
  },
  test: {
    environment: "node",
    testTimeout: 20_000,
    projects: [
      { extends: true, test: { name: "unit", include: ["src/**/*.test.ts", "sidecar/**/*.test.ts"], exclude: ["**/node_modules/**", "**/*.real.test.ts"] } },
      // Runs after the others, because browsers slow down the speed tests.
      { extends: true, test: { name: "page", include: ["src/**/*.real.test.ts"], sequence: { groupOrder: 1 } } },
    ],
  },
});
