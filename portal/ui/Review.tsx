"use client";

/**
 * What is waiting to go live. An owner sees every change between the live site
 * and the edited copy, the preview link, and approves or discards. A client sees
 * the same list, read only, so they know what is waiting.
 *
 * The approve request carries the edits commit this list was built from. If the
 * client saved again in the meantime the server refuses, so an owner can only
 * ever publish what is on their screen.
 */
import { useState } from "react";
import type { Review as ReviewData } from "../save";
import { S } from "../strings";
import FallbackImg from "./FallbackImg";

function Img({ src }: { src?: string }) {
  if (!src) return null;
  return <FallbackImg src={src} alt="" lazy={false} className="h-20 w-28 object-cover" />;
}

export default function ReviewPanel({ review, owner }: { review: ReviewData; owner: boolean }) {
  const [busy, setBusy] = useState<"approve" | "discard" | null>(null);
  const [askDiscard, setAskDiscard] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const n = review.changes.length;
  const p = review.preview;

  async function act(kind: "approve" | "discard") {
    setBusy(kind);
    setMessage(null);
    try {
      const res = await fetch(`/api/portal/${kind}/`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-portal": "1" },
        body: JSON.stringify({ editsCommit: review.editsCommit }),
      });
      const body = await res.json().catch(() => ({ ok: false, error: S.badRequest }));
      if (res.ok && body.ok) {
        setMessage({ kind: "ok", text: kind === "approve" ? S.published : S.discarded });
        setTimeout(() => window.location.reload(), 1500);
      } else {
        setMessage({ kind: "error", text: [body.error, ...(body.issues ?? []).map((i: any) => i.message)].filter(Boolean).join(" ") });
      }
    } catch {
      setMessage({ kind: "error", text: S.badRequest });
    } finally {
      setBusy(null);
      setAskDiscard(false);
    }
  }

  if (n === 0) {
    return (
      <section className="bg-white p-5">
        <h2 className="text-lg font-extrabold">{owner ? S.reviewTitle : S.waitingTitle}</h2>
        <p className="mt-2 text-[var(--p-ink)]/70">{S.nothingWaiting}</p>
        {message && <p className={`mt-3 font-semibold ${message.kind === "error" ? "text-red-700" : "text-green-700"}`}>{message.text}</p>}
      </section>
    );
  }

  return (
    <section className="grid gap-4">
      <div className="bg-white p-5">
        <h2 className="text-lg font-extrabold">{owner ? S.reviewTitle : S.waitingTitle}</h2>
        <p className="mt-1 text-[var(--p-ink)]/70">{S.waitingCount(n)} {owner ? S.reviewHelpOwner : S.reviewHelpClient}</p>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          {p?.url ? (
            <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center bg-[var(--p-ink)] px-4 font-bold text-white">
              {S.openPreview}
            </a>
          ) : null}
          <span className="text-sm font-semibold text-[var(--p-ink)]/70">
            {p?.state === "ready" ? S.previewReady : p?.state === "failed" ? S.previewFailed : S.previewBuilding}
          </span>
        </div>

        {owner && (
          <div className="mt-5 flex flex-wrap items-center gap-4 border-t border-[var(--p-line)] pt-4">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => act("approve")}
              className="min-h-11 bg-[var(--p-accent)] px-5 font-bold text-[var(--p-accent-ink)] disabled:opacity-50"
            >
              {busy === "approve" ? S.publishing : S.approve(n)}
            </button>
            {askDiscard ? (
              <span className="flex flex-wrap items-center gap-3 text-sm">
                <span className="font-semibold">{S.discardConfirm(n)}</span>
                <button type="button" disabled={busy !== null} onClick={() => act("discard")} className="min-h-10 bg-red-700 px-3 font-bold text-white">
                  {S.discardYes}
                </button>
                <button type="button" onClick={() => setAskDiscard(false)} className="font-semibold underline">
                  {S.discardNo}
                </button>
              </span>
            ) : (
              <button type="button" disabled={busy !== null} onClick={() => setAskDiscard(true)} className="text-sm font-semibold text-red-700 underline">
                {S.discard}
              </button>
            )}
          </div>
        )}
        {message && (
          <p role="status" className={`mt-3 font-semibold ${message.kind === "error" ? "text-red-700" : "text-green-700"}`}>
            {message.text}
          </p>
        )}
      </div>

      <ol className="grid gap-3">
        {review.changes.map((c, i) => (
          <li key={i} className="bg-white p-4">
            <p className="text-sm font-extrabold">{c.label}</p>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              <div>
                <p className="text-xs font-bold uppercase text-[var(--p-ink)]/50">{S.live}</p>
                <Img src={c.photo?.before} />
                <p className="whitespace-pre-line text-sm text-[var(--p-ink)]/70 line-through decoration-red-700/50">{c.before ?? S.empty}</p>
              </div>
              <div>
                <p className="text-xs font-bold uppercase text-[var(--p-ink)]/50">{S.afterApproval}</p>
                <Img src={c.photo?.after} />
                <p className="whitespace-pre-line text-sm">{c.after ?? S.empty}</p>
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
