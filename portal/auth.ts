/**
 * Portal login: a client password and an owner password, held in the host's
 * environment. The client edits; the owner edits and approves what goes live.
 *
 * Fails closed:
 * - With no PORTAL_SESSION_SECRET (or one under 32 characters, a guessable HMAC
 *   key) nobody can log in.
 * - With no PORTAL_OWNER_PASSWORD there is no owner login, so nothing can be
 *   approved. If it equals the client password, it is ignored for the same
 *   reason: a client must never be able to approve their own change.
 *
 * The cookie is "<role>.<expiry>.<hmac(role.expiry)>": nothing to decode, the role
 * cannot be edited without the secret, and rotating the secret logs everyone out.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "portal_session";
export const SESSION_SECONDS = 12 * 60 * 60;

export type Role = "client" | "owner";
type Env = Record<string, string | undefined>;

const secretOk = (env: Env) => (env.PORTAL_SESSION_SECRET?.length ?? 0) >= 32;
const ownerPassword = (env: Env) =>
  env.PORTAL_OWNER_PASSWORD && env.PORTAL_OWNER_PASSWORD !== env.PORTAL_PASSWORD ? env.PORTAL_OWNER_PASSWORD : null;

export function authConfigured(env: Env = process.env): boolean {
  return secretOk(env) && !!(env.PORTAL_PASSWORD || ownerPassword(env));
}

export function ownerConfigured(env: Env = process.env): boolean {
  return secretOk(env) && !!ownerPassword(env);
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

/** Which role a password opens, or null. Both are compared, so timing does not say which exists. */
export function roleFor(given: unknown, env: Env = process.env): Role | null {
  if (!authConfigured(env) || typeof given !== "string" || given.length === 0 || given.length > 200) return null;
  const owner = ownerPassword(env);
  const isOwner = owner ? safeEqual(given, owner) : false;
  const isClient = env.PORTAL_PASSWORD ? safeEqual(given, env.PORTAL_PASSWORD) : false;
  return isOwner ? "owner" : isClient ? "client" : null;
}

export function makeSession(role: Role, now: number = Date.now(), env: Env = process.env): string {
  if (!authConfigured(env)) throw new Error("Portal auth is not configured.");
  const payload = `${role}.${Math.floor(now / 1000) + SESSION_SECONDS}`;
  return `${payload}.${sign(payload, env.PORTAL_SESSION_SECRET!)}`;
}

/** The role a cookie carries, or null if it is missing, expired, forged or the role is switched off. */
export function sessionRole(cookie: string | undefined, now: number = Date.now(), env: Env = process.env): Role | null {
  if (!authConfigured(env) || !cookie) return null;
  const m = cookie.match(/^(client|owner)\.(\d{9,11})\.([\w-]+)$/);
  if (!m) return null;
  const [, role, exp, mac] = m;
  if (Number(exp) * 1000 < now) return null;
  if (!safeEqual(mac, sign(`${role}.${exp}`, env.PORTAL_SESSION_SECRET!))) return null;
  if (role === "owner" && !ownerConfigured(env)) return null;
  if (role === "client" && !env.PORTAL_PASSWORD) return null;
  return role as Role;
}

/** Five tries a minute per address. In memory: resets on redeploy, per instance. */
const tries = new Map<string, number[]>();
export function loginRateLimited(ip: string, now: number = Date.now()): boolean {
  const recent = (tries.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  tries.set(ip, recent);
  return recent.length > 5;
}
