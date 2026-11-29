/**
 * Portal login: one password per client site, held in the host's environment.
 *
 * Fails closed. If PORTAL_PASSWORD or PORTAL_SESSION_SECRET is unset, nobody can
 * log in and every portal route answers as logged out. A secret shorter than 32
 * characters counts as unset, because a short HMAC key is a guessable one.
 *
 * The session cookie is "<expiry>.<hmac(expiry)>": no user data, nothing to
 * decode, and changing PORTAL_SESSION_SECRET logs everyone out.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "portal_session";
export const SESSION_SECONDS = 12 * 60 * 60;

type Env = Record<string, string | undefined>;

export function authConfigured(env: Env = process.env): boolean {
  return !!env.PORTAL_PASSWORD && (env.PORTAL_SESSION_SECRET?.length ?? 0) >= 32;
}

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  // Compare digests so length differences do not short-circuit.
  const hx = createHmac("sha256", "portal-compare").update(x).digest();
  const hy = createHmac("sha256", "portal-compare").update(y).digest();
  return timingSafeEqual(hx, hy) && x.length === y.length;
}

export function passwordOk(given: unknown, env: Env = process.env): boolean {
  if (!authConfigured(env) || typeof given !== "string" || given.length === 0 || given.length > 200) return false;
  return safeEqual(given, env.PORTAL_PASSWORD!);
}

export function makeSession(now: number = Date.now(), env: Env = process.env): string {
  if (!authConfigured(env)) throw new Error("Portal auth is not configured.");
  const exp = String(Math.floor(now / 1000) + SESSION_SECONDS);
  return `${exp}.${sign(exp, env.PORTAL_SESSION_SECRET!)}`;
}

export function sessionOk(cookie: string | undefined, now: number = Date.now(), env: Env = process.env): boolean {
  if (!authConfigured(env) || !cookie) return false;
  const dot = cookie.indexOf(".");
  if (dot < 1) return false;
  const exp = cookie.slice(0, dot);
  const mac = cookie.slice(dot + 1);
  if (!/^\d{9,11}$/.test(exp)) return false;
  if (Number(exp) * 1000 < now) return false;
  return safeEqual(mac, sign(exp, env.PORTAL_SESSION_SECRET!));
}

/** Five tries a minute per address. In memory: resets on redeploy, per instance. */
const tries = new Map<string, number[]>();
export function loginRateLimited(ip: string, now: number = Date.now()): boolean {
  const recent = (tries.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  tries.set(ip, recent);
  return recent.length > 5;
}
