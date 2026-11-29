import type { Metadata } from "next";
import { authConfigured } from "@/portal/auth";
import { loggedIn } from "@/portal/http";
import { loadEditor } from "@/portal/save";
import { resolveTarget } from "@/portal/target";
import { readFile } from "@/portal/github";
import { bundledContent, portalConfig } from "@/portal/site";
import { S } from "@/portal/strings";
import { content } from "@/lib/content";
import PortalLogin from "@/portal/ui/Login";
import PortalEditor from "@/portal/ui/Editor";

/**
 * The client self-edit portal (docs/PORTAL.md). Outside the (site) group, so no
 * site header or footer. Always dynamic: it reads a cookie and the live content
 * file. Never indexed.
 */
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: `${S.title} | ${content.business.name}`,
  robots: { index: false, follow: false },
};

export default async function PortalPage() {
  const siteName = content.business.name;
  if (!authConfigured()) return <PortalLogin siteName={siteName} closed />;
  if (!(await loggedIn())) return <PortalLogin siteName={siteName} />;

  const data = await loadEditor({ target: resolveTarget(), cfg: portalConfig, readFile: (r, p) => readFile(r, p) }, bundledContent);
  return (
    <PortalEditor
      siteName={siteName}
      data={data}
      sections={portalConfig.sections.map((s) => ({ id: s.id, label: s.label }))}
      photoTypes={portalConfig.gallery.types}
    />
  );
}
