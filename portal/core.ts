/**
 * Client self-edit portal, the pure part. No I/O, no framework, no client values.
 *
 * buildFields() turns a site's content plus its portal config into the list of
 * things a client may change. applyOps() applies a save to a copy and refuses
 * anything that is not on that list. The server always rebuilds the list from
 * the content it is about to write, so the browser cannot widen it: what the
 * form shows is a convenience, this file is the rule.
 *
 * Content can live in one JSON file or several (config `files`). Either way the
 * portal works on one composite object: a file with key null is the root, a file
 * with key "home" is content.home. Paths are arrays of keys
 * (["pages", "/", "blocks", 0, "heading"]) because content keys include "/" and
 * dots; a field's id is JSON.stringify(path). A config path may hold a selector
 * object ({ "id": "work_strip" }) that matches array elements by key, and "*",
 * which matches every key or index, so one line of config covers every page.
 *
 * Nothing in here names a client. Everything client-specific is the config.
 */

export type Seg = string | number | Record<string, string>;
export type Path = Seg[];
export type Concrete = (string | number)[];

export type PortalConfig = {
  /** The content files. One with key null is the whole root; otherwise each sits at content[key]. */
  files: { key: string | null; path: string }[];
  skip_keys: string[];
  /**
   * Top-level keys nothing may edit, whatever a section or wildcard matches: files a
   * build step regenerates (Level Up's faq.json and permits.json are rebuilt from the
   * other pages), where an edit would be silently overwritten on the next deploy.
   */
  locked_roots?: string[];
  /** Plain-language names for content keys. An empty string drops the key from labels. */
  labels?: Record<string, string>;
  /**
   * The editor's tabs. `path` is one root (or "*" for many); `paths` lists several
   * roots in one tab, each its own group named after what it holds (a page's h1),
   * e.g. every service page under "Service pages" on a one-file-per-page site.
   */
  sections: { id: string; label: string; path?: Path; paths?: Path[]; each?: boolean; skip?: string[]; item_label?: string; labels?: Record<string, string> }[];
  gallery: {
    path: Path;
    id_key: string;
    alt_key: string;
    /** Stored image URL. Absent: the URL is derived from the id (upload.url_prefix + id + src_variant). */
    src_key?: string;
    caption_key?: string;
    show_key?: string;
    type_key?: string;
    type_label?: string;
    types?: string[];
    blur_key?: string;
    width_key?: string;
    height_key?: string;
  };
  upload: {
    /** Repo folder uploads are written to, e.g. public/photos/uploads */
    dir: string;
    /** Public URL of that folder, e.g. /photos/uploads */
    url_prefix: string;
    /** "random": a fresh file name per upload, stored in src_key. "id": files named after the photo id. */
    naming: "random" | "id";
    format: "jpeg" | "webp";
    /** One file per variant: <name><suffix>.<ext>, longest side at most `max` px. */
    variants: { suffix: string; max: number }[];
    /** Which variant's URL the site shows. Defaults to the first. */
    src_variant?: string;
  };
  /** Single photo picks. Path may hold "*" and selectors; "{*}" in the label names the match. */
  photo_slots: { label: string; path: Path; nullable?: boolean }[];
  /** Objects whose every value is a photo pick (route -> photo id). */
  photo_slot_maps?: { label: string; path: Path }[];
  /** Arrays of photos: of objects ({id_key, tag_key}) or of bare ids. */
  photo_lists: { label: string; path: Path; id_key?: string; tag_key?: string }[];
  promos: { path: Path; max: number };
  /** The editor's accent colour (portal/ui/theme.ts). Optional. */
  theme?: { accent?: string; accentInk?: string };
};

export type FieldKind = "text" | "longtext" | "photo" | "choice" | "toggle";

export type Field = {
  id: string;
  path: Concrete;
  section: string;
  group: string;
  label: string;
  kind: FieldKind;
  value: string | boolean | null;
  /** Nullable text: clearing the box stores null (the section withholds itself). */
  nullable?: boolean;
  /** For "choice": the allowed values. For "photo": gallery ids. */
  options?: string[];
  /** {{tokens}} the line must still contain after an edit. */
  tokens?: string[];
};

export type GalleryItem = {
  id: string;
  src: string;
  alt: string;
  caption: string | null;
  show: boolean;
  type: string | null;
  blur?: string;
};

