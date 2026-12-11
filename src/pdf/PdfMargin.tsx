// Supporting chrome around the PDF pages: toolbar page-number input, outline/contents sidebar,
// and the citation margin column beside the pages.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { OutlineItem } from "../workspace/pdf";
import type { Citation } from "./annotations";
import { EDGE, keyOf, MARGIN, nameOf } from "./overlays";

/** The page you're on, out of how many: typing a page's number (and Enter) goes there. */
export function PageBox({ page, pages, onGo }: { page: number; pages: number; onGo: (page: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const go = () => {
    const wanted = Number(typed);
    if (Number.isInteger(wanted) && wanted >= 1 && wanted <= pages) onGo(wanted);
    setTyped(null);
  };
  return (
    <span className="flex items-center gap-1 tabular-nums">
      <input
        aria-label="Page"
        inputMode="numeric"
        value={typed ?? String(page)}
        // (Selected after the click, which would otherwise undo it: typing replaces the number.)
        onFocus={(event) => {
          const input = event.target;
          setTimeout(() => input.select(), 0);
        }}
        onChange={(event) => setTyped(event.target.value.replace(/\D/g, ""))}
        onKeyDown={(event) => {
          if (event.key === "Enter") go();
          if (event.key === "Escape") {
            setTyped(null);
            event.currentTarget.blur();
          }
        }}
        onBlur={() => setTyped(null)}
        className="w-9 rounded border border-transparent bg-transparent px-1 py-0.5 text-right text-neutral-700 hover:border-neutral-200 focus:border-accent-500 focus:bg-white focus:outline-none"
        style={{ width: `${Math.max(2, String(pages).length) + 1.5}ch` }}
      />
      <span>/ {pages}</span>
    </span>
  );
}

/**
 * A PDF's contents, beside its pages: its chapters, and their sections under them. Choosing one
 * goes to where it starts; the one you're reading is marked.
 */
export function Contents({ outline, reading, onGo }: { outline: OutlineItem[]; reading?: OutlineItem; onGo: (item: OutlineItem) => void }) {
  const panel = useRef<HTMLElement>(null);
  // The one being read stays in view as you read on.
  useEffect(() => {
    panel.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [reading]);

  const list = (items: OutlineItem[], depth: number) => (
    <ul>
      {items.map((item, i) => (
        <li key={i}>
          <button
            disabled={item.page === undefined}
            aria-current={item === reading ? "true" : undefined}
            onClick={() => onGo(item)}
            className={`flex w-full items-baseline gap-2 rounded-md py-1 pr-2 text-left leading-snug hover:bg-neutral-100 disabled:text-neutral-400 disabled:hover:bg-transparent ${
              item === reading ? "bg-neutral-100 font-medium text-neutral-900" : "text-neutral-700"
            } ${depth === 0 ? "text-[13px]" : "text-xs"}`}
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            <span className="min-w-0 flex-1">{item.title}</span>
            {item.page !== undefined && (
              <span aria-hidden className="shrink-0 text-[11px] text-neutral-400 tabular-nums">
                {item.page}
              </span>
            )}
          </button>
          {item.items.length > 0 && list(item.items, depth + 1)}
        </li>
      ))}
    </ul>
  );
  return (
    <nav ref={panel} aria-label="Contents" className="w-60 shrink-0 overflow-y-auto border-r border-neutral-100 bg-white p-2">
      {list(outline, 0)}
    </nav>
  );
}

/**
 * The margin: next to each passage, the paragraph that cites it (pushed down when they'd overlap).
 * Other notes' paragraphs say which note they're from. Placed once the pages are laid out, and again
 * whenever they change size (as they're drawn, or zoomed).
 */
export function Margin({
  citations,
  pages,
  marks,
  onOpen,
  onPoint,
  pointedKeys,
}: {
  citations: Citation[];
  /** The pages' boxes, by number. */
  pages: Map<number, HTMLElement>;
  /** Where each cited part is on its page. */
  marks: Record<string, number>;
  onOpen: (c: Citation) => void;
  /** The mouse is over a note (or no longer is, null): what it's about lights up. */
  onPoint: (c: Citation | null) => void;
  /** The passages the mouse is over on the pages: their notes light up. */
  pointedKeys: string[];
}) {
  const column = useRef<HTMLElement>(null);
  const ordered = [...citations].sort((a, b) => a.page - b.page || (marks[keyOf(a)] ?? 0) - (marks[keyOf(b)] ?? 0));

  const arrange = useCallback(() => {
    let below = 0;
    for (const card of column.current?.querySelectorAll<HTMLElement>("[data-mark]") ?? []) {
      const wanted = (pages.get(Number(card.dataset.page))?.offsetTop ?? 0) + Number(card.dataset.mark);
      const at = Math.max(wanted, below);
      card.style.top = `${at}px`;
      below = at + card.offsetHeight + 8;
    }
  }, [pages]);
  useLayoutEffect(arrange);
  useEffect(() => {
    const content = column.current?.parentElement;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(arrange);
    observer.observe(content);
    return () => observer.disconnect();
  }, [arrange]);

  return (
    // (A little room from the reader's edge on the right, as from the pages on the left.)
    <aside ref={column} aria-label="Notes on this PDF" className="absolute top-0 bottom-0" style={{ right: EDGE, width: MARGIN - 24 - EDGE }}>
      {ordered.map((a) => (
        <button
          key={keyOf(a)}
          data-page={a.page}
          data-mark={marks[keyOf(a)] ?? 0}
          // (The note it's in, on hovering it: not on the card, to keep it short.)
          title={nameOf(a.note)}
          data-pointed={pointedKeys.includes(keyOf(a)) ? "true" : undefined}
          onMouseEnter={() => onPoint(a)}
          onMouseLeave={() => onPoint(null)}
          onClick={() => onOpen(a)}
          className={`absolute top-0 left-0 w-full rounded-lg text-left shadow-[0_1px_3px_rgba(15,23,42,0.1)] ring-1 ring-slate-200/80 transition-colors hover:ring-slate-300 ${
            pointedKeys.includes(keyOf(a)) ? "bg-orange-50" : "bg-white"
          } ${
            a.source ? "p-2.5" : "p-2 opacity-90"
          }`}
        >
          {a.context && (
            // (In a list: the bullet it's in, in full, as a hint of what it's about.)
            <span className="mb-0.5 block text-[11px] leading-snug text-neutral-400">
              {a.context}
            </span>
          )}
          {a.text ? (
            <span className={`block leading-snug ${a.source ? "line-clamp-8 text-[13px] text-neutral-800" : "line-clamp-4 text-xs text-neutral-700"}`}>
              {a.text}
            </span>
          ) : (
            // (Nothing written yet: what it's about.)
            <span className="line-clamp-3 block text-xs leading-snug text-neutral-400 italic">
              {a.quote !== undefined ? `“${a.quote}”` : `A note on page ${a.page}`}
            </span>
          )}
        </button>
      ))}
    </aside>
  );
}
