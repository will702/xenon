import { Refused } from "./forge.ts";
import type { Token } from "./git.ts";
import type { Pull } from "./github.ts";
/**
 * The few GitLab calls a merge request needs, in the same shape as github.ts. The host is the
 * remote's own, which the runner's owner wrote in projects.json; the token must be for that host.
 */
type Raw = { iid: number; web_url: string; state: string; sha: string; merge_commit_sha: string | null; squash_commit_sha: string | null };
export function gitlab(token?: Token, send: typeof fetch = fetch) {
  const parts = (remote: string) => {
    const [, host, path] = /^https:\/\/([a-z0-9.-]+\.[a-z]{2,})\/([\w.-]+(?:\/[\w.-]+)+?)(?:\.git)?\/?$/.exec(remote) ?? [];
    if (!host || host === "github.com") throw Error("Merge requests need a https:// GitLab remote.");
    return { host, project: path, owner: path.split("/").slice(0, -1).join("/"), repo: path.split("/").pop()! };
  };
  async function call(remote: string, path: string, body?: object) {
    const { host, project } = parts(remote);
    if (token?.host !== host) throw Error("Set XENON_GIT_TOKEN for " + host + " first.");
    const res = await send(`https://${host}/api/v4/projects/${encodeURIComponent(project)}/${path}`, {
      method: body ? "POST" : "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
      headers: { "private-token": token.value, accept: "application/json", "content-type": "application/json", "user-agent": "xenon-runner" },
      body: body && JSON.stringify(body),
    });
    if (res.status >= 400 && res.status < 500) throw new Refused("GitLab answered " + res.status + ".");
    if (!res.ok) throw Error("GitLab answered " + res.status + ".");
    return res.json();
  }
  // GitLab says opened, merged or closed; the rest of Xenon speaks GitHub's open and closed.
  const read = (m: Raw): Pull => ({
    number: m.iid, url: m.web_url, state: m.state === "opened" ? "open" : "closed", head: m.sha,
    ...(m.state === "merged" && (m.merge_commit_sha || m.squash_commit_sha) ? { merged: (m.merge_commit_sha ?? m.squash_commit_sha)! } : {}),
  });
  return {
    parts,
    async find(remote: string, branch: string, into: string): Promise<Pull | undefined> {
      const query = new URLSearchParams({ source_branch: branch, target_branch: into, state: "all", order_by: "created_at" });
      const list = ((await call(remote, "merge_requests?" + query)) as Raw[]).map(read);
      return list.find((p) => p.state === "open") ?? list[0];
    },
    async open(remote: string, p: { branch: string; into: string; title: string; body: string }): Promise<Pull> {
      return read((await call(remote, "merge_requests", { source_branch: p.branch, target_branch: p.into, title: p.title, description: p.body })) as Raw);
    },
  };
}
