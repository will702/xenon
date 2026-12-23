import { useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "@phosphor-icons/react";
import type { Finding } from "../../../packages/reports/index.ts";
import { levels, place } from "./lib.ts";
import { pulse, useFlipList } from "./motion.ts";

export function Wordmark() {
  return (
    <span className="wordmark">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <ellipse cx="16" cy="16" rx="14" ry="5.5" />
        <ellipse cx="16" cy="16" rx="14" ry="5.5" transform="rotate(60 16 16)" />
        <ellipse cx="16" cy="16" rx="14" ry="5.5" transform="rotate(120 16 16)" />
      </svg>
      Xenon
    </span>
  );
}

export const Level = ({ level }: { level: string }) => (
  <span className={"level level-" + level}>{levels[level] ?? "Unrated"}</span>
);

export function Code({ title, children }: { title: string; children: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <figure className="code">
      <figcaption>
        {title}
        <button
          type="button"
          className="text-button"
          onClick={(e) => {
            const button = e.currentTarget;
            navigator.clipboard?.writeText(children).then(
              () => {
                pulse(button);
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              },
              () => {},
            );
          }}
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </figcaption>
      <pre tabIndex={0}>{children}</pre>
    </figure>
  );
}

export function Findings({
  rows,
  onOpen,
  status,
  empty,
}: {
  rows: Finding[];
  onOpen: (f: Finding) => void;
  status?: (f: Finding) => ReactNode;
  empty: string;
}) {
  const list = useRef<HTMLUListElement>(null);
  useFlipList(list, rows.map((f) => f.key).join());
  if (!rows.length) return <p className="empty">{empty}</p>;
  return (
    <ul className="rows" ref={list}>
      {rows.map((f) => (
        <li key={f.key} data-flip-id={f.key}>
          <button type="button" className="row" onClick={() => onOpen(f)}>
            <Level level={f.level} />
            <span className="row-main">
              <strong>{f.title}</strong>
              <code>
                {f.id} {f.rule} {place(f)}
              </code>
              {f.conflict && <em>Scanners disagree about this one</em>}
            </span>
            <span className="row-side">{status?.(f)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
