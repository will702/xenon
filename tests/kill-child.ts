/** A runner as its own process, so a test can kill it with SIGKILL. node tests/kill-child.ts <config.json> */
import { readFileSync } from "node:fs";
import { project } from "../packages/runner/session.ts";
import { supervisor, type Call } from "../packages/runner/supervisor.ts";
const cfg = JSON.parse(readFileSync(process.argv[2], "utf8"));
const call: Call = async (step, body) => {
  const res = await fetch(cfg.server + "/api/runner/" + step, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + cfg.me.key },
    body: JSON.stringify(body),
  });
  const out = (await res.json()) as { error?: string };
  if (!res.ok) throw Error(out.error);
  return out;
};
// GitHub as a test stands in for it, over HTTP, so the process really waits on the network.
const github = async (method: string, body?: object) =>
  (await fetch(cfg.github + "/pulls", { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) })).json();
const hub = {
  parts: () => ({ owner: "o", repo: "r" }),
  find: async () => (await github("GET")) ?? undefined,
  open: async (_: string, p: object) => github("POST", p),
};
const projects = Object.fromEntries(Object.entries(cfg.projects).map(([k, v]) => [k, project.parse(v)]));
const boss = supervisor({ me: cfg.me, call, home: cfg.home, projects, hub: hub as never, log: (l) => console.log(l) });
if (cfg.mode === "recover") await boss.recover();
else await boss.once();
console.log("DONE");
