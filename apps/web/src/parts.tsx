import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, Copy } from "@phosphor-icons/react";
import type { Finding } from "../../../packages/reports/index.ts";
import { cleanCopy, levels, place } from "./lib.ts";
import { pulseControl, useFlipList } from "./motion.ts";

/**
 * Restored fd1324c geometric Xenon refraction prism wordmark.
 */
export function Wordmark() {
  return (
    <span className="wordmark">
      <svg
        className="xe-brand-glyph"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M4.5 4.5L11.2 12L4.5 19.5H8.3L13.1 14.1L15.7 12L8.3 4.5H4.5Z"
          fill="#F4F6FA"
        />
        <path
          d="M19.5 4.5H15.7L12.1 8.6L14 10.7L19.5 4.5Z"
          fill="#5AC2FF"
        />
        <path
          d="M14 13.3L12.1 15.4L15.7 19.5H19.5L14 13.3Z"
          fill="#F4F6FA"
        />
      </svg>
      <span>Xenon</span>
    </span>
  );
}

export const Level = ({ level }: { level: string }) => (
  <span className={"level level-" + level}>{levels[level] ?? "Unrated"}</span>
);

export function Code({ title, children }: { title: string; children: string }) {
  const [copied, setCopied] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  return (
    <figure className="code">
      <figcaption>
        <span>{title}</span>
        <button
          ref={btnRef}
          type="button"
          className="text-button"
          data-copied={copied ? "true" : undefined}
          onClick={() =>
            navigator.clipboard?.writeText(children).then(
              () => {
                setCopied(true);
                pulseControl(btnRef.current);
                setTimeout(() => setCopied(false), 1600);
              },
              () => {},
            )
          }
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span>{copied ? "Copied" : "Copy"}</span>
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
  focusedIndex = -1,
  highlightedId = "",
  onFocusIndex,
  onHoverId,
}: {
  rows: Finding[];
  onOpen: (f: Finding) => void;
  status?: (f: Finding) => ReactNode;
  empty: string;
  focusedIndex?: number;
  highlightedId?: string;
  onFocusIndex?: (idx: number) => void;
  onHoverId?: (id: string) => void;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const rowKey = rows.map((r) => r.key).join(",");
  useFlipList(listRef, rowKey);

  useEffect(() => {
    if (focusedIndex < 0 || !listRef.current) return;
    const item = listRef.current.querySelector<HTMLElement>(
      `[data-row-index="${focusedIndex}"]`,
    );
    item?.focus?.({ preventScroll: true });
    item?.scrollIntoView?.({ block: "nearest" });
  }, [focusedIndex]);

  if (!rows.length) {
    return (
      <div className="xe-ledger">
        <p className="empty">{empty}</p>
      </div>
    );
  }

  return (
    <div className="xe-ledger">
      <div className="xe-ledger-head" aria-hidden="true">
        <span>Severity</span>
        <span>Finding</span>
        <span>Location</span>
        <span className="xe-ledger-head-right">Status</span>
        <span />
      </div>
      <ul ref={listRef} className="rows">
        {rows.map((f, idx) => (
          <li key={f.key} data-flip-id={f.key}>
            <button
              type="button"
              className={
                "row row-" +
                f.level +
                (highlightedId === f.id ? " highlighted" : "")
              }
              data-row-index={idx}
              data-focused={focusedIndex === idx ? "true" : undefined}
              onMouseEnter={() => {
                onFocusIndex?.(idx);
                onHoverId?.(f.id);
              }}
              onMouseLeave={() => onHoverId?.("")}
              onFocus={() => {
                onFocusIndex?.(idx);
                onHoverId?.(f.id);
              }}
              onClick={() => onOpen(f)}
            >
              <Level level={f.level} />
              <span className="row-main">
                <strong>{cleanCopy(f.title)}</strong>
                <span className="xe-row-meta">
                  <span>{f.id}</span>
                  <span>/</span>
                  <span>{f.rule}</span>
                  <span>/</span>
                  <span>{cleanCopy(f.tool)}</span>
                </span>
                {f.conflict && <em>Scanners disagree about this one</em>}
              </span>
              <span className="xe-row-path">
                <code>{place(f)}</code>
              </span>
              <span className="row-side">
                <span className="row-status">{status?.(f)}</span>
              </span>
              <ArrowUpRight className="row-arrow" weight="bold" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
