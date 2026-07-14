import { defineConfig } from "vite";

export default defineConfig({
  build: {
    ssr: "server/index.ts",
    outDir: "dist/server",
    emptyOutDir: false,
    rollupOptions: { output: { format: "es", entryFileNames: "index.js" } },
  },
});