export type Op =
  | { op: "set"; id: string; value: string | boolean | null }
  | { op: "promos"; value: unknown[] }
  | { op: "add_photo"; upload: string; alt: string; caption: string | null; type: string | null }
  | { op: "replace_photo"; id: string; upload: string };

/** An upload the server has already checked and resized (portal/uploads.ts). */
export type ProcessedUpload = {
  key: string;
  variants: { suffix: string; ext: string; content: Buffer }[];
  width: number | null;
  height: number | null;
  blur: string | null;
};

export type FileWrite = { path: string; content: Buffer };

/* ------------------------------------------------------------------ paths */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Every concrete path a config path matches. "*" and selectors can match several. */
export function concretizeAll(root: unknown, path: Path): Concrete[] {
  let found: { at: Concrete; node: any }[] = [{ at: [], node: root }];
  for (const seg of path) {
    const next: typeof found = [];
    for (const { at, node } of found) {
      if (seg === "*") {
        if (Array.isArray(node)) node.forEach((v, i) => next.push({ at: [...at, i], node: v }));
        else if (isObj(node)) for (const [k, v] of Object.entries(node)) next.push({ at: [...at, k], node: v });
      } else if (isObj(seg)) {
        if (!Array.isArray(node)) continue;
        const [[k, v]] = Object.entries(seg);
        node.forEach((el, i) => isObj(el) && el[k] === v && next.push({ at: [...at, i], node: el }));
      } else if (node != null && typeof node === "object" && seg in node) {
        next.push({ at: [...at, seg], node: (node as any)[seg] });
      }
    }
    found = next;
  }
  return found.map((f) => f.at);
}

/** The first match of a config path, or null. */
export function concretize(root: unknown, path: Path): Concrete | null {
  return concretizeAll(root, path)[0] ?? null;
}

export function getAt(root: unknown, path: Concrete): any {
  return path.reduce((n: any, k) => (n == null ? undefined : n[k as any]), root);
}

export function setAt(root: any, path: Concrete, value: unknown): void {
  const parent = getAt(root, path.slice(0, -1));
  if (parent == null || typeof parent !== "object") throw new Error(`No parent for ${JSON.stringify(path)}`);
  parent[path[path.length - 1] as any] = value;
}

export const fieldId = (p: Concrete) => JSON.stringify(p);

export function tokensOf(s: string): string[] {
  return [...new Set(s.match(/\{\{[^}]+\}\}/g) ?? [])].sort();
}

