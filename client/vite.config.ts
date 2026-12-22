import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // The browser talks to one origin; Vite forwards /api to Express, so no CORS setup.
  server: { proxy: { "/api": "http://127.0.0.1:4000" }, cors: false },
  preview: { cors: false },
});
