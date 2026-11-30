/**
 * The portal module on its own, against a made-up two-file site, so this file is
 * the same on every client site that carries portal/. Site-specific checks (real
 * content, the site's own copy rules) live in tests/portal.test.ts.
 * Run: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { applyOps, buildFields, compose, concretizeAll, decompose, diffContent, fieldId, getAt, humanize, OpError, serialize, type Op, type PortalConfig, type ProcessedUpload } from "../portal/core";
import { validateSave, type SiteRules } from "../portal/validate";
import { authConfigured, makeSession, ownerConfigured, roleFor, sessionRole, SESSION_SECONDS } from "../portal/auth";
import { resolveTargets } from "../portal/target";
import { checkUploads, sniff, UploadError, MAX_UPLOAD_BYTES, type Resizer } from "../portal/uploads";
import { fingerprint, gitBlobSha, makeGitHub } from "../portal/github";
import { handleApprove, handleDiscard, handleSave, loadEditor, type Deps } from "../portal/save";
import { FakeGitHub } from "./fake-github";

/* ------------------------------------------------------------ a made-up site */

const SITE = {
  name: "Test Co",
  photos: [
    { slug: "truck", alt: "A white truck in a driveway" },
    { slug: "deck", alt: "A new cedar deck" },
  ],
  promos: [] as unknown[],
};
const HOME = {
  route: "/",
  hero: { headline: "Decks built in a week", sub: "Serving {{city}} since forever", photo: "truck" },
  gallery: { type: "gallery", photos: ["truck", "deck"] },
  faq: [{ q: "Do you do permits?", a: "Yes." }],
  note: "internal",
};
const ABOUT = { route: "/about/", hero: { headline: "About us", sub: "Family run", photo: null } };

const cfg: PortalConfig = {
  files: [
    { key: "site", path: "content/site.json" },
    { key: "home", path: "content/home.json" },
    { key: "about", path: "content/about.json" },
  ],
  skip_keys: ["route", "note", "photo", "photos", "slug", "type"],
  labels: { sub: "Line under the heading" },
  sections: [{ id: "pages", label: "Pages", path: ["*"], each: false }],
  gallery: { path: ["site", "photos"], id_key: "slug", alt_key: "alt", width_key: "width", height_key: "height" },
  upload: { dir: "public/work", url_prefix: "/work", naming: "id", format: "webp", variants: [{ suffix: "-full", max: 2400 }, { suffix: "-720", max: 720 }], src_variant: "-full" },
  photo_slots: [{ label: "Top photo: {*}", path: ["*", "hero", "photo"] }],
  photo_lists: [{ label: "Gallery on {*}", path: ["*", "gallery", "photos"] }],
  promos: { path: ["site", "promos"], max: 3 },
};
// Sections only over the page files, not site.json.
cfg.sections = [
  { id: "home", label: "Home", path: ["home"] },
  { id: "about", label: "About", path: ["about"] },
];

const FILES = {
  "content/site.json": serialize(SITE),
  "content/home.json": serialize(HOME),
  "content/about.json": serialize(ABOUT),
};

const Promo = z.object({ id: z.string(), active: z.boolean(), headline: z.string().min(1), starts: z.string().nullable(), ends: z.string().nullable() });
const Page = z.object({ route: z.string(), hero: z.object({ headline: z.string().max(60), sub: z.string(), photo: z.string().nullable() }) }).passthrough();
const Composite = z.object({ site: z.object({ name: z.string(), photos: z.array(z.object({ slug: z.string(), alt: z.string() }).passthrough()), promos: z.array(Promo) }), home: Page, about: Page });
const rules: SiteRules = {
  safeParse: (x) => Composite.safeParse(x) as any,
  audit: (c) => {
    const out: string[] = [];
    const walk = (v: any, p: string) => {
      if (typeof v === "string") {
        if (v.includes("—")) out.push(`${p}: em-dash`);
        if (/\bbest\b/i.test(v)) out.push(`${p}: Banned word "best"`);
      } else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, Array.isArray(v) ? `${p}[${k}]` : `${p}.${k}`);
    };
    walk(c, "content");
    return out;
  },
};

