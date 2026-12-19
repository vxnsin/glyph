import { defineConfig } from "vite";

// tauri expects a fixed port and doesn't want vite to clear its output
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**", "**/exthost/**"] } },
  build: { target: "es2022", outDir: "dist", chunkSizeWarningLimit: 2000 },
});
