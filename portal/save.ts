/**
 * Load, save, approve and discard: the portal's server logic, with GitHub passed
 * in so tests run it end to end against a fake. The route handlers in
 * app/api/portal only add the cookie check and the HTTP wrapping.
 *
 * The approval model (docs/PORTAL.md, decision 12):
 * - Saves land on the edits branch, never the live one. The edits branch has its
 *   own Vercel preview, which is what the client and the owner look at.
 * - Before anyone reads or saves, the edits branch is brought up to date with the
 *   live branch, so a developer's change on live never gets undone by approving.
 * - An owner sees every difference between live and the edits branch, plus the
 *   preview link, and approves. Approval merges the exact commit the owner saw;
 *   if anything was saved since, it is refused and the owner reviews again.
 */
import {
  applyOps,
  buildFields,
  compose,
  decompose,
  diffContent,
  galleryOf,
  promosOf,
  OpError,
  type Change,
  type Field,
  type FileWrite,
  type GalleryItem,
  type Op,
  type PortalConfig,
  type ApplyDeps,
} from "./core";
import { validateSave, type Issue, type SiteRules } from "./validate";
import { checkUploads, UploadError, type Resizer } from "./uploads";
import { fingerprint, gitBlobSha, GitHubError, type GitHub, type Preview } from "./github";
import type { Targets } from "./target";
import type { Role } from "./auth";

export type Deps = {
  targets: Targets;
  cfg: PortalConfig;
  rules: SiteRules;
  /** Null when the targets are not ok; never called then. */
  gh: GitHub | null;
  /** The content files this deployment was built with, path -> text. */
  bundled: Record<string, string>;
  notify?: (text: string) => Promise<void>;
  resize?: Resizer;
  apply?: ApplyDeps;
};

type Fail = { status: 400 | 401 | 403 | 409 | 422 | 502 | 503; body: { ok: false; error: string; issues?: Issue[] } };
const fail = (status: Fail["status"], error: string, issues?: Issue[]): Fail => ({ status, body: { ok: false, error, ...(issues ? { issues } : {}) } });

export const MESSAGES = {
  production: "Saving is off on the live site. Changes are made on a preview copy and published by your web team.",
  no_token: "Saving is not switched on for this site yet. Your web team needs to finish setup.",
  no_repo: "Saving is not switched on for this site yet. Your web team needs to finish setup.",
  no_branch: "Saving only works on a published preview, not on a local copy.",
  unreachable: "Could not reach the site's files, so this page is read-only for now. Reload in a minute.",
  conflict: "The preview copy and the live site have changes that clash. Your web team needs to sort it out before more edits can be saved.",
  stale: "Someone else saved since you opened this page. Reload to see their changes, then make yours again.",
  approvalOff: "Approving is not switched on for this site yet. Your web team needs to finish setup.",
  ownerOnly: "Only an owner can do that.",
  movedOn: "New changes were saved after you opened this page. Reload and review them before approving.",
} as const;

class SyncConflict extends Error {}

/** Makes sure the edits branch exists and carries everything that is on the live branch. */
async function syncEdits(gh: GitHub, edits: string, publish: string | null): Promise<void> {
  if (!publish) return;
  const live = await gh.head(publish);
  if (!live) throw new GitHubError(`Publish branch ${publish} does not exist`, 404);
  const mine = await gh.head(edits);
  if (!mine) {
    await gh.createBranch(edits, live);
    return;
  }
  const { behind } = await gh.compare(publish, edits);
  if (behind > 0) {
    const r = await gh.merge(edits, publish, "Portal: bring the edits copy up to date with live");
    if (r.result === "conflict") throw new SyncConflict();
  }
}

function filesFingerprint(cfg: PortalConfig, shas: Record<string, string>): string {
  return fingerprint(Object.fromEntries(cfg.files.map((f) => [f.path, shas[f.path]])));
}

/* ------------------------------------------------------------------ load */

export type Review = {
  publishBranch: string;
  editsCommit: string;
  changes: Change[];
  preview: Preview | null;
};

export type EditorData = {
  role: Role;
  fields: Field[];
  gallery: GalleryItem[];
  promos: unknown[];
  baseSha: string;
  source: "github" | "bundle";
  canSave: boolean;
  saveBlockedReason: string | null;
  branch: string | null;
  /** Null when approval is switched off (no publish branch) or the files could not be read. */
  review: Review | null;
  approvalOff: boolean;
};