const content = () => compose(cfg, FILES);
const set = (path: (string | number)[], value: any): Op => ({ op: "set", id: fieldId(path), value });
const none = new Map<string, ProcessedUpload>();
const fakeResize: Resizer = async (_b, max, format) => ({ content: Buffer.from(`${format}:${max}`), width: Math.min(max, 3000), height: Math.round(Math.min(max, 3000) * 0.75) });
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);

/* ------------------------------------------------------------ files and fields */

test("several files compose into one object and split back byte-identical", () => {
  const c = content();
  assert.equal(c.home.hero.headline, "Decks built in a week");
  for (const f of decompose(cfg, c)) assert.equal(f.text, (FILES as any)[f.path]);
  const single: PortalConfig = { ...cfg, files: [{ key: null, path: "one.json" }] };
  assert.deepEqual(decompose(single, compose(single, { "one.json": serialize(SITE) })), [{ path: "one.json", text: serialize(SITE) }]);
});

test("'*' and selectors match every page; labels name what matched", () => {
  assert.deepEqual(concretizeAll(content(), ["*", "hero", "photo"]), [["home", "hero", "photo"], ["about", "hero", "photo"]]);
  const slots = buildFields(content(), cfg).filter((f) => f.group === "slots");
  assert.deepEqual(slots.map((s) => s.label), ["Top photo: Home", "Top photo: About"]);
  assert.equal(humanize("townValleyCenter"), "Town valley center");
  const list = buildFields(content(), cfg).filter((f) => f.group.startsWith("list:"));
  assert.equal(list.length, 2, "bare-id photo arrays work");
});

test("a tab can hold several roots, each grouped under what it holds", () => {
  const multi: PortalConfig = { ...cfg, sections: [{ id: "pages", label: "Pages", paths: [["home"], ["about"]] }] };
  const groups = [...new Set(buildFields(content(), multi).filter((f) => f.section === "pages").map((f) => f.group))];
  assert.deepEqual(groups, ["Pages"], "no name of its own: the tab's label");
  const named: PortalConfig = { ...cfg, sections: [{ id: "pages", label: "Pages", paths: [["home"], ["about"]], labels: { headline: "Big line" } }] };
  const f = buildFields(content(), named).find((x) => x.id === fieldId(["home", "hero", "headline"]))!;
  assert.equal(f.label, "Hero › Big line", "a section can rename a key for itself");
});

test("locked roots are never editable, even through a wildcard", () => {
  const locked: PortalConfig = { ...cfg, locked_roots: ["about"] };
  const f = buildFields(content(), locked);
  assert.ok(!f.some((x) => x.path[0] === "about"));
  assert.ok(f.some((x) => x.path[0] === "home"));
  assert.throws(() => applyOps(content(), locked, [set(["about", "hero", "headline"], "x")], none), OpError);
});

test("skip keys and labels apply; tokens are recorded", () => {
  const f = buildFields(content(), cfg);
  assert.ok(!f.some((x) => x.path.includes("note") || x.path.includes("route")));
  const sub = f.find((x) => x.id === fieldId(["home", "hero", "sub"]))!;
  assert.equal(sub.label, "Hero › Line under the heading");
  assert.deepEqual(sub.tokens, ["{{city}}"]);
});

/* ------------------------------------------------------------ applying */

test("edits apply only to listed paths; tokens survive", () => {
  const { next } = applyOps(content(), cfg, [set(["home", "hero", "headline"], "Decks in five days")], none);
  assert.equal(next.home.hero.headline, "Decks in five days");
  assert.throws(() => applyOps(content(), cfg, [set(["home", "route"], "/x/")], none), OpError);
  assert.throws(() => applyOps(content(), cfg, [set(["site", "name"], "Other Co")], none), OpError);
  assert.throws(() => applyOps(content(), cfg, [set(["home", "hero", "sub"], "Serving you")], none), /Keep \{\{city\}\}/);
});

