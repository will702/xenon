import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { approvalChallenge, approvalText, readApproval, type Approval } from "../jobs/approval.ts";
import { sha256 } from "../shared/seal.ts";
import type { Step } from "../jobs/index.ts";
import { connectors } from "../connectors/index.ts";
import { z } from "zod";
import { gate, gateFor } from "../policy/index.ts";
import type { Fix } from "../agent/fix.ts";
import { github, type Hub, type Pull } from "./github.ts";
import { gitlab } from "./gitlab.ts";
import { Refused } from "./forge.ts";
import { isTest } from "./guard.ts";
import { pullText, type Record } from "./pull.ts";
import { openRepo, remote, type Repo, type Token, type Work } from "./git.ts";
import { repoUrl } from "./repo-url.ts";
import { scanWork } from "./scan.ts";
import type { Project } from "./session.ts";
import { mostProbes, probe, probeId } from "./probe.ts";
import { access, infraPlan, isInfra, planning, readInfra, type Target } from "./infra.ts";
import { readCharter, type Charter } from "./charter.ts";
import { busy, type openSandbox } from "./sandbox.ts";
import { present, type Name } from "./belt.ts";
import { present as serversHere, type Server } from "./servers.ts";
import { openEngagement, type Engagement } from "./engage.ts";
import { artex, nothing, reach, save as saveArtex, type Ask, type Came } from "./artex.ts";
import { handed, pentest, type Pentest } from "../agent/engage.ts";
import { toSarif, type Run } from "../reports/scans.ts";
import { engine } from "./config.ts";
import { clip } from "../reports/sarif.ts";
import type { Engine } from "../providers/types.ts";
import { inspect, owned, Stopped, visitor, type Answer, type Door, type Result } from "./site.ts";
/**
 * The trusted half. It holds the credentials and decides for itself: the server may
 * ask for anything, but only a passkey known since pairing can make it happen.
 */
export type Identity = {
  id: string;
  key: string;
  user: string;
  space: string;
  rp: string;
  origin: string;
  passkeys: { id: string; key: string }[];
};
export type Call = (step: string, body: object) => Promise<any>;
export type Signed = { text: string; response: { id: string } };
const none = "0".repeat(40);
export type Push = { remote: string; branch: string; commit: string; expected: string; from: string };
type Site = { token: string; enabled: number; checked: number | null };
type Landed = { id: string; finding: string; repository: string; merged: string; deployed: number };
const release = z.object({ commit: z.string().regex(/^[0-9a-f]{40}$/), digest: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional() });
class Unclear extends Error {}
const probePlan = z.strictObject({ host: z.string(), finding: probeId, probe: probe.nullable() });
/** Files that a build service, an install or an editor may run without being asked. */
const runs =
  /(^|\/)(\.github|\.gitlab|\.circleci|\.buildkite|\.husky|\.githooks|\.vscode|\.devcontainer)\/|(^|\/)(\.gitlab-ci\.yml|Jenkinsfile|azure-pipelines\.yml|\.gitmodules|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|\.envrc|\.pre-commit-config\.yaml|lefthook\.ya?ml|package\.json|setup\.py|conftest\.py|build\.rs|Makefile|Dockerfile)$/i;
