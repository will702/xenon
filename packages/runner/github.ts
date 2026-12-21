import { Refused } from "./forge.ts";
import type { Token } from "./git.ts";
/** The few GitHub calls a pull request needs. Only github.com, only with its own token. */
export type Pull = { number: number; url: string; state: string; head: string; merged?: string };
type Raw = { number: number; html_url: string; state: string; head: { sha: string }; merged_at: string | null; merge_commit_sha: string | null };
export type Hub = ReturnType<typeof github>;
export function github(token?: Token, send: typeof fetch = fetch) {
  const parts = (remote: string) => {
    const [, owner, repo] = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote) ?? [];
    if (!owner) throw Error("Pull requests need a https://github.com/ remote.");
    return { owner, repo };
  };
  async function call(path: string, body?: object) {
    if (token?.host !== "github.com") throw Error("Set XENON_GIT_TOKEN for github.com first.");
    const res = await send("https://api.github.com/repos/" + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        authorization: "Bearer " + token.value,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "xenon-runner",
      },
      body: body && JSON.stringify(body),
    });
    if (res.status >= 400 && res.status < 500) throw new Refused("GitHub answered " + res.status + ".");
    if (!res.ok) throw Error("GitHub answered " + res.status + ".");
    return res.json();
  }
  const read = (p: Raw): Pull => ({
    number: p.number, url: p.html_url, state: p.state, head: p.head.sha,
    ...(p.merged_at && p.merge_commit_sha ? { merged: p.merge_commit_sha } : {}),
  });
  return {
    parts,
    async find(remote: string, branch: string, into: string): Promise<Pull | undefined> {
      const { owner, repo } = parts(remote);
      const query = new URLSearchParams({ head: owner + ":" + branch, base: into, state: "all" });
      const list = ((await call(`${owner}/${repo}/pulls?${query}`)) as Raw[]).map(read);
      // A closed one was turned down; a merged one is history.
      return list.find((p) => p.state === "open") ?? list[0];
    },
    async open(remote: string, p: { branch: string; into: string; title: string; body: string }): Promise<Pull> {
      const { owner, repo } = parts(remote);
      return read(
        (await call(`${owner}/${repo}/pulls`, { title: p.title, head: p.branch, base: p.into, body: p.body })) as Raw,
      );
    },
  };
}
