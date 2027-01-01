import { changing, gate } from "../policy/index.ts";
import { sha256 } from "../shared/seal.ts";
import { approvalText, readApproval, type Approval } from "./approval.ts";
export type Scope = { repository: string; domain: string; environment: string };
export type Plan = { action: string; plan: string };
export type Step = Scope & {
  job: string;
  n: number;
  space: string;
  action: string;
  plan: string;
  hash: string;
  attempts: number;
  /** The same for every attempt at this step and plan. Pass it on where the platform takes one. */
  key: string;
};
/** Jobs one workspace may have open, and tries for a step that only reads. */
export const most = { jobs: 3, tries: 3 };
const open = "('queued','running','unknown')";
const held = "job=? AND n=? AND holder=? AND status='running' AND lease>?";
const privileged = (action: string) => gate(action) !== "auto";
/** Site checks and ticket sends are bounded otherwise (one per site; one per ticket and
 * tracker). They do not count towards `most.jobs`, so they never hold up a pull request. */
const counted = "kind NOT IN ('check-site','send-ticket','scan-repo')";
/**
 * Returns the job's ID, or undefined when the workspace already has enough open jobs,
 * or, with `alone`, already has an open job of this kind with the same first plan.
 */
export async function create(
  db: D1Database,
  space: string,
  job: Scope & { kind: string; steps: Plan[]; ms: number; runner?: string; alone?: boolean },
  now = Date.now(),
) {
  // Throws for an action the policy does not know.
  job.steps.forEach((s) => gate(s.action));
  const id = crypto.randomUUID();
  const [made] = await db.batch([
    db
      .prepare(
        `INSERT INTO jobs(id,space,kind,repository,domain,environment,status,created,deadline,runner)
         SELECT ?,?,?,?,?,?,'queued',?,?,? WHERE (? OR (SELECT count(*) FROM jobs WHERE space=? AND status IN ${open} AND ${counted})<?)
          AND (? OR NOT EXISTS(SELECT 1 FROM jobs j JOIN steps s ON s.job=j.id AND s.n=0
            WHERE j.space=? AND j.kind=? AND j.status IN ${open} AND s.plan=?))`,
      )
      .bind(
        id, space, job.kind, job.repository, job.domain, job.environment, now, now + job.ms, job.runner ?? null,
        ["check-site", "send-ticket", "scan-repo"].includes(job.kind) ? 1 : 0, space, most.jobs,
        job.alone ? 0 : 1, space, job.kind, job.steps[0]?.plan ?? "",
      ),
    ...(await Promise.all(
      job.steps.map(async (s, n) =>
        db
          .prepare(
            "INSERT INTO steps(job,n,space,action,plan,hash) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM jobs WHERE id=?)",
          )
          .bind(id, n, space, s.action, s.plan, await sha256(s.plan), id),
      ),
    )),
  ]);
  return made.meta.changes ? id : undefined;
}
/** Settle what time has decided: lost holders and jobs past their deadline. */
export async function sweep(db: D1Database, space: string, now = Date.now()) {
  // A privileged step without a used approval has not acted yet, so it may be taken again.
  const acted = `(EXISTS(SELECT 1 FROM approvals a WHERE a.job=steps.job AND a.n=steps.n AND a.status='used')
    OR action IN (SELECT value FROM json_each('${JSON.stringify(changing)}')))`;
  const lost = "space=? AND status='running' AND lease<=?";
  await db.batch([
    // It may have happened. Only the live state can say, so nobody retries it.
    db.prepare(`UPDATE steps SET status='unknown',holder=NULL,lease=NULL WHERE ${lost} AND ${acted}`).bind(space, now),
    db.prepare(`UPDATE steps SET status='failed',output='No answer from the runner.',holder=NULL,lease=NULL WHERE ${lost} AND attempts>=?`).bind(space, now, most.tries),
    db.prepare(`UPDATE steps SET status='pending',holder=NULL,lease=NULL WHERE ${lost}`).bind(space, now),
    db.prepare(`UPDATE jobs SET status='cancelled' WHERE space=? AND status IN ('queued','running') AND deadline<=?`).bind(space, now),
    db.prepare("UPDATE approvals SET status='void' WHERE space=? AND status IN ('pending','approved') AND expires<=?").bind(space, now),
    ...follow(db, space),
  ]);
}
/** A job's status follows from its steps. Closing a job closes what had not started. */
const follow = (db: D1Database, space: string) =>
  [
    "UPDATE jobs SET status='unknown' WHERE space=? AND status<>'unknown' AND EXISTS(SELECT 1 FROM steps WHERE job=jobs.id AND status='unknown')",
    "UPDATE jobs SET status='failed' WHERE space=? AND status IN ('queued','running') AND EXISTS(SELECT 1 FROM steps WHERE job=jobs.id AND status='failed')",
    // Settling an unknown step reopens a job that was cancelled meanwhile.
    "UPDATE jobs SET status='cancelled' WHERE space=? AND status IN ('queued','running') AND EXISTS(SELECT 1 FROM steps WHERE job=jobs.id AND status='cancelled')",
    "UPDATE jobs SET status='done' WHERE space=? AND status IN ('queued','running') AND NOT EXISTS(SELECT 1 FROM steps WHERE job=jobs.id AND status<>'done')",
    "UPDATE steps SET status='cancelled' WHERE space=? AND status='pending' AND EXISTS(SELECT 1 FROM jobs WHERE id=steps.job AND status IN ('cancelled','failed'))",
    "UPDATE approvals SET status='void' WHERE space=? AND status IN ('pending','approved') AND EXISTS(SELECT 1 FROM jobs WHERE id=approvals.job AND status IN ('cancelled','failed'))",
  ].map((sql) => db.prepare(sql).bind(space));
