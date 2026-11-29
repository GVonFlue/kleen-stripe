"use client";

import { useState } from "react";
import { S } from "../strings";

export default function PortalLogin({ siteName, closed = false }: { siteName: string; closed?: boolean }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/portal/login/", {
        method: "POST",
        headers: { "content-type": "application/json", "x-portal": "1" },
        body: JSON.stringify({ password }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.ok) window.location.reload();
      else setError(body.error ?? S.badRequest);
    } catch {
      setError(S.badRequest);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--subtle)] px-4">
      <div className="w-full max-w-sm border border-[var(--line)] bg-white p-7">
        <p className="text-sm font-semibold text-[var(--ink)]/60">{siteName}</p>
        <h1 className="mt-1 text-2xl font-extrabold text-[var(--ink)]">{closed ? S.title : S.loginHeading}</h1>
        {closed ? (
          <p className="mt-4 text-[var(--ink)]/80">{S.closed}</p>
        ) : (
          <form onSubmit={submit} className="mt-5 grid gap-3">
            <label className="text-sm font-semibold text-[var(--ink)]" htmlFor="portal-password">
              {S.passwordLabel}
            </label>
            <input
              id="portal-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="min-h-11 border border-[var(--line)] px-3 text-base"
            />
            {error && (
              <p role="alert" className="text-sm font-semibold text-red-700">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={busy}
              className="mt-1 min-h-11 bg-[var(--accent)] px-4 font-bold text-[var(--accent-ink)] disabled:opacity-60"
            >
              {busy ? S.signingIn : S.signIn}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