test("'id' naming: a new photo is written as the site's own variants and sized", async () => {
  const ups = await checkUploads([{ key: "u1", data: JPEG.toString("base64") }], cfg, fakeResize);
  const r = applyOps(content(), cfg, [{ op: "add_photo", upload: "u1", alt: "Porch rebuild in Derby", caption: null, type: null }], ups, { rand: () => "ab12" });
  const item = r.next.site.photos.at(-1);
  assert.deepEqual(item, { slug: "porch-rebuild-in-derby-ab12", alt: "Porch rebuild in Derby", width: 2400, height: 1800 });
  assert.deepEqual(r.files.map((f) => f.path), ["public/work/porch-rebuild-in-derby-ab12-full.webp", "public/work/porch-rebuild-in-derby-ab12-720.webp"]);
  assert.equal(r.files[1].content.toString(), "webp:720");
});

test("'id' naming: replacing overwrites the photo's own files so every page updates", async () => {
  const ups = await checkUploads([{ key: "u1", data: JPEG.toString("base64") }], cfg, fakeResize);
  const r = applyOps(content(), cfg, [{ op: "replace_photo", id: "deck", upload: "u1" }], ups);
  assert.deepEqual(r.files.map((f) => f.path), ["public/work/deck-full.webp", "public/work/deck-720.webp"]);
  assert.equal(r.next.site.photos[1].width, 2400);
});

test("'random' naming stores a fresh URL in src_key", async () => {
  const rc: PortalConfig = { ...cfg, gallery: { ...cfg.gallery, src_key: "src" }, upload: { dir: "public/up", url_prefix: "/up", naming: "random", format: "jpeg", variants: [{ suffix: "", max: 2000 }] } };
  const ups = await checkUploads([{ key: "u1", data: JPEG.toString("base64") }], rc, fakeResize);
  const r = applyOps(content(), rc, [{ op: "add_photo", upload: "u1", alt: "A brand new deck", caption: null, type: null }], ups, { fileName: () => "f00d" });
  assert.equal(r.next.site.photos.at(-1).src, "/up/f00d.jpg");
  assert.deepEqual(r.files.map((f) => f.path), ["public/up/f00d.jpg"]);
});

test("one upload cannot be used twice in a save", async () => {
  const ups = await checkUploads([{ key: "u1", data: JPEG.toString("base64") }], cfg, fakeResize);
  assert.throws(() => applyOps(content(), cfg, [{ op: "add_photo", upload: "u1", alt: "A brand new deck", caption: null, type: null }, { op: "replace_photo", id: "deck", upload: "u1" }], ups), /used twice/);
});

/* ------------------------------------------------------------ uploads */

test("uploads: image bytes only, size cap, processing errors in plain words", async () => {
  assert.equal(sniff(JPEG), "jpg");
  assert.equal(sniff(Buffer.from("<svg onload=alert(1)>")), null);
  await assert.rejects(checkUploads([{ key: "u1", data: Buffer.from("GIF89a....").toString("base64") }], cfg, fakeResize), UploadError);
  await assert.rejects(checkUploads([{ key: "../x", data: JPEG.toString("base64") }], cfg, fakeResize), UploadError);
  await assert.rejects(checkUploads([{ key: "u1", data: Buffer.concat([JPEG, Buffer.alloc(MAX_UPLOAD_BYTES)]).toString("base64") }], cfg, fakeResize), /over 4 MB/);
  await assert.rejects(checkUploads([{ key: "u1", data: JPEG.toString("base64") }], cfg, async () => { throw new Error("corrupt"); }), /could not be read/);
  const ok = await checkUploads([{ key: "u1", data: JPEG.toString("base64"), blur: "javascript:alert(1)" }], cfg, fakeResize);
  assert.equal(ok.get("u1")!.blur, null);
});

test("the real resizer makes webp and jpeg, upright, within the size limit", async (t) => {
  let sharp: any;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    t.skip("sharp not installed here");
    return;
  }
  const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#c33" } }).jpeg().toBuffer();
  const out = await checkUploads([{ key: "u1", data: big.toString("base64") }], cfg);
  const up = out.get("u1")!;
  assert.equal(up.width, 2400);
  assert.equal(up.height, 1600);
  assert.equal(sniff(up.variants[0].content), "webp");
  const small = await sharp(up.variants[1].content).metadata();
  assert.equal(small.width, 720);
});

/* ------------------------------------------------------------ review diff */

