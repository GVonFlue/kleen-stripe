/**
 * True when a promo should show on `day` (YYYY-MM-DD). Shared by the server render,
 * the browser re-check and the portal preview, so the three can never disagree.
 * Its own file, with no imports, so the browser bundle does not pull in Zod.
 */
export function promoLive(p: { active: boolean; starts: string | null; ends: string | null }, day: string): boolean {
  if (!p.active) return false;
  if (p.starts && day < p.starts) return false;
  if (p.ends && day > p.ends) return false;
  return true;
}
