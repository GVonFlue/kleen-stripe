/**
 * The portal's only I/O: GitHub's REST API, with one token scoped to one repo.
 *
 * - A save is one commit through the Git Data API (blobs, tree, commit, move the
 *   branch), holding the JSON and any photos together, so Vercel builds once and
 *   a save never lands half-written. The branch move is not forced, so if anyone
 *   pushed in between, GitHub refuses it and the client is told to reload.
 * - Approval is GitHub's merge endpoint, merging the exact commit the owner saw.
 * - The preview link is read from the deployment Vercel reports to GitHub.
 */
import { createHash } from "node:crypto";

type Fetch = typeof fetch;

export class GitHubError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/**
 * api.github.com, except under `next dev` where PORTAL_GITHUB_API may point at a
 * local stand-in for end-to-end tests. Ignored in any production build, so a
 * misconfigured env can never send the token anywhere else.
 */
function apiBase(): string {
  const override = process.env.PORTAL_GITHUB_API;
  if (override && process.env.NODE_ENV === "development" && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(override)) return override;
  return "https://api.github.com";
}

/** Git's blob sha for a text, the same as `git hash-object`. */
export function gitBlobSha(text: string | Buffer): string {
  const buf = typeof text === "string" ? Buffer.from(text, "utf8") : text;
  return createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

/** One version id for a set of files: changes when any of them changes. */
export function fingerprint(shas: Record<string, string>): string {
  const lines = Object.keys(shas).sort().map((p) => `${p} ${shas[p]}`);
  return createHash("sha1").update(lines.join("\n")).digest("hex");
}

export type Files = { texts: Record<string, string>; shas: Record<string, string>; commit: string };
export type Preview = { state: "ready" | "building" | "failed"; url: string | null };

export function makeGitHub(repo: string, token: string, f: Fetch = fetch) {
  async function call(path: string, init: RequestInit = {}, raw = false): Promise<any> {
    const res = await f(`${apiBase()}/repos/${repo}${path}`, {
      ...init,
      // Next.js memoizes identical GETs within one page render; the portal reads a
      // branch head, may create the branch, then reads it again, and must see the
      // second answer. A signal opts out (node_modules/next/dist/docs, fetch.md).
      signal: new AbortController().signal,
      headers: {
        accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      cache: "no-store",
    });
    if (raw && res.ok) return Buffer.from(await res.arrayBuffer());
    const text = await res.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { message: text.slice(0, 200) };
    }
    if (!res.ok) throw new GitHubError(`GitHub ${res.status} on ${path.split("?")[0]}: ${body?.message ?? ""}`, res.status);
    return body ?? {};
  }
  const enc = (s: string) => encodeURIComponent(s);

  return {
    /** The branch's head commit, or null if the branch does not exist. */
    async head(branch: string): Promise<string | null> {
      try {
        return (await call(`/git/ref/heads/${enc(branch)}`)).object.sha;
      } catch (e) {
        if (e instanceof GitHubError && e.status === 404) return null;
        throw e;
      }
    },

    /** The given files at a branch head, with their blob shas and the commit read. */
    async readFiles(branch: string, paths: string[]): Promise<Files> {
      const commit = await this.head(branch);
      if (!commit) throw new GitHubError(`Branch ${branch} does not exist`, 404);
      const c = await call(`/git/commits/${commit}`);
      const tree = await call(`/git/trees/${c.tree.sha}?recursive=1`);
      const shas: Record<string, string> = {};
      for (const p of paths) {
        const hit = (tree.tree as any[]).find((t) => t.path === p && t.type === "blob");
        if (!hit) throw new GitHubError(`${p} is not on ${branch}`, 404);
        shas[p] = hit.sha;
      }
      const texts: Record<string, string> = {};
      await Promise.all(
        paths.map(async (p) => {
          const blob = await call(`/git/blobs/${shas[p]}`);
          texts[p] = Buffer.from(blob.content, "base64").toString("utf8");
        }),
      );
      return { texts, shas, commit };
    },

    /** One file's bytes at a branch head, or null. For the photo preview route. */
    async readRaw(branch: string, path: string): Promise<Buffer | null> {
      try {
        return await call(`/contents/${path.split("/").map(enc).join("/")}?ref=${enc(branch)}`, {}, true);
      } catch (e) {
        if (e instanceof GitHubError && e.status === 404) return null;
        throw e;
      }
    },

    /** Writes files as one commit on top of `parent` and moves the branch, never forced. */
    async commit(branch: string, parent: string, files: { path: string; content: Buffer }[], message: string): Promise<string> {
      const p = await call(`/git/commits/${parent}`);
      const tree = [];
      for (const file of files) {
        const blob = await call("/git/blobs", { method: "POST", body: JSON.stringify({ content: file.content.toString("base64"), encoding: "base64" }) });
        tree.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
      }
      const t = await call("/git/trees", { method: "POST", body: JSON.stringify({ base_tree: p.tree.sha, tree }) });
      const c = await call("/git/commits", { method: "POST", body: JSON.stringify({ message, tree: t.sha, parents: [parent] }) });
      await call(`/git/refs/heads/${enc(branch)}`, { method: "PATCH", body: JSON.stringify({ sha: c.sha, force: false }) });
      return c.sha;
    },

    async createBranch(branch: string, sha: string): Promise<void> {
      await call("/git/refs", { method: "POST", body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }) });
    },

    /** Points a branch at a commit, discarding what was on it. Only used on the edits branch. */
    async resetBranch(branch: string, sha: string): Promise<void> {
      await call(`/git/refs/heads/${enc(branch)}`, { method: "PATCH", body: JSON.stringify({ sha, force: true }) });
    },

    /** How far `head` is ahead of and behind `base`. */
    async compare(base: string, head: string): Promise<{ ahead: number; behind: number }> {
      const c = await call(`/compare/${enc(base)}...${enc(head)}`);
      return { ahead: c.ahead_by ?? 0, behind: c.behind_by ?? 0 };
    },

    /** Merges `head` (branch or sha) into branch `base`. */
    async merge(base: string, head: string, message: string): Promise<{ result: "merged"; sha: string } | { result: "noop" } | { result: "conflict" }> {
      const res = await f(`${apiBase()}/repos/${repo}/merges`, {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
          "content-type": "application/json",
        },
        body: JSON.stringify({ base, head, commit_message: message }),
        cache: "no-store",
      });
      if (res.status === 204) return { result: "noop" };
      if (res.status === 409) return { result: "conflict" };
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new GitHubError(`GitHub ${res.status} on /merges: ${body?.message ?? ""}`, res.status);
      return { result: "merged", sha: body.sha };
    },

    /** The preview Vercel built for a commit, from the deployment it reports to GitHub. */
    async preview(sha: string): Promise<Preview | null> {
      const deployments = await call(`/deployments?sha=${sha}&per_page=5`);
      if (!Array.isArray(deployments) || deployments.length === 0) return null;
      const statuses = await call(`/deployments/${deployments[0].id}/statuses?per_page=5`);
      const s = Array.isArray(statuses) ? statuses[0] : null;
      if (!s) return { state: "building", url: null };
      const state = s.state === "success" ? "ready" : s.state === "failure" || s.state === "error" ? "failed" : "building";
      return { state, url: s.environment_url || s.target_url || null };
    },
  };
}

export type GitHub = ReturnType<typeof makeGitHub>;
