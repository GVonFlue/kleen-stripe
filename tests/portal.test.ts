/**
 * Client self-edit portal. Asserts on what would be written to the repo, not on
 * what a form shows: the server-side rules are the product.
 * Run: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyOps, buildFields, concretize, fieldId, getAt, OpError, type Op } from "../portal/core";
import { validateSave, friendly, auditPath } from "../portal/validate";
import { authConfigured, passwordOk, makeSession, sessionOk, SESSION_SECONDS } from "../portal/auth";
import { resolveTarget } from "../portal/target";
import { checkUploads, sniff, UploadError, MAX_UPLOAD_BYTES } from "../portal/uploads";
import { commitFiles, gitBlobSha, readFile } from "../portal/github";
import { handleSave, loadEditor, serialize, type SaveDeps } from "../portal/save";
import { portalConfig as cfg, siteRules } from "../portal/site";
import { promoLive } from "../lib/promo";

const FILE = readFileSync(new URL("../content/kleen-stripe.json", import.meta.url), "utf8");
const fresh = () => JSON.parse(FILE);
const fields = buildFields(fresh(), cfg);
const byPath = (p: (string | number)[]) => fields.find((f) => f.id === fieldId(p));
const heroIdx = fresh().pages["/"].blocks.findIndex((b: any) => b.id === "hero");
const HERO_SUB = ["pages", "/", "blocks", heroIdx, "sub"];
const set = (path: (string | number)[], value: any): Op => ({ op: "set", id: fieldId(path), value });
const noUploads = new Map();

/* ------------------------------------------------------------ file layout */

test("a save does not reformat the file: serialize(parse(file)) is byte-identical", () => {
  assert.equal(serialize(fresh()), FILE);
});

/* ------------------------------------------------------------ what is editable */

test("copy a client owns is editable", () => {
  assert.ok(byPath(HERO_SUB), "home hero sub line");
  assert.ok(byPath(["services", 0, "lede"]), "service lede");
  assert.ok(byPath(["ui", "form_submit_label"]), "form button");
  assert.ok(byPath(["lead_magnet", "title"]), "download title");
  assert.ok(byPath(["area_page_template", "h1_template"]), "area page template");
});

test("facts, reviews, structure and provenance are not editable", () => {
  const ids = new Set(fields.map((f) => f.id));
  for (const p of [
    ["business", "phone_primary"],
    ["business", "founded_year"],
    ["business", "owner_name"],
    ["reviews", 0, "text"],
    ["brand", "colors", "accent"],
    ["nav", "cta", "href"],
    ["services", 0, "slug"],
    ["services", 0, "source_tag"],
    ["pages", "/", "blocks", heroIdx, "id"],
    ["pages", "/", "blocks", heroIdx, "headline_year"],
  ]) {
    assert.ok(!ids.has(fieldId(p)), `must not be editable: ${p.join(".")}`);
  }
  assert.ok(!fields.some((f) => f.path[0] === "provenance" || f.path[0] === "_meta" || f.path[0] === "positioning"));
});

test("every gallery photo gets description, caption, kind and show-on-site; slots pick from the gallery", () => {
  const g = fresh().gallery;
  const photoFields = fields.filter((f) => f.section === "photos" && f.group.startsWith("photo:"));
  assert.equal(photoFields.length, g.length * 4);
  const hero = byPath(["photo_assignments", "hero"])!;
  assert.equal(hero.kind, "photo");
  assert.deepEqual(hero.options, g.map((x: any) => x.id));
  const tiles = fields.filter((f) => f.group.startsWith("list:"));
  assert.equal(tiles.filter((f) => f.kind === "photo").length, 6, "six homepage strip photos");
});

test("config selectors find blocks by id, not position", () => {
  const c = fresh();
  const p = concretize(c, ["pages", "/", "blocks", { id: "work_strip" }, "tiles"])!;
  assert.equal(Array.isArray(getAt(c, p)), true);
  c.pages["/"].blocks.reverse();
  const q = concretize(c, ["pages", "/", "blocks", { id: "work_strip" }, "tiles"])!;
  assert.notDeepEqual(p, q);
  assert.equal(getAt(c, q).length, 6);
});