const most = 200;
const fresh = "nothing, the branch is new";
/** The whole push, in the words the person approves and the passkey signs. */
type Pr = { into: string; title: string; body: string; note: string };
async function pushPlan(repo: Repo, p: Push, pr?: Pr) {
  const changes = await repo.changes(p.from, p.commit);
  if (changes.length > most) throw Error("That push changes more than " + most + " files, too many to review here.");
  const line = ([kind, path]: readonly [string, string]) =>
    "  " + kind + " " + (/^[\x21-\x7e ]+$/.test(path) ? path : JSON.stringify(path));
  const risky = changes.filter(([, path]) => runs.test(path));
  return [
    pr ? "Push one branch and open a pull request" : "Push one branch",
    "Remote: " + p.remote,
    "Branch: " + p.branch,
    "Commit: " + p.commit,
    "Replaces: " + (p.expected === none ? fresh : p.expected),
    "Compared with: " + p.from,
    ...(risky.length ? ["", "CAREFUL. These can run code by themselves:", ...risky.map(line)] : []),
    "",
    "Files changed: " + changes.length,
    ...changes.map(line),
    ...(pr
      ? ["", "Pull request into: " + pr.into, "Title: " + pr.title, pr.note, "Description SHA-256: " + (await sha256(pr.body))]
      : []),
  ].join("\n");
}
/** Only the fields. `push` writes the plan again from its own copy and compares. */
function readPlan(plan: string): Push {
  const [remote, branch, commit, replaces, from] = plan.split("\n").slice(1, 6).map((l) => l.slice(l.indexOf(": ") + 2));
  const expected = replaces === fresh ? none : replaces;
  if (![commit, expected, from].every((c) => /^[0-9a-f]{40}$/.test(c ?? "")))
    throw Error("This runner does not understand that plan.");
  return { remote, branch, commit, expected, from };
}
/** True only for a signature by a pinned passkey over exactly `wanted`. */
export async function approved(me: Identity, given: Signed, wanted: Omit<Approval, "id" | "expires">, now = Date.now()) {
  const a = readApproval(given.text);
  if (approvalText({ ...wanted, id: a.id, expires: a.expires }) !== given.text) return;
  if (typeof a.id !== "string" || !Number.isSafeInteger(a.expires) || a.expires <= now) return;
  const known = me.passkeys.find((k) => k.id === given.response.id);
  if (!known) return;
  const { verified } = await verifyAuthenticationResponse({
    response: given.response as never,
    expectedChallenge: await approvalChallenge(given.text),
    expectedOrigin: me.origin,
    expectedRPID: me.rp,
    requireUserVerification: true,
    credential: { id: known.id, publicKey: new Uint8Array(Buffer.from(known.key, "base64")), counter: 0 },
  });
  return verified ? a : undefined;
}
/** Remember something for good. Fails if it was remembered before. Names are hashes. */
function mark(home: string, kind: "asked" | "used", name: string) {
  mkdirSync(join(home, kind), { recursive: true, mode: 0o700 });
  const file = openSync(join(home, kind, name), "wx", 0o600);
  writeSync(file, new Date().toISOString());
  fsyncSync(file);
  closeSync(file);
}
export function supervisor(o: {
  me: Identity;
  call: Call;
  home: string;
  projects: { [name: string]: Project };
  token?: Token;
  hub?: Hub;
  door?: Door;
  /** Where tokens for infrastructure come from, and how its sandbox opens. */
  env?: NodeJS.ProcessEnv;
  open?: typeof openSandbox;
  log?: (line: string) => void;
  /** How trackers are reached; replaced in tests. */
  send?: typeof fetch;
  /** How a pasted repository is fetched and scanned; replaced in tests. */
  scanning?: { fetch?: (url: string, ref: string) => Promise<{ commit: string; work: Work }>; scan?: typeof scanWork };
  /** For a test: how names resolve, and addresses it may call a lab. Never honoured elsewhere. */
  resolve?: (host: string) => Promise<string[]>;
  lab?: string[];
  /** For a test: the servers an engagement may start, instead of those whose images are here. */
  servers?: readonly Server[];
  /** For a test: how ARTEX is asked, instead of over the network, and how often its task is asked after. */
  ask?: Ask;
  every?: number;
}) {
  const { me, call, home } = o;
  const log = o.log ?? (() => {});
  /** What this machine can test with, looked at when the runner starts and every so often after. */
  let tools: Name[] = [], beltKnown = false;
  /** The servers of MCP this machine can start, looked at with them. */
  let mcp: readonly Server[] = [];
  /** GitHub for github.com remotes, GitLab for any other https remote the owner wrote down. */
  let hubs: { github?: Hub; gitlab?: Hub } = {};
  const hubOf = (remote: string): Hub =>
    o.hub ?? (/^https:\/\/github\.com\//.test(remote) ? (hubs.github ??= github(o.token)) : (hubs.gitlab ??= gitlab(o.token)));
  const repoFor = async (p: Project): Promise<Repo> =>
    openRepo(join(home, "repos", (await sha256(p.source)).slice(0, 32)), p.source, { token: o.token });
  /** Only destinations the person configured here, whatever the server says. */
  const known = (where: string) => {
    const found = Object.values(o.projects).find((p) => p.remote && remote(p.remote) === where);
    if (!found) throw Error("No project on this runner pushes to that remote.");
    return found;
  };
  /** Trackers come only from projects.json; the server can only name one of them. */
  const trackerOf = (name: string) => {
    for (const p of Object.values(o.projects)) if (Object.hasOwn(p.trackers ?? {}, name)) return p.trackers[name];
    throw Error("No project on this runner has a tracker called " + name.slice(0, 40) + ".");
  };
  const ticketsTo = (name: string) => {
    const t = trackerOf(name);
    const token = (o.env ?? process.env)[t.token];
    if (!token) throw Error("Set " + t.token + " for the tracker " + name + ".");
    return connectors[t.kind]({ token, target: t.target, config: { project: t.project ?? "", issueType: t.issueType ?? "Task", allowPublic: t.allowPublic }, send: o.send }).ticket!;
  };
  const ticketPlan = z.object({
    tracker: z.string(), ticket: z.string().regex(/^TK-\d+$/), finding: z.string().max(20), level: z.string().max(20),
    action: z.string().max(450), check: z.string().max(450), owner: z.string().max(60), link: z.string().max(300), path: z.string().max(200).optional(),
  });
  /** Hashed, so the tracker never sees the workspace's ID. */
  const markerOf = async (plan: { ticket: string; tracker: string }) => "xenon-" + (await sha256([me.space, plan.ticket, plan.tracker].join(":"))).slice(0, 24);
  const patrolled = new Map<string, number>(),
    hurried = new Set<string>();
  /** Probes set from the web, kept here after a passkey approved each one. Not in `probes`, which holds commits. */
  const probeFile = async (host: string) => join(home, "site-probes", (await sha256(host)).slice(0, 32) + ".json");
  const stored = async (host: string): Promise<{ [id: string]: z.infer<typeof probe> }> => {
    const f = await probeFile(host);
    if (!existsSync(f)) return {};
    const parsed = z.record(probeId, probe).safeParse(JSON.parse(readFileSync(f, "utf8")));
    return parsed.success ? parsed.data : {};
  };
  /** projects.json wins when both name the same finding. */
  const withProbes = async (site: NonNullable<Project["site"]>) => ({ ...site, probes: { ...(await stored(site.host)), ...site.probes } });
  /** Where this machine keeps the commit at which a probe last showed its problem. */
  const seenAt = async (site: NonNullable<Project["site"]>, id: string) =>
    join(home, "probes", await sha256(JSON.stringify([site.host, id, site.probes[id]])));
  /** One check of a host at a time on this machine, so that its pace holds. */
  async function alone<T>(host: string, work: () => Promise<T>): Promise<T> {
    const lock = join(home, "checking-" + host);
    if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 20 * 60000) rmSync(lock, { force: true });
    try {
      writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
    } catch {
      throw Error("Another check of " + host + " is running. If it was killed, try again in 20 minutes.");
    }
    try {
      return await work();
    } finally {
      rmSync(lock, { force: true });
    }
  }
  const file = (commit: string) => join(home, "fixes", commit + ".json");
  const recorded = (commit: string): Record | undefined =>
    existsSync(file(commit)) ? JSON.parse(readFileSync(file(commit), "utf8")) : undefined;
  /** The pull request for a commit, always written again from what this machine recorded. */
  async function pullFor(p: Project, repo: Repo, plan: Push): Promise<Pr> {
    const r = recorded(plan.commit);
    if (!r) throw Error("This machine has no record of a fix at that commit.");
    const text = pullText(r, await repo.changes(plan.from, plan.commit));
    const note = r.result.state === "test-verified" ? "State: test-verified" : "State: patched, NOT VERIFIED";
    return { ...text, into: p.into, note };
  }
  /** Push, then open the pull request if there is one. Both look first, so neither happens twice. */
  async function land(plan: Push, repo: Repo, pr?: Pr) {
    if (plan.expected !== plan.commit) {
      let accepted: boolean;
      try {
        accepted = await repo.push(plan.remote, plan.branch, plan.commit, plan.expected === none ? undefined : plan.expected);
      } catch {
        // It may have landed, or still be landing. Only seeing it there settles it now.
        const now = await repo.live(plan.remote, plan.branch).catch(() => undefined);
        if (now !== plan.commit)
          throw new Unclear("The push may or may not have happened. It is checked again later, not repeated.");
        accepted = true;
      }
      if (!accepted) throw Error("The remote refused the push.");
    }
    if (!pr) return "Pushed " + plan.commit + " to " + plan.branch;
    const there = async () => {
      const found = await hubOf(plan.remote).find(plan.remote, plan.branch, pr.into);
      return found?.state === "open" && found.head === plan.commit ? found : undefined;
    };
    try {
      const pull = (await there()) ?? (await hubOf(plan.remote).open(plan.remote, { ...pr, branch: plan.branch }));
      await proposed(plan, pull);
      return "Opened " + pull.url;
    } catch (e) {
      if (e instanceof Refused)
        throw Error("The branch is pushed, but the pull request was refused. Ask again with: xenon runner pr. " + e.message);
      throw new Unclear("The pull request may or may not be open. It is checked again later.");
    }
  }
  const proposed = async (plan: Push, pull: Pull) => {
    const r = recorded(plan.commit);
    if (r?.fix) await call("reached", { fix: r.fix, state: "proposed", commit: plan.commit, evidence: pull.url });
  };
  const infraOf = (t: Pick<Target, "project" | "remote" | "dir" | "environment">) => {
    const p = Object.hasOwn(o.projects, t.project) ? o.projects[t.project] : undefined;
    if (!p?.infra || !p.remote || remote(p.remote) !== t.remote || p.infra.dir !== t.dir || p.infra.environment !== t.environment)
      throw Error("No project on this runner has that infrastructure.");
    return { p, cfg: p.infra };
  };
  /** What this machine last applied there, the state file if it is kept here, and an apply that may still run. */
  const ledger = async (t: Pick<Target, "project" | "remote" | "dir" | "environment">) => {
    const dir = join(home, "infra"),
      base = join(dir, await sha256(JSON.stringify([t.project, t.remote, t.dir, t.environment])));
    const text = (name: string) => (existsSync(name) ? readFileSync(name, "utf8") : undefined);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Sensitive values enter a plan's hash only through this, so the server cannot guess them from it.
    if (!existsSync(join(dir, "key"))) writeFileSync(join(dir, "key"), crypto.randomUUID() + crypto.randomUUID(), { mode: 0o600, flag: "wx" });
    return {
      key: text(join(dir, "key"))!,
      applied: () => text(base),
      state: () => (existsSync(base + ".tfstate") ? readFileSync(base + ".tfstate") : undefined),
      running: (id?: string | null) => (id === undefined ? text(base + ".running") : id ? writeFileSync(base + ".running", id, { mode: 0o600 }) : rmSync(base + ".running", { force: true })),
      save(commit?: string, state?: Buffer) {
        if (state) writeFileSync(base + ".tfstate", state, { mode: 0o600 });
        if (commit) writeFileSync(base, commit, { mode: 0o600 });
      },
    };
  };
  /** Only code that someone merged may meet a token. */
  async function merged(p: Project, repo: Repo, commit: string) {
    const head = await repo.live(remote(p.remote!), p.into);
    for (const ref of new Set([p.branch, p.into])) await repo.fetch(ref).catch(() => {});
    if (!head || (await repo.contains(head, commit)) !== true)
      throw Error("That commit is not part of " + p.into + " at the remote, as far as this machine knows. Only merged code is applied.");
  }
  /** Read what is there now and write the plan for it. The caller closes it. */
  async function drawUp(p: Project, t: Omit<Target, "applied">, x: { signal?: AbortSignal; lock?: boolean } = {}) {
    const cfg = p.infra!,
      repo = await repoFor(p),
      book = await ledger(t);
    await merged(p, repo, t.commit);
    const made = await planning(cfg, await repo.work(t.commit), access(cfg, o.env ?? process.env), { state: book.state(), key: book.key, open: o.open, log, ...x });
    return { made, book, text: infraPlan({ ...t, applied: book.applied() }, made.planned) };
  }
  async function change(step: Step) {
    const t = readInfra(step.plan),
      hash = await sha256(step.plan);
    if (!existsSync(join(home, "asked", hash))) throw Error("Nobody asked for that change on this machine.");
    if (t.remote !== step.repository) throw Error("The plan names another repository.");
    const { p } = infraOf(t);
    // The signature first: without it the server could make this machine plan again and again.
    const live = { repository: t.remote, domain: "", environment: t.environment, base: t.applied ?? none, target: t.commit };
    const { approval } = await call("approval", step);
    const a =
      approval &&
      (await approved(me, approval, {
        user: me.user, space: me.space, job: step.job, step: step.n, action: "change-infrastructure", ...live, plan: hash,
      }).catch(() => undefined));
    if (!a) throw Error("There is no valid approval for this exact change.");
    // What is there may have changed since the plan was shown, so it is read again.
    const { made, book, text } = await drawUp(p, t);
    const keep = setInterval(() => void call("renew", { job: step.job, n: step.n }).catch(() => {}), 3 * 60000);
    try {
      if (text !== step.plan) throw Error("What is there no longer matches the approved plan. Ask again.");
      if (!(await call("authorize", { ...step, live })).ok) throw Error("The server withdrew the approval.");
      // On disk before acting, so a crash cannot use it again.
      mark(home, "used", await sha256(a.id));
      book.running(made.id);
      let done: Awaited<ReturnType<typeof made.apply>>;
      try {
        done = await made.apply();
      } catch {
        throw new Unclear("The change may or may not have happened. It is checked again later, not repeated.");
      }
      book.save(done.ok ? t.commit : undefined, done.state);
      book.running(null);
      const back = t.applied ? " To go back, ask for a plan of " + t.applied + "." : "";
      if (!done.ok) throw Error("Terraform stopped part of the way. Some of the plan may be done. What it printed is in the runner's own log." + back);
      // A command that succeeded proves only that. Look again with the token that cannot change anything.
      const left = await made.differs().catch(() => undefined);
      if (left !== false)
        throw Error("Applied " + t.commit + ", but " + (left ? "the code and what is there still differ." : "it could not be checked afterwards.") + back);
      return `Applied ${made.pending === 1 ? "1 change" : made.pending + " changes"} from ${t.commit}. Checked afterwards: the code and what is there agree.`;
    } finally {
      clearInterval(keep);
      await made.close();
    }
  }
  async function act(step: Step) {
    const plan = readPlan(step.plan),
      hash = await sha256(step.plan);
    // A dishonest page could show one plan and have the passkey sign another.
    if (!existsSync(join(home, "asked", hash))) throw Error("Nobody asked for that push on this machine.");
    const project = known(plan.remote),
      pr = step.action === "open-pr";
    if (plan.remote !== step.repository) throw Error("The plan names another repository.");
    const repo = await repoFor(project);
    const request = pr ? await pullFor(project, repo, plan) : undefined;
    if ((await pushPlan(repo, plan, request)) !== step.plan) throw Error("The plan does not match the commit.");
    if ((await repo.branch(plan.branch)) !== plan.commit)
      throw Error("The branch on this machine is no longer the approved commit.");
    const base = (await repo.live(plan.remote, plan.branch)) ?? none;
    const live = { repository: plan.remote, domain: "", environment: "", base, target: plan.commit };
    const { approval } = await call("approval", step);
    const a =
      approval &&
      (await approved(me, approval, {
        user: me.user, space: me.space, job: step.job, step: step.n, action: pr ? "open-pr" : "push",
        ...live, plan: hash,
      }).catch(() => undefined));
    if (base !== plan.expected) throw Error("The branch moved since this push was proposed.");
    if (!a) throw Error("There is no valid approval for this exact push.");
    if (!(await call("authorize", { ...step, live })).ok) throw Error("The server withdrew the approval.");
    // On disk before acting, so a crash cannot use it again.
    mark(home, "used", await sha256(a.id));
    return land(plan, repo, request);
  }
  return {
    /** Hand an audit made by hand to the workspace: as its report, or as a follow-up to compare with it. */
    async audited(name: string, a: { base: string; skill: { name: string; commit: string }; model: string; units: number; stopped?: string; as: "import" | "compare"; report: unknown }) {
      return (await call("audited", { project: name, ...a })) as { ok: boolean; levels: { [level: string]: number } };
    },
    /** Keep what a fix run found, here in full and on the server without code or output. */
    async record(name: string, finding: { title: string }, result: Fix) {
      const { proofs, told, mode, model, finding: id, base, state, branch, commit, stopped } = result;
      const p = o.projects[name];
      const save = (fix?: string) => {
        if (!commit) return;
        mkdirSync(join(home, "fixes"), { recursive: true, mode: 0o700 });
        writeFileSync(file(commit), JSON.stringify({ fix, project: name, title: finding.title, result } satisfies Record), { mode: 0o600 });
      };
      // Here first: the commit exists, whether the server answers or not.
      save();
      const { fix } = await call("fixed", {
        ...told, base, state, branch, commit, stopped, finding: id, model: mode + " " + (model ?? ""), repository: p.remote ?? name,
        ...(result.probe ? { probe: result.probe } : {}),
        proofs: await Promise.all(proofs.map(async ({ detail, ...x }) => ({ ...x, hash: await sha256(detail) }))),
      });
      save(fix);
      return fix as string;
    },
    /**
     * Ask for a push, or for a pull request. Nothing leaves this machine until someone
     * approves it, unless the project allows it for verified fixes of one file plus new tests.
     */
    async propose(name: string, branch: string, action: "push" | "open-pr" = "push") {
      const p = Object.hasOwn(o.projects, name) ? o.projects[name] : undefined;
      if (!p?.remote) throw Error("That project has no remote configured on this runner.");
      const to = remote(p.remote),
        repo = await repoFor(p),
        commit = await repo.branch(branch);
      if (!commit) throw Error("There is no branch " + branch + " on this runner.");
      const expected = (await repo.live(to, branch)) ?? none;
      if (expected === commit && action === "push") throw Error("That branch is pushed already.");
      const from = expected === none || expected === commit ? await repo.shared(await repo.fetch(p.branch), commit) : expected;
      const what = { remote: to, branch, commit, expected, from };
      const r = recorded(commit);
      if (action === "open-pr" && r && !r.fix) await this.record(name, { title: r.title }, r.result);
      const pr = action === "open-pr" ? await pullFor(p, repo, what) : undefined;
      if (pr) hubOf(to).parts(to);
      const plan = await pushPlan(repo, what, pr);
      const automatic =
        p.automaticPr && !!pr && r!.result.state === "test-verified" && !runs.test(r!.result.path) &&
        (await repo.changes(from, commit)).every(([kind, path]) => path === r!.result.path || (kind === "A" && isTest(path) && !runs.test(path)));
      const once = await sha256("auto " + plan);
      // If it was tried before and broke off, a person decides this time.
      if (gateFor(action, automatic) === "auto" && !existsSync(join(home, "used", once))) {
        mark(home, "used", once);
        return { commit, plan, diff: await repo.diff(from, commit), body: pr?.body, done: await land(what, repo, pr) };
      }
      const { job } = await call("propose", { action, repository: to, base: expected, target: commit, plan });
      const asked = await sha256(plan);
      // Asking twice for the same push is fine.
      if (!existsSync(join(home, "asked", asked))) mark(home, "asked", asked);
      return { job, commit, plan, diff: await repo.diff(from, commit), body: pr?.body };
    },
    /** Read the live state of every push whose result was lost. Never push again. */
    async recover() {
      for (const s of (await call("unknown", {})).steps as (Step & { target: string })[]) {
        try {
          if (s.action === "change-infrastructure") {
            const t = readInfra(s.plan),
              { p, cfg } = infraOf(t);
            if (cfg.state === "runner") {
              log("An infrastructure change broke off and its state file may be lost. Look at job " + s.job + " yourself.");
              continue;
            }
            const was = (await ledger(t)).running();
            if (was && (await busy(was))) {
              log("An infrastructure change from before is still running. Job " + s.job + " is looked at again later.");
              continue;
            }
            // With the lock, so an apply that is still going somewhere shows as an error, not as nothing done.
            const { made, book, text } = await drawUp(p, t, { lock: true });
            await made.close();
            book.running(null);
            // Nothing left to do means it happened. The same plan again means it did not.
            if (made.pending && text !== s.plan) {
              log("An infrastructure change was done in part. Look at job " + s.job + " before settling it.");
              continue;
            }
            if (!made.pending) book.save(t.commit);
            await call("settle", { job: s.job, n: s.n, happened: !made.pending, evidence: made.pending ? "The same plan is still open" : "The code and what is there agree" });
            continue;
          }
          if (s.action === "send-ticket") {
            const plan = ticketPlan.parse(JSON.parse(s.plan));
            const found = await ticketsTo(plan.tracker).find(await markerOf(plan));
            if (found) await call("settle", { job: s.job, n: s.n, happened: true, evidence: "The ticket is there: " + found.url, url: found.url });
            // A tracker's search can lag behind a create; not finding it at once proves nothing.
            else if (Date.now() - ((s as { created?: number }).created ?? 0) > 15 * 60000)
              await call("settle", { job: s.job, n: s.n, happened: false, evidence: "No ticket with its marker after 15 minutes." });
            else log("A ticket for job " + s.job + " is not found yet. It is looked for again later.");
            continue;
          }
          if (s.action === "set-probe") {
            const plan = probePlan.parse(JSON.parse(s.plan));
            const happened = JSON.stringify((await stored(plan.host))[plan.finding] ?? null) === JSON.stringify(plan.probe);
            await call("settle", { job: s.job, n: s.n, happened, evidence: happened ? "The probe file holds what was approved" : "The probe file was not changed" });
            continue;
          }
          if (s.action === "run-engagement") {
            // It did not finish, and is never started again. Requests may have reached the targets meanwhile.
            await call("settle", { job: s.job, n: s.n, happened: false, evidence: "The engagement broke off. What it sent may have reached the targets. It is not started again." });
            continue;
          }
          if (s.action !== "push" && s.action !== "open-pr") continue;
          const plan = readPlan(s.plan);
          const project = known(plan.remote),
            repo = await repoFor(project);
          const now = (await repo.live(plan.remote, plan.branch)) ?? none;
          if (now !== plan.commit && now !== plan.expected) {
            log("Someone moved " + plan.branch + ". Look at it before settling job " + s.job + ".");
            continue;
          }
          let happened = now === plan.commit,
            evidence = "The branch is at " + now;
          if (happened && s.action === "open-pr") {
            const pull = await hubOf(plan.remote).find(plan.remote, plan.branch, project.into);
            happened = pull?.head === plan.commit;
            evidence += happened ? ". " + pull!.url : ". The push happened, but there is no pull request. Ask with: xenon runner pr";
            if (happened) await proposed(plan, pull!);
          }
          await call("settle", { job: s.job, n: s.n, happened, evidence });
          log((happened ? "Confirmed" : "Did not happen") + ": push of " + plan.branch);
        } catch (e) {
          log("Could not check job " + s.job + ": " + (e as Error).message);
        }
      }
    },
    /** Merging happens on GitHub. Notice it, and keep the commit it became. */
    async watch() {
      for (const f of (await call("open-fixes", {})).fixes as { id: string; repository: string; branch: string; target: string; evidence: string }[]) {
        try {
          const pull = await hubOf(f.repository).find(f.repository, f.branch, known(f.repository).into);
          if (!pull?.merged || pull.url !== f.evidence) continue;
          const more = pull.head === f.target ? "" : ", with commits that Xenon did not check";
          await call("reached", { fix: f.id, state: "merged", commit: pull.merged, evidence: pull.url + " was merged" + more });
          log("Merged: " + pull.url);
        } catch (e) {
          log("Could not check a pull request: " + (e as Error).message);
        }
      }
    },
    /** Plan a change of infrastructure from merged code, and ask a person to approve exactly that. */
    async infra(name: string, at?: string, signal?: AbortSignal) {
      const p = Object.hasOwn(o.projects, name) ? o.projects[name] : undefined;
      if (!p?.infra || !p.remote) throw Error("That project has no infrastructure and remote configured on this runner.");
      const to = remote(p.remote),
        repo = await repoFor(p);
      const commit = at ?? (await repo.live(to, p.into));
      if (!commit || !/^[0-9a-f]{40}$/.test(commit)) throw Error("Give a full commit, or push " + p.into + " first.");
      const { made, text } = await drawUp(p, { project: name, remote: to, dir: p.infra.dir, environment: p.infra.environment, commit }, { signal });
      await made.close();
      if (!made.pending) return { commit, plan: text, done: "The code and what is there agree. Nothing to change." };
      const t = readInfra(text);
      const { job } = await call("propose", {
        action: "change-infrastructure", repository: to, environment: t.environment, base: t.applied ?? none, target: commit, plan: text,
      });
      const asked = await sha256(text);
      if (!existsSync(join(home, "asked", asked))) mark(home, "asked", asked);
      return { job: job as string, commit, plan: text };
    },
    /** Look at the production site of a project, as any visitor could, and at which fixes are live there. */
    async check(name: string, outer?: AbortSignal): Promise<{ live?: string; results: Result[] }> {
      const p = Object.hasOwn(o.projects, name) ? o.projects[name] : undefined;
      if (!p?.site) throw Error("That project has no site configured on this runner.");
      const site = await withProbes(p.site);
      return alone(site.host, () => this.look(p, site, outer));
    },
    async look(p: Project, where: NonNullable<Project["site"]>, outer?: AbortSignal): Promise<{ live?: string; results: Result[] }> {
      if (gate("check-site") !== "auto") throw Error("Checking a site is not allowed.");
      const { host, probes } = where;
      // Results so far ride along on the questions that are asked anyway, not one request each.
      const partial: Result[] = [];
      let sent = 0;
      const ask = async () => {
        const fresh = partial.length > sent ? partial.slice(0, 60) : undefined;
        const out = (await call("site", fresh ? { host, progress: fresh } : { host })).site as Site | null;
        if (fresh) sent = fresh.length;
        return out;
      };
      const site = await ask();
      if (!site) throw Error("Add " + host + " in Connect first.");
      if (!site.enabled) throw Error("Checks of " + host + " are turned off in Connect.");
      const every = 10 * (o.door?.pause ?? 1000),
        halt = new AbortController(),
        signal = AbortSignal.any([halt.signal, ...(outer ? [outer] : [])]);
      let asked = Date.now();
      const still = async () => {
        asked = Date.now();
        // No answer means no permission.
        const now = await ask().catch(() => null);
        if (!now?.enabled || now.token !== site.token) halt.abort();
        return !halt.signal.aborted;
      };
      // Also while a slow page is still loading. Every five seconds, for the results so far.
      const timer = setInterval(still, Math.max(Math.min(every, 5 * (o.door?.pause ?? 1000)), 100));
      try {
        const v = visitor(host, {
          ...o.door,
          signal,
          async go() {
            if (Date.now() - asked >= every && !(await still())) throw new Stopped("The checks were stopped.");
          },
        });
        const how = await owned(v, site.token, o.door?.txt);
        await call("site-proof", { host, how: how ?? null });
        if (!how) throw Error("Nothing at " + host + " shows that it is yours. Connect says what to put there.");
        const running = async () => {
          try {
            const a = await v.get(where.release, { max: 4000 });
            return a.status === 200 ? release.parse(JSON.parse(a.body.toString())) : undefined;
          } catch (e) {
            if (e instanceof Stopped) throw e;
            return undefined;
          }
        };
        const live = await running();
        const results = await inspect(v, o.door?.advisories, signal, (r) => partial.push(r));
        const add = (check: string, ok: boolean | null, detail: string) => {
          results.push({ check, ok, detail });
          partial.push({ check, ok, detail });
        };
        if (!live) {
          add("Live commit", null, "The site does not say which commit it runs, so no fix can count as deployed.");
          for (const id of Object.keys(probes)) add("Fix " + id, null, "Not looked at, because the live commit is unknown.");
        } else {
          const repo = await repoFor(p);
          // The branch that is worked on and the one that fixes go to may differ.
          for (const ref of new Set([p.branch, p.into])) await repo.fetch(ref).catch(() => {});
          const landed = ((await call("landed", {})).fixes as Landed[]).filter((f) => p.remote && f.repository === remote(p.remote));
          const holds = new Map<string, boolean | undefined>();
          for (const f of landed) holds.set(f.id, await repo.contains(live.commit, f.merged));
          const proven: { fix: Landed; evidence: string }[] = [],
            shown: string[] = [];
          for (const [id, probe] of Object.entries(probes)) {
            const a: Answer | undefined = await v.get(probe.path, { max: 1 << 20 }).catch((e) => {
              if (e instanceof Stopped) throw e;
              return undefined;
            });
            // An outage, a login page or a page that moved shows neither the problem nor its absence.
            const wanted = probe.status;
            if (!a || !((a.status >= 200 && a.status < 300) || (wanted && (a.status === wanted || a.status < 400)))) {
              add("Fix " + id, null, (a ? "The page answered " + a.status : "The page did not answer") + ", which says nothing about the problem.");
              continue;
            }
            const body = a.body.toString();
            const good =
              (!probe.status || a.status === probe.status) &&
              (!probe.absent || !body.includes(probe.absent)) &&
              (!probe.present || body.includes(probe.present));
            const mine = landed.filter((f) => f.finding === id),
              here = mine.find((f) => holds.get(f.id));
            const seen = await seenAt(where, id);
            if (!good) {
              add("Fix " + id, false, here ? "The fix is live, but the problem still shows." : "The problem shows on the live site.");
              // An unknown commit could hold the fix.
              if (mine.every((f) => holds.get(f.id) === false)) shown.push(seen);
            } else if (!here) add("Fix " + id, null, "The problem does not show, but no merged fix for it is known to be live.");
            else {
              const before = existsSync(seen) ? readFileSync(seen, "utf8") : undefined;
              if (before && (await repo.contains(before, here.merged)) === false) {
                add("Fix " + id, true, "The problem showed at " + before.slice(0, 10) + " and is gone at " + live.commit.slice(0, 10) + ".");
                proven.push({ fix: here, evidence: `The problem showed on ${host} at ${before} and no longer does` });
              } else add("Fix " + id, null, "The problem does not show, but it was never seen here before the fix, so this proves nothing.");
            }
          }
          // If someone deployed in the meantime, nobody knows which version was looked at.
          const after = await running();
          if (after?.commit !== live.commit || after.digest !== live.digest) add("Live commit", null, "It changed during the check. Check again.");
          else {
            if (shown.length) mkdirSync(join(home, "probes"), { recursive: true, mode: 0o700 });
            for (const seen of shown) writeFileSync(seen, live.commit, { mode: 0o600 });
            add("Live commit", true, live.commit + (live.digest ? ", " + live.digest : ""));
            const says = `${host} says it runs ${live.commit}` + (live.digest ? " from " + live.digest : "");
            const reach = (f: Landed, state: string, evidence: string) =>
              call("reached", { fix: f.id, state, commit: live.commit, evidence, host });
            for (const f of landed) {
              if (holds.get(f.id) === undefined) log("Not known here, so not judged: " + f.merged + ". Update " + p.source);
              if (holds.get(f.id) && !f.deployed) await reach(f, "deployed", says);
            }
            for (const { fix, evidence } of proven) await reach(fix, "production-verified", evidence);
          }
        }
        await call("site-report", { host, live: live?.commit, results });
        return { live: live?.commit, results };
      } finally {
        clearInterval(timer);
        // The report clears them too; this is for a check that failed or was stopped.
        if (partial.length) await call("site", { host, progress: null }).catch(() => {});
      }
    },
    /**
     * Once a day, or every hour while a fix is on its way. At once when a fix with a probe
     * appears: the problem has to be seen before the fix is live, or nothing can prove it.
     */
    async patrol(signal?: AbortSignal) {
      for (const [name, p] of Object.entries(o.projects)) {
        if (!p.site) continue;
        try {
          const { site } = (await call("site", { host: p.site.host })) as { site: Site | null };
          if (!site?.enabled) continue;
          const all = await withProbes(p.site);
          const ours = (f: { repository: string }) => !!p.remote && f.repository === remote(p.remote);
          const open = ((await call("open-fixes", {})).fixes as { id: string; finding: string; repository: string }[]).filter(ours),
            landed = ((await call("landed", {})).fixes as Landed[]).filter(ours);
          let coming = landed.some((f) => !f.deployed),
            hurry = false;
          for (const f of [...open, ...landed]) {
            if (!Object.hasOwn(all.probes, f.finding)) continue;
            const seen = existsSync(await seenAt(all, f.finding)),
              deployed = "deployed" in f && !!f.deployed;
            // Live without ever having been seen broken: looking again cannot change that.
            if (deployed && !seen) continue;
            coming = true;
            if (!seen && !hurried.has(f.id)) hurry = !!hurried.add(f.id);
          }
          const wait = (coming ? 1 : 24) * 3600000;
          if (!hurry && (Date.now() - (site.checked ?? 0) < wait || Date.now() - (patrolled.get(name) ?? 0) < 3600000)) continue;
          patrolled.set(name, Date.now());
          const { results } = await this.check(name, signal);
          log("Checked " + p.site.host + ": " + results.filter((r) => r.ok === false).length + " problems");
        } catch (e) {
          log("Could not check " + p.site.host + ": " + (e as Error).message);
        }
      }
    },
    /**
     * A check someone started from the web. The server names the host; only a project
     * in projects.json with exactly that site can be checked, whatever the server says.
     */
    /**
     * Someone pasted a repository's address in the web. Fetch one commit into a copy of our
     * own, scan it in the sandbox with the network off, and hand over the SARIF. Only https
     * on a public host: never a folder on this machine, whatever the server says.
     */
    async scanRepo(step: Step) {
      const plan = z
        .strictObject({
          url: z.string(), ref: z.string().optional(), mode: z.enum(["auto", "import", "follow-up"]),
          scanners: z.array(z.enum(["semgrep", "gitleaks", "trivy", "checkov", "osv-scanner"])).optional(),
        })
        .parse(JSON.parse(step.plan));
      const url = repoUrl(plan.url);
      const stop = new AbortController();
      const keep = setInterval(
        () => void call("renew", { job: step.job, n: step.n }).then((r) => r.ok || stop.abort(), () => {}),
        3 * 60000,
      );
      try {
        const fetchRepo =
          o.scanning?.fetch ??
          (async (where: string, ref: string) => {
            // The Git token goes only to its own host.
            const token = o.token && o.token.host === new URL(where).host ? o.token : undefined;
            const repo = await openRepo(join(home, "scans", (await sha256(where)).slice(0, 32)), where, { token });
            const commit = await repo.fetch(ref, { depth: 1 });
            return { commit, work: await repo.work(commit) };
          });
        const { commit, work } = await fetchRepo(url, plan.ref ?? "HEAD").catch((e: Error) => {
          throw Error("The repository could not be fetched: " + e.message.slice(0, 200) + " Is it public, or is XENON_GIT_TOKEN set for its host?");
        });
        const scan = o.scanning?.scan ?? scanWork;
        const runs: Run[] = [],
          skipped: string[] = [];
        for (const name of plan.scanners ?? ["semgrep", "gitleaks", "trivy", "checkov"]) {
          if (stop.signal.aborted) throw Error("The scan was cancelled.");
          try {
            runs.push(await scan(name, work, stop.signal));
          } catch (e) {
            skipped.push(name + " (" + (e as Error).message.slice(0, 120) + ")");
          }
        }
        if (!runs.length) throw Error("No scanner could run: " + skipped.join("; "));
        const { report, dropped } = toSarif(runs);
        const { as } = (await call("scanned", { job: step.job, n: step.n, report, commit })) as { as: string };
        const found = runs.reduce((n, r) => n + r.results.length, 0);
        return [
          `Scanned ${url} at ${commit.slice(0, 12)}: ${found} results from ${runs.map((r) => r.tool.driver.name).join(", ")}, kept as a ${as}.`,
          ...(dropped ? [dropped + " results over the limit were left out."] : []),
          ...(skipped.length ? ["Skipped: " + skipped.join("; ") + "."] : []),
        ].join(" ");
      } finally {
        clearInterval(keep);
      }
    },
    async checkNow(step: Step) {
      const name = Object.keys(o.projects).find((n) => o.projects[n].site?.host === step.plan);
      if (!name) throw Error("No project on this runner checks " + step.plan.slice(0, 253) + ".");
      const stop = new AbortController();
      // The lease is ten minutes; sixty slow pages can take longer. A refusal means it was called off.
      const keep = setInterval(
        () => void call("renew", { job: step.job, n: step.n }).then((r) => r.ok || stop.abort(), () => {}),
        3 * 60000,
      );
      try {
        const { results } = await this.check(name, stop.signal);
        const wrong = results.filter((r) => r.ok === false).length,
          open = results.filter((r) => r.ok === null).length;
        return `Checked ${step.plan}: ${wrong} ${wrong === 1 ? "problem" : "problems"}, ${open} not known.`;
      } finally {
        clearInterval(keep);
      }
    },
    /** Tell the server which trackers this runner can send to, so the web can offer them. */
    async announce() {
      const trackers = Object.values(o.projects).flatMap((p) =>
        Object.entries(p.trackers ?? {}).map(([name, t]) => ({
          name, kind: t.kind, sharePath: t.sharePath,
          host: t.kind === "issues" ? "github.com" : t.kind === "linear" ? "linear.app" : (URL.canParse(t.target) ? new URL(t.target).host : ""),
        })),
      );
      await call("trackers", { trackers });
      // What this machine can test with, looked at now rather than remembered.
      tools = await present(home);
      mcp = await serversHere(home);
      beltKnown = true;
      await call("belt", { tools });
    },
    /**
     * Whether the charter may be acted on from here, today. Asked before the signature is used,
     * so nothing is spent on a target that is not proven or no longer allowed.
     */
    async permitted(c: Charter) {
      const said = c.authorization;
      if (said.basis === "authorized") {
        if (said.until < new Date().toISOString().slice(0, 10)) throw Error("The authorization for " + c.name + " ran out on " + said.until + ".");
        return;
      }
      // Ours: shown again now, the way every site check shows it.
      for (const t of c.targets) {
        if (t.kind !== "host") continue;
        const { site } = (await call("site", { host: t.host })) as { site: Site | null };
        if (!site?.enabled) throw Error("Add " + t.host + " as a site and turn its checks on first, so this runner can prove it is yours.");
        const how = await owned(visitor(t.host, { ...o.door, go: async () => {} }), site.token, o.door?.txt);
        await call("site-proof", { host: t.host, how: how ?? null });
        if (!how) throw Error("Nothing at " + t.host + " shows that it is yours. Connect says what to put there.");
      }
    },
    /**
     * An engagement: what a person signed, checked here like every other privileged step. The tools
     * then run on their own inside the charter. The network keeps them there; nobody is asked again.
     */
    async engage(step: Step): Promise<Charter> {
      const c = readCharter(step.plan);
      await this.permitted(c);
      // A probe has no commit; the signature still names one, so both are zeros.
      const live = { repository: "", domain: c.name, environment: "", base: none, target: none };
      const { approval } = await call("approval", step);
      const a =
        approval &&
        (await approved(me, approval, {
          user: me.user, space: me.space, job: step.job, step: step.n, action: "run-engagement", ...live, plan: await sha256(step.plan),
        }).catch(() => undefined));
      if (!a) throw Error("There is no valid signature for this exact charter.");
      if (!(await call("authorize", { ...step, live })).ok) throw Error("The server withdrew the approval.");
      // On disk before acting, so a crash cannot use it again.
      mark(home, "used", await sha256(a.id));
      return c;
    },
    /**
     * An engagement, from the charter a person signed to its report. Xenon's own tools run by themselves
     * inside the charter: the network keeps them there, and nobody is asked again. With ARTEX as the
     * engine, ARTEX is told the charter, given it as its own scope, and followed to its end.
     */
    async runEngagement(step: Step, c: Charter, outer?: AbortSignal): Promise<{ ok: boolean; output: string }> {
      const { job, n } = step;
      const halt = new AbortController();
      const signal = outer ? AbortSignal.any([outer, halt.signal]) : halt.signal;
      // The lease is ten minutes. A renewal that is refused means the job was called off or ran out.
      const lost = "Its lease was not renewed, so it was called off or ran out.";
      const keep = setInterval(() => void call("renew", { job, n }).then((r) => r.ok || halt.abort(lost), () => {}), 15000);
      let last = 0;
      /** What the web polls while this runs. At most every five seconds: a tool can report every few. */
      const progress = async (phase: string, done: number) => {
        if (Date.now() - last < 5000) return;
        last = Date.now();
        await call("engagement", { job, n, progress: { phase, done } }).catch(() => {});
      };
      let s: Engagement | undefined;
      /** Xenon's own tools, inside the charter's network. */
      const own = async () => {
        // Only what this machine was found to have is offered, looked at now when it was not yet.
        // A tool that is not here is not downloaded now: nothing in an engagement can wait on that.
        if (!beltKnown) await this.announce();
        const session = await openEngagement(c, { home, job, have: tools, signal, open: o.open, resolve: o.resolve, lab: o.lab, servers: o.servers ?? mcp, log });
        s = session;
        // Said once, before anything is sent. The signature that let it start is its evidence.
        await call("engagement", { job, n, progress: { phase: "starting", done: 0 } });
        let model: Engine | undefined;
        try {
          model = engine(o.env ?? process.env);
        } catch (e) {
          log("No model is set, so the tools run by themselves. (" + (e as Error).message + ")");
        }
        let run: Pentest, failure: string | undefined;
        try {
          run = await pentest(session, c, model, { signal, log, progress });
        } catch (e) {
          run = { mode: "Local rules", charter: c.name, trace: [], reported: [], calls: 0, duration: 0 };
          failure = "The engagement stopped on an error: " + (e as Error).message;
        }
        // What the tools found is the report, whoever drove them. What the model reported is added to it.
        const runs: Run[] = [
          ...session.harvest().map((h) => ({ tool: { driver: { name: h.name } }, results: h.results })),
          ...(run.reported.length ? [{ tool: { driver: { name: "xenon" } }, results: handed(run.reported) }] : []),
        ];
        // Why it is not whole, in one sentence: each cause reads differently to the person who signed it.
        const stopped =
          failure ??
          session.problem() ??
          (outer?.aborted ? "It was called off." : halt.signal.aborted ? lost : run.blind ? "It is not whole: " + run.blind : run.stopped ? "It stopped early: " + run.stopped : undefined);
        const state = failure && !run.calls ? "failed" : stopped ? "stopped" : "done";
        return {
          runs,
          stopped,
          state: state as "done" | "stopped" | "failed",
          outside: [] as string[],
          keep: async (report: string) =>
            session
              .save(report, await session.egress().catch(() => ""), { charter: c, model: run.mode + (run.model ? " " + run.model : ""), tools: session.names, calls: run.calls, trace: run.trace, reported: run.reported, usage: run.usage, summary: run.summary, stopped })
              .catch((e: Error) => (log("Nothing was kept on this machine: " + e.message), undefined)),
        };
      };
      /** ARTEX, told the charter and followed. What it found is kept in its own words. */
      const foreign = async () => {
        const keep = (came: Came, state: "done" | "stopped" | "failed") => ({
          runs: [{ tool: { driver: { name: "artex", rules: [...new Set(came.findings.map((f) => f.ruleId))].map((id) => ({ id })) } }, results: came.findings }],
          stopped: came.stopped,
          state,
          outside: came.outside,
          keep: (report: string) =>
            saveArtex(home, job, came, { report, charter: c, summary: { engine: "artex", task: came.task, stopped: came.stopped, outside: came.outside, notes: came.notes } }).catch(
              (e: Error) => (log("Nothing was kept on this machine: " + e.message), undefined),
            ),
        });
        let came: Came;
        try {
          const at = reach(o.env ?? process.env);
          if (!at) throw Error("ARTEX is not set on this runner: set XENON_ARTEX_URL and XENON_ARTEX_TOKEN.");
          came = await artex(c, { reach: at, signal, log, progress, ask: o.ask, every: o.every });
        } catch (e) {
          const why = (e as Error).message;
          log(why);
          return keep({ ...nothing(), stopped: "The engagement stopped on an error: " + why }, "failed");
        }
        for (const note of came.notes) log(note);
        // Its lease, not a person, ended it: said as that.
        if (!outer?.aborted && halt.signal.aborted) came = { ...came, stopped: came.stopped?.replace(/^It was called off\./, lost) };
        return keep(came, came.stopped ? "stopped" : "done");
      };
      try {
        const ran = c.engine === "artex" ? await foreign() : await own();
        const { report, dropped } = toSarif(ran.runs);
        const levels: { [level: string]: number } = {};
        for (const r of ran.runs) for (const e of r.results) levels[e.level ?? "unknown"] = (levels[e.level ?? "unknown"] ?? 0) + 1;
        const count = ran.runs.reduce((sum, r) => sum + r.results.length, 0);
        // Here first, whatever the server says. The raw evidence never leaves this machine.
        const dir = await ran.keep(JSON.stringify(report, null, 2));
        await call("engaged", { job, n, state: ran.state, levels, outside: ran.outside.slice(0, 50), ...(ran.stopped ? { stopped: clip(ran.stopped, 900) } : {}), report }).catch((e: Error) =>
          log("The report could not be handed over: " + e.message),
        );
        return {
          ok: ran.state === "done",
          output:
            (ran.state === "done" ? "Engagement done" : ran.state === "stopped" ? "Engagement stopped" : "Engagement failed") +
            ": " + c.name + " · " + count + " findings" + (ran.outside.length ? " · " + ran.outside.length + " outside the charter" : "") + (dropped ? " (" + dropped + " more than a report holds)" : "") +
            (ran.stopped ? " · " + clip(ran.stopped, 400) : "") + (dir ? " · kept in " + dir : ""),
        };
      } finally {
        clearInterval(keep);
        await s?.close().catch(() => {});
      }
    },
    /**
     * A probe someone wrote on the web. It is kept only with a passkey signature over this
     * exact plan, checked here, and only for a host in this runner's projects.json.
     */
    async setProbe(step: Step) {
      const plan = probePlan.parse(JSON.parse(step.plan));
      const p = Object.values(o.projects).find((x) => x.site?.host === plan.host);
      if (!p?.site) throw Error("No project on this runner checks " + plan.host.slice(0, 253) + ".");
      const live = { repository: "", domain: plan.host, environment: "production", base: none, target: none };
      const { approval } = await call("approval", step);
      const a =
        approval &&
        (await approved(me, approval, {
          user: me.user, space: me.space, job: step.job, step: step.n, action: "set-probe", ...live, plan: await sha256(step.plan),
        }).catch(() => undefined));
      if (!a) throw Error("There is no valid approval for this exact probe.");
      const kept = await stored(plan.host);
      if (plan.probe) kept[plan.finding] = plan.probe;
      else delete kept[plan.finding];
      const names = new Set([...Object.keys(kept), ...Object.keys(p.site.probes)]);
      if (names.size > mostProbes) throw Error("A site can have " + mostProbes + " probes, from projects.json and the web together.");
      if (!(await call("authorize", { ...step, live })).ok) throw Error("The server withdrew the approval.");
      mark(home, "used", await sha256(a.id));
      mkdirSync(join(home, "site-probes"), { recursive: true, mode: 0o700 });
      const f = await probeFile(plan.host);
      writeFileSync(f + ".new", JSON.stringify(kept), { mode: 0o600 });
      renameSync(f + ".new", f);
      const shadowed = plan.probe && Object.hasOwn(p.site.probes, plan.finding) ? " projects.json has one for this finding too, and that one is used." : "";
      return (plan.probe ? "Probe for " : "Probe removed for ") + plan.finding + " on " + plan.host + "." + shadowed;
    },
    /** Look for the ticket first, then create it. One copy, whatever broke off before. */
    async sendTicket(step: Step) {
      const plan = ticketPlan.parse(JSON.parse(step.plan));
      const t = trackerOf(plan.tracker),
        tickets = ticketsTo(plan.tracker),
        marker = await markerOf(plan);
      let url = (await tickets.find(marker))?.url;
      if (!url) {
        const ticket = { ...plan, ...(t.sharePath ? {} : { path: undefined }) };
        try {
          url = (await tickets.create(ticket, marker)).url;
        } catch (e) {
          // A clear refusal did not create anything. Anything else may have: look again later.
          const status = (e as { status?: number }).status;
          if (status && status >= 400 && status < 500) throw e;
          throw new Unclear("The ticket may or may not have been made. It is looked for again later, not sent twice.");
        }
      }
      // The ticket exists now. Not being able to say so is not a failure to send it.
      for (let tries = 1; ; tries++)
        try {
          await call("exported", { job: step.job, n: step.n, url });
          break;
        } catch {
          if (tries === 3) throw new Unclear("The ticket was made, but the server did not record it. It is looked for again later.");
        }
      return "Sent " + plan.ticket + " to " + plan.tracker + ": " + url;
    },
    /** Take one step, if there is one. Returns false when there was nothing to do. */
    async once() {
      const { step } = (await call("claim", {})) as { step: Step | null };
      if (!step) return false;
      let result: { ok: boolean; output: string };
      try {
        if (step.action === "change-infrastructure" && isInfra(step.plan)) result = { ok: true, output: await change(step) };
        else if (step.action === "check-site") result = { ok: true, output: await this.checkNow(step) };
        else if (step.action === "scan-repo") result = { ok: true, output: await this.scanRepo(step) };
        else if (step.action === "send-ticket") result = { ok: true, output: await this.sendTicket(step) };
        else if (step.action === "set-probe") result = { ok: true, output: await this.setProbe(step) };
        else if (step.action === "run-engagement") result = await this.runEngagement(step, await this.engage(step));
        else if (step.action !== "push" && step.action !== "open-pr") throw Error("This runner does not do that.");
        else result = { ok: true, output: await act(step) };
      } catch (e) {
        if (e instanceof Unclear) {
          // Saying nothing lets the lease run out, which marks the step unknown.
          log(e.message);
          return true;
        }
        result = { ok: false, output: (e as Error).message.slice(0, 2000) };
      }
      log(result.output);
      await call("finish", { job: step.job, n: step.n, ...result }).catch((e: Error) => log(e.message));
      return true;
    },
  };
}
/** The identity file is a secret: readable by this user only. */
export function saveIdentity(home: string, data: object) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const temp = join(home, "runner." + crypto.randomUUID());
  writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  renameSync(temp, join(home, "runner.json"));
}
export function loadIdentity(home: string): (Identity & { url: string }) | undefined {
  const file = join(home, "runner.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
}
