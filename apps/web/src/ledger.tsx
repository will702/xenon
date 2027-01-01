import { useRef, useState } from "react";
import { cleanCopy, plural, short, when, type Ledger } from "./lib.ts";
import { Seal } from "./seal.tsx";
import { useStaggerEntrance } from "./motion.ts";

export function LedgerPage({
  ledger,
  project,
}: {
  ledger?: Ledger;
  project: string;
}) {
  const [receipt, setReceipt] = useState("");
  const chainRef = useRef<HTMLOListElement>(null);
  useStaggerEntrance(chainRef, "li", ledger?.entries.length ?? 0);
  if (!ledger) {
    return (
      <div className="xe-empty-stage">
        <p>The log could not be loaded yet.</p>
      </div>
    );
  }
  const { entries, check, checkpoint } = ledger;
  const last = entries.at(-1);
  const wanted = receipt.toLowerCase().match(/[0-9a-f]{64}/)?.[0];
  const found = entries.find((e) => e.hash === wanted);

  const download = (name: string, content: object) => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(content, null, 2)], {
        type: "application/json",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url));
  };

  const save = () => {
    if (!last?.hash) return;
    const { version, created, hash } = last;
    download("xenon-receipt-" + version + ".json", {
      project,
      version,
      created,
      hash,
    });
  };

  return (
    <div className="xe-stack">
      <div className="page-head">
        <h1>Ledger</h1>
        <p>
          Every change to this workspace is hashed together with the one before
          it. Your browser recalculated the whole log just now.
        </p>
      </div>

      <div
        className={
          "verdict" + (check ? (check.ok ? " verified" : " broken") : "")
        }
        role="status"
      >
        {last?.hash && <Seal hash={last.hash} />}
        <div>
          <strong>
            {!check
              ? "This browser cannot check hashes on an insecure address"
              : check.ok
                ? plural(check.sealed, "entry", "entries") + " verified"
                : check.broken !== undefined
                  ? "The log breaks at entry " + check.broken
                  : "Nothing is sealed yet"}
          </strong>
          <p>
            {!check
              ? "Open Xenon over HTTPS or on localhost to verify the log."
              : (check.reason ??
                (check.unsealed
                  ? plural(check.unsealed, "older entry", "older entries") +
                    " from before sealing cannot be verified."
                  : "No entry was changed, removed or reordered."))}
          </p>
        </div>
        <button
          type="button"
          className="button quiet"
          disabled={!last?.hash}
          onClick={save}
        >
          Save receipt
        </button>
      </div>

      <div className="xe-ledger-bento">
        <section className="receipt" aria-labelledby="outside-title">
        <h2 id="outside-title">Check it outside this server</h2>
        <p>
          {checkpoint ? (
            <>
              Checkpoint {checkpoint.n}, {when(checkpoint.created)}, published
              this log up to entry {checkpoint.version}
              {checkpoint.url && (
                <>
                  {" "}
                  in a <a href={checkpoint.url}>public repository</a>
                </>
              )}
              {checkpoint.log &&
                (checkpoint.url ? " and" : "") +
                  " in a public transparency log"}
              . Rewriting anything up to that entry would no longer match. Later
              entries are covered by the next checkpoint.
            </>
          ) : ledger.publishes ? (
            "Nothing from this log is published yet. Checkpoints cover workspaces in an account and are made on a schedule."
          ) : (
            "This server publishes no checkpoints, so only a receipt you saved can show that the whole log was rebuilt."
          )}
        </p>
        <p>
          The downloaded file holds the whole workspace. Check it offline with{" "}
          <code>node apps/verify/main.ts</code>.
        </p>
        <div className="actions">
          <button
            type="button"
            className="button quiet"
            onClick={() =>
              download(
                "xenon-log-" + (last?.version ?? 0) + ".json",
                ledger.file,
              )
            }
          >
            Download log
          </button>
        </div>
      </section>

      <section className="receipt" aria-labelledby="receipt-title">
        <h2 id="receipt-title">Check an old receipt</h2>
        <p>
          Whoever runs the server could rewrite the log. A receipt you kept
          stops matching if its entry, or any entry before it, was rewritten.
          It says nothing about later entries, so save a new one now and then.
        </p>
        <label>
          Receipt or hash
          <textarea
            rows={2}
            spellCheck={false}
            value={receipt}
            onChange={(e) => setReceipt(e.target.value)}
          />
        </label>
        <p role="status">
          {receipt.trim() &&
            (!wanted
              ? "That does not contain a 64-character hash."
              : found
                ? "Match. This is entry " +
                  found.version +
                  ", " +
                  when(found.created) +
                  "."
                : "No entry has this hash. The receipt is from another workspace, or the log was rewritten.")}
        </p>
      </section>
      </div>

      <section className="xe-section" aria-labelledby="entries-title">
        <h2 id="entries-title">Entries</h2>
        <div className="xe-audit-ledger">
          <ol ref={chainRef} className="chain">
            {entries.toReversed().map((e) => {
              const parts = e.event.split(" \u00b7 ");
              const headEvent = cleanCopy(parts[0]);
              const tailEvent =
                parts.length > 1 ? cleanCopy(parts.slice(1).join(" / ")) : "";
              return (
                <li
                  key={e.version}
                  className={e.version === check?.broken ? "broken" : undefined}
                >
                  {e.hash ? <Seal hash={e.hash} /> : <span className="seal" />}
                  <div>
                    <p>{headEvent}</p>
                    {tailEvent && <p className="chain-detail">{tailEvent}</p>}
                    <p className="chain-meta">
                      <span>
                        Entry {e.version}, {when(e.created)}
                      </span>
                      {e.hash ? (
                        <code title={e.hash}>{short(e.hash)}</code>
                      ) : (
                        <span>(not sealed)</span>
                      )}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      </section>
    </div>
  );
}
