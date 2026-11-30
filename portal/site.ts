/**
 * The one file that binds the portal module to this site. Everything else in
 * portal/ is the same on every client site; this points it at this site's
 * content files, portal config and schema.
 */
import raw from "@/content/kleen-stripe.json";
import config from "@/content/portal.json";
import { contentSchema, auditContent } from "@/content/schema";
import { serialize, type PortalConfig } from "./core";
import type { SiteRules } from "./validate";

export const portalConfig = config as unknown as PortalConfig;

/** The content files this deployment was built with (path -> text). The portal prefers GitHub's copy. */
export const bundledFiles: Record<string, string> = { "content/kleen-stripe.json": serialize(raw) };

export const siteRules: SiteRules = {
  safeParse: (x) => contentSchema.safeParse(x) as any,
  audit: (parsed) => auditContent(parsed, "draft"),
};
