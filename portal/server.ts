/**
 * Builds the portal's server dependencies from the environment. Shared by the
 * page and every route, so they can never disagree about where saves go.
 */
import { resolveTargets } from "./target";
import { makeGitHub } from "./github";
import { bundledFiles, portalConfig, siteRules } from "./site";
import type { Deps } from "./save";

/**
 * PORTAL_NOTIFY_WEBHOOK (optional): an https URL that gets a short JSON message
 * when a client saves, so an owner knows something is waiting. Works with a
 * Discord or Slack incoming webhook ("content" / "text"). Unset: no message.
 */
function notifier(portalUrl: string | null) {
  const url = process.env.PORTAL_NOTIFY_WEBHOOK;
  if (!url || !/^https:\/\//.test(url)) return undefined;
  return async (text: string) => {
    const line = portalUrl ? `${text} Review it: ${portalUrl}` : text;
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: line, text: line }),
    });
    if (!res.ok) throw new Error(`notify webhook answered ${res.status}`);
  };
}

export function makeDeps(portalUrl: string | null = null): Deps {
  const targets = resolveTargets();
  return {
    targets,
    cfg: portalConfig,
    rules: siteRules,
    gh: targets.ok ? makeGitHub(targets.repo, targets.token) : null,
    bundled: bundledFiles,
    notify: notifier(portalUrl),
  };
}