test("diff lists text, photo picks, new photos and promos in the client's labels", async () => {
  const before = content();
  const ups = await checkUploads([{ key: "u1", data: JPEG.toString("base64") }], cfg, fakeResize);
  const { next } = applyOps(
    before,
    cfg,
    [set(["home", "hero", "headline"], "Decks in five days"), set(["about", "hero", "photo"], "deck"), { op: "add_photo", upload: "u1", alt: "Porch rebuild in Derby", caption: null, type: null }, { op: "promos", value: [{ id: "p1", active: true, headline: "Spring deck slots", starts: null, ends: "2027-05-01" }] }],
    ups,
    { rand: () => "ab12" },
  );
  const d = diffContent(before, next, cfg);
  const by = (l: string) => d.find((c) => c.label === l);
  assert.equal(by("Hero › Headline")!.after, "Decks in five days");
  assert.deepEqual(by("Top photo: About")!.photo, { before: undefined, after: "/work/deck-full.webp" });
  assert.equal(by("New photo")!.photo!.after, "/work/porch-rebuild-in-derby-ab12-full.webp");
  assert.match(by("Promos")!.after!, /On: Spring deck slots \(now to 2027-05-01\)/);
  assert.equal(d.length, 4);
});

test("diff never hides a change the portal cannot label", () => {
  const after = content();
  after.home.route = "/new/";
  const d = diffContent(content(), after, cfg);
  assert.deepEqual(d, [{ label: "Home › Route", before: "/", after: "/new/" }]);
});

/* ------------------------------------------------------------ login */

const SECRET = "s".repeat(32);
test("login: fails closed, two roles, owner password must differ", () => {
  assert.equal(authConfigured({}), false);
  assert.equal(authConfigured({ PORTAL_PASSWORD: "pw", PORTAL_SESSION_SECRET: "short" }), false);
  const env = { PORTAL_PASSWORD: "client pw", PORTAL_OWNER_PASSWORD: "owner pw", PORTAL_SESSION_SECRET: SECRET };
  assert.equal(roleFor("client pw", env), "client");
  assert.equal(roleFor("owner pw", env), "owner");
  assert.equal(roleFor("owner p", env), null);
  assert.equal(ownerConfigured({ ...env, PORTAL_OWNER_PASSWORD: "client pw" }), false, "same password: no owner");
  assert.equal(roleFor("client pw", { ...env, PORTAL_OWNER_PASSWORD: "client pw" }), "client");
});

test("session: signed role, expiry, no promotion by editing the cookie", () => {
  const env = { PORTAL_PASSWORD: "client pw", PORTAL_OWNER_PASSWORD: "owner pw", PORTAL_SESSION_SECRET: SECRET };
  const now = 1_800_000_000_000;
  const c = makeSession("client", now, env);
  assert.equal(sessionRole(c, now, env), "client");
  assert.equal(sessionRole(c.replace(/^client/, "owner"), now, env), null, "role edited");
  assert.equal(sessionRole(makeSession("owner", now, env), now + SESSION_SECONDS * 1000 + 1, env), null, "expired");
  assert.equal(sessionRole(makeSession("owner", now, env), now, { ...env, PORTAL_OWNER_PASSWORD: undefined }), null, "owner switched off");
  assert.equal(sessionRole(c, now, { ...env, PORTAL_SESSION_SECRET: "t".repeat(32) }), null, "rotated secret");
});

/* ------------------------------------------------------------ branches */

test("targets: edits never on production; approval only when a separate publish branch is set", () => {
  const base = { VERCEL_GIT_REPO_OWNER: "o", VERCEL_GIT_REPO_SLUG: "r", PORTAL_GITHUB_TOKEN: "t" };
  assert.equal((resolveTargets({ ...base, VERCEL_GIT_COMMIT_REF: "main" }) as any).reason, "production");
  assert.equal((resolveTargets({ ...base, VERCEL_GIT_COMMIT_REF: "master", PORTAL_PRODUCTION_BRANCH: "master" }) as any).reason, "production");
  assert.deepEqual(resolveTargets({ ...base, VERCEL_GIT_COMMIT_REF: "main", PORTAL_BRANCH: "content-edits", PORTAL_PUBLISH_BRANCH: "main" }), { ok: true, repo: "o/r", token: "t", edits: "content-edits", publish: "main" });
  assert.equal((resolveTargets({ ...base, VERCEL_GIT_COMMIT_REF: "x", PORTAL_PUBLISH_BRANCH: "x" }) as any).publish, null, "publish == edits is off");
  assert.equal((resolveTargets({ ...base, VERCEL_GIT_COMMIT_REF: "x" }) as any).publish, null, "unset is off");
  assert.equal((resolveTargets({ ...base, VERCEL_GIT_COMMIT_REF: "x", PORTAL_PUBLISH_BRANCH: "../main" }) as any).publish, null);
  assert.equal((resolveTargets({ VERCEL_GIT_REPO_OWNER: "o", VERCEL_GIT_REPO_SLUG: "r", VERCEL_GIT_COMMIT_REF: "b" }) as any).reason, "no_token");
  assert.equal((resolveTargets({ VERCEL_GIT_REPO_OWNER: "o", VERCEL_GIT_REPO_SLUG: "r" }) as any).reason, "no_branch");
});