/* ------------------------------------------------------------ applying a save */

test("a text edit changes exactly that line", () => {
  const { next, changed } = applyOps(fresh(), cfg, [set(HERO_SUB, "New line under the headline.")], noUploads);
  assert.equal(changed, 1);
  assert.equal(getAt(next, HERO_SUB), "New line under the headline.");
  const before = serialize(fresh()).split("\n");
  const after = serialize(next).split("\n");
  assert.equal(before.length, after.length);
  assert.equal(before.filter((l, i) => l !== after[i]).length, 1, "one line of the file differs");
});

test("an edit to a path the portal does not offer is refused, even if the browser sends it", () => {
  for (const p of [["business", "phone_primary"], ["nav", "cta", "href"], ["provenance", "pending_confirmation"], ["reviews", 0, "text"]]) {
    assert.throws(() => applyOps(fresh(), cfg, [set(p, "x")], noUploads), OpError, p.join("."));
  }
});

test("a {{token}} must survive an edit, and no new token can be added", () => {
  const p = ["area_page_template", "h1_template"];
  assert.ok(byPath(p)!.tokens!.includes("{{city}}"));
  assert.throws(() => applyOps(fresh(), cfg, [set(p, "Parking lot striping near you")], noUploads), /Keep \{\{city\}\}/);
  assert.throws(() => applyOps(fresh(), cfg, [set(p, "Striping in {{city}}, {{state}} by {{business.phone_primary}}")], noUploads), /not something this line can fill/);
  const ok = applyOps(fresh(), cfg, [set(p, "Striping lots in {{city}}, {{state}}")], noUploads);
  assert.equal(getAt(ok.next, p), "Striping lots in {{city}}, {{state}}");
});

test("required text cannot be blanked; a caption cleared becomes null", () => {
  assert.throws(() => applyOps(fresh(), cfg, [set(HERO_SUB, "   ")], noUploads), /cannot be empty/);
  const cap = ["gallery", 0, "caption"];
  const a = applyOps(fresh(), cfg, [set(cap, "Fresh paint, Derby")], noUploads);
  assert.equal(getAt(a.next, cap), "Fresh paint, Derby");
  const b = applyOps(a.next, cfg, [set(cap, "")], noUploads);
  assert.equal(getAt(b.next, cap), null);
});

test("photo picks and choices only accept listed values; toggles only booleans", () => {
  assert.throws(() => applyOps(fresh(), cfg, [set(["photo_assignments", "hero"], "not-a-photo")], noUploads), /not in the gallery/);
  assert.throws(() => applyOps(fresh(), cfg, [set(["gallery", 0, "lot_type"], "Spaceport")], noUploads), /listed options/);
  assert.throws(() => applyOps(fresh(), cfg, [set(["gallery", 0, "consent"], "yes")], noUploads), /on or off/);
  const other = fresh().gallery[3].id;
  const { next } = applyOps(fresh(), cfg, [set(["photo_assignments", "hero"], other)], noUploads);
  assert.equal(next.photo_assignments.hero, other);
});

test("adding and replacing photos needs an upload the server checked", () => {
  assert.throws(() => applyOps(fresh(), cfg, [{ op: "add_photo", upload: "u1", alt: "A lot", caption: null, type: "Retail" }], noUploads), /did not arrive/);
  const up = new Map([["u1", { key: "u1", repoPath: "public/photos/uploads/abc.jpg", url: "/photos/uploads/abc.jpg", blur: null }]]);
  const added = applyOps(fresh(), cfg, [{ op: "add_photo", upload: "u1", alt: "Fresh stalls at a Derby clinic", caption: null, type: "Retail" }], up, () => "x1");
  const last = added.next.gallery.at(-1);
  assert.equal(last.id, "fresh-stalls-at-a-derby-clinic-x1");
  assert.equal(last.src, "/photos/uploads/abc.jpg");
  assert.equal(last.consent, true);
  const id = fresh().gallery[0].id;
  const replaced = applyOps(fresh(), cfg, [{ op: "replace_photo", id, upload: "u1" }], up);
  assert.equal(replaced.next.gallery[0].src, "/photos/uploads/abc.jpg");
  assert.equal(replaced.next.gallery[0].blur, undefined, "old blur preview dropped with the old photo");
});

