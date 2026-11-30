import type { CSSProperties } from "react";

/**
 * The portal's own colours, so it never depends on a site's CSS variable names
 * (every client site names them differently). Neutral by default; a site can set
 * its accent in content/portal.json `theme` so the editor feels like theirs.
 */
export type PortalTheme = { accent?: string; accentInk?: string };

export function themeStyle(theme: PortalTheme = {}): CSSProperties {
  return {
    "--p-ink": "#111418",
    "--p-subtle": "#f2f3f5",
    "--p-line": "#d5d8dd",
    "--p-accent": theme.accent ?? "#111418",
    "--p-accent-ink": theme.accentInk ?? "#ffffff",
    color: "#111418",
  } as CSSProperties;
}
