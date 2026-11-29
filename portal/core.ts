/**
 * Client self-edit portal, the pure part. No I/O, no framework, no client values.
 *
 * buildFields() turns a content file plus its portal config into the list of
 * things a client may change. applyOps() applies a save to a copy of the file and
 * refuses anything that is not on that list. The server always rebuilds the list
 * from the file it is about to write, so the browser cannot widen it: what the
 * form shows is a convenience, this file is the rule.
 *
 * Paths are arrays of keys (["pages", "/", "blocks", 0, "heading"]) because
 * content keys include "/" and dots. A field's id is JSON.stringify(path).
 * A config path may also hold a selector object ({ "id": "work_strip" }) that
 * matches an array element by key, so config survives a block being reordered.
 */

export type Seg = string | number | Record<string, string>;
export type Path = Seg[];
export type Concrete = (string | number)[];

export type PortalConfig = {
  content_file: string;
  upload_dir: string;
  upload_url_prefix: string;
  skip_keys: string[];
  /** Plain-language names for content keys. An empty string drops the key from labels. */
  labels?: Record<string, string>;
  sections: { id: string; label: string; path: Path; each?: boolean; skip?: string[]; item_label?: string }[];
  gallery: {
    path: Path;
    id_key: string;
    src_key: string;
    alt_key: string;
    caption_key: string;
    show_key: string;
    type_key: string;
    blur_key: string;
    types: string[];
  };
  photo_slots: { label: string; path: Path }[];
  photo_slot_maps: { label: string; path: Path }[];
  photo_lists: { label: string; path: Path; id_key: string; tag_key: string }[];
  promos: { path: Path; max: number };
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

export type GalleryItem = { id: string; src: string; alt: string; caption: string | null; show: boolean; type: string; blur?: string };

export type Op =
  | { op: "set"; id: string; value: string | boolean | null }
  | { op: "promos"; value: unknown[] }
  | { op: "add_photo"; upload: string; alt: string; caption: string | null; type: string }
  | { op: "replace_photo"; id: string; upload: string };

/** An upload the route handler has already checked (type, size, bytes). */
export type CheckedUpload = { key: string; repoPath: string; url: string; blur: string | null };

/* ------------------------------------------------------------------ */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Resolves a config path (selectors allowed) to a concrete path, or null if it does not exist. */
export function concretize(root: unknown, path: Path): Concrete | null {
  const out: Concrete = [];
  let node: any = root;
  for (const seg of path) {
    if (isObj(seg)) {
      if (!Array.isArray(node)) return null;
      const [[k, v]] = Object.entries(seg);
      const i = node.findIndex((el: any) => isObj(el) && el[k] === v);
      if (i < 0) return null;
      out.push(i);
      node = node[i];
    } else {
      if (node == null || !(seg in Object(node))) return null;
      out.push(seg);
      node = node[seg as any];
    }
  }
  return out;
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

/** "headline_prefix" -> "Headline prefix". */
export function humanize(key: string): string {
  const w = key.replace(/[_-]+/g, " ").trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** What to call one element of an array: its id, label, name or step, else "Item n". */
function itemName(el: unknown, i: number): string {
  if (isObj(el)) {
    for (const k of ["label", "name", "step", "q", "heading", "id"]) {
      if (typeof el[k] === "string" && el[k]) return humanize(String(el[k])).slice(0, 60);
    }
  }
  return `Item ${i + 1}`;
}

const LONG_KEYS = /(^|_)(body|lede|sub|pain|line|instruction|answer|a|copy|description|consent_line|empty_state)$/;

/* ------------------------------------------------------------------ */

export function buildFields(content: unknown, cfg: PortalConfig): Field[] {
  const fields: Field[] = [];
  const skip = new Set(cfg.skip_keys);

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
        label: trail.join(" › ") || cfg.labels?.[key] || humanize(key),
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
        const name = cfg.labels?.[k] ?? humanize(k);
        walk(v, [...path, k], section, group, name ? [...trail, name] : trail);
      }
    }
    // numbers, booleans and nulls are structure or unknown facts: not editable here.
  };

  for (const s of cfg.sections) {
    const base = concretize(content, s.path);
    if (!base) continue;
    const node = getAt(content, base);
    if (s.each) {
      const entries: [string | number, unknown][] = Array.isArray(node)
        ? node.map((v, i) => [i, v])
        : Object.entries(node ?? {});
      for (const [k, v] of entries) {
        if (s.skip?.includes(String(k))) continue;
        const name = (s.item_label && isObj(v) && typeof v[s.item_label] === "string" ? String(v[s.item_label]) : String(k)).slice(0, 70);
        walk(v, [...base, k], s.id, name, []);
      }
    } else {
      walk(node, base, s.id, s.label, []);
    }
  }

  // Photos: each gallery photo's words and visibility, then the slots that pick one.
  const g = cfg.gallery;
  const gBase = concretize(content, g.path);
  const gallery: any[] = gBase ? getAt(content, gBase) ?? [] : [];
  const ids = gallery.map((p) => String(p[g.id_key]));
  gallery.forEach((p, i) => {
    const at = (k: string): Concrete => [...gBase!, i, k];
    const group = `photo:${p[g.id_key]}`;
    fields.push({ id: fieldId(at(g.alt_key)), path: at(g.alt_key), section: "photos", group, label: "Description", kind: "longtext", value: p[g.alt_key] ?? "" });
    fields.push({ id: fieldId(at(g.caption_key)), path: at(g.caption_key), section: "photos", group, label: "Caption", kind: "text", value: p[g.caption_key] ?? null, nullable: true });
    fields.push({ id: fieldId(at(g.type_key)), path: at(g.type_key), section: "photos", group, label: "Kind of lot", kind: "choice", value: p[g.type_key], options: g.types });
    fields.push({ id: fieldId(at(g.show_key)), path: at(g.show_key), section: "photos", group, label: "Show on site", kind: "toggle", value: !!p[g.show_key] });
  });

  for (const slot of cfg.photo_slots) {
    const p = concretize(content, slot.path);
    if (!p) continue;
    fields.push({ id: fieldId(p), path: p, section: "photos", group: "slots", label: slot.label, kind: "photo", value: getAt(content, p) ?? null, nullable: true, options: ids });
  }
  for (const m of cfg.photo_slot_maps) {
    const p = concretize(content, m.path);
    if (!p) continue;
    for (const route of Object.keys(getAt(content, p) ?? {})) {
      const rp = [...p, route];
      fields.push({ id: fieldId(rp), path: rp, section: "photos", group: "slots", label: `${m.label}: ${route}`, kind: "photo", value: getAt(content, rp), options: ids });
    }
  }
  for (const list of cfg.photo_lists) {
    const p = concretize(content, list.path);
    if (!p) continue;
    (getAt(content, p) as any[]).forEach((tile, i) => {
      const ip = [...p, i, list.id_key];
      const tp = [...p, i, list.tag_key];
      const group = `list:${list.label}:${i}`;
      fields.push({ id: fieldId(ip), path: ip, section: "photos", group, label: `${list.label}, photo ${i + 1}`, kind: "photo", value: tile[list.id_key], options: ids });
      if (typeof tile[list.tag_key] === "string") {
        fields.push({ id: fieldId(tp), path: tp, section: "photos", group, label: `${list.label}, label ${i + 1}`, kind: "text", value: tile[list.tag_key] });
      }
    });
  }

  return fields;
}

