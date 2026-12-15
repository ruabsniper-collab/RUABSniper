import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import availability from "./api/availability.ts";
import { createCatalogHandler } from "./api/catalog.ts";

// public/sw.js and public/manifest.json are plain static files — Vite copies
// everything in public/ to the build output as-is, no bundling needed for
// either (the service worker deliberately isn't a Vite entry point so it
// keeps a stable, predictable URL at /sw.js).
export default defineConfig(({ mode }) => ({
  // Keep the database client cacheable across releases that only change our UI.
  build: {
    rolldownOptions: {
      output: { codeSplitting: { groups: [{ name: "supabase", test: /[\\/]node_modules[\\/]@supabase[\\/]/ }] } },
    },
  },
  plugins: [
    react(),
    {
      name: "local-seat-availability",
      configureServer(server) {
        const catalog = createCatalogHandler(loadEnv(mode, server.config.root, ""));
        server.middlewares.use("/api/catalog", (req, res) => {
          const url = new URL(req.url ?? "/", "http://localhost");
          void catalog({ method: req.method, query: Object.fromEntries(url.searchParams) }, {
            setHeader: (name, value) => res.setHeader(name, value),
            status: code => ({ json: body => { res.statusCode = code; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(body)); } }),
          });
        });
        server.middlewares.use("/api/availability", (req, res) => {
          const url = new URL(req.url ?? "/", "http://localhost");
          void availability(
            { query: Object.fromEntries(url.searchParams) },
            {
              setHeader: (name, value) => res.setHeader(name, value),
              status: (code) => ({
                json: (body) => {
                  res.statusCode = code;
                  res.setHeader("Content-Type", "application/json");
                  res.end(JSON.stringify(body));
                },
              }),
            },
          );
        });
      },
    },
  ],
}));
