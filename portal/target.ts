/**
 * Which branches the portal reads and writes. The rules that keep the live site safe.
 *
 * - Edits go to PORTAL_BRANCH, else the branch Vercel built this deployment from.
 *   That branch may never be the production branch (PORTAL_PRODUCTION_BRANCH,
 *   default "main") unless PORTAL_ALLOW_PRODUCTION=1 is set on purpose, which is
 *   the "client publishes directly" option and is off everywhere.
 * - Approval merges the edits branch into PORTAL_PUBLISH_BRANCH. Unset means
 *   approval is switched off; it has to be set deliberately, and it can never be
 *   the edits branch itself. In the go-live setup it is the production branch:
 *   that is the one write to live, and only an owner can make it.
 */
type Env = Record<string, string | undefined>;

export type Targets =
  | { ok: true; repo: string; token: string; edits: string; publish: string | null }
  | { ok: false; reason: "no_token" | "no_repo" | "no_branch" | "production"; repo?: string; edits?: string };

export function resolveTargets(env: Env = process.env): Targets {
  const repo =
    env.PORTAL_REPO ??
    (env.VERCEL_GIT_REPO_OWNER && env.VERCEL_GIT_REPO_SLUG ? `${env.VERCEL_GIT_REPO_OWNER}/${env.VERCEL_GIT_REPO_SLUG}` : undefined);
  const edits = env.PORTAL_BRANCH ?? env.VERCEL_GIT_COMMIT_REF;
  const production = env.PORTAL_PRODUCTION_BRANCH ?? "main";
  const branchOk = (b: string | undefined) => !!b && /^[\w./-]{1,100}$/.test(b) && !b.includes("..");

  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, reason: "no_repo" };
  if (!branchOk(edits)) return { ok: false, reason: "no_branch", repo };
  if (edits === production && env.PORTAL_ALLOW_PRODUCTION !== "1") return { ok: false, reason: "production", repo, edits };
  if (!env.PORTAL_GITHUB_TOKEN) return { ok: false, reason: "no_token", repo, edits };

  const publish = branchOk(env.PORTAL_PUBLISH_BRANCH) && env.PORTAL_PUBLISH_BRANCH !== edits ? env.PORTAL_PUBLISH_BRANCH! : null;
  return { ok: true, repo, token: env.PORTAL_GITHUB_TOKEN, edits: edits!, publish };
}
