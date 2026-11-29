/**
 * The one file that binds the portal module to this site. Everything else in
 * portal/ is the same on every client site; this points it at this site's
 * content file, portal config and schema.
 */
import raw from "@/content/kleen-stripe.json";
import config from "@/content/portal.json";
import { contentSchema, auditContent } from "@/content/schema";
import type { PortalConfig } from "./core";
import type { SiteRules } from "./validate";

export const portalConfig = config as unknown as PortalConfig;

/** The content this deployment was built with. The portal prefers the live file on GitHub. */
export const bundledContent: unknown = raw;

export const siteRules: SiteRules = {
  safeParse: (x) => contentSchema.safeParse(x) as any,
  audit: (parsed) => auditContent(parsed, "draft"),
};