/* ------------------------------------------------------------ the site's own rules */

const check = (ops: Op[]) => validateSave(applyOps(fresh(), cfg, ops, noUploads).next, cfg, siteRules);

test("the untouched file passes the save check", () => {
  assert.deepEqual(validateSave(fresh(), cfg, siteRules), []);
});

test("doctrine copy rules reject a save and point at the field, in plain words", () => {
  const dash = check([set(HERO_SUB, "Straight lines — every time.")]);
  assert.equal(dash.length >= 1, true);
  assert.equal(dash[0].fieldId, fieldId(HERO_SUB));
  assert.match(dash[0].message, /long dash/);

  const banned = check([set(HERO_SUB, "The best striping in Kansas.")]);
  assert.equal(banned[0].fieldId, fieldId(HERO_SUB));
  assert.match(banned[0].message, /"best"/);

  const booked = check([set(HERO_SUB, "Your lot gets booked the same day.")]);
  assert.equal(booked[0].fieldId, fieldId(HERO_SUB));
  assert.match(booked[0].message, /no online calendar/);

  const submit = check([set(["nav", "cta", "label"], "Submit")]);
  assert.equal(submit[0].fieldId, fieldId(["nav", "cta", "label"]));
  assert.match(submit[0].message, /what the visitor gets/);
});

test("hiding a photo that a spot on the site still uses is refused", () => {
  const c = fresh();
  const heroId = c.photo_assignments.hero;
  const i = c.gallery.findIndex((g: any) => g.id === heroId);
  const issues = check([set(["gallery", i, "consent"], false)]);
  assert.ok(issues.some((x) => /photo is hidden/.test(x.message)));
});

test("promos: a valid one passes, a bad one is refused", () => {
  const good = { id: "spring-restripe", active: true, headline: "Spring restripe slots are open", body: "Text a photo of the lot for a number.", cta: { label: "Get a quote", href: "/contact/" }, starts: "2027-03-01", ends: "2027-04-30" };
  assert.deepEqual(check([{ op: "promos", value: [good] }]), []);
  assert.ok(check([{ op: "promos", value: [{ ...good, ends: "2027-02-01" }] }]).some((x) => /end date is before/.test(x.message)));
  assert.ok(check([{ op: "promos", value: [{ ...good, headline: "Cheap spring striping" }] }]).length > 0);
  assert.ok(check([{ op: "promos", value: [{ ...good, cta: { label: "Go", href: "/contact/" } }] }]).length > 0);
  assert.ok(check([{ op: "promos", value: [{ ...good, cta: { label: "Get a quote", href: "javascript:alert(1)" } }] }]).length > 0);
  assert.ok(check([{ op: "promos", value: [good, good] }]).some((x) => /same id/.test(x.message)));
});

test("promoLive: on/off and the date window, inclusive", () => {
  const p = { active: true, starts: "2027-03-01", ends: "2027-03-31" };
  assert.equal(promoLive(p, "2027-02-28"), false);
  assert.equal(promoLive(p, "2027-03-01"), true);
  assert.equal(promoLive(p, "2027-03-31"), true);
  assert.equal(promoLive(p, "2027-04-01"), false);
  assert.equal(promoLive({ ...p, active: false }, "2027-03-10"), false);
  assert.equal(promoLive({ active: true, starts: null, ends: null }, "2030-01-01"), true);
});

