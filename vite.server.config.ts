import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  ssr: { target: "node" },
  build: {
    target: "node22",
    ssr: "server/index.ts",
    outDir: "dist/server",
    emptyOutDir: true,
    rollupOptions: {
      output: { format: "es", entryFileNames: "index.js" },
    },
  },
});
