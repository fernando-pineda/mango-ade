/// <reference types="vitest/config" />
import { fileURLToPath, URL } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { colorModeScript } from "rift-ds/components/ThemeToggle/colorMode"
import { defineConfig, type Plugin } from "vite"

import { COLOR_MODE_STORAGE_KEY, DEFAULT_COLOR_MODE } from "./src/lib/color-mode.ts"

const COLOR_MODE_FILE = "color-mode.js"

function colorMode(): Plugin {
  const source = colorModeScript({ storageKey: COLOR_MODE_STORAGE_KEY, defaultMode: DEFAULT_COLOR_MODE })
  return {
    name: "mango-color-mode",
    configureServer(server) {
      server.middlewares.use(`/${COLOR_MODE_FILE}`, (_request, response) => {
        response.setHeader("Content-Type", "text/javascript")
        response.end(source)
      })
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: COLOR_MODE_FILE, source })
    },
    transformIndexHtml: () => [{ tag: "script", attrs: { src: `/${COLOR_MODE_FILE}` }, injectTo: "head-prepend" }],
  }
}

export default defineConfig({
  plugins: [colorMode(), react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { target: "es2023" },
  test: {
    execArgv: ["--localstorage-file=node_modules/.vitest-localstorage.sqlite"],
    server: { deps: { inline: ["rift-ds"] } },
  },
})