test("friendly() turns schema messages into plain words", () => {
  assert.match(friendly("Too big: expected string to have <=60 characters"), /under 60 characters/);
  assert.equal(auditPath(["pages", "/", "blocks", 2, "heading"]), "content.pages./.blocks[2].heading");
});

/* ------------------------------------------------------------ login */

const SECRET = "s".repeat(32);
test("login fails closed when not configured", () => {
  assert.equal(authConfigured({}), false);
  assert.equal(authConfigured({ PORTAL_PASSWORD: "pw", PORTAL_SESSION_SECRET: "short" }), false);
  assert.equal(passwordOk("pw", { PORTAL_PASSWORD: "pw" }), false);
  assert.equal(sessionOk("123.abc", Date.now(), {}), false);
});

test("password check and signed session", () => {
  const env = { PORTAL_PASSWORD: "correct horse", PORTAL_SESSION_SECRET: SECRET };
  assert.equal(passwordOk("correct horse", env), true);
  assert.equal(passwordOk("correct hors", env), false);
  assert.equal(passwordOk("", env), false);
  const now = 1_800_000_000_000;
  const s = makeSession(now, env);
  assert.equal(sessionOk(s, now, env), true);
  assert.equal(sessionOk(s, now + SESSION_SECONDS * 1000 + 1000, env), false, "expired");
  const [exp, mac] = s.split(".");
  assert.equal(sessionOk(`${Number(exp) + 99999}.${mac}`, now, env), false, "tampered expiry");
  assert.equal(sessionOk(s, now, { ...env, PORTAL_SESSION_SECRET: "t".repeat(32) }), false, "rotated secret logs out");
});

/* ------------------------------------------------------------ where saves go */

test("saves never go to production unless explicitly allowed", () => {
  const base = { VERCEL_GIT_REPO_OWNER: "o", VERCEL_GIT_REPO_SLUG: "r", PORTAL_GITHUB_TOKEN: "t" };
  assert.deepEqual(resolveTarget({ ...base, VERCEL_GIT_COMMIT_REF: "main" }), { ok: false, reason: "production", branch: "main", repo: "o/r" });
  assert.equal(resolveTarget({ ...base, VERCEL_GIT_COMMIT_REF: "live", PORTAL_PRODUCTION_BRANCH: "live" }).ok, false);
  assert.equal(resolveTarget({ ...base, VERCEL_GIT_COMMIT_REF: "main", PORTAL_ALLOW_PRODUCTION: "1" }).ok, true);
  assert.equal(resolveTarget({ ...base, PORTAL_BRANCH: "main", VERCEL_GIT_COMMIT_REF: "portal-phase1" }).ok, false, "PORTAL_BRANCH=main is still production");
  const t = resolveTarget({ ...base, VERCEL_GIT_COMMIT_REF: "portal-phase1" });
  assert.deepEqual(t, { ok: true, repo: "o/r", branch: "portal-phase1", token: "t" });
  assert.equal((resolveTarget({ VERCEL_GIT_REPO_OWNER: "o", VERCEL_GIT_REPO_SLUG: "r" }) as any).reason, "no_branch");
  assert.equal((resolveTarget({ VERCEL_GIT_REPO_OWNER: "o", VERCEL_GIT_REPO_SLUG: "r", VERCEL_GIT_COMMIT_REF: "b" }) as any).reason, "no_token");
  assert.equal((resolveTarget({ PORTAL_REPO: "bad repo name", VERCEL_GIT_COMMIT_REF: "b", PORTAL_GITHUB_TOKEN: "t" }) as any).reason, "no_repo");
});