/** "headline_prefix" / "townDerby" -> "Headline prefix" / "Town derby". */
export function humanize(key: string): string {
  const w = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** What to call an object: its h1, label, name, step, question, heading or id. */
function nameOf(el: unknown): string | null {
  if (isObj(el)) {
    for (const k of ["h1", "label", "name", "step", "q", "heading", "title", "id", "type"]) {
      if (typeof el[k] === "string" && el[k]) return String(el[k]).slice(0, 70);
    }
  }
  return null;
}

function itemName(el: unknown, i: number): string {
  const n = nameOf(el);
  return n ? humanize(n).slice(0, 60) : `Item ${i + 1}`;
}

/** Label for a wildcard match: "{*}" becomes the name of what the first "*" matched. */
function fillLabel(label: string, root: unknown, pattern: Path, at: Concrete): string {
  if (!label.includes("{*}")) return label;
  const i = pattern.indexOf("*");
  if (i < 0) return label.replace("{*}", "");
  const node = getAt(root, at.slice(0, i + 1));
  return label.replace("{*}", nameOf(node) ?? humanize(String(at[i])));
}

const LONG_KEYS = /(^|_)(body|lede|sub|pain|line|instruction|answer|a|copy|description|consent_line|empty_state|support|detail|intro|introduction|promise|quote)$/i;

/* ------------------------------------------------------------------ files */

/** Same layout as a hand-edited file: two-space indent, raw UTF-8, trailing newline. */
export function serialize(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

/** Reads the configured files into the one object the portal edits. */
export function compose(cfg: PortalConfig, texts: Record<string, string>): any {
  const root = cfg.files.find((f) => f.key === null);
  const out: any = root ? JSON.parse(texts[root.path]) : {};
  for (const f of cfg.files) {
    if (f.key === null) continue;
    if (!(f.path in texts)) throw new Error(`Missing content file ${f.path}`);
    out[f.key] = JSON.parse(texts[f.path]);
  }
  return out;
}

/** The composite back into files. Only files whose text changed need writing. */
export function decompose(cfg: PortalConfig, content: any): { path: string; text: string }[] {
  return cfg.files.map((f) => {
    if (f.key !== null) return { path: f.path, text: serialize(content[f.key]) };
    const copy: any = { ...content };
    for (const g of cfg.files) if (g.key !== null) delete copy[g.key];
    return { path: f.path, text: serialize(copy) };
  });
}

/* ------------------------------------------------------------------ fields */

export function galleryIds(content: unknown, cfg: PortalConfig): string[] {
  const p = concretize(content, cfg.gallery.path);
  return p ? ((getAt(content, p) as any[]) ?? []).map((x) => String(x[cfg.gallery.id_key])) : [];
}

export function buildFields(content: unknown, cfg: PortalConfig): Field[] {
  const fields: Field[] = [];
  const skip = new Set(cfg.skip_keys);

  let labels: Record<string, string> = cfg.labels ?? {};
  const walk = (node: unknown, path: Concrete, section: string, group: string, trail: string[]) => {
    if (typeof node === "string") {
      if (/^\s*\{\{[^}]+\}\}\s*$/.test(node)) return; // a bare token is a fact reference, not copy
      const key = String(path[path.length - 1]);
      const long = node.length > 90 || node.includes("\n") || LONG_KEYS.test(key);
      const toks = tokensOf(node);
      fields.push({
        id: fieldId(path),
        path,
        section,
        group,
        label: trail.join(" › ") || labels[key] || humanize(key),
        kind: long ? "longtext" : "text",
        value: node,
        ...(toks.length ? { tokens: toks } : {}),
      });
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((el, i) => walk(el, [...path, i], section, group, [...trail, typeof el === "string" ? `${i + 1}` : itemName(el, i)]));
      return;
    }
    if (isObj(node)) {
      for (const [k, v] of Object.entries(node)) {
        if (skip.has(k) || k.startsWith("_")) continue;
        const name = labels[k] ?? humanize(k);
        walk(v, [...path, k], section, group, name ? [...trail, name] : trail);
      }
    }
    // numbers, booleans and nulls are structure or unknown facts: not editable here.
  };

  for (const s of cfg.sections) {
    // A section can rename keys for itself: a download's "title" is not a page title.
    labels = { ...(cfg.labels ?? {}), ...(s.labels ?? {}) };
    const roots = [...(s.path ? [s.path] : []), ...(s.paths ?? [])];
    for (const base of roots.flatMap((r) => concretizeAll(content, r))) {
      const node = getAt(content, base);
      if (s.paths && !s.each) {
        const key = String(base[base.length - 1]);
        walk(node, base, s.id, nameOf(node) || labels[key] || s.label, []);
        continue;
      }
      if (s.each) {
        const entries: [string | number, unknown][] = Array.isArray(node) ? node.map((v, i) => [i, v]) : Object.entries(node ?? {});
        for (const [k, v] of entries) {
          if (s.skip?.includes(String(k))) continue;
          const name = (s.item_label && isObj(v) && typeof v[s.item_label] === "string" ? String(v[s.item_label]) : nameOf(v) ?? humanize(String(k))).slice(0, 70);
          walk(v, [...base, k], s.id, name, []);
        }
      } else {
        walk(node, base, s.id, s.label, []);
      }
    }
  }

  // Photos: each gallery photo's words and settings, then the spots that pick one.
  const g = cfg.gallery;
  const gBase = concretize(content, g.path);
  const gallery: any[] = gBase ? getAt(content, gBase) ?? [] : [];
  const ids = gallery.map((p) => String(p[g.id_key]));
  gallery.forEach((p, i) => {
    const at = (k: string): Concrete => [...gBase!, i, k];
    const group = `photo:${p[g.id_key]}`;
    fields.push({ id: fieldId(at(g.alt_key)), path: at(g.alt_key), section: "photos", group, label: "Description", kind: "longtext", value: p[g.alt_key] ?? "" });
    if (g.caption_key) {
      fields.push({ id: fieldId(at(g.caption_key)), path: at(g.caption_key), section: "photos", group, label: "Caption", kind: "text", value: p[g.caption_key] ?? null, nullable: true });
    }
    if (g.type_key && g.types?.length) {
      fields.push({ id: fieldId(at(g.type_key)), path: at(g.type_key), section: "photos", group, label: g.type_label ?? "Kind", kind: "choice", value: p[g.type_key], options: g.types });
    }
    if (g.show_key) {
      fields.push({ id: fieldId(at(g.show_key)), path: at(g.show_key), section: "photos", group, label: "Show on site", kind: "toggle", value: !!p[g.show_key] });
    }
  });

  for (const slot of cfg.photo_slots) {
    for (const p of concretizeAll(content, slot.path)) {
      const v = getAt(content, p);
      if (v !== null && typeof v !== "string") continue;
      fields.push({ id: fieldId(p), path: p, section: "photos", group: "slots", label: fillLabel(slot.label, content, slot.path, p), kind: "photo", value: v ?? null, nullable: slot.nullable ?? true, options: ids });
    }
  }
  for (const m of cfg.photo_slot_maps ?? []) {
    const p = concretize(content, m.path);
    if (!p) continue;
    for (const route of Object.keys(getAt(content, p) ?? {})) {
      const rp = [...p, route];
      fields.push({ id: fieldId(rp), path: rp, section: "photos", group: "slots", label: `${m.label}: ${route}`, kind: "photo", value: getAt(content, rp), options: ids });
    }
  }
  for (const list of cfg.photo_lists) {
    for (const p of concretizeAll(content, list.path)) {
      const arr = getAt(content, p);
      if (!Array.isArray(arr)) continue;
      const name = fillLabel(list.label, content, list.path, p);
      arr.forEach((tile, i) => {
        const group = `list:${fieldId(p)}:${i}`;
        const ip = list.id_key ? [...p, i, list.id_key] : [...p, i];
        const idValue = list.id_key ? tile?.[list.id_key] : tile;
        if (typeof idValue !== "string") return;
        fields.push({ id: fieldId(ip), path: ip, section: "photos", group, label: `${name}, photo ${i + 1}`, kind: "photo", value: idValue, options: ids });
        if (list.tag_key && typeof tile?.[list.tag_key] === "string") {
          const tp = [...p, i, list.tag_key];
          fields.push({ id: fieldId(tp), path: tp, section: "photos", group, label: `${name}, label ${i + 1}`, kind: "text", value: tile[list.tag_key] });
        }
      });
    }
  }

  const locked = new Set(cfg.locked_roots ?? []);
  return locked.size ? fields.filter((f) => !locked.has(String(f.path[0]))) : fields;
}

const EXT = { jpeg: "jpg", webp: "webp" } as const;

/** The public URL the site uses for a gallery photo. */
export function photoSrc(item: any, cfg: PortalConfig): string {
  const g = cfg.gallery;
  if (g.src_key && typeof item[g.src_key] === "string") return item[g.src_key];
  const u = cfg.upload;
  const variant = u.src_variant ?? u.variants[0]?.suffix ?? "";
  return `${u.url_prefix.replace(/\/$/, "")}/${item[g.id_key]}${variant}.${EXT[u.format]}`;
}

export function galleryOf(content: unknown, cfg: PortalConfig): GalleryItem[] {
  const g = cfg.gallery;
  const p = concretize(content, g.path);
  const list: any[] = p ? getAt(content, p) ?? [] : [];
  return list.map((x) => ({
    id: String(x[g.id_key]),
    src: photoSrc(x, cfg),
    alt: String(x[g.alt_key] ?? ""),
    caption: g.caption_key ? x[g.caption_key] ?? null : null,
    show: g.show_key ? !!x[g.show_key] : true,
    type: g.type_key ? String(x[g.type_key] ?? "") : null,
    ...(g.blur_key && typeof x[g.blur_key] === "string" ? { blur: x[g.blur_key] } : {}),
  }));
}

export function promosOf(content: unknown, cfg: PortalConfig): unknown[] {
  const p = concretize(content, cfg.promos.path);
  return p ? (getAt(content, p) as unknown[]) ?? [] : [];
}

/* ------------------------------------------------------------------ saving */

export class OpError extends Error {
  constructor(message: string, public fieldId?: string) {
    super(message);
  }
}

/** A short, unique, URL-safe photo id from a description. */
export function newPhotoId(alt: string, taken: Set<string>, rand: () => string): string {
  const base = alt.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "") || "photo";
  let id = `${base}-${rand()}`;
  while (taken.has(id)) id = `${base}-${rand()}`;
  return id;
}

