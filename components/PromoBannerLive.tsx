"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { promoLive } from "@/lib/promo";

type Promo = {
  id: string;
  active: boolean;
  headline: string;
  body: string | null;
  cta: { label: string; href: string } | null;
  starts: string | null;
  ends: string | null;
};

/** The visitor's own calendar day, YYYY-MM-DD. en-CA formats as ISO. */
function today(): string {
  return new Date().toLocaleDateString("en-CA");
}

export default function PromoBannerLive({ promos, initialId }: { promos: Promo[]; initialId: string | null }) {
  const [id, setId] = useState(initialId);

  useEffect(() => {
    const day = today();
    setId(promos.find((p) => promoLive(p, day))?.id ?? null);
  }, [promos]);

  const promo = promos.find((p) => p.id === id);
  if (!promo) return null;

  const internal = promo.cta?.href.startsWith("/");
  return (
    <aside className="on-asphalt border-b-[3px] border-[var(--accent)]" data-promo={promo.id}>
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-2.5 text-center text-sm">
        <p className="font-semibold">{promo.headline}</p>
        {promo.body && <p className="text-[var(--ink)]/75">{promo.body}</p>}
        {promo.cta &&
          (internal ? (
            <Link href={promo.cta.href} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
              {promo.cta.label}
            </Link>
          ) : (
            <a href={promo.cta.href} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
              {promo.cta.label}
            </a>
          ))}
      </div>
    </aside>
  );
}