/** Fill in what a later step will do, once that is known. Voids what was approved before. */
export async function prepare(
  db: D1Database,
  step: Pick<Step, "job" | "n" | "space">,
  next: { plan: string; base: string; target: string },
) {
  const [done] = await db.batch([
    db
      .prepare(
        "UPDATE steps SET plan=?,hash=?,base=?,target=? WHERE job=? AND n=? AND space=? AND status='pending'",
      )
      .bind(next.plan, await sha256(next.plan), next.base, next.target, step.job, step.n, step.space),
    db
      .prepare(
        "UPDATE approvals SET status='void' WHERE job=? AND n=? AND space=? AND status IN ('pending','approved')",
      )
      .bind(step.job, step.n, step.space),
  ]);
  return !!done.meta.changes;
}
/** Take the next step that can run now. A privileged one needs a signed approval first. */
export async function claim(
  db: D1Database,
  space: string,
  holder: string,
  ms: number,
  now = Date.now(),
): Promise<Step | undefined> {
  await sweep(db, space, now);
  const { results } = await db
    .prepare(
      `SELECT s.job,s.n,s.space,s.action,s.plan,s.hash,s.attempts+1 attempts,j.repository,j.domain,j.environment,
        EXISTS(SELECT 1 FROM approvals a WHERE a.job=s.job AND a.n=s.n AND a.status='approved') ready
       FROM steps s JOIN jobs j ON j.id=s.job
       WHERE s.space=? AND s.status='pending' AND j.status IN ('queued','running') AND (j.runner IS NULL OR j.runner=?)
        AND NOT EXISTS(SELECT 1 FROM steps p WHERE p.job=s.job AND p.n<s.n AND p.status<>'done')
       ORDER BY j.created, j.rowid`,
    )
    .bind(space, holder)
    .all<Omit<Step, "key"> & { ready: number }>();
  for (const { ready, ...step } of results) {
    if (privileged(step.action) && !ready) continue;
    const [took] = await db.batch([
      db
        .prepare(
          `UPDATE steps SET status='running',holder=?,lease=?,attempts=attempts+1 WHERE job=? AND n=? AND status='pending'
           AND EXISTS(SELECT 1 FROM jobs WHERE id=steps.job AND status IN ('queued','running'))`,
        )
        .bind(holder, now + ms, step.job, step.n),
      db.prepare("UPDATE jobs SET status='running' WHERE id=? AND status='queued'").bind(step.job),
    ]);
    if (took.meta.changes)
      return { ...step, key: await sha256(JSON.stringify([step.job, step.n, step.hash])) };
  }
}
/** Keep a step. False means stop: it was cancelled, timed out or given to someone else. */
export async function renew(
  db: D1Database,
  step: Pick<Step, "job" | "n">,
  holder: string,
  ms: number,
  now = Date.now(),
) {
  const { meta } = await db
    .prepare(
      `UPDATE steps SET lease=? WHERE ${held} AND EXISTS(SELECT 1 FROM jobs WHERE id=steps.job AND status='running' AND deadline>?)`,
    )
    .bind(now + ms, step.job, step.n, holder, now, now)
    .run();
  return !!meta.changes;
}
/**
 * The last check before a privileged step acts. `live` is what the holder just read
 * from the real system. True exactly once per approval, and only if nothing moved.
 */
