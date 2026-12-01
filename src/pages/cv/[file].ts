import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRoute } from "astro";
import { site } from "../../data/site";

export const prerender = false;

const localPath = join(process.cwd(), "public", "documents", site.cvFilename);

/**
 * Inline PDF at /cv/Zaid_Rehman_CV.pdf.
 * The path keeps the filename for the viewer and for Save As.
 * View CV still opens /cv, so the click itself is not a direct file link.
 */
export const GET: APIRoute = async ({ params, url }) => {
  if (params.file !== site.cvFilename) {
    return new Response("This CV is not available.", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  let bytes: Uint8Array | null = null;

  if (existsSync(localPath)) {
    bytes = readFileSync(localPath);
  } else {
    const upstream = await fetch(new URL(site.cvPath, url.origin));
    if (upstream.ok) bytes = new Uint8Array(await upstream.arrayBuffer());
  }

  if (!bytes) {
    return new Response("This CV is not available.", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  return new Response(bytes, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${site.cvFilename}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=3600",
    },
  });
};
