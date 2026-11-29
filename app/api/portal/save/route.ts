import { json, loggedIn, sameOrigin } from "@/portal/http";
import { handleSave } from "@/portal/save";
import { resolveTarget } from "@/portal/target";
import { commitFiles, readFile } from "@/portal/github";
import { portalConfig, siteRules } from "@/portal/site";
import { S } from "@/portal/strings";

export const dynamic = "force-dynamic";
// Photos ride in the JSON body as base64; the client keeps a save under Vercel's 4.5 MB limit.
export const maxDuration = 30;

export async function POST(req: Request) {
  if (!sameOrigin(req) || req.headers.get("x-portal") !== "1") return json({ ok: false, error: S.badRequest }, 403);
  if (!(await loggedIn())) return json({ ok: false, error: S.loggedOut }, 401);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: S.badRequest }, 400);
  }

  const result = await handleSave(body, {
    target: resolveTarget(),
    cfg: portalConfig,
    rules: siteRules,
    readFile: (ref, path) => readFile(ref, path),
    commitFiles: (ref, files, message) => commitFiles(ref, files, message),
  });
  if (result.status >= 500) console.error("[portal] save failed", result.body);
  return json(result.body, result.status);
}
