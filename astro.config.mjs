import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import vercel from "@astrojs/vercel";

// Keep output: 'static' (default). The Vercel adapter allows individual
// routes to opt out of prerendering via `export const prerender = false`.
// All existing portfolio pages remain statically prerendered.
export default defineConfig({
  site: "https://zaidrehman.vercel.app",
  // maxDuration: 300 — applied to all on-demand routes, including /api/chat and
  // /api/rag/ingest-worker.  The ingest worker needs up to 300 s for large PDFs.
  // The chat endpoint uses an application-level 45-second AbortController so it
  // never actually runs for 300 s.
  adapter: vercel({ maxDuration: 300 }),
  vite: {
    plugins: [tailwindcss()],
  },
});
