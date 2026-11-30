"use client";

/**
 * The portal editor. Forms only: every change is a value in a box, a pick from a
 * list or a photo file. The browser builds a list of operations and the server
 * decides (portal/core.ts applyOps, then the site's schema). Nothing here is a
 * rule; the messages it shows come back from the server.
 */
import { useEffect, useMemo, useState } from "react";
import type { EditorData } from "../save";
import type { Field, GalleryItem, Op } from "../core";
import { promoLive } from "@/lib/promo";
import { S } from "../strings";
import ReviewPanel from "./Review";
import FallbackImg from "./FallbackImg";
import { themeStyle, type PortalTheme } from "./theme";

type Promo = {
  id: string;
  active: boolean;
  headline: string;
  body: string | null;
  cta: { label: string; href: string } | null;
  starts: string | null;
  ends: string | null;
};
type Upload = { key: string; data: string; blur: string | null; preview: string; bytes: number };
type NewPhoto = { upload: Upload; alt: string; caption: string; type: string | null };
type Issue = { fieldId: string | null; message: string };

const MAX_SAVE_BYTES = 4_000_000; // stays under Vercel's 4.5 MB request limit with room for the JSON

/* ------------------------------------------------------------ photo prep, in the browser */

async function prepPhoto(file: File): Promise<Upload> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error(S.photoUnreadable);
  const draw = (maxW: number, quality: number) => {
    const scale = Math.min(1, maxW / Math.max(bitmap.width, bitmap.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bitmap.width * scale));
    c.height = Math.max(1, Math.round(bitmap.height * scale));
    c.getContext("2d")!.drawImage(bitmap, 0, 0, c.width, c.height);
    // Re-encoding through a canvas drops EXIF, GPS included.
    return c.toDataURL("image/jpeg", quality);
  };
  let url = draw(2000, 0.82);
  if (url.length > 4_500_000) url = draw(1600, 0.75);
  const data = url.slice(url.indexOf(",") + 1);
  const bytes = Math.floor((data.length * 3) / 4);
  if (bytes > 3_900_000) throw new Error(S.photoTooBig);
  const blur = draw(24, 0.5);
  return { key: `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, data, blur, preview: url, bytes };
}

function slug(s: string): string {
  return (s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "promo") + "-" + Math.random().toString(36).slice(2, 6);
}

/* ------------------------------------------------------------ small pieces */

function FieldBox({ f, value, issue, onChange, onRevert, disabled }: {
  f: Field;
  value: any;
  issue?: string;
  onChange: (v: any) => void;
  onRevert: () => void;
  disabled: boolean;
}) {
  const changed = value !== f.value;
  const id = `f-${encodeURIComponent(f.id)}`;
  const text = typeof value === "string" ? value : value ?? "";
  return (
    <div className={`border-l-4 py-1 pl-3 ${issue ? "border-red-600" : changed ? "border-[var(--p-accent)]" : "border-transparent"}`}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-semibold text-[var(--p-ink)]">
          {f.label}
        </label>
        {changed && (
          <button type="button" onClick={onRevert} className="text-xs font-semibold text-[var(--p-ink)]/60 underline">
            {S.revert}
          </button>
        )}
      </div>
      {f.kind === "longtext" ? (
        <textarea
          id={id}
          value={text}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          rows={Math.min(8, Math.max(2, Math.ceil(text.length / 80)))}
          className="mt-1 w-full border border-[var(--p-line)] p-2 text-[15px] leading-relaxed"
        />
      ) : (
        <input
          id={id}
          value={text}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className="mt-1 min-h-10 w-full border border-[var(--p-line)] px-2 text-[15px]"
        />
      )}
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-[var(--p-ink)]/55">
        <span>{S.chars(text.length)}</span>
        {f.nullable && <span>{S.clearable}</span>}
        {f.tokens && <span>{S.tokenHint(f.tokens)}</span>}
      </div>
      {issue && (
        <p role="alert" className="mt-1 text-sm font-semibold text-red-700">
          {issue}
        </p>
      )}
    </div>
  );
}

function Thumb({ src, alt, className = "" }: { src: string | undefined; alt: string; className?: string }) {
  if (!src) return <div className={`bg-[var(--p-subtle)] ${className}`} />;
  return <FallbackImg src={src} alt={alt} className={`object-cover ${className}`} />;
}

/* ------------------------------------------------------------ the editor */

export default function PortalEditor({ siteName, data, sections, photoTypes, photoTypeLabel, photoCaptions, theme }: {
  siteName: string;
  data: EditorData;
  sections: { id: string; label: string }[];
  photoTypes: string[];
  photoTypeLabel: string | null;
  photoCaptions: boolean;
  theme?: PortalTheme;
}) {
  const owner = data.role === "owner";
  const waiting = data.review?.changes.length ?? 0;
  const fieldsById = useMemo(() => new Map(data.fields.map((f) => [f.id, f])), [data.fields]);
  const [values, setValues] = useState<Record<string, any>>(() => Object.fromEntries(data.fields.map((f) => [f.id, f.value])));
  const [base, setBase] = useState<Record<string, any>>(() => Object.fromEntries(data.fields.map((f) => [f.id, f.value])));
  const [promos, setPromos] = useState<Promo[]>(() => structuredClone(data.promos as Promo[]));
  const [promoBase, setPromoBase] = useState(() => JSON.stringify(data.promos));
  const [adds, setAdds] = useState<NewPhoto[]>([]);
  const [replaces, setReplaces] = useState<Record<string, Upload>>({});
  const [draft, setDraft] = useState<NewPhoto | null>(null);
  const [tab, setTab] = useState<string>(owner && waiting > 0 ? "review" : sections[0]?.id ?? "photos");
  const [query, setQuery] = useState("");
  const [baseSha, setBaseSha] = useState(data.baseSha);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const ro = !data.canSave;

  const changedIds = data.fields.filter((f) => values[f.id] !== base[f.id]).map((f) => f.id);
  const promosChanged = JSON.stringify(promos) !== promoBase;
  const pending = changedIds.length + (promosChanged ? 1 : 0) + adds.length + Object.keys(replaces).length;

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (pending > 0) {
        e.preventDefault();
        e.returnValue = S.leaveWarning;
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);

  const issueFor = (id: string) => {
    const mine = issues.filter((i) => i.fieldId === id).map((i) => i.message);
    return mine.length ? [...new Set(mine)].join(" ") : undefined;
  };
  const loose = issues.filter((i) => !i.fieldId || !fieldsById.has(i.fieldId));
  const setVal = (id: string, v: any) => setValues((s) => ({ ...s, [id]: v }));

  function undoAll() {
    setValues(base);
    setPromos(JSON.parse(promoBase));
    setAdds([]);
    setReplaces({});
    setIssues([]);
    setNotice(null);
  }

  async function save() {
    const ops: Op[] = changedIds.map((id) => ({ op: "set", id, value: values[id] }));
    if (promosChanged) ops.push({ op: "promos", value: promos });
    const uploads: Upload[] = [];
    for (const a of adds) {
      uploads.push(a.upload);
      ops.push({ op: "add_photo", upload: a.upload.key, alt: a.alt, caption: a.caption || null, type: a.type });
    }
    for (const [id, u] of Object.entries(replaces)) {
      uploads.push(u);
      ops.push({ op: "replace_photo", id, upload: u.key });
    }
    if (uploads.reduce((n, u) => n + u.bytes, 0) > MAX_SAVE_BYTES) {
      setNotice({ kind: "error", text: S.tooMuchAtOnce });
      return;
    }
    setBusy(true);
    setNotice(null);
    setIssues([]);
    try {
      const res = await fetch("/api/portal/save/", {
        method: "POST",
        headers: { "content-type": "application/json", "x-portal": "1" },
        body: JSON.stringify({ baseSha, ops, uploads: uploads.map(({ key, data, blur }) => ({ key, data, blur })) }),
      });
      const body = await res.json().catch(() => ({ ok: false, error: S.badRequest }));
      if (res.ok && body.ok) {
        setNotice({ kind: "ok", text: S.saved });
        setBaseSha(body.sha);
        // Reload so new photo ids and the waiting-for-approval list are current.
        setAdds([]);
        setReplaces({});
        setTimeout(() => window.location.reload(), 1200);
        setBase(values);
        setPromoBase(JSON.stringify(promos));
      } else {
        setNotice({ kind: "error", text: body.error ?? S.badRequest });
        setIssues(body.issues ?? []);
        const first = (body.issues ?? []).find((i: Issue) => i.fieldId && fieldsById.has(i.fieldId));
        if (first) {
          const f = fieldsById.get(first.fieldId)!;
          setTab(f.section);
          setQuery("");
        }
      }
    } catch {
      setNotice({ kind: "error", text: S.badRequest });
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await fetch("/api/portal/logout/", { method: "POST", headers: { "x-portal": "1" } });
    window.location.reload();
  }

  async function pickPhoto(file: File | undefined, then: (u: Upload) => void) {
    if (!file) return;
    setPhotoError(null);
    try {
      then(await prepPhoto(file));
    } catch (e: any) {
      setPhotoError(e?.message ?? S.photoUnreadable);
    }
  }

  /* -------------------------------------------------------- views */

  const q = query.trim().toLowerCase();
  const visibleText = data.fields.filter((f) => f.section !== "photos" && (q ? `${f.label} ${values[f.id] ?? ""}`.toLowerCase().includes(q) : f.section === tab));
  const groups = visibleText.reduce<Record<string, Field[]>>((acc, f) => {
    const g = q ? `${sections.find((s) => s.id === f.section)?.label ?? f.section}: ${f.group}` : f.group;
    (acc[g] ??= []).push(f);
    return acc;
  }, {});

  const gallery: GalleryItem[] = data.gallery;
  const photoSrc = (id: string | null) => {
    if (!id) return undefined;
    const g = gallery.find((x) => x.id === id);
    return g ? replaces[g.id]?.preview ?? g.src : undefined;
  };
  const slotFields = data.fields.filter((f) => f.section === "photos" && f.group === "slots");
  const stripGroups = data.fields
    .filter((f) => f.group.startsWith("list:"))
    .reduce<Record<string, Field[]>>((acc, f) => ((acc[f.group] ??= []).push(f), acc), {});
  const galleryFields = (id: string) => data.fields.filter((f) => f.group === `photo:${id}`);

  const today = new Date().toLocaleDateString("en-CA");
  const tabs = [
    ...(data.review ? [{ id: "review", label: `${owner ? S.tabReview : S.tabWaiting}${waiting ? ` (${waiting})` : ""}` }] : []),
    ...sections,
    { id: "photos", label: S.tabPhotos },
    { id: "promos", label: S.tabPromos },
  ];

  return (
    <div style={themeStyle(theme)} className="min-h-screen bg-[var(--p-subtle)] pb-28 text-[var(--p-ink)]">
      <header className="border-b border-[var(--p-line)] bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div>
            <p className="text-sm font-semibold text-[var(--p-ink)]/60">{siteName}</p>
            <h1 className="text-xl font-extrabold">{S.title}</h1>
          </div>
          <div className="flex items-center gap-4 text-sm font-semibold">
            <a href="/" target="_blank" rel="noreferrer" className="underline">
              {S.viewSite}
            </a>
            <button type="button" onClick={logout} className="underline">
              {S.signOut}
            </button>
          </div>
        </div>
        <div className={`px-4 py-2 text-center text-sm ${ro ? "bg-amber-100" : "bg-[var(--p-subtle)]"}`}>
          {ro ? (
            <span>
              <strong>{S.readOnly}.</strong> {data.saveBlockedReason}
            </span>
          ) : (
            <span>
              {owner ? S.ownerBanner : S.editingBranch}{" "}
              {data.approvalOff && owner && <strong>{S.approvalOff}</strong>}
              {waiting > 0 && tab !== "review" && (
                <>
                  <strong>{S.waitingBanner(waiting)}</strong>{" "}
                  <button type="button" className="font-semibold underline" onClick={() => setTab("review")}>
                    {S.seeIt}
                  </button>
                </>
              )}
            </span>
          )}
        </div>
      </header>

      <div className="mx-auto grid max-w-6xl gap-6 px-4 py-6 md:grid-cols-[220px_1fr]">
        <nav className="flex gap-1 overflow-x-auto md:flex-col" aria-label={S.title}>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                setQuery("");
              }}
              className={`whitespace-nowrap px-3 py-2 text-left text-sm font-semibold ${tab === t.id && !q ? "bg-[var(--p-ink)] text-white" : "bg-white hover:bg-white/70"}`}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="min-w-0">
          <div className="mb-5">
            <label htmlFor="portal-search" className="text-sm font-semibold">
              {S.search}
            </label>
            <input
              id="portal-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={S.searchPlaceholder}
              className="mt-1 min-h-11 w-full border border-[var(--p-line)] bg-white px-3"
            />
          </div>

          {loose.length > 0 && (
            <div role="alert" className="mb-5 border-l-4 border-red-600 bg-white p-3 text-sm">
              {loose.map((i, n) => (
                <p key={n} className="font-semibold text-red-700">
                  {i.message}
                </p>
              ))}
            </div>
          )}

          {!q && tab === "review" && data.review && <ReviewPanel review={data.review} owner={owner} />}

          {/* ------------------------------------------------ text sections */}
          {(q || (tab !== "photos" && tab !== "promos" && tab !== "review")) && (
            <div className="grid gap-5">
              {Object.keys(groups).length === 0 && <p className="text-[var(--p-ink)]/60">{S.noMatches}</p>}
              {Object.entries(groups).map(([g, fs]) => (
                <section key={g} className="bg-white p-4">
                  <h2 className="mb-3 text-base font-extrabold">{g}</h2>
                  <div className="grid gap-4">
                    {fs.map((f) => (
                      <FieldBox
                        key={f.id}
                        f={{ ...f, value: base[f.id] }}
                        value={values[f.id]}
                        issue={issueFor(f.id)}
                        disabled={ro}
                        onChange={(v) => setVal(f.id, v)}
                        onRevert={() => setVal(f.id, base[f.id])}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}

          {/* ------------------------------------------------ photos */}
          {!q && tab === "photos" && (
            <div className="grid gap-6">
              {photoError && (
                <p role="alert" className="font-semibold text-red-700">
                  {photoError}
                </p>
              )}

              <section className="bg-white p-4">
                <h2 className="mb-3 text-base font-extrabold">{S.photoSlots}</h2>
                <div className="grid gap-4 sm:grid-cols-2">
                  {slotFields.map((f) => (
                    <div key={f.id} className={`border-l-4 pl-3 ${issueFor(f.id) ? "border-red-600" : values[f.id] !== base[f.id] ? "border-[var(--p-accent)]" : "border-transparent"}`}>
                      <label className="text-sm font-semibold" htmlFor={`s-${f.id}`}>
                        {f.label}
                      </label>
                      <Thumb src={photoSrc(values[f.id])} alt="" className="mt-1 aspect-[4/3] w-full" />
                      <select
                        id={`s-${f.id}`}
                        disabled={ro}
                        value={values[f.id] ?? ""}
                        onChange={(e) => setVal(f.id, e.target.value || null)}
                        className="mt-1 min-h-10 w-full border border-[var(--p-line)] bg-white px-2"
                      >
                        {f.nullable && <option value="">{S.none}</option>}
                        {gallery.map((g) => (
                          <option key={g.id} value={g.id} disabled={!g.show}>
                            {g.alt.slice(0, 70)}
                          </option>
                        ))}
                      </select>
                      {issueFor(f.id) && <p className="mt-1 text-sm font-semibold text-red-700">{issueFor(f.id)}</p>}
                    </div>
                  ))}
                </div>
              </section>

              {Object.keys(stripGroups).length > 0 && (
                <section className="bg-white p-4">
                  <h2 className="mb-3 text-base font-extrabold">{S.photoStrip}</h2>
                  <div className="grid gap-4 sm:grid-cols-3">
                    {Object.entries(stripGroups).map(([g, fs]) => {
                      const pick = fs.find((f) => f.kind === "photo")!;
                      const tag = fs.find((f) => f.kind === "text");
                      return (
                        <div key={g} className="grid gap-1">
                          <Thumb src={photoSrc(values[pick.id])} alt="" className="aspect-[4/3] w-full" />
                          <select
                            aria-label={pick.label}
                            disabled={ro}
                            value={values[pick.id] ?? ""}
                            onChange={(e) => setVal(pick.id, e.target.value)}
                            className="min-h-10 w-full border border-[var(--p-line)] bg-white px-2 text-sm"
                          >
                            {gallery.map((x) => (
                              <option key={x.id} value={x.id} disabled={!x.show}>
                                {x.alt.slice(0, 60)}
                              </option>
                            ))}
                          </select>
                          {tag && (
                            <input
                              aria-label={tag.label}
                              disabled={ro}
                              value={values[tag.id] ?? ""}
                              onChange={(e) => setVal(tag.id, e.target.value)}
                              className="min-h-10 w-full border border-[var(--p-line)] px-2 text-sm"
                            />
                          )}
                          {(issueFor(pick.id) || (tag && issueFor(tag.id))) && (
                            <p className="text-sm font-semibold text-red-700">{issueFor(pick.id) ?? issueFor(tag!.id)}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              <section className="bg-white p-4">
                <h2 className="text-base font-extrabold">{S.gallery}</h2>
                <p className="mb-4 text-sm text-[var(--p-ink)]/60">{S.galleryHelp}</p>
                <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                  {gallery.map((g) => {
                    const fs = galleryFields(g.id);
                    const show = fs.find((f) => f.kind === "toggle");
                    const kind = fs.find((f) => f.kind === "choice");
                    const words = fs.filter((f) => f.kind === "text" || f.kind === "longtext");
                    const hidden = show && values[show.id] === false;
                    return (
                      <div key={g.id} className={`grid content-start gap-2 border border-[var(--p-line)] p-3 ${hidden ? "opacity-60" : ""}`}>
                        <Thumb src={replaces[g.id]?.preview ?? g.src} alt={g.alt} className="aspect-[4/3] w-full" />
                        {replaces[g.id] && <p className="text-xs font-semibold">{S.replacing}</p>}
                        <label className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold underline">
                          {S.replace}
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            className="sr-only"
                            disabled={ro}
                            onChange={(e) => pickPhoto(e.target.files?.[0], (u) => setReplaces((r) => ({ ...r, [g.id]: u })))}
                          />
                        </label>
                        {show && (
                          <label className="flex items-center gap-2 text-sm font-semibold">
                            <input type="checkbox" disabled={ro} checked={!!values[show.id]} onChange={(e) => setVal(show.id, e.target.checked)} className="h-5 w-5" />
                            {S.show}
                          </label>
                        )}
                        {kind && (
                          <label className="grid gap-1 text-sm font-semibold">
                            {kind.label}
                            <select disabled={ro} value={values[kind.id]} onChange={(e) => setVal(kind.id, e.target.value)} className="min-h-10 border border-[var(--p-line)] bg-white px-2 font-normal">
                              {kind.options!.map((o) => (
                                <option key={o}>{o}</option>
                              ))}
                            </select>
                          </label>
                        )}
                        {words.map((f) => (
                          <FieldBox key={f.id} f={{ ...f, value: base[f.id] }} value={values[f.id]} issue={issueFor(f.id)} disabled={ro} onChange={(v) => setVal(f.id, v)} onRevert={() => setVal(f.id, base[f.id])} />
                        ))}
                        {show && issueFor(show.id) && <p className="text-sm font-semibold text-red-700">{issueFor(show.id)}</p>}
                      </div>
                    );
                  })}

                  {adds.map((a, i) => (
                    <div key={a.upload.key} className="grid content-start gap-2 border-2 border-dashed border-[var(--p-accent)] p-3">
                      <Thumb src={a.upload.preview} alt={a.alt} className="aspect-[4/3] w-full" />
                      <p className="text-xs font-semibold">{S.newPhoto}</p>
                      <p className="text-sm">{a.alt}</p>
                      <button type="button" className="justify-self-start text-sm font-semibold underline" onClick={() => setAdds((x) => x.filter((_, j) => j !== i))}>
                        {S.remove}
                      </button>
                    </div>
                  ))}

                  {!ro && (
                    <div className="grid content-start gap-2 border-2 border-dashed border-[var(--p-line)] p-3">
                      <p className="font-extrabold">{S.addPhoto}</p>
                      <p className="text-xs text-[var(--p-ink)]/60">{S.addPhotoHelp}</p>
                      {draft ? (
                        <>
                          <Thumb src={draft.upload.preview} alt="" className="aspect-[4/3] w-full" />
                          <label className="grid gap-1 text-sm font-semibold">
                            {S.describe}
                            <textarea rows={2} value={draft.alt} onChange={(e) => setDraft({ ...draft, alt: e.target.value })} className="border border-[var(--p-line)] p-2 font-normal" />
                            <span className="text-xs font-normal text-[var(--p-ink)]/55">{S.describeHelp}</span>
                          </label>
                          {photoCaptions && (
                            <label className="grid gap-1 text-sm font-semibold">
                              {S.caption}
                              <input value={draft.caption} onChange={(e) => setDraft({ ...draft, caption: e.target.value })} className="min-h-10 border border-[var(--p-line)] px-2 font-normal" />
                            </label>
                          )}
                          {photoTypes.length > 0 && (
                            <label className="grid gap-1 text-sm font-semibold">
                              {photoTypeLabel}
                              <select value={draft.type ?? ""} onChange={(e) => setDraft({ ...draft, type: e.target.value })} className="min-h-10 border border-[var(--p-line)] bg-white px-2 font-normal">
                                {photoTypes.map((t) => (
                                  <option key={t}>{t}</option>
                                ))}
                              </select>
                            </label>
                          )}
                          <div className="flex gap-3">
                            <button
                              type="button"
                              disabled={draft.alt.trim().length < 5}
                              onClick={() => {
                                setAdds((x) => [...x, draft]);
                                setDraft(null);
                              }}
                              className="min-h-10 bg-[var(--p-ink)] px-3 text-sm font-bold text-white disabled:opacity-40"
                            >
                              {S.addIt}
                            </button>
                            <button type="button" onClick={() => setDraft(null)} className="text-sm font-semibold underline">
                              {S.remove}
                            </button>
                          </div>
                        </>
                      ) : (
                        <label className="inline-flex min-h-11 cursor-pointer items-center justify-center bg-[var(--p-ink)] px-3 text-sm font-bold text-white">
                          {S.choosePhoto}
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            className="sr-only"
                            onChange={(e) => pickPhoto(e.target.files?.[0], (u) => setDraft({ upload: u, alt: "", caption: "", type: photoTypes[0] ?? null }))}
                          />
                        </label>
                      )}
                    </div>
                  )}
                </div>
              </section>
            </div>
          )}

          {/* ------------------------------------------------ promos */}
          {!q && tab === "promos" && (
            <div className="grid gap-5">
              <p className="text-sm text-[var(--p-ink)]/70">{S.promosHelp}</p>
              {promos.length === 0 && <p className="text-[var(--p-ink)]/60">{S.noPromos}</p>}
              {promos.map((p, i) => {
                const up = (patch: Partial<Promo>) => setPromos((all) => all.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                // Same rule as the site's banner: the first live promo shows, the rest wait.
                const firstLive = promos.find((x) => promoLive(x, today))?.id;
                const live = promoLive(p, today);
                const status = !live ? S.promoNotLive : firstLive === p.id ? S.promoLiveNow : S.promoWaiting;
                return (
                  <section key={p.id} className="grid gap-3 bg-white p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="flex items-center gap-2 font-semibold">
                        <input type="checkbox" disabled={ro} checked={p.active} onChange={(e) => up({ active: e.target.checked })} className="h-5 w-5" />
                        {S.promoOn}
                      </label>
                      <span className={`text-xs font-bold uppercase ${status === S.promoLiveNow ? "text-green-700" : "text-[var(--p-ink)]/50"}`}>{status}</span>
                    </div>
                    <label className="grid gap-1 text-sm font-semibold">
                      {S.promoHeadline}
                      <input disabled={ro} value={p.headline} onChange={(e) => up({ headline: e.target.value })} className="min-h-10 border border-[var(--p-line)] px-2 font-normal" />
                    </label>
                    <label className="grid gap-1 text-sm font-semibold">
                      {S.promoBody}
                      <input disabled={ro} value={p.body ?? ""} onChange={(e) => up({ body: e.target.value || null })} className="min-h-10 border border-[var(--p-line)] px-2 font-normal" />
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="grid gap-1 text-sm font-semibold">
                        {S.promoButton}
                        <input
                          disabled={ro}
                          value={p.cta?.label ?? ""}
                          onChange={(e) => up({ cta: e.target.value ? { label: e.target.value, href: p.cta?.href ?? "/contact/" } : null })}
                          className="min-h-10 border border-[var(--p-line)] px-2 font-normal"
                        />
                      </label>
                      <label className="grid gap-1 text-sm font-semibold">
                        {S.promoLink}
                        <input
                          disabled={ro || !p.cta}
                          value={p.cta?.href ?? ""}
                          onChange={(e) => p.cta && up({ cta: { ...p.cta, href: e.target.value } })}
                          className="min-h-10 border border-[var(--p-line)] px-2 font-normal"
                        />
                        <span className="text-xs font-normal text-[var(--p-ink)]/55">{S.promoLinkHelp}</span>
                      </label>
                      <label className="grid gap-1 text-sm font-semibold">
                        {S.promoStarts}
                        <input type="date" disabled={ro} value={p.starts ?? ""} onChange={(e) => up({ starts: e.target.value || null })} className="min-h-10 border border-[var(--p-line)] px-2 font-normal" />
                      </label>
                      <label className="grid gap-1 text-sm font-semibold">
                        {S.promoEnds}
                        <input type="date" disabled={ro} value={p.ends ?? ""} onChange={(e) => up({ ends: e.target.value || null })} className="min-h-10 border border-[var(--p-line)] px-2 font-normal" />
                      </label>
                    </div>
                    <div>
                      <p className="text-xs font-bold uppercase text-[var(--p-ink)]/50">{S.promoPreview}</p>
                      <div className="mt-1 flex bg-[var(--p-ink)] text-white flex-wrap items-center justify-center gap-x-4 border-b-[3px] border-[var(--p-accent)] px-4 py-2.5 text-center text-sm">
                        <span className="font-semibold">{p.headline}</span>
                        {p.body && <span className="opacity-75">{p.body}</span>}
                        {p.cta && <span className="font-semibold underline">{p.cta.label}</span>}
                      </div>
                    </div>
                    {!ro && (
                      <button type="button" onClick={() => setPromos((all) => all.filter((_, j) => j !== i))} className="justify-self-start text-sm font-semibold text-red-700 underline">
                        {S.deletePromo}
                      </button>
                    )}
                  </section>
                );
              })}
              {!ro && (
                <button
                  type="button"
                  onClick={() => setPromos((all) => [...all, { id: slug("promo"), active: false, headline: "", body: null, cta: null, starts: null, ends: null }])}
                  className="justify-self-start min-h-11 bg-[var(--p-ink)] px-4 text-sm font-bold text-white"
                >
                  {S.addPromo}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ------------------------------------------------ save bar */}
      <div className="fixed inset-x-0 bottom-0 border-t border-[var(--p-line)] bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <p role="status" className={`text-sm font-semibold ${notice?.kind === "error" ? "text-red-700" : ""}`}>
            {notice ? notice.text : pending ? S.unsaved(pending) : S.allSaved}
          </p>
          <div className="flex items-center gap-4">
            {pending > 0 && (
              <button type="button" onClick={undoAll} disabled={busy} className="text-sm font-semibold underline">
                {S.undoAll}
              </button>
            )}
            <button
              type="button"
              onClick={save}
              disabled={ro || busy || pending === 0}
              className="min-h-11 bg-[var(--p-accent)] px-5 font-bold text-[var(--p-accent-ink)] disabled:opacity-40"
            >
              {busy ? S.saving : S.save}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
