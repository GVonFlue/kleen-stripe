import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/portal/auth";
import { json, sameOrigin } from "@/portal/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!sameOrigin(req) || req.headers.get("x-portal") !== "1") return json({ ok: false }, 403);
  (await cookies()).delete(SESSION_COOKIE);
  return json({ ok: true });
}
