import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import vercel from "@astrojs/vercel";

// Keep output: 'static' (default). The Vercel adapter allows individual
// routes to opt out of prerendering via `export const prerender = false`.
// All existing portfolio pages remain statically prerendered.
export default defineConfig({
  site: "https://zaidrehman.vercel.app",
  adapter: vercel(),
  vite: {
    plugins: [tailwindcss()],
  },
});