/* ------------------------------------------------------------ the approval flow, end to end */

function setup() {
  const repo = new FakeGitHub(FILES, "main");
  const deps: Deps = {
    targets: { ok: true, repo: "o/r", token: "t", edits: "content-edits", publish: "main" },
    cfg,
    rules,
    gh: repo.api(),
    bundled: FILES,
    resize: fakeResize,
    notify: async (text) => void notes.push(text),
  };
  const notes: string[] = [];
  return { repo, deps, notes };
}

test("flow: the edits branch is created from live on first open; live is untouched by saves", async () => {
  const { repo, deps, notes } = setup();
  const view = await loadEditor(deps, "client");
  assert.ok(repo.branches.has("content-edits"));
  assert.equal(view.canSave, true);
  assert.equal(view.review!.changes.length, 0);
  const liveBefore = repo.branches.get("main");

  const r = await handleSave({ baseSha: view.baseSha, ops: [set(["home", "hero", "headline"], "Decks in five days")] }, deps, "client");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(repo.branches.get("main"), liveBefore, "live branch did not move");
  assert.equal(JSON.parse(repo.text("content-edits", "content/home.json")).hero.headline, "Decks in five days");
  assert.equal(repo.text("content-edits", "content/site.json"), FILES["content/site.json"], "untouched files are not rewritten");
  assert.equal(notes.length, 1, "owner was notified");

  const owner = await loadEditor(deps, "owner");
  assert.equal(owner.review!.changes.length, 1);
  assert.equal(owner.review!.changes[0].after, "Decks in five days");
});

test("flow: a client cannot approve or discard", async () => {
  const { deps } = setup();
  const view = await loadEditor(deps, "client");
  assert.equal((await handleApprove({ editsCommit: view.review!.editsCommit }, deps, "client")).status, 403);
  assert.equal((await handleDiscard({ editsCommit: view.review!.editsCommit }, deps, "client")).status, 403);
});

test("flow: owner approval publishes exactly what was reviewed", async () => {
  const { repo, deps } = setup();
  let view = await loadEditor(deps, "client");
  await handleSave({ baseSha: view.baseSha, ops: [set(["home", "hero", "headline"], "Decks in five days")] }, deps, "client");
  const seen = await loadEditor(deps, "owner");

  // The client saves again after the owner opened the review: approval must refuse.
  view = await loadEditor(deps, "client");
  await handleSave({ baseSha: view.baseSha, ops: [set(["about", "hero", "headline"], "About the crew")] }, deps, "client");
  const stale = await handleApprove({ editsCommit: seen.review!.editsCommit }, deps, "owner");
  assert.equal(stale.status, 409);
  assert.equal(JSON.parse(repo.text("main", "content/home.json")).hero.headline, "Decks built in a week", "nothing published");

  const fresh = await loadEditor(deps, "owner");
  assert.equal(fresh.review!.changes.length, 2);
  const ok = await handleApprove({ editsCommit: fresh.review!.editsCommit }, deps, "owner");
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(JSON.parse(repo.text("main", "content/home.json")).hero.headline, "Decks in five days");
  assert.equal(JSON.parse(repo.text("main", "content/about.json")).hero.headline, "About the crew");
  const after = await loadEditor(deps, "owner");
  assert.equal(after.review!.changes.length, 0, "nothing left waiting");
});

