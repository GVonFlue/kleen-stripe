/**
 * Request checks shared by the portal routes. The session cookie is SameSite=Strict,
 * and on top of that every state-changing request must come from this site's own
 * origin and carry the x-portal header a cross-site form cannot set.
 */
import { cookies } from "next/headers";
import { SESSION_COOKIE, sessionRole, type Role } from "./auth";

export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
}

/** The signed-in role, or null. */
export async function currentRole(): Promise<Role | null> {
  const jar = await cookies();
  return sessionRole(jar.get(SESSION_COOKIE)?.value);
}

/** This site's /portal/ URL, for links in notifications. */
export function portalUrl(req: Request): string | null {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!host) return null;
  const proto = req.headers.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}/portal/`;
}

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } });
