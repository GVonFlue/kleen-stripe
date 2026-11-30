/**
 * The portal on this site's real content and rules. The module itself is tested
 * in tests/portal-module.test.ts. Asserts on what would be written, not on what a
 * form shows.
 * Run: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyOps, buildFields, compose, concretize, decompose, fieldId, getAt, OpError, serialize, type Op, type ProcessedUpload } from "../portal/core";
import { validateSave, friendly, auditPath } from "../portal/validate";
import { checkUploads, type Resizer } from "../portal/uploads";
import { handleApprove, handleSave, loadEditor, type Deps } from "../portal/save";
import { bundledFiles, portalConfig as cfg, siteRules } from "../portal/site";
import { promoLive } from "../lib/promo";
import { FakeGitHub } from "./fake-github";

const PATH = "content/kleen-stripe.json";
const FILE = readFileSync(new URL(`../${PATH}`, import.meta.url), "utf8");
const fresh = () => compose(cfg, { [PATH]: FILE });
const fields = buildFields(fresh(), cfg);
const byPath = (p: (string | number)[]) => fields.find((f) => f.id === fieldId(p));
const heroIdx = fresh().pages["/"].blocks.findIndex((b: any) => b.id === "hero");
const HERO_SUB = ["pages", "/", "blocks", heroIdx, "sub"];
const set = (path: (string | number)[], value: any): Op => ({ op: "set", id: fieldId(path), value });
const none = new Map<string, ProcessedUpload>();
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
const fakeResize: Resizer = async (_b, max) => ({ content: JPEG, width: max, height: max });

test("a save does not reformat the file, and the bundled copy is the file", () => {
  assert.deepEqual(decompose(cfg, fresh()), [{ path: PATH, text: FILE }]);
  assert.equal(bundledFiles[PATH], FILE);
});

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
    ["pages", "/", "blocks", heroIdx, "id"],
  ]) {
    assert.ok(!ids.has(fieldId(p)), `must not be editable: ${p.join(".")}`);
  }
  assert.ok(!fields.some((f) => f.path[0] === "provenance" || f.path[0] === "_meta" || f.path[0] === "positioning"));
});

test("every gallery photo gets description, caption, kind and show-on-site; slots pick from the gallery", () => {
  const g = fresh().gallery;
  assert.equal(fields.filter((f) => f.group.startsWith("photo:")).length, g.length * 4);
  const hero = byPath(["photo_assignments", "hero"])!;
  assert.deepEqual(hero.options, g.map((x: any) => x.id));
  assert.equal(fields.filter((f) => f.group.startsWith("list:") && f.kind === "photo").length, 6, "six homepage strip photos");
  const c = fresh();
  assert.ok(concretize(c, ["pages", "/", "blocks", { id: "work_strip" }, "tiles"]));
});

test("an edit to a path the portal does not offer is refused", () => {
  for (const p of [["business", "phone_primary"], ["nav", "cta", "href"], ["provenance", "pending_confirmation"], ["reviews", 0, "text"]]) {
    assert.throws(() => applyOps(fresh(), cfg, [set(p, "x")], none), OpError, p.join("."));
  }
});

test("a text edit changes exactly one line of the file", () => {
  const { next } = applyOps(fresh(), cfg, [set(HERO_SUB, "New line under the headline.")], none);
  const before = FILE.split("\n");
  const after = decompose(cfg, next)[0].text.split("\n");
  assert.equal(before.filter((l, i) => l !== after[i]).length, 1);
});

test("area template tokens must survive", () => {
  const p = ["area_page_template", "h1_template"];
  assert.throws(() => applyOps(fresh(), cfg, [set(p, "Parking lot striping near you")], none), /Keep \{\{city\}\}/);
});

test("random naming: a new photo becomes one JPEG in uploads, stored by URL, shown on the site", async () => {
  const ups = await checkUploads([{ key: "u1", data: JPEG.toString("base64") }], cfg, fakeResize);
  const r = applyOps(fresh(), cfg, [{ op: "add_photo", upload: "u1", alt: "Fresh stalls at a Derby clinic", caption: null, type: "Retail" }], ups, { rand: () => "x1", fileName: () => "0123456789abcdef" });
  const last = r.next.gallery.at(-1);
  assert.equal(last.id, "fresh-stalls-at-a-derby-clinic-x1");
  assert.equal(last.src, "/photos/uploads/0123456789abcdef.jpg");
  assert.equal(last.consent, true);
  assert.deepEqual(r.files.map((f) => f.path), ["public/photos/uploads/0123456789abcdef.jpg"]);
  assert.throws(() => applyOps(fresh(), cfg, [{ op: "add_photo", upload: "u1", alt: "Fresh stalls", caption: null, type: "Spaceport" }], ups), /kind of lot/);
});

/* ------------------------------------------------------------ this site's rules */

const check = (ops: Op[]) => validateSave(applyOps(fresh(), cfg, ops, none).next, cfg, siteRules);

test("the untouched content passes the save check", () => {
  assert.deepEqual(validateSave(fresh(), cfg, siteRules), []);
});

test("doctrine copy rules reject a save and point at the field, in plain words", () => {
  const dash = check([set(HERO_SUB, "Straight lines — every time.")]);
  assert.equal(dash[0].fieldId, fieldId(HERO_SUB));
  assert.match(dash[0].message, /long dash/);
  const banned = check([set(HERO_SUB, "The best striping in Kansas.")]);
  assert.match(banned[0].message, /"best"/);
  const booked = check([set(HERO_SUB, "Your lot gets booked the same day.")]);
  assert.match(booked[0].message, /no online calendar/);
  const submit = check([set(["nav", "cta", "label"], "Submit")]);
  assert.equal(submit[0].fieldId, fieldId(["nav", "cta", "label"]));
  assert.match(submit[0].message, /what the visitor gets/);
});

test("hiding a photo that a spot still uses is refused", () => {
  const c = fresh();
  const i = c.gallery.findIndex((g: any) => g.id === c.photo_assignments.hero);
  assert.ok(check([set(["gallery", i, "consent"], false)]).some((x) => /photo is hidden/.test(x.message)));
});

test("promos: a valid one passes, a bad one is refused", () => {
  const good = { id: "spring-restripe", active: true, headline: "Spring restripe slots are open", body: "Text a photo of the lot for a number.", cta: { label: "Get a quote", href: "/contact/" }, starts: "2027-03-01", ends: "2027-04-30" };
  assert.deepEqual(check([{ op: "promos", value: [good] }]), []);
  assert.ok(check([{ op: "promos", value: [{ ...good, ends: "2027-02-01" }] }]).some((x) => /end date is before/.test(x.message)));
  assert.ok(check([{ op: "promos", value: [{ ...good, headline: "Cheap spring striping" }] }]).length > 0);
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
});

test("friendly() turns schema messages into plain words", () => {
  assert.match(friendly("Too big: expected string to have <=60 characters"), /under 60 characters/);
  assert.equal(auditPath(["pages", "/", "blocks", 2, "heading"]), "content.pages./.blocks[2].heading");
});

/* ------------------------------------------------------------ approval on the real file */

test("approval flow on the real content: client saves to the edits copy, owner publishes", async () => {
  const repo = new FakeGitHub({ [PATH]: FILE, "app/layout.tsx": "code" }, "main");
  const deps: Deps = { targets: { ok: true, repo: "o/r", token: "t", edits: "content-edits", publish: "main" }, cfg, rules: siteRules, gh: repo.api(), bundled: bundledFiles };
  let view = await loadEditor(deps, "client");
  const r = await handleSave({ baseSha: view.baseSha, ops: [set(HERO_SUB, "No call center. You get Devin, start to finish.")] }, deps, "client");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(repo.text("main", PATH), FILE, "live untouched until approval");
  view = await loadEditor(deps, "owner");
  assert.deepEqual(view.review!.changes.map((c) => c.label), ["Hero › Line under the heading"]);
  const ok = await handleApprove({ editsCommit: view.review!.editsCommit }, deps, "owner");
  assert.equal(ok.status, 200);
  assert.equal(getAt(JSON.parse(repo.text("main", PATH)), HERO_SUB), "No call center. You get Devin, start to finish.");
  assert.equal(serialize(JSON.parse(repo.text("main", PATH))), repo.text("main", PATH));
});
