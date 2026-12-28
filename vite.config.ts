import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  define: {
    __BUILD_ID__: JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA || process.env.npm_package_version || `local-${Date.now()}`),
  },
  server: { port: 5173, host: "0.0.0.0" },
  preview: { port: 4173, host: "0.0.0.0" },
});
