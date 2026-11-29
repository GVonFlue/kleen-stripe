/**
 * The portal's only I/O: read the content file from GitHub, and write a save as
 * one commit through the Git Data API (blobs, tree, commit, move the branch).
 *
 * One commit per save, holding the JSON and any photos together, so Vercel
 * builds once and a save can never land half-written. Moving the branch is a
 * non-forced update, so if anyone pushed in between, GitHub refuses it and the
 * client is told to reload instead of overwriting that push.
 */
type Fetch = typeof fetch;

export type RepoRef = { repo: string; branch: string; token: string };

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

async function gh(f: Fetch, ref: RepoRef, path: string, init: RequestInit = {}): Promise<any> {
  const res = await f(`${apiBase()}/repos/${ref.repo}${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${ref.token}`,
      "x-github-api-version": "2022-11-28",
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
    cache: "no-store",
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new GitHubError(`GitHub ${res.status} on ${path}: ${body?.message ?? text.slice(0, 200)}`, res.status);
  return body;
}

/** The content file at the branch head, with the blob sha a save must start from. */
export async function readFile(ref: RepoRef, filePath: string, f: Fetch = fetch): Promise<{ text: string; sha: string }> {
  const body = await gh(f, ref, `/contents/${filePath.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref.branch)}`);
  if (body.encoding !== "base64" || typeof body.content !== "string") {
    // Over 1 MB the contents API omits the body; fetch the blob instead.
    const blob = await gh(f, ref, `/git/blobs/${body.sha}`);
    return { text: Buffer.from(blob.content, "base64").toString("utf8"), sha: body.sha };
  }
  return { text: Buffer.from(body.content, "base64").toString("utf8"), sha: body.sha };
}

export type FileWrite = { path: string; content: Buffer };

export async function commitFiles(
  ref: RepoRef,
  files: FileWrite[],
  message: string,
  f: Fetch = fetch,
): Promise<{ commitSha: string; commitUrl: string }> {
  const head = await gh(f, ref, `/git/ref/heads/${encodeURIComponent(ref.branch)}`);
  const parentSha: string = head.object.sha;
  const parent = await gh(f, ref, `/git/commits/${parentSha}`);

  const tree = [];
  for (const file of files) {
    const blob = await gh(f, ref, "/git/blobs", {
      method: "POST",
      body: JSON.stringify({ content: file.content.toString("base64"), encoding: "base64" }),
    });
    tree.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
  }
  const newTree = await gh(f, ref, "/git/trees", {
    method: "POST",
    body: JSON.stringify({ base_tree: parent.tree.sha, tree }),
  });
  const commit = await gh(f, ref, "/git/commits", {
    method: "POST",
    body: JSON.stringify({ message, tree: newTree.sha, parents: [parentSha] }),
  });
  await gh(f, ref, `/git/refs/heads/${encodeURIComponent(ref.branch)}`, {
    method: "PATCH",
    body: JSON.stringify({ sha: commit.sha, force: false }),
  });
  return { commitSha: commit.sha, commitUrl: commit.html_url ?? `https://github.com/${ref.repo}/commit/${commit.sha}` };
}

/** Git's blob sha for a text, so a save can name the version it started from. */
export async function gitBlobSha(text: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  const buf = Buffer.from(text, "utf8");
  return createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}
