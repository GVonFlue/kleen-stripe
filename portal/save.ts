/**
 * The save path and the editor's load path, with I/O passed in so tests can run
 * them end to end against a fake GitHub. The route handlers in app/api/portal
 * only add the cookie check and the HTTP wrapping.
 */
import { applyOps, buildFields, galleryOf, promosOf, OpError, type Field, type GalleryItem, type Op, type PortalConfig } from "./core";
import { validateSave, type Issue, type SiteRules } from "./validate";
import { checkUploads, UploadError } from "./uploads";
import { GitHubError, gitBlobSha, type FileWrite, type RepoRef } from "./github";
import type { Target } from "./target";

export type SaveDeps = {
  target: Target;
  cfg: PortalConfig;
  rules: SiteRules;
  readFile: (ref: RepoRef, path: string) => Promise<{ text: string; sha: string }>;
  commitFiles: (ref: RepoRef, files: FileWrite[], message: string) => Promise<{ commitSha: string; commitUrl: string }>;
};

export type SaveResult =
  | { status: 200; body: { ok: true; sha: string; commitUrl: string; changed: number; branch: string } }
  | { status: 400 | 403 | 409 | 422 | 502 | 503; body: { ok: false; error: string; issues?: Issue[] } };

/** Same layout as the hand-edited file: two-space indent, raw UTF-8, trailing newline. */
export function serialize(content: unknown): string {
  return JSON.stringify(content, null, 2) + "\n";
}

export const TARGET_MESSAGES: Record<string, string> = {
  production: "Saving is off on the live site. Changes are made on a preview copy and published by your web team.",
  no_token: "Saving is not switched on for this site yet. Your web team needs to finish setup.",
  no_repo: "Saving is not switched on for this site yet. Your web team needs to finish setup.",
  no_branch: "Saving only works on a published preview, not on a local copy.",
};

export async function handleSave(body: any, deps: SaveDeps): Promise<SaveResult> {
  const t = deps.target;
  if (!t.ok) return { status: t.reason === "production" ? 403 : 503, body: { ok: false, error: TARGET_MESSAGES[t.reason] } };
  if (!body || typeof body !== "object" || typeof body.baseSha !== "string" || !Array.isArray(body.ops)) {
    return { status: 400, body: { ok: false, error: "The save was not readable. Reload and try again." } };
  }

  let current: { text: string; sha: string };
  try {
    current = await deps.readFile(t, deps.cfg.content_file);
  } catch (e) {
    return { status: 502, body: { ok: false, error: "Could not reach the site's files. Try again in a minute." } };
  }
  if (current.sha !== body.baseSha) {
    return { status: 409, body: { ok: false, error: "Someone else saved since you opened this page. Reload to see their changes, then make yours again." } };
  }

  let uploads;
  try {
    uploads = checkUploads(body.uploads, deps.cfg);
  } catch (e) {
    if (e instanceof UploadError) return { status: 400, body: { ok: false, error: e.message } };
    throw e;
  }

  let applied;
  try {
    applied = applyOps(JSON.parse(current.text), deps.cfg, body.ops as Op[], uploads.checked);
  } catch (e) {
    if (e instanceof OpError) {
      return { status: 422, body: { ok: false, error: e.message, issues: [{ fieldId: e.fieldId ?? null, message: e.message }] } };
    }
    throw e;
  }
  if (applied.changed === 0) return { status: 400, body: { ok: false, error: "Nothing changed, so there was nothing to save." } };

  const issues = validateSave(applied.next, deps.cfg, deps.rules);
  if (issues.length) {
    return { status: 422, body: { ok: false, error: issues.length === 1 ? "One thing needs fixing before this can save." : `${issues.length} things need fixing before this can save.`, issues } };
  }

  const text = serialize(applied.next);
  const files: FileWrite[] = [...uploads.files, { path: deps.cfg.content_file, content: Buffer.from(text, "utf8") }];
  try {
    const out = await deps.commitFiles(t, files, `Portal: ${applied.summary} (client edit)\n\nSaved from the client self-edit portal. Checked against content/schema.ts before writing.`);
    return { status: 200, body: { ok: true, sha: await gitBlobSha(text), commitUrl: out.commitUrl, changed: applied.changed, branch: t.branch } };
  } catch (e) {
    // The message carries GitHub's status and reason, never the token.
    console.error("[portal] commit failed:", e instanceof Error ? e.message : e);
    if (e instanceof GitHubError && (e.status === 409 || e.status === 422)) {
      return { status: 409, body: { ok: false, error: "Someone else saved at the same moment. Reload and make your change again." } };
    }
    return { status: 502, body: { ok: false, error: "The save did not go through. Nothing was changed. Try again in a minute." } };
  }
}

export type EditorData = {
  fields: Field[];
  gallery: GalleryItem[];
  promos: unknown[];
  baseSha: string;
  source: "github" | "bundle";
  canSave: boolean;
  saveBlockedReason: string | null;
  branch: string | null;
};

export async function loadEditor(deps: Omit<SaveDeps, "commitFiles" | "rules">, bundled: unknown): Promise<EditorData> {
  const t = deps.target;
  let content: unknown = bundled;
  let sha = await gitBlobSha(serialize(bundled));
  let source: EditorData["source"] = "bundle";
  if (t.ok) {
    try {
      const f = await deps.readFile(t, deps.cfg.content_file);
      content = JSON.parse(f.text);
      sha = f.sha;
      source = "github";
    } catch {
      // Fall back to the built copy, read-only: saving from a stale base would be refused anyway.
      return {
        fields: buildFields(content, deps.cfg),
        gallery: galleryOf(content, deps.cfg),
        promos: promosOf(content, deps.cfg),
        baseSha: sha,
        source,
        canSave: false,
        saveBlockedReason: "Could not reach the site's files, so this page is read-only for now. Reload in a minute.",
        branch: t.branch,
      };
    }
  }
  return {
    fields: buildFields(content, deps.cfg),
    gallery: galleryOf(content, deps.cfg),
    promos: promosOf(content, deps.cfg),
    baseSha: sha,
    source,
    canSave: t.ok,
    saveBlockedReason: t.ok ? null : TARGET_MESSAGES[t.reason],
    branch: t.ok ? t.branch : t.branch ?? null,
  };
}
