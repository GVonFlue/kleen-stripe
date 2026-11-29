import { content } from "@/lib/content";
import { promoLive } from "@/lib/promo";
import PromoBannerLive from "@/components/PromoBannerLive";

/**
 * The client's own time-boxed offer, set from the portal (content `promos`).
 *
 * Pages are static, so "today" at render time is the build date. The server picks
 * the promo that is live on that day, which is what a visitor without JavaScript
 * sees. PromoBannerLive then re-checks with the visitor's date, using the same
 * promoLive() rule, so a promo that ends between builds still disappears on its
 * end date instead of running until somebody happens to redeploy.
 *
 * Renders nothing when there is no active promo. Nothing is ever shown by default.
 */
export default function PromoBanner() {
  const active = content.promos.filter((p) => p.active);
  if (active.length === 0) return null;
  const buildDay = new Date().toISOString().slice(0, 10);
  const initial = active.find((p) => promoLive(p, buildDay)) ?? null;
  return <PromoBannerLive promos={active} initialId={initial?.id ?? null} />;
}