/** Writes an upload's files under the name the config's naming rule gives it. */
function placeUpload(up: ProcessedUpload, name: string, cfg: PortalConfig): { files: FileWrite[]; url: string } {
  const u = cfg.upload;
  const dir = u.dir.replace(/\/$/, "");
  const files = up.variants.map((v) => ({ path: `${dir}/${name}${v.suffix}.${v.ext}`, content: v.content }));
  const shown = up.variants.find((v) => v.suffix === (u.src_variant ?? up.variants[0].suffix)) ?? up.variants[0];
  return { files, url: `${u.url_prefix.replace(/\/$/, "")}/${name}${shown.suffix}.${shown.ext}` };
}

export type ApplyDeps = {
  /** Random suffix for new photo ids. */
  rand?: () => string;
  /** Random file name for "random" naming. */
  fileName?: () => string;
};

/**
 * Applies a save to a deep copy of `content`. Throws OpError on the first op that
 * is not allowed; the caller writes nothing in that case. Returns the new content,
 * the photo files to write with it, and a one-line summary for the commit message.
 */
export function applyOps(
  content: unknown,
  cfg: PortalConfig,
  ops: Op[],
  uploads: Map<string, ProcessedUpload>,
  deps: ApplyDeps = {},
): { next: any; files: FileWrite[]; summary: string; changed: number } {
  const rand = deps.rand ?? (() => Math.random().toString(36).slice(2, 8));
  const fileName = deps.fileName ?? (() => Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join(""));
  if (!Array.isArray(ops) || ops.length === 0) throw new OpError("Nothing to save.");
  if (ops.length > 500) throw new OpError("Too many changes in one save.");
  const next = structuredClone(content) as any;
  const allowed = new Map(buildFields(content, cfg).map((f) => [f.id, f]));
  const g = cfg.gallery;
  const gPath = concretize(next, g.path);
  const files: FileWrite[] = [];
  const used = new Set<string>();
  const parts = { text: 0, photos: 0, promos: 0 };
  let changed = 0;

  const takeUpload = (key: string) => {
    const up = uploads.get(key);
    if (!up) throw new OpError("The photo upload did not arrive. Try again.");
    if (used.has(key)) throw new OpError("The same photo was used twice in one save.");
    used.add(key);
    return up;
  };
  const setSize = (item: any, up: ProcessedUpload) => {
    if (g.width_key && up.width) item[g.width_key] = up.width;
    if (g.height_key && up.height) item[g.height_key] = up.height;
  };

  for (const op of ops) {
    if (!op || typeof op !== "object") throw new OpError("A change was not readable.");
    if (op.op === "set") {
      const f = allowed.get(op.id);
      if (!f) throw new OpError("That part of the site cannot be changed from the portal.", op.id);
      const v = op.value;
      if (f.kind === "text" || f.kind === "longtext") {
        if (v === null && !f.nullable) throw new OpError("This line cannot be empty.", f.id);
        if (v !== null && typeof v !== "string") throw new OpError("Expected text.", f.id);
        if (typeof v === "string") {
          if (v.length > 4000) throw new OpError("That is too long.", f.id);
          const want = f.tokens ?? [];
          const got = tokensOf(v);
          const missing = want.filter((t) => !got.includes(t));
          const extra = got.filter((t) => !want.includes(t));
          if (missing.length) throw new OpError(`Keep ${missing.join(", ")} in this line. The site fills it in.`, f.id);
          if (extra.length) throw new OpError(`${extra.join(", ")} is not something this line can fill in.`, f.id);
        }
        const stored = typeof v === "string" && v.trim() === "" && f.nullable ? null : typeof v === "string" ? v.trim() : v;
        if (stored === "") throw new OpError("This line cannot be empty.", f.id);
        if (stored !== getAt(next, f.path)) changed++;
        setAt(next, f.path, stored);
        parts[f.section === "photos" ? "photos" : "text"]++;
      } else if (f.kind === "toggle") {
        if (typeof v !== "boolean") throw new OpError("Expected on or off.", f.id);
        if (v !== getAt(next, f.path)) changed++;
        setAt(next, f.path, v);
        parts.photos++;
      } else if (f.kind === "choice") {
        if (typeof v !== "string" || !f.options?.includes(v)) throw new OpError("Pick one of the listed options.", f.id);
        if (v !== getAt(next, f.path)) changed++;
        setAt(next, f.path, v);
        parts.photos++;
      } else if (f.kind === "photo") {
        if (v === null && !f.nullable) throw new OpError("Pick a photo for this spot.", f.id);
        const ids = new Set(galleryIds(next, cfg));
        if (v !== null && (typeof v !== "string" || !ids.has(v))) throw new OpError("That photo is not in the gallery.", f.id);
        if (v !== getAt(next, f.path)) changed++;
        setAt(next, f.path, v);
        parts.photos++;
      }
    } else if (op.op === "promos") {
      if (!Array.isArray(op.value)) throw new OpError("Promos were not readable.");
      if (op.value.length > cfg.promos.max) throw new OpError(`At most ${cfg.promos.max} promos.`);
      const p = concretize(next, cfg.promos.path);
      if (!p) throw new OpError("This site has no promos section.");
      // Shape and copy rules are enforced by the site schema in the full re-parse.
      setAt(next, p, op.value);
      parts.promos++;
      changed++;
    } else if (op.op === "add_photo") {
      const up = takeUpload(op.upload);
      if (typeof op.alt !== "string" || op.alt.trim().length < 5) throw new OpError("Describe what is in the photo (a short sentence).");
      if (g.type_key && g.types?.length && (typeof op.type !== "string" || !g.types.includes(op.type))) {
        throw new OpError(`Pick the ${(g.type_label ?? "kind").toLowerCase()} for the new photo.`);
      }
      if (!gPath) throw new OpError("This site has no photo gallery.");
      const list = getAt(next, gPath) as any[];
      const id = newPhotoId(op.alt, new Set(list.map((x) => String(x[g.id_key]))), rand);
      const placed = placeUpload(up, cfg.upload.naming === "id" ? id : fileName(), cfg);
      files.push(...placed.files);
      const item: any = { [g.id_key]: id, [g.alt_key]: op.alt.trim() };
      if (g.src_key) item[g.src_key] = placed.url;
      if (g.type_key && op.type) item[g.type_key] = op.type;
      if (g.caption_key) item[g.caption_key] = op.caption?.trim() || null;
      if (g.show_key) item[g.show_key] = true;
      if (g.blur_key && up.blur) item[g.blur_key] = up.blur;
      setSize(item, up);
      list.push(item);
      parts.photos++;
      changed++;
    } else if (op.op === "replace_photo") {
      const up = takeUpload(op.upload);
      if (!gPath) throw new OpError("This site has no photo gallery.");
      const item = (getAt(next, gPath) as any[]).find((x) => String(x[g.id_key]) === op.id);
      if (!item) throw new OpError("That photo is not in the gallery.");
      // "id" naming overwrites the photo's own files, so every page using it updates at once.
      const placed = placeUpload(up, cfg.upload.naming === "id" ? String(item[g.id_key]) : fileName(), cfg);
      files.push(...placed.files);
      if (g.src_key) item[g.src_key] = placed.url;
      if (g.blur_key) {
        if (up.blur) item[g.blur_key] = up.blur;
        else delete item[g.blur_key];
      }
      setSize(item, up);
      delete item.object_position; // a new photo has its own subject; the old crop no longer applies
      parts.photos++;
      changed++;
    } else {
      throw new OpError("A change was not readable.");
    }
  }

  const bits = [parts.text && `${parts.text} text`, parts.photos && `${parts.photos} photo`, parts.promos && "promos"].filter(Boolean);
  return { next, files, summary: bits.join(", "), changed };
}