export async function loadEditor(deps: Deps, role: Role): Promise<EditorData> {
  const { cfg, targets: t } = deps;
  const bundledContent = compose(cfg, deps.bundled);
  const bundledSha = filesFingerprint(cfg, Object.fromEntries(Object.entries(deps.bundled).map(([p, x]) => [p, gitBlobSha(x)])));
  const view = (content: unknown, extra: Partial<EditorData>): EditorData => ({
    role,
    fields: buildFields(content, cfg),
    gallery: galleryOf(content, cfg),
    promos: promosOf(content, cfg),
    baseSha: bundledSha,
    source: "bundle",
    canSave: false,
    saveBlockedReason: null,
    branch: null,
    review: null,
    approvalOff: true,
    ...extra,
  });

  if (!t.ok) return view(bundledContent, { saveBlockedReason: MESSAGES[t.reason], branch: t.edits ?? null });
  const gh = deps.gh!;
  try {
    await syncEdits(gh, t.edits, t.publish);
  } catch (e) {
    console.error("[portal] sync failed:", e instanceof Error ? e.message : e);
    return view(bundledContent, { saveBlockedReason: e instanceof SyncConflict ? MESSAGES.conflict : MESSAGES.unreachable, branch: t.edits, approvalOff: !t.publish });
  }

  const paths = cfg.files.map((f) => f.path);
  try {
    const edits = await gh.readFiles(t.edits, paths);
    const content = compose(cfg, edits.texts);
    let review: Review | null = null;
    if (t.publish) {
      const live = await gh.readFiles(t.publish, paths);
      const changes = diffContent(compose(cfg, live.texts), content, cfg);
      const preview = changes.length ? await gh.preview(edits.commit).catch(() => null) : null;
      review = { publishBranch: t.publish, editsCommit: edits.commit, changes, preview };
    }
    return view(content, {
      baseSha: filesFingerprint(cfg, edits.shas),
      source: "github",
      canSave: true,
      branch: t.edits,
      review,
      approvalOff: !t.publish,
    });
  } catch (e) {
    console.error("[portal] read failed:", e instanceof Error ? e.message : e);
    return view(bundledContent, { saveBlockedReason: MESSAGES.unreachable, branch: t.edits, approvalOff: !t.publish });
  }
}

/* ------------------------------------------------------------------ save */

export type SaveResult = { status: 200; body: { ok: true; sha: string; changed: number; branch: string } } | Fail;

export async function handleSave(body: any, deps: Deps, role: Role): Promise<SaveResult> {
  const { cfg, targets: t } = deps;
  if (!t.ok) return fail(t.reason === "production" ? 403 : 503, MESSAGES[t.reason]);
  if (!body || typeof body !== "object" || typeof body.baseSha !== "string" || !Array.isArray(body.ops)) {
    return fail(400, "The save was not readable. Reload and try again.");
  }
  const gh = deps.gh!;
  const paths = cfg.files.map((f) => f.path);

  let current;
  try {
    await syncEdits(gh, t.edits, t.publish);
    current = await gh.readFiles(t.edits, paths);
  } catch (e) {
    console.error("[portal] save read failed:", e instanceof Error ? e.message : e);
    return e instanceof SyncConflict ? fail(409, MESSAGES.conflict) : fail(502, "Could not reach the site's files. Try again in a minute.");
  }
  if (filesFingerprint(cfg, current.shas) !== body.baseSha) return fail(409, MESSAGES.stale);

  let uploads;
  try {
    uploads = await checkUploads(body.uploads, cfg, deps.resize);
  } catch (e) {
    if (e instanceof UploadError) return fail(400, e.message);
    throw e;
  }

  let applied;
  try {
    applied = applyOps(compose(cfg, current.texts), cfg, body.ops as Op[], uploads, deps.apply);
  } catch (e) {
    if (e instanceof OpError) return fail(422, e.message, [{ fieldId: e.fieldId ?? null, message: e.message }]);
    throw e;
  }
  if (applied.changed === 0) return fail(400, "Nothing changed, so there was nothing to save.");

  const issues = validateSave(applied.next, cfg, deps.rules);
  if (issues.length) {
    return fail(422, issues.length === 1 ? "One thing needs fixing before this can save." : `${issues.length} things need fixing before this can save.`, issues);
  }

  const out = decompose(cfg, applied.next);
  const changedFiles = out.filter((f) => f.text !== current.texts[f.path]);
  const writes: FileWrite[] = [...applied.files, ...changedFiles.map((f) => ({ path: f.path, content: Buffer.from(f.text, "utf8") }))];
  const who = role === "owner" ? "owner" : "client";
  try {
    await gh.commit(
      t.edits,
      current.commit,
      writes,
      `Portal: ${applied.summary} (${who} edit)\n\nSaved from the client self-edit portal to the edits copy. Checked against the site's content schema before writing. Not live until an owner approves it.`,
    );
  } catch (e) {
    console.error("[portal] commit failed:", e instanceof Error ? e.message : e);
    if (e instanceof GitHubError && (e.status === 409 || e.status === 422)) return fail(409, MESSAGES.stale);
    return fail(502, "The save did not go through. Nothing was changed. Try again in a minute.");
  }

  const newShas = { ...current.shas };
  for (const f of changedFiles) newShas[f.path] = gitBlobSha(f.text);
  if (role === "client" && deps.notify) {
    await deps.notify(`Client edit waiting for approval: ${applied.summary}.`).catch((e) => console.error("[portal] notify failed:", e?.message ?? e));
  }
  return { status: 200, body: { ok: true, sha: filesFingerprint(cfg, newShas), changed: applied.changed, branch: t.edits } };
}

