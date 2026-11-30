"use client";

import { useEffect, useRef, useState } from "react";

/**
 * An image that falls back to the edits copy on GitHub when the built file is not
 * there yet (a photo saved a moment ago). The mount check matters: an image that
 * fails before React hydrates never fires onError, so without it the fallback
 * would silently never run on server-rendered pages.
 */
export default function FallbackImg({ src, alt, className, lazy = true }: { src: string; alt: string; className?: string; lazy?: boolean }) {
  const ref = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const canFallBack = !src.startsWith("data:") && !src.startsWith("blob:");
  const proxied = canFallBack && failed === src;

  useEffect(() => {
    const img = ref.current;
    if (img && canFallBack && img.complete && img.naturalWidth === 0) setFailed(src);
  }, [src, canFallBack]);

  // eslint-disable-next-line @next/next/no-img-element
  return (
    <img
      ref={ref}
      src={proxied ? `/api/portal/photo/?src=${encodeURIComponent(src)}` : src}
      alt={alt}
      loading={lazy ? "lazy" : undefined}
      onError={() => canFallBack && !proxied && setFailed(src)}
      className={className}
    />
  );
}
