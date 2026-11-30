/**
 * An in-memory GitHub with the methods portal/github.ts exposes: branches, commits,
 * merges, a forced reset, deployments. Commit ids are 40-char hex like real ones.
 * Shared by every site's portal tests; no site values in here.
 */
import { createHash } from "node:crypto";
import { gitBlobSha, GitHubError, type GitHub, type Preview } from "../portal/github";

type Tree = Map<string, Buffer>;
type Commit = { tree: Tree; parents: string[]; message: string };

export class FakeGitHub {
  commits = new Map<string, Commit>();
  branches = new Map<string, string>();
  previews = new Map<string, Preview>();
  log: string[] = [];
  /** Set to make the next merge into this branch conflict. */
  conflictOn: string | null = null;
  private n = 0;

  constructor(files: Record<string, string | Buffer>, branch = "main") {
    const tree: Tree = new Map(Object.entries(files).map(([p, x]) => [p, Buffer.isBuffer(x) ? x : Buffer.from(x)]));
    this.branches.set(branch, this.add(tree, [], "initial"));
  }

  private add(tree: Tree, parents: string[], message: string): string {
    const id = createHash("sha1").update(`${++this.n}:${message}`).digest("hex");
    this.commits.set(id, { tree, parents, message });
    return id;
  }

  private ancestors(id: string): Set<string> {
    const seen = new Set<string>();
    const stack = [id];
    while (stack.length) {
      const c = stack.pop()!;
      if (seen.has(c)) continue;
      seen.add(c);
      stack.push(...this.commits.get(c)!.parents);
    }
    return seen;
  }

  tree(branch: string): Tree {
    return this.commits.get(this.branches.get(branch)!)!.tree;
  }

  text(branch: string, path: string): string {
    return this.tree(branch).get(path)!.toString("utf8");
  }

  /** A developer pushing straight to a branch. */
  push(branch: string, files: Record<string, string>, message = "dev push"): string {
    const tree = new Map(this.tree(branch));
    for (const [p, x] of Object.entries(files)) tree.set(p, Buffer.from(x));
    const id = this.add(tree, [this.branches.get(branch)!], message);
    this.branches.set(branch, id);
    return id;
  }

  api(): GitHub {
    const self = this;
    return {
      async head(branch) {
        self.log.push(`head ${branch}`);
        return self.branches.get(branch) ?? null;
      },
      async readFiles(branch, paths) {
        self.log.push(`read ${branch}`);
        const commit = self.branches.get(branch);
        if (!commit) throw new GitHubError(`Branch ${branch} does not exist`, 404);
        const tree = self.commits.get(commit)!.tree;
        const texts: Record<string, string> = {};
        const shas: Record<string, string> = {};
        for (const p of paths) {
          const b = tree.get(p);
          if (!b) throw new GitHubError(`${p} missing`, 404);
          texts[p] = b.toString("utf8");
          shas[p] = gitBlobSha(b);
        }
        return { texts, shas, commit };
      },
      async readRaw(branch, path) {
        return self.tree(branch).get(path) ?? null;
      },
      async commit(branch, parent, files, message) {
        self.log.push(`commit ${branch}`);
        if (self.branches.get(branch) !== parent) throw new GitHubError("Update is not a fast forward", 422);
        const tree = new Map(self.commits.get(parent)!.tree);
        for (const f of files) tree.set(f.path, f.content);
        const id = self.add(tree, [parent], message);
        self.branches.set(branch, id);
        return id;
      },
      async createBranch(branch, sha) {
        self.log.push(`create ${branch}`);
        if (self.branches.has(branch)) throw new GitHubError("Reference already exists", 422);
        self.branches.set(branch, sha);
      },
      async resetBranch(branch, sha) {
        self.log.push(`reset ${branch}`);
        self.branches.set(branch, sha);
      },
      async compare(base, head) {
        const b = self.ancestors(self.branches.get(base)!);
        const h = self.ancestors(self.branches.get(head)!);
        return { ahead: [...h].filter((x) => !b.has(x)).length, behind: [...b].filter((x) => !h.has(x)).length };
      },
      async merge(base, head, message) {
        self.log.push(`merge ${head.slice(0, 12)} -> ${base}`);
        const baseId = self.branches.get(base)!;
        const headId = self.branches.get(head) ?? head;
        if (!self.commits.has(headId)) throw new GitHubError("No such commit", 404);
        if (self.ancestors(baseId).has(headId)) return { result: "noop" };
        if (self.conflictOn === base) return { result: "conflict" };
        // Three-way merge by file: take whichever side changed a file since their common ancestor.
        const common = [...self.ancestors(headId)].find((c) => self.ancestors(baseId).has(c))!;
        const anc = self.commits.get(common)!.tree;
        const bt = self.commits.get(baseId)!.tree;
        const ht = self.commits.get(headId)!.tree;
        const tree: Tree = new Map(bt);
        for (const [p, buf] of ht) {
          const changedHead = !anc.get(p)?.equals(buf);
          const changedBase = !anc.get(p)?.equals(bt.get(p) ?? Buffer.alloc(0)) && bt.has(p);
          if (changedHead && changedBase && !bt.get(p)!.equals(buf)) return { result: "conflict" };
          if (changedHead) tree.set(p, buf);
        }
        const id = self.add(tree, [baseId, headId], message);
        self.branches.set(base, id);
        return { result: "merged", sha: id };
      },
      async preview(sha) {
        return self.previews.get(sha) ?? null;
      },
    };
  }
}