/* ------------------------------------------------------------------ approve / discard */

export type ReviewResult = { status: 200; body: { ok: true; result: "published" | "discarded"; commit?: string } } | Fail;

async function ownerPrecheck(body: any, deps: Deps, role: Role): Promise<Fail | { gh: GitHub; edits: string; publish: string }> {
  const t = deps.targets;
  if (role !== "owner") return fail(403, MESSAGES.ownerOnly);
  if (!t.ok) return fail(t.reason === "production" ? 403 : 503, MESSAGES[t.reason]);
  if (!t.publish) return fail(503, MESSAGES.approvalOff);
  if (!body || typeof body.editsCommit !== "string" || !/^[0-9a-f]{7,40}$/.test(body.editsCommit)) return fail(400, "The request was not readable. Reload and try again.");
  const gh = deps.gh!;
  let head;
  try {
    head = await gh.head(t.edits);
  } catch {
    return fail(502, "Could not reach the site's files. Try again in a minute.");
  }
  if (head !== body.editsCommit) return fail(409, MESSAGES.movedOn);
  return { gh, edits: t.edits, publish: t.publish };
}

export async function handleApprove(body: any, deps: Deps, role: Role): Promise<ReviewResult> {
  const pre = await ownerPrecheck(body, deps, role);
  if ("status" in pre) return pre;
  const { gh, publish } = pre;
  // Check once more against the site's rules: nothing reaches live that the build would refuse.
  try {
    const files = await gh.readFiles(pre.edits, deps.cfg.files.map((f) => f.path));
    const issues = validateSave(compose(deps.cfg, files.texts), deps.cfg, deps.rules);
    if (issues.length) return fail(422, "The edited copy does not pass the site's checks, so it cannot go live. Your web team needs to look at it.", issues);
    if (files.commit !== body.editsCommit) return fail(409, MESSAGES.movedOn);
  } catch {
    return fail(502, "Could not reach the site's files. Try again in a minute.");
  }
  try {
    const r = await gh.merge(publish, body.editsCommit, "Portal: publish client edits (approved by owner)\n\nApproved in the client self-edit portal after review of the preview.");
    if (r.result === "conflict") return fail(409, MESSAGES.conflict);
    if (r.result === "noop") return fail(400, "There was nothing new to publish.");
    return { status: 200, body: { ok: true, result: "published", commit: r.sha } };
  } catch (e) {
    console.error("[portal] approve failed:", e instanceof Error ? e.message : e);
    return fail(502, "Publishing did not go through. The live site was not changed. Try again in a minute.");
  }
}

export async function handleDiscard(body: any, deps: Deps, role: Role): Promise<ReviewResult> {
  const pre = await ownerPrecheck(body, deps, role);
  if ("status" in pre) return pre;
  try {
    const live = await pre.gh.head(pre.publish);
    if (!live) return fail(502, "Could not reach the site's files. Try again in a minute.");
    await pre.gh.resetBranch(pre.edits, live);
    return { status: 200, body: { ok: true, result: "discarded" } };
  } catch (e) {
    console.error("[portal] discard failed:", e instanceof Error ? e.message : e);
    return fail(502, "That did not go through. Nothing was changed. Try again in a minute.");
  }
}
