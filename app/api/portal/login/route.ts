import { cookies } from "next/headers";
import { authConfigured, loginRateLimited, makeSession, roleFor, SESSION_COOKIE, SESSION_SECONDS } from "@/portal/auth";
import { clientIp, json, sameOrigin } from "@/portal/http";
import { S } from "@/portal/strings";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!sameOrigin(req) || req.headers.get("x-portal") !== "1") return json({ ok: false, error: S.badRequest }, 403);
  if (!authConfigured()) return json({ ok: false, error: S.closed }, 503);
  if (loginRateLimited(clientIp(req))) return json({ ok: false, error: S.tooManyTries }, 429);

  let password: unknown;
  try {
    password = (await req.json())?.password;
  } catch {
    return json({ ok: false, error: S.badRequest }, 400);
  }
  const role = roleFor(password);
  if (!role) return json({ ok: false, error: S.wrongPassword }, 401);

  (await cookies()).set(SESSION_COOKIE, makeSession(role), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: SESSION_SECONDS,
  });
  return json({ ok: true, role });
}
