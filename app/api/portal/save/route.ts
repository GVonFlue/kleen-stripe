import { currentRole, json, portalUrl, sameOrigin } from "@/portal/http";
import { handleSave } from "@/portal/save";
import { makeDeps } from "@/portal/server";
import { S } from "@/portal/strings";

export const dynamic = "force-dynamic";
// Photos ride in the JSON body as base64; the editor keeps a save under Vercel's 4.5 MB limit.
export const maxDuration = 60;

export async function POST(req: Request) {
  if (!sameOrigin(req) || req.headers.get("x-portal") !== "1") return json({ ok: false, error: S.badRequest }, 403);
  const role = await currentRole();
  if (!role) return json({ ok: false, error: S.loggedOut }, 401);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: S.badRequest }, 400);
  }
  const r = await handleSave(body, makeDeps(portalUrl(req)), role);
  return json(r.body, r.status);
}