test("flow: a developer's change on live is carried into the edits copy, never undone by approval", async () => {
  const { repo, deps } = setup();
  let view = await loadEditor(deps, "client");
  await handleSave({ baseSha: view.baseSha, ops: [set(["home", "hero", "headline"], "Decks in five days")] }, deps, "client");
  repo.push("main", { "app/page.tsx": "new code", "content/about.json": serialize({ ...ABOUT, hero: { ...ABOUT.hero, sub: "Family run since 1990" } }) });

  view = await loadEditor(deps, "owner");
  assert.equal(repo.text("content-edits", "app/page.tsx"), "new code", "synced");
  assert.equal(view.review!.changes.length, 1, "the developer's change is not listed as the client's");
  const ok = await handleApprove({ editsCommit: view.review!.editsCommit }, deps, "owner");
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(repo.text("main", "content/about.json")).hero.sub, "Family run since 1990");
  assert.equal(repo.text("main", "app/page.tsx"), "new code");
});

test("flow: approval re-checks the site's rules before anything reaches live", async () => {
  const { repo, deps } = setup();
  await loadEditor(deps, "owner");
  // Someone pushes a rule-breaking line straight onto the edits branch.
  repo.push("content-edits", { "content/home.json": serialize({ ...HOME, hero: { ...HOME.hero, headline: "The best decks" } }) });
  const view = await loadEditor(deps, "owner");
  const r = await handleApprove({ editsCommit: view.review!.editsCommit }, deps, "owner");
  assert.equal(r.status, 422);
  assert.equal(repo.text("main", "content/home.json"), FILES["content/home.json"]);
});

test("flow: discard puts the edits copy back to live; a clash stops saving with a reason", async () => {
  const { repo, deps } = setup();
  let view = await loadEditor(deps, "client");
  await handleSave({ baseSha: view.baseSha, ops: [set(["home", "hero", "headline"], "Decks in five days")] }, deps, "client");
  view = await loadEditor(deps, "owner");
  const d = await handleDiscard({ editsCommit: view.review!.editsCommit }, deps, "owner");
  assert.equal(d.status, 200);
  assert.equal(repo.text("content-edits", "content/home.json"), FILES["content/home.json"]);

  view = await loadEditor(deps, "client");
  await handleSave({ baseSha: view.baseSha, ops: [set(["home", "hero", "headline"], "Decks in five days")] }, deps, "client");
  repo.push("main", { "content/home.json": serialize({ ...HOME, hero: { ...HOME.hero, headline: "Decks by Friday" } }) });
  const clash = await loadEditor(deps, "client");
  assert.equal(clash.canSave, false);
  assert.match(clash.saveBlockedReason!, /clash/);
});

test("flow: a rule-breaking save writes nothing; a stale page is refused", async () => {
  const { repo, deps } = setup();
  const view = await loadEditor(deps, "client");
  const before = repo.branches.get("content-edits");
  const bad = await handleSave({ baseSha: view.baseSha, ops: [set(["home", "hero", "headline"], "The best — decks")] }, deps, "client");
  assert.equal(bad.status, 422);
  assert.ok((bad.body as any).issues.every((i: any) => i.fieldId === fieldId(["home", "hero", "headline"])));
  assert.equal(repo.branches.get("content-edits"), before);
  const stale = await handleSave({ baseSha: "0".repeat(40), ops: [set(["home", "hero", "headline"], "Fine")] }, deps, "client");
  assert.equal(stale.status, 409);
});

test("flow: with approval switched off, saves still land on the edits branch and nothing can publish", async () => {
  const { repo, deps } = setup();
  repo.branches.set("content-edits", repo.branches.get("main")!);
  const off: Deps = { ...deps, targets: { ok: true, repo: "o/r", token: "t", edits: "content-edits", publish: null } };
  const view = await loadEditor(off, "owner");
  assert.equal(view.review, null);
  assert.equal(view.approvalOff, true);
  assert.equal((await handleApprove({ editsCommit: repo.branches.get("content-edits") }, off, "owner")).status, 503);
});