/* ------------------------------------------------------------ uploads */

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]);
test("uploads: real image bytes only, size capped, server names the file", () => {
  assert.equal(sniff(JPEG), "jpg");
  assert.equal(sniff(Buffer.from("<svg onload=alert(1)>")), null);
  const ok = checkUploads([{ key: "u1", data: JPEG.toString("base64"), blur: "data:image/jpeg;base64,AAAA" }], cfg, () => "n1");
  assert.equal(ok.files[0].path, "public/photos/uploads/n1.jpg");
  assert.equal(ok.checked.get("u1")!.url, "/photos/uploads/n1.jpg");
  assert.equal(ok.checked.get("u1")!.blur, "data:image/jpeg;base64,AAAA");
  assert.throws(() => checkUploads([{ key: "u1", data: Buffer.from("GIF89a....").toString("base64") }], cfg), UploadError);
  assert.throws(() => checkUploads([{ key: "../x", data: JPEG.toString("base64") }], cfg), UploadError);
  const big = Buffer.concat([JPEG, Buffer.alloc(MAX_UPLOAD_BYTES)]);
  assert.throws(() => checkUploads([{ key: "u1", data: big.toString("base64") }], cfg), /over 4 MB/);
  const sneaky = checkUploads([{ key: "u1", data: JPEG.toString("base64"), blur: "javascript:alert(1)" }], cfg);
  assert.equal(sneaky.checked.get("u1")!.blur, null);
});

/* ------------------------------------------------------------ end to end against a fake GitHub */

function fakeRepo(text = FILE) {
  const state = { text, sha: "", commits: [] as { files: { path: string; content: Buffer }[]; message: string }[] };
  const deps: SaveDeps = {
    target: { ok: true, repo: "o/r", branch: "portal-phase1", token: "t" },
    cfg,
    rules: siteRules,
    readFile: async () => ({ text: state.text, sha: await gitBlobSha(state.text) }),
    commitFiles: async (_ref, files, message) => {
      state.commits.push({ files, message });
      const json = files.find((f) => f.path === cfg.content_file);
      if (json) state.text = json.content.toString("utf8");
      return { commitSha: "c1", commitUrl: "https://github.com/o/r/commit/c1" };
    },
  };
  return { state, deps };
}

test("save: a good edit commits the JSON and the photo together, and the result still parses", async () => {
  const { state, deps } = fakeRepo();
  const baseSha = await gitBlobSha(FILE);
  const res = await handleSave(
    {
      baseSha,
      ops: [set(HERO_SUB, "New line under the headline."), { op: "add_photo", upload: "u1", alt: "Fresh stalls at a Derby clinic", caption: null, type: "Retail" }],
      uploads: [{ key: "u1", data: JPEG.toString("base64") }],
    },
    deps,
  );
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(state.commits.length, 1);
  const paths = state.commits[0].files.map((f) => f.path);
  assert.ok(paths.includes(cfg.content_file));
  assert.ok(paths.some((p) => /^public\/photos\/uploads\/[a-f0-9]{16}\.jpg$/.test(p)));
  const written = JSON.parse(state.text);
  assert.equal(getAt(written, HERO_SUB), "New line under the headline.");
  assert.equal(siteRules.safeParse(written).success, true);
  assert.deepEqual(validateSave(written, cfg, siteRules), []);
  assert.equal((res.body as any).sha, await gitBlobSha(state.text), "returned sha is the new base for the next save");
});

test("save: a stale page is refused and nothing is written", async () => {
  const { state, deps } = fakeRepo();
  const res = await handleSave({ baseSha: "0".repeat(40), ops: [set(HERO_SUB, "x line")] }, deps);
  assert.equal(res.status, 409);
  assert.equal(state.commits.length, 0);
});

test("save: a rule-breaking edit is refused, nothing is written, the field is named", async () => {
  const { state, deps } = fakeRepo();
  const res = await handleSave({ baseSha: await gitBlobSha(FILE), ops: [set(HERO_SUB, "The best — cheap too.")] }, deps);
  assert.equal(res.status, 422);
  assert.equal(state.commits.length, 0);
  assert.ok((res.body as any).issues.every((i: any) => i.fieldId === fieldId(HERO_SUB)));
});

