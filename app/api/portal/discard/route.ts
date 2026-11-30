import { currentRole, json, sameOrigin } from "@/portal/http";
import { handleDiscard } from "@/portal/save";
import { makeDeps } from "@/portal/server";
import { S } from "@/portal/strings";

export const dynamic = "force-dynamic";

/** Owner only (checked in handleDiscard). The edits commit the owner reviewed must still be the head. */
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
  const r = await handleDiscard(body, makeDeps(), role);
  return json(r.body, r.status);
}