/* ------------------------------------------------------------------ review */

export type Change = { label: string; before: string | null; after: string | null; photo?: { before?: string; after?: string } };

const show = (v: unknown): string | null =>
  v === undefined || v === null ? null : typeof v === "string" ? v : typeof v === "boolean" ? (v ? "On" : "Off") : JSON.stringify(v);

/**
 * What an owner is approving: every difference between the live content and the
 * client's edited copy, in the client's own labels. Anything the portal cannot
 * label (a developer's change that rode along) is still listed, by path, so an
 * approval never hides something.
 */
export function diffContent(before: unknown, after: unknown, cfg: PortalConfig): Change[] {
  const labels = new Map<string, string>();
  for (const f of [...buildFields(before, cfg), ...buildFields(after, cfg)]) labels.set(f.id, f.section === "photos" && f.group.startsWith("photo:") ? `Photo › ${f.label}` : f.label);
  const promoPath = concretize(after, cfg.promos.path) ?? concretize(before, cfg.promos.path);
  const gPath = concretize(after, cfg.gallery.path) ?? concretize(before, cfg.gallery.path);
  const g = cfg.gallery;
  const out: Change[] = [];
  let promosChanged = false;

  // Gallery: compare by photo id, so an added photo is one change, not a shifted list.
  const galleryKey = gPath ? fieldId(gPath) : null;
  if (gPath) {
    const a: any[] = getAt(before, gPath) ?? [];
    const b: any[] = getAt(after, gPath) ?? [];
    const byId = new Map(a.map((x) => [String(x[g.id_key]), x]));
    for (const item of b) {
      const old = byId.get(String(item[g.id_key]));
      if (!old) {
        out.push({ label: "New photo", before: null, after: String(item[g.alt_key] ?? ""), photo: { after: photoSrc(item, cfg) } });
        continue;
      }
      byId.delete(String(item[g.id_key]));
      for (const k of new Set([...Object.keys(old), ...Object.keys(item)])) {
        if (JSON.stringify(old[k]) === JSON.stringify(item[k])) continue;
        if (k === g.blur_key || k === g.width_key || k === g.height_key || k === "object_position") continue;
        if (k === g.src_key) continue; // reported as a replacement below
        out.push({ label: `Photo "${String(item[g.alt_key] ?? item[g.id_key]).slice(0, 50)}" › ${k === g.alt_key ? "Description" : k === g.show_key ? "Show on site" : humanize(k)}`, before: show(old[k]), after: show(item[k]) });
      }
      const replaced = (g.src_key && old[g.src_key] !== item[g.src_key]) || (g.width_key && old[g.width_key] !== item[g.width_key]) || old[g.blur_key ?? "\0"] !== item[g.blur_key ?? "\0"];
      if (replaced) out.push({ label: `Photo replaced: "${String(item[g.alt_key] ?? "").slice(0, 50)}"`, before: null, after: null, photo: { before: photoSrc(old, cfg), after: photoSrc(item, cfg) } });
    }
    for (const gone of byId.values()) out.push({ label: "Photo removed", before: String(gone[g.alt_key] ?? ""), after: null, photo: { before: photoSrc(gone, cfg) } });
  }

  const walk = (a: any, b: any, path: Concrete) => {
    const id = fieldId(path);
    if (galleryKey && id === galleryKey) return;
    if (promoPath && id === fieldId(promoPath)) {
      if (JSON.stringify(a) !== JSON.stringify(b)) promosChanged = true;
      return;
    }
    const aObj = a && typeof a === "object";
    const bObj = b && typeof b === "object";
    if (aObj && bObj && Array.isArray(a) === Array.isArray(b)) {
      const keys = Array.isArray(a) ? [...Array(Math.max(a.length, b.length)).keys()] : [...new Set([...Object.keys(a), ...Object.keys(b)])];
      for (const k of keys) walk(a[k as any], b[k as any], [...path, k]);
      return;
    }
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    const photoPick = labels.get(id) && galleryIds(after, cfg).concat(galleryIds(before, cfg)).some((x) => x === a || x === b);
    out.push({
      label: labels.get(id) ?? path.map((k) => (typeof k === "number" ? `#${k + 1}` : humanize(String(k)))).join(" › "),
      before: show(a),
      after: show(b),
      ...(photoPick ? { photo: { before: photoSrcById(before, a, cfg), after: photoSrcById(after, b, cfg) } } : {}),
    });
  };
  walk(before, after, []);

  if (promosChanged && promoPath) {
    const summarize = (list: any) => (Array.isArray(list) && list.length ? list.map((p: any) => `${p.active ? "On" : "Off"}: ${p.headline}${p.starts || p.ends ? ` (${p.starts ?? "now"} to ${p.ends ?? "no end"})` : ""}`).join("\n") : "None");
    out.push({ label: "Promos", before: summarize(getAt(before, promoPath)), after: summarize(getAt(after, promoPath)) });
  }
  return out;
}

function photoSrcById(content: unknown, id: unknown, cfg: PortalConfig): string | undefined {
  if (typeof id !== "string") return undefined;
  const p = concretize(content, cfg.gallery.path);
  const item = p ? (getAt(content, p) as any[]).find((x) => x[cfg.gallery.id_key] === id) : null;
  return item ? photoSrc(item, cfg) : undefined;
}
