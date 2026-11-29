/**
 * Where a portal save is written. The rule that keeps the live site safe.
 *
 * The branch is PORTAL_BRANCH, else the branch Vercel built this deployment from
 * (VERCEL_GIT_COMMIT_REF). So the portal on a branch preview edits that preview.
 * The production branch (PORTAL_PRODUCTION_BRANCH, default "main") is refused
 * unless PORTAL_ALLOW_PRODUCTION=1 is set on purpose. With no branch at all (a
 * local dev server) saving is refused rather than guessed.
 */
type Env = Record<string, string | undefined>;

export type Target =
  | { ok: true; repo: string; branch: string; token: string }
  | { ok: false; reason: "no_token" | "no_repo" | "no_branch" | "production"; branch?: string; repo?: string };

export function resolveTarget(env: Env = process.env): Target {
  const repo =
    env.PORTAL_REPO ??
    (env.VERCEL_GIT_REPO_OWNER && env.VERCEL_GIT_REPO_SLUG ? `${env.VERCEL_GIT_REPO_OWNER}/${env.VERCEL_GIT_REPO_SLUG}` : undefined);
  const branch = env.PORTAL_BRANCH ?? env.VERCEL_GIT_COMMIT_REF;
  const production = env.PORTAL_PRODUCTION_BRANCH ?? "main";

  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, reason: "no_repo" };
  if (!branch) return { ok: false, reason: "no_branch", repo };
  if (branch === production && env.PORTAL_ALLOW_PRODUCTION !== "1") return { ok: false, reason: "production", branch, repo };
  if (!env.PORTAL_GITHUB_TOKEN) return { ok: false, reason: "no_token", branch, repo };
  return { ok: true, repo, branch, token: env.PORTAL_GITHUB_TOKEN };
}
