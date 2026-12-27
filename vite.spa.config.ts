import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import tsconfigPaths from "vite-tsconfig-paths";

// # reason: vite config: library rollup manualChunks; function syntax
// Self-review (vibe-check): vibe-check: (a) rollup library; (b) function form; (c) routes intact

// GitHub Pages serves the site from /CERCIT_autoloan/; Cloudflare Pages serves it
// from the root of its own address and sets CF_PAGES during its builds.
const base = process.env["SPA_BASE"] ?? (process.env["CF_PAGES"] ? "/" : "/CERCIT_autoloan/");

export default defineConfig({
  base,
  // Each page is its own download, so signing in no longer fetches the whole app.
  // The splitter must build its own route list; that goes to a scratch file, because the
  // real src/routeTree.gen.ts is written by the main config.
  plugins: [
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      generatedRouteTree: "./node_modules/.tmp/spa-routeTree.gen.ts",
    }),
    react(),
    tailwindcss(),
    tsconfigPaths(),
  ],
  build: {
    outDir: "dist",
    rollupOptions: {
      input: "spa.html",
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom"))
            return "vendor";
          if (id.includes("node_modules/@tanstack/react-router")) return "router";
          // No group for the charts: it swallowed React, so every page had to fetch it.
          if (id.includes("node_modules/@radix-ui/") || id.includes("node_modules/lucide-react"))
            return "ui";
        },
      },
    },
  },
});