test("save: refused on production and when setup is incomplete, before reading anything", async () => {
  const { state, deps } = fakeRepo();
  let reads = 0;
  const counting = { ...deps, readFile: async (...a: any[]) => (reads++, (deps.readFile as any)(...a)) };
  const prod = await handleSave({ baseSha: "x", ops: [] }, { ...counting, target: { ok: false, reason: "production", branch: "main", repo: "o/r" } });
  assert.equal(prod.status, 403);
  const notoken = await handleSave({ baseSha: "x", ops: [] }, { ...counting, target: { ok: false, reason: "no_token", branch: "b", repo: "o/r" } });
  assert.equal(notoken.status, 503);
  assert.equal(reads, 0);
  assert.equal(state.commits.length, 0);
});

test("save: an unchanged save writes nothing", async () => {
  const { state, deps } = fakeRepo();
  const current = getAt(fresh(), HERO_SUB);
  const res = await handleSave({ baseSha: await gitBlobSha(FILE), ops: [set(HERO_SUB, current)] }, deps);
  assert.equal(res.status, 400);
  assert.equal(state.commits.length, 0);
});

test("editor load: read-only with a reason when saving is off", async () => {
  const data = await loadEditor({ target: { ok: false, reason: "production", branch: "main", repo: "o/r" }, cfg, readFile: async () => { throw new Error("must not read"); } }, fresh());
  assert.equal(data.canSave, false);
  assert.match(data.saveBlockedReason!, /live site/);
  assert.equal(data.source, "bundle");
  assert.equal(data.baseSha, await gitBlobSha(FILE));
});

/* ------------------------------------------------------------ GitHub wire format */

test("commitFiles: one commit with every file, branch moved without force", async () => {
  const calls: { url: string; method: string; body: any }[] = [];
  const fake = (async (url: string, init: any = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init.method ?? "GET", body });
    const reply = (x: any) => new Response(JSON.stringify(x), { status: 200 });
    if (url.endsWith("/git/ref/heads/portal-phase1")) return reply({ object: { sha: "p1" } });
    if (url.endsWith("/git/commits/p1")) return reply({ tree: { sha: "t0" } });
    if (url.endsWith("/git/blobs")) return reply({ sha: `b${calls.length}` });
    if (url.endsWith("/git/trees")) return reply({ sha: "t1" });
    if (url.endsWith("/git/commits")) return reply({ sha: "c1", html_url: "https://github.com/o/r/commit/c1" });
    if (url.endsWith("/git/refs/heads/portal-phase1")) return reply({});
    return new Response("{}", { status: 404 });
  }) as any;
  const ref = { repo: "o/r", branch: "portal-phase1", token: "t" };
  const out = await commitFiles(ref, [{ path: "a.json", content: Buffer.from("{}") }, { path: "public/x.jpg", content: JPEG }], "msg", fake);
  assert.equal(out.commitSha, "c1");
  const tree = calls.find((c) => c.url.endsWith("/git/trees"))!.body;
  assert.equal(tree.base_tree, "t0");
  assert.deepEqual(tree.tree.map((t: any) => t.path), ["a.json", "public/x.jpg"]);
  const move = calls.at(-1)!;
  assert.equal(move.method, "PATCH");
  assert.equal(move.body.force, false);
  assert.deepEqual(calls.find((c) => c.url.endsWith("/git/commits") && c.method === "POST")!.body.parents, ["p1"]);
});

test("readFile: decodes the contents API and returns the blob sha", async () => {
  const fake = (async () => new Response(JSON.stringify({ encoding: "base64", content: Buffer.from("hello").toString("base64"), sha: "abc" }), { status: 200 })) as any;
  const f = await readFile({ repo: "o/r", branch: "b", token: "t" }, "content/x.json", fake);
  assert.deepEqual(f, { text: "hello", sha: "abc" });
});

test("gitBlobSha matches git hash-object", async () => {
  // `printf 'hello\n' | git hash-object --stdin`
  assert.equal(await gitBlobSha("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
});