test("flow: photo uploads land in the same commit as the content", async () => {
  const { repo, deps } = setup();
  const view = await loadEditor(deps, "client");
  const r = await handleSave(
    { baseSha: view.baseSha, ops: [{ op: "add_photo", upload: "u1", alt: "Porch rebuild in Derby", caption: null, type: null }], uploads: [{ key: "u1", data: JPEG.toString("base64") }] },
    { ...deps, apply: { rand: () => "ab12" } },
    "client",
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const tree = repo.tree("content-edits");
  assert.ok(tree.has("public/work/porch-rebuild-in-derby-ab12-full.webp"));
  assert.ok(tree.has("public/work/porch-rebuild-in-derby-ab12-720.webp"));
  assert.equal(JSON.parse(repo.text("content-edits", "content/site.json")).photos.length, 3);
  assert.ok(!repo.tree("main").has("public/work/porch-rebuild-in-derby-ab12-full.webp"));
});

test("flow: fingerprints match between GitHub's shas and local text", () => {
  const shas = Object.fromEntries(Object.entries(FILES).map(([p, t]) => [p, gitBlobSha(t)]));
  assert.equal(fingerprint(shas), fingerprint({ ...shas }));
  assert.notEqual(fingerprint(shas), fingerprint({ ...shas, "content/home.json": gitBlobSha("x") }));
  assert.equal(gitBlobSha("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a", "matches git hash-object");
});

/* ------------------------------------------------------------ GitHub wire format */

test("GitHub client: one commit per save, branch moved without force; merge and preview calls", async () => {
  const calls: { url: string; method: string; body: any }[] = [];
  const reply = (x: any, status = 200) => new Response(status === 204 ? null : JSON.stringify(x), { status });
  const fake = (async (url: string, init: any = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init.method ?? "GET", body });
    if (url.endsWith("/git/commits/p1")) return reply({ tree: { sha: "t0" } });
    if (url.endsWith("/git/blobs")) return reply({ sha: `b${calls.length}` });
    if (url.endsWith("/git/trees")) return reply({ sha: "t1" });
    if (url.endsWith("/git/commits")) return reply({ sha: "c1" });
    if (url.endsWith("/git/refs/heads/content-edits")) return reply({});
    if (url.endsWith("/merges")) return body.head === "same" ? reply(null, 204) : reply({ sha: "m1" }, 201);
    if (url.includes("/deployments?sha=")) return reply([{ id: 7 }]);
    if (url.endsWith("/deployments/7/statuses?per_page=5")) return reply([{ state: "success", environment_url: "https://x-git-content-edits.vercel.app" }]);
    return reply({ message: "nope" }, 404);
  }) as any;
  const gh = makeGitHub("o/r", "t", fake);
  assert.equal(await gh.commit("content-edits", "p1", [{ path: "a.json", content: Buffer.from("{}") }, { path: "public/x.webp", content: JPEG }], "msg"), "c1");
  const tree = calls.find((c) => c.url.endsWith("/git/trees"))!.body;
  assert.equal(tree.base_tree, "t0");
  assert.deepEqual(tree.tree.map((t: any) => t.path), ["a.json", "public/x.webp"]);
  const move = calls.find((c) => c.method === "PATCH")!;
  assert.equal(move.body.force, false);
  assert.deepEqual(calls.find((c) => c.url.endsWith("/git/commits") && c.method === "POST")!.body.parents, ["p1"]);
  assert.deepEqual(await gh.merge("main", "abc123", "Publish"), { result: "merged", sha: "m1" });
  assert.deepEqual(calls.at(-1)!.body, { base: "main", head: "abc123", commit_message: "Publish" });
  assert.deepEqual(await gh.merge("main", "same", "x"), { result: "noop" });
  assert.deepEqual(await gh.preview("abc"), { state: "ready", url: "https://x-git-content-edits.vercel.app" });
  assert.equal(await gh.head("nope"), null);
  // Every call carries its own signal, so Next.js never memoizes a branch read within a render.
  const signals: unknown[] = [];
  const g2 = makeGitHub("o/r", "t", (async (_u: string, init: any) => (signals.push(init.signal), new Response(JSON.stringify({ object: { sha: "x" } })))) as any);
  await g2.head("a");
  await g2.head("a");
  assert.ok(signals[0] && signals[1] && signals[0] !== signals[1]);
});