export function galleryOf(content: unknown, cfg: PortalConfig): GalleryItem[] {
  const g = cfg.gallery;
  const p = concretize(content, g.path);
  const list: any[] = p ? getAt(content, p) ?? [] : [];
  return list.map((x) => ({
    id: String(x[g.id_key]),
    src: String(x[g.src_key]),
    alt: String(x[g.alt_key] ?? ""),
    caption: x[g.caption_key] ?? null,
    show: !!x[g.show_key],
    type: String(x[g.type_key] ?? ""),
    ...(typeof x[g.blur_key] === "string" ? { blur: x[g.blur_key] } : {}),
  }));
}

export function promosOf(content: unknown, cfg: PortalConfig): unknown[] {
  const p = concretize(content, cfg.promos.path);
  return p ? (getAt(content, p) as unknown[]) ?? [] : [];
}

/* ------------------------------------------------------------------ */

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

/**
 * Applies a save to a deep copy of `content`. Throws OpError on the first op that
 * is not allowed; the caller writes nothing in that case. Returns the new content
 * and a one-line summary for the commit message.
 */
export function applyOps(
  content: unknown,
  cfg: PortalConfig,
  ops: Op[],
  uploads: Map<string, CheckedUpload>,
  rand: () => string = () => Math.random().toString(36).slice(2, 8),
): { next: any; summary: string; changed: number } {
  if (!Array.isArray(ops) || ops.length === 0) throw new OpError("Nothing to save.");
  if (ops.length > 500) throw new OpError("Too many changes in one save.");
  const next = structuredClone(content) as any;
  const allowed = new Map(buildFields(content, cfg).map((f) => [f.id, f]));
  const g = cfg.gallery;
  const gPath = concretize(next, g.path);
  const parts = { text: 0, photos: 0, promos: 0 };
  let changed = 0;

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
        if (stored === "" ) throw new OpError("This line cannot be empty.", f.id);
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
        // Photos added in this same save are valid picks too.
        const ids = new Set((getAt(next, gPath!) as any[]).map((p) => String(p[g.id_key])));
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
      const up = uploads.get(op.upload);
      if (!up) throw new OpError("The photo upload did not arrive. Try again.");
      if (typeof op.alt !== "string" || op.alt.trim().length < 5) throw new OpError("Describe what is in the photo (a short sentence).");
      if (!g.types.includes(op.type)) throw new OpError("Pick the kind of lot for the new photo.");
      const list = getAt(next, gPath!) as any[];
      const id = newPhotoId(op.alt, new Set(list.map((x) => String(x[g.id_key]))), rand);
      const item: any = { [g.id_key]: id, [g.src_key]: up.url, [g.alt_key]: op.alt.trim(), [g.type_key]: op.type, [g.caption_key]: op.caption?.trim() || null, [g.show_key]: true };
      if (up.blur) item[g.blur_key] = up.blur;
      list.push(item);
      parts.photos++;
      changed++;
    } else if (op.op === "replace_photo") {
      const up = uploads.get(op.upload);
      if (!up) throw new OpError("The photo upload did not arrive. Try again.");
      const list = getAt(next, gPath!) as any[];
      const item = list.find((x) => String(x[g.id_key]) === op.id);
      if (!item) throw new OpError("That photo is not in the gallery.");
      item[g.src_key] = up.url;
      if (up.blur) item[g.blur_key] = up.blur;
      else delete item[g.blur_key];
      delete item.object_position; // a new photo has its own subject; the old crop no longer applies
      parts.photos++;
      changed++;
    } else {
      throw new OpError("A change was not readable.");
    }
  }

  const bits = [
    parts.text && `${parts.text} text`,
    parts.photos && `${parts.photos} photo`,
    parts.promos && "promos",
  ].filter(Boolean);
  return { next, summary: bits.join(", "), changed };
}