export async function authorize(
  db: D1Database,
  step: Step,
  holder: string,
  live: Scope & { base: string; target: string },
  now = Date.now(),
): Promise<boolean> {
  if (!privileged(step.action)) return true;
  const row = await db
    .prepare("SELECT id,text FROM approvals WHERE job=? AND n=? AND status='approved'")
    .bind(step.job, step.n)
    .first<{ id: string; text: string }>();
  const a = row && readApproval(row.text);
  const same =
    a &&
    approvalText({
      ...a,
      id: row.id,
      space: step.space,
      job: step.job,
      step: step.n,
      action: step.action,
      repository: live.repository,
      domain: live.domain,
      environment: live.environment,
      base: live.base,
      target: live.target,
      plan: await sha256(step.plan),
    }) === row.text;
  if (same) {
    const { meta } = await db
      .prepare(
        `UPDATE approvals SET status='used' WHERE id=? AND status='approved' AND expires>?
         AND EXISTS(SELECT 1 FROM steps WHERE ${held} AND hash=?)
         AND EXISTS(SELECT 1 FROM jobs WHERE id=approvals.job AND status='running' AND deadline>?)
         AND EXISTS(SELECT 1 FROM spaces WHERE id=approvals.space AND owner=approvals.user)
         AND EXISTS(SELECT 1 FROM passkeys WHERE id=approvals.passkey AND user=approvals.user)`,
      )
      .bind(row.id, now, step.job, step.n, holder, now, a.plan, now)
      .run();
    if (meta.changes) return true;
  }
  // Someone has to look at the new situation and approve again.
  await db.batch([
    db.prepare("UPDATE approvals SET status='void' WHERE id=? AND status='approved'").bind(row?.id ?? ""),
    db
      .prepare(
        `UPDATE steps SET status='pending',holder=NULL,lease=NULL,attempts=attempts-1 WHERE ${held}
         AND NOT EXISTS(SELECT 1 FROM approvals a WHERE a.job=steps.job AND a.n=steps.n AND a.status='used')`,
      )
      .bind(step.job, step.n, holder, now),
  ]);
  return false;
}
/** Record the result. Only the current holder can, and only while its lease lasts. */
export async function finish(
  db: D1Database,
  step: Pick<Step, "job" | "n" | "action" | "space">,
  holder: string,
  result: { ok: boolean; output: string },
  now = Date.now(),
) {
  // Without a used approval nothing can have happened, so only a failure is believable.
  const approved = privileged(step.action) && result.ok
    ? " AND EXISTS(SELECT 1 FROM approvals a WHERE a.job=steps.job AND a.n=steps.n AND a.status='used')"
    : "";
  const [done] = await db.batch([
    db
      .prepare(`UPDATE steps SET status=?,output=?,holder=NULL,lease=NULL WHERE ${held}${approved}`)
      .bind(result.ok ? "done" : "failed", result.output.slice(0, 20000), step.job, step.n, holder, now),
    ...follow(db, step.space),
  ]);
  return !!done.meta.changes;
}
/**
 * Settle a step whose outcome was unknown, after reading the live state.
 * If it did not happen, the job fails: doing it again takes a new job and approval.
 */
export async function settle(
  db: D1Database,
  step: Pick<Step, "job" | "n" | "space">,
  happened: boolean,
  evidence: string,
) {
  const [done] = await db.batch([
    db
      .prepare("UPDATE steps SET status=?,output=? WHERE job=? AND n=? AND space=? AND status='unknown'")
      .bind(happened ? "done" : "failed", evidence.slice(0, 20000), step.job, step.n, step.space),
    db
      .prepare(
        "UPDATE jobs SET status='running' WHERE id=? AND status='unknown' AND NOT EXISTS(SELECT 1 FROM steps WHERE job=jobs.id AND status='unknown')",
      )
      .bind(step.job),
    ...follow(db, step.space),
  ]);
  return !!done.meta.changes;
}
/** Nothing new starts. A privileged step already under way is left to finish or become unknown. */
export async function cancel(db: D1Database, space: string, job: string) {
  const [done] = await db.batch([
    db
      .prepare("UPDATE jobs SET status='cancelled' WHERE id=? AND space=? AND status IN ('queued','running')")
      .bind(job, space),
    ...follow(db, space),
  ]);
  return !!done.meta.changes;
}
export type { Approval };
