import { useEffect, useMemo, useRef, useState } from "react";
import type { View } from "../../../packages/shared/state.ts";
import type { Finding } from "../../../packages/reports/index.ts";
import { session } from "../../../packages/agent/tools.ts";
import { seal, type Entry } from "../../../packages/shared/seal.ts";
import { place, plural, short, type Ledger } from "./lib.ts";
import { Level, Wordmark } from "./parts.tsx";
import { Seal } from "./seal.tsx";
import { recoil } from "./motion.ts";

const steps = [
  [
    "Import",
    "Upload a SARIF report from the scanners you already use. Repeated results are grouped, and anything that looks like a secret or an email is removed.",
  ],
  [
    "Rank",
    "The agent must open the evidence for a finding before it can propose or postpone it. Without a model, fixed local rules do the ranking.",
  ],
  [
    "Decide",
    "You edit, approve or decline each proposal. Tickets open only from the browser, never from the agent, the command line or an API key.",
  ],
  [
    "Check again",
    "Load the next scan to see what is gone, what remains and what is new, and whether that scan looked for what is gone. You confirm each fix yourself.",
  ],
];

export function Landing({ state, ledger }: { state: View; ledger?: Ledger }) {
  const head = ledger?.entries.findLast((e) => e.hash);
  const finding = state.findings[0];
  return (
    <div className="landing">
      <header className="bar">
        <a href="#" aria-label="Xenon home">
          <Wordmark />
        </a>
        <nav aria-label="Page">
          <a href="#privacy">Privacy</a>
          <a href="#process">Process</a>
          <a href="#verify">Verify</a>
          <a href="#limits">Limits</a>
        </nav>
        <a className="button primary" href="#console/review">
          Open workspace
        </a>
      </header>
      <main>
        <section className="hero">
          <div>
            <h1>Every security decision, sealed.</h1>
            <p>
              Xenon ranks a noisy scanner report without showing the model your
              file paths, leaves each ticket to a person, and records every
              step in a log you can verify yourself.
            </p>
            <div className="actions">
              <a className="button primary" href="#console/review">
                Open workspace
              </a>
              <a className="button quiet" href="#verify">
                Try to break the log
              </a>
            </div>
          </div>
          <figure>
            {head?.hash ? (
              <Seal
                large
                hash={head.hash}
                label={"Seal drawn from the hash " + short(head.hash)}
              />
            ) : (
              <div className="seal-large" />
            )}
            <figcaption>
              {head?.hash && (
                <>
                  The seal of your own workspace, drawn from entry{" "}
                  {head.version}. Any change draws a different one.
                  <code>{head.hash}</code>
                </>
              )}
            </figcaption>
          </figure>
        </section>

        {finding && <Privacy state={state} finding={finding} />}

        {/* While the steps pass, each one engraves a band of the workspace seal. CSS only. */}
        <section id="process" className="process">
          <div className="story">
            <h2>The agent proposes. A person decides.</h2>
            {head?.hash && (
              <div className="story-seal" aria-hidden="true">
                <Seal large hash={head.hash} />
              </div>
            )}
            <ol>
              {steps.map(([title, text]) => (
                <li key={title}>
                  <h3>{title}</h3>
                  <p>{text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <Tamper />

        <section id="limits" className="limits">
          <h2>What Xenon cannot promise</h2>
          <dl>
            <div>
              <dt>The log is not a blockchain.</dt>
              <dd>
                It is a hash chain on one server.{" "}
                {ledger?.publishes
                  ? "For workspaces in an account, signed checkpoints are published outside it, so rebuilding anything up to the last one would show. Entries after that, and guest workspaces, rely on a receipt you save."
                  : "Edits show, but whoever runs the server could rebuild the entire log. A receipt you save exposes a rewrite of anything up to that point."}
              </dd>
            </div>
            <div>
              <dt>Cleaning can miss things.</dt>
              <dd>
                Secrets, emails and paths are found by pattern, in reports and
                in what you type, and an unusual one can slip through. Titles
                and rule names do reach the model provider when one is
                connected, so import cleaned reports.
              </dd>
            </div>
            <div>
              <dt>A missing finding is not a fixed one.</dt>
              <dd>
                A scan can cover less than the last one did. Xenon calls a
                finding likely fixed only when the new scan says it ran that
                rule on that file, and many scanners do not say. It never
                closes a ticket because a result disappeared.
              </dd>
            </div>
            <div>
              <dt>
                {state.accounts ? "Guest workspaces are temporary." : "Workspaces are temporary."}
              </dt>
              <dd>
                {state.accounts
                  ? "Without a passkey, a cookie in this browser is the only way in, and it expires after 30 days. A passkey keeps the workspace and its log. Xenon stores no email, so if you lose every passkey, nobody can let you back in."
                  : "There are no accounts. A cookie in this browser is the only way into your workspace, and it expires after 30 days."}
              </dd>
            </div>
            {state.accounts && (
              <div>
                <dt>A container is not a virtual machine.</dt>
                <dd>
                  A runner keeps untrusted code in a container without network
                  or credentials. It still shares a kernel with the system that
                  runs Docker, so a kernel flaw could let code out. Use a
                  separate machine for code you do not trust at all.
                </dd>
              </div>
            )}
            {state.accounts && (
              <div>
                <dt>A test-verified fix can still be wrong.</dt>
                <dd>
                  Xenon runs the tests and the scanner itself, but the same
                  model writes the fix and its new test. Read the pull request
                  before you merge it. Merged does not mean deployed, and a
                  site's own word is the only sign of which version it runs.
                </dd>
              </div>
            )}
            {state.accounts && (
              <div>
                <dt>Some infrastructure changes cannot be undone.</dt>
                <dd>
                  Xenon marks what a plan deletes or replaces before you
                  approve it, and going back is another plan that you approve.
                  It cannot bring back the data something held. A plan shows
                  what Terraform reports; a provider can do more than it says.
                </dd>
              </div>
            )}
          </dl>
        </section>

        <section className="closing">
          <h2>A sample report is already open.</h2>
          <p>
            PasarKita is a synthetic online shop with{" "}
            {plural(state.findings.length, "finding")} to work through. No
            account needed.
          </p>
          <a className="button primary" href="#console/review">
            Open workspace
          </a>
        </section>
      </main>
      <footer>
        <Wordmark />
        <p>Security triage for small development teams.</p>
        <a href="#console/connect">Command line and MCP</a>
      </footer>
    </div>
  );
}

function Privacy({ state, finding }: { state: View; finding: Finding }) {
  // The same code that answers the agent on the server, run on your data.
  const payload = useMemo(() => {
    const s = session({ findings: state.findings, demo: state.demo });
    s.call("inventory", {});
    const out = s.call("evidence", { ids: [finding.id] }) as {
      sources?: object[];
    };
    return out.sources?.[0];
  }, [state, finding]);
  return (
    <section id="privacy" className="privacy">
      <div className="you">
        <h2>What you see</h2>
        <Level level={finding.level} />
        <p className="privacy-title">{finding.title}</p>
        <dl>
          <div>
            <dt>File</dt>
            <dd>
              <code>{place(finding)}</code>
            </dd>
          </div>
          <div>
            <dt>Rule</dt>
            <dd>
              <code>{finding.rule}</code>
            </dd>
          </div>
          <div>
            <dt>In the report</dt>
            <dd>
              <code>{finding.refs.join(" ")}</code>
            </dd>
          </div>
        </dl>
      </div>
      <div className="model">
        <h2>What the model sees</h2>
        <dl className="payload">
          {Object.entries(payload ?? {}).map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd className={key === "path" ? "masked" : undefined}>
                {key === "path" ? (
                  <>
                    <s aria-hidden="true">
                      {"\u00a0".repeat(finding.path.length)}
                    </s>
                    {String(value)}
                  </>
                ) : (
                  JSON.stringify(value)
                )}
              </dd>
            </div>
          ))}
        </dl>
        <p>
          This is the exact record the agent gets when it opens this finding.
          Paths you type into a goal
          or a question are masked too, and real ones are put back only when
          the answer reaches you.{" "}
          {state.engine.source === "rules"
            ? "No model is connected, so nothing is sent at all."
            : state.engine.blocked
              ? "The chosen model cannot run now, so nothing is sent."
              : "It goes to " + state.engine.name + "."}
        </p>
        {state.accounts && (
          <p>
            Work on code is separate. A runner does it on your own machine, and
            a coding agent sees a repository only if you allow that repository
            there. To fix a finding, the model provider you choose on that machine
            sees the code too. This server gets file names and the model's
            written summary, not the files or the test output. Longer quotes of
            code are cut out of that summary; a short one can remain. For a
            change of infrastructure, this server gets the plan you approve:
            names, and values that Terraform does not mark as sensitive. It
            never gets a cloud token or what Terraform printed.
          </p>
        )}
      </div>
    </section>
  );
}

const sample = [
  "Report imported, 6 findings",
  "XE-101 approved as TK-1, owner Backend",
  "XE-103 declined, owner Data",
  "TK-1 confirmed fixed",
];
async function build(events: string[]) {
  const out: Entry[] = [];
  for (const [version, event] of events.entries()) {
    const entry = {
      version,
      event,
      created: "2026-01-0" + (version + 1) + "T09:00:00.000Z",
      prev: out.at(-1)?.hash ?? "0".repeat(64),
      digest: null,
    };
    out.push({ ...entry, hash: await seal(entry) });
  }
  return out;
}

function Tamper() {
  const [events, setEvents] = useState(sample);
  const [original, setOriginal] = useState<Entry[]>();
  const [now, setNow] = useState<Entry[]>();
  useEffect(() => {
    if (globalThis.crypto?.subtle) void build(sample).then(setOriginal);
  }, []);
  useEffect(() => {
    let live = true;
    if (globalThis.crypto?.subtle)
      void build(events).then((next) => live && setNow(next));
    return () => {
      live = false;
    };
  }, [events]);
  const broken =
    now && original ? now.findIndex((e, i) => e.hash !== original[i].hash) : -1;
  const chain = useRef<HTMLOListElement>(null);
  const wasBroken = useRef(-1);
  useEffect(() => {
    // Only when seals newly break, not on every letter typed afterwards.
    if (broken >= 0 && (wasBroken.current < 0 || broken < wasBroken.current))
      chain.current?.querySelectorAll("li.bad .seal").forEach(recoil);
    wasBroken.current = broken;
  }, [broken]);
  return (
    <section id="verify" className="tamper">
      <div className="tamper-head">
        <h2>Try to change the past.</h2>
        <p>
          Edit any line of this example. Each entry is hashed with the one
          before it, so a single changed letter breaks that seal and every seal
          after it.
        </p>
        <p className="tamper-status" role="status">
          {!globalThis.crypto?.subtle ? (
            "This browser only calculates hashes over HTTPS or on localhost, so the example cannot run here."
          ) : broken < 0 ? (
            <span className="ok">All four seals match.</span>
          ) : (
            <>
              <span className="bad">
                Broken from entry {broken + 1}.{" "}
                {plural(4 - broken, "seal no longer matches", "seals no longer match")}
                .
              </span>{" "}
              <button
                type="button"
                className="text-button"
                onClick={() => setEvents(sample)}
              >
                Undo the edit
              </button>
            </>
          )}
        </p>
      </div>
      <ol className="links" ref={chain}>
        {events.map((event, i) => {
          const bad = broken >= 0 && i >= broken;
          const hash = now?.[i].hash;
          return (
            <li key={i} className={bad ? "bad" : undefined}>
              {hash ? <Seal hash={hash} /> : <span className="seal" />}
              <label>
                <span>Entry {i + 1}</span>
                <input
                  value={event}
                  maxLength={80}
                  spellCheck={false}
                  onChange={(e) =>
                    setEvents(events.with(i, e.target.value))
                  }
                />
              </label>
              <code>{hash ? short(hash) : ""}</code>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

