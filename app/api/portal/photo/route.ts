import { currentRole } from "@/portal/http";
import { makeDeps } from "@/portal/server";

export const dynamic = "force-dynamic";

/**
 * A just-uploaded photo, read from the edits branch on GitHub, so the editor can
 * show it straight away instead of a broken image until Vercel finishes building.
 * Signed-in only, and only files under the site's upload folder.
 */
export async function GET(req: Request) {
  if (!(await currentRole())) return new Response(null, { status: 401 });
  const deps = makeDeps();
  const t = deps.targets;
  if (!t.ok || !deps.gh) return new Response(null, { status: 404 });

  const url = new URL(req.url).searchParams.get("src") ?? "";
  const prefix = deps.cfg.upload.url_prefix.replace(/\/$/, "") + "/";
  const name = url.startsWith(prefix) ? url.slice(prefix.length) : "";
  const m = name.match(/^([a-z0-9][a-z0-9-]{0,80})\.(jpg|webp)$/);
  if (!m) return new Response(null, { status: 400 });

  const bytes = await deps.gh.readRaw(t.edits, `${deps.cfg.upload.dir.replace(/\/$/, "")}/${name}`).catch(() => null);
  if (!bytes) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": m[2] === "webp" ? "image/webp" : "image/jpeg",
      "cache-control": "private, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}
