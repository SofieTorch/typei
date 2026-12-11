// Interactive overlays shown on PDF pages: citation previews, internal link / figure popups,
// note-link underlines with hover previews, and draggable note marks, plus shared layout constants.

import { mdiNoteText } from "@mdi/js";
import { Icon } from "@mdi/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "../api";
import { NotePreview, shownText } from "../board/cards";
import { type Format, noteFormat } from "../editor/formatting";
import { textOf } from "../editor/noteLinks";
import { findPaper } from "../explorer/Library";
import type { PdfDocument, PdfLink, PdfPage } from "../workspace/pdf";
import type { Region } from "../workspace/pdfText";
import { type Annotation, type Citation, type Colour, isZoteroPaper, startOfNote } from "./annotations";
import type { Rect } from "./textLayer";

/** An area of a page, in the page's points from its top left. */
export type Area = { page: number; x: number; y: number; width: number; height: number };

/** The colours of annotations: a swatch (and a note's mark), a highlight, an area's outline. */
export const SWATCHES: Record<Colour, string> = { yellow: "bg-yellow-400", green: "bg-green-500", blue: "bg-sky-500", pink: "bg-pink-400", purple: "bg-violet-500" };
export const HIGHLIGHTS: Record<Colour, string> = {
  yellow: "bg-yellow-300/45",
  green: "bg-green-300/45",
  blue: "bg-sky-300/45",
  pink: "bg-pink-300/45",
  purple: "bg-violet-300/45",
};
export const AREAS: Record<Colour, string> = {
  yellow: "bg-yellow-300/10 ring-yellow-400",
  green: "bg-green-300/10 ring-green-500",
  blue: "bg-sky-300/10 ring-sky-500",
  pink: "bg-pink-300/10 ring-pink-400",
  purple: "bg-violet-300/10 ring-violet-500",
};
/** What a note in the margin is about, while the mouse is over it: lit up in a colour no highlight has. */
export const POINTED = "pointer-events-none absolute z-[5] rounded-[3px] bg-orange-400/30";

/** A note's mark on a page, in pixels. */
export const NOTE_SIZE = 20;

export const areaStyle = (area: { x: number; y: number; width: number; height: number }, scale: number) => ({
  left: area.x * scale,
  top: area.y * scale,
  width: area.width * scale,
  height: area.height * scale,
});

/** Room for the margin's notes, at the right of the pages. */
export const MARGIN = 248;
/** Room between the margin's notes and the reader's edge. */
export const EDGE = 16;
/** A note's name: its file's, without the folder or extension. */
export const nameOf = (path: string) => path.split("/").pop()!.replace(/\.[^.]+$/, "");

/** A citation's key: its page first (the page's passages are found together). */
export const keyOf = (c: Citation) =>
  `${c.page}|${c.note}|${c.quote ?? ""}|${c.nth ?? 1}|${c.point ? `${c.point.x},${c.point.y}` : ""}|${c.area ? Object.values(c.area).join(",") : ""}|${c.at}`;

/**
 * Keeps a preview shown beside something on a page (below it, `gap` apart) inside the reader's
 * shown part: moved left if it would go past its right edge (right, past its left), and above
 * the thing if it would go past its bottom. Measured each time it's shown (`shown` changes).
 */
export function useInView(box: React.RefObject<HTMLElement | null>, shown: unknown, beside: { height: number; gap: number; side?: boolean }) {
  useLayoutEffect(() => {
    const element = box.current;
    const scroller = element?.closest<HTMLElement>("[data-pdf-scroller]");
    if (!element || !scroller) return;
    element.style.transform = "";
    const view = scroller.getBoundingClientRect();
    const at = element.getBoundingClientRect();
    const margin = 8;
    let dx = 0;
    if (at.right > view.right - margin) dx = view.right - margin - at.right;
    if (at.left + dx < view.left + margin) dx = view.left + margin - at.left;
    // (Above it: up by its own height, the thing's, and the gap on both sides. Shown at its side
    // instead: up just enough.)
    const over = at.bottom - (view.bottom - margin);
    const dy = over <= 0 ? 0 : beside.side ? -over : -(at.height + beside.height + 2 * beside.gap);
    if (dx || dy) element.style.transform = `translate(${Math.round(dx)}px, ${Math.round(dy)}px)`;
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * A note citing a passage, in the passage's pop-up: the whole note as it shows it (without its
 * properties), scrolled to the part citing the passage, which is marked; scroll it for the rest.
 */
export function CitationPreview({ citation, format }: { citation: Citation; format: Format }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    textOf(citation.note).then(
      (whole) => current && setText(shownText(whole, format, {})?.text ?? citation.written ?? ""),
      () => current && setText(citation.written ?? ""),
    );
    return () => {
      current = false;
    };
  }, [citation.note, citation.written, format]);
  if (text === null) return <span className="block px-2 leading-snug text-neutral-800">{citation.text}</span>;
  return (
    <div className="max-h-64 overflow-x-hidden overflow-y-auto overscroll-contain text-[13px] [&_.card-note]:px-2 [&_.card-note]:py-0">
      <NotePreview text={text} format={format} path={citation.note} marked={citation.written} margin={false} />
    </div>
  );
}

/**
 * A link on a page to a place in the PDF, like a citation to its reference in the bibliography:
 * hovering it a moment shows the text there (the reference), and the paper in Zotero if it's
 * there, to open. The preview stays while the mouse is over it, to click Open.
 */
export function PlaceLink({
  link,
  label,
  scale,
  document,
  inactive,
  onFollow,
  paperFor,
  onOpenPaper,
}: {
  link: PdfLink & { page: number; top?: number; left?: number; figure?: { name?: string } };
  label: string;
  scale: number;
  document: PdfDocument;
  inactive: boolean;
  onFollow: (newPane: boolean) => void;
  paperFor: (reference: string) => Promise<api.ZoteroItem | null>;
  onOpenPaper: (paper: api.ZoteroItem) => void;
}) {
  // (A figure's link: the figure, its part of the page drawn; otherwise the text there, like a reference.)
  const [preview, setPreview] = useState<{ text: string; paper: api.ZoteroItem | null } | { figure: Region; page: PdfPage } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useInView(box, preview, { height: link.height * scale, gap: 4 });
  const showing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hiding = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wanted = useRef(false);
  useEffect(
    () => () => {
      clearTimeout(showing.current);
      clearTimeout(hiding.current);
    },
    [],
  );
  const stay = () => {
    wanted.current = true;
    clearTimeout(hiding.current);
  };
  const leave = () => {
    wanted.current = false;
    clearTimeout(showing.current);
    hiding.current = setTimeout(() => setPreview(null), 150);
  };
  const show = () => {
    stay();
    if (preview) return;
    showing.current = setTimeout(async () => {
      const page = await document.page(link.page).catch(() => null);
      if (link.figure && page?.figureAt && page.drawPart) {
        const figure = await page.figureAt(link.top ?? 0, link.left, link.figure.name).catch(() => null);
        if (figure && wanted.current) return setPreview({ figure, page });
      }
      const text = (await page?.textAt?.(link.top ?? 0, link.left).catch(() => ""))?.trim();
      if (!text || !wanted.current) return;
      setPreview({ text, paper: null });
      const paper = await paperFor(text);
      if (paper && wanted.current) setPreview({ text, paper });
    }, 300);
  };
  return (
    <>
      <a
        href="#"
        aria-label={label}
        data-link-preview
        draggable={false}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerEnter={show}
        onPointerLeave={leave}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onFollow(event.metaKey || event.ctrlKey);
        }}
        className={`absolute rounded-[2px] hover:bg-accent-400/10 ${inactive ? "pointer-events-none" : "cursor-pointer"}`}
        style={areaStyle(link, scale)}
      />
      {preview && (
        <div
          ref={box}
          role="tooltip"
          data-link-preview
          onPointerEnter={stay}
          onPointerLeave={leave}
          onPointerDown={(event) => event.stopPropagation()}
          className={`absolute z-30 flex flex-col gap-2 rounded-lg bg-white text-xs text-neutral-700 shadow-[0_4px_24px_rgba(0,0,0,0.16)] ring-1 ring-neutral-200 ${
            "figure" in preview ? "p-2" : "w-80 p-3"
          }`}
          style={{ left: link.x * scale, top: (link.y + link.height) * scale + 4 }}
        >
          {"figure" in preview ? (
            <FigurePart page={preview.page} region={preview.figure} label={`Figure on page ${link.page}`} />
          ) : (
            <p className="line-clamp-6 leading-snug select-text">{preview.text}</p>
          )}
          {"paper" in preview && preview.paper && (
            <div className="flex items-end gap-2 border-t border-neutral-100 pt-2">
              <div className="min-w-0 flex-1">
                <div className="text-[10px] tracking-wide text-neutral-400 uppercase">In your Zotero library</div>
                <div className="truncate font-medium text-neutral-800" title={preview.paper.title}>
                  {preview.paper.title}
                </div>
                <div className="truncate text-neutral-500">{[preview.paper.authors.join(", "), preview.paper.year].filter(Boolean).join(" · ")}</div>
              </div>
              {preview.paper.pdf && (
                <button
                  onClick={() => {
                    setPreview(null);
                    onOpenPaper(preview.paper!);
                  }}
                  className="shrink-0 rounded-md bg-neutral-800 px-2 py-1 text-white hover:bg-neutral-700"
                >
                  Open
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** The largest a figure's preview is drawn, in pixels (a figure across a page's columns is wider). */
const FIGURE_SIZE = { width: 560, height: 420 };

/** A part of a page (a figure), drawn as large as fits a preview. */
function FigurePart({ page, region, label }: { page: PdfPage; region: Region; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const width = Math.min(FIGURE_SIZE.width, region.width * 1.5, (FIGURE_SIZE.height * region.width) / region.height);
  useEffect(() => {
    if (canvas.current) page.drawPart?.(canvas.current, region, width).catch(() => {});
  }, [page, region, width]);
  return <canvas ref={canvas} role="img" aria-label={label} className="block" style={{ width, height: (width * region.height) / region.width }} />;
}

/**
 * What a link's preview says: the start of a note; a Zotero paper's authors and year; where a PDF
 * is. Null if it isn't there.
 */
async function previewOf(target: string): Promise<string | null> {
  if (isZoteroPaper(target)) {
    const paper = await findPaper(target.slice("zotero:".length));
    return paper ? [paper.authors.join(", "), paper.year].filter(Boolean).join(" · ") || "A paper in Zotero." : null;
  }
  if (/\.pdf$/i.test(target)) return target.includes("/") ? `A PDF in ${target.slice(0, target.lastIndexOf("/"))}` : "A PDF";
  return startOfNote(target);
}

/**
 * Words on a page linking to a note or another PDF: underlined like a link. Clicking opens the note; hovering a
 * moment shows the start of it; right-clicking, its menu.
 */
export function NoteLinkMark({
  note,
  to,
  title,
  rects,
  inactive,
  onOpen,
  onMenu,
}: {
  /** The note (its path in the workspace), or null if the link can't be followed. */
  note: string | null;
  /** The link's address, as kept, and the title of the PDF it goes to (if it has one). */
  to: string;
  title?: string;
  rects: Rect[];
  /** While placing a note or choosing an area, it's in the way: not clickable. */
  inactive: boolean;
  onOpen: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const name = title ?? (note ?? to).split("/").pop()!.replace(/\.[^.]+$/, "");
  /**
   * The preview, once read: a note's text (without its properties), shown as in the editor; or
   * what a PDF is; null: there's no such note or PDF.
   */
  const [preview, setPreview] = useState<{ note: string; format: Format; text: string } | { text: string | null } | null>(null);
  const showing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hiding = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wanted = useRef(false);
  useEffect(
    () => () => {
      clearTimeout(showing.current);
      clearTimeout(hiding.current);
    },
    [],
  );
  const first = rects[0];
  const last = rects[rects.length - 1];
  const box = useRef<HTMLDivElement>(null);
  useInView(box, preview, { height: last && first ? last.top + last.height - first.top : 0, gap: 6 });
  // (It stays while the mouse is over it, to scroll it; it goes a moment after the mouse leaves both.)
  const stay = () => {
    wanted.current = true;
    clearTimeout(hiding.current);
  };
  const leave = () => {
    wanted.current = false;
    clearTimeout(showing.current);
    hiding.current = setTimeout(() => setPreview(null), 150);
  };
  async function read(target: string) {
    const format = noteFormat(target);
    if (!format) return { text: await previewOf(target) };
    const text = await textOf(target).catch(() => null);
    if (text === null) return { text: null };
    return { note: target, format, text: shownText(text, format, {})?.text ?? "" };
  }
  return (
    <>
      <a
        href="#"
        aria-label={name}
        data-link-preview
        draggable={false}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerEnter={() => {
          stay();
          if (preview) return;
          showing.current = setTimeout(() => {
            if (!note) return setPreview({ text: null });
            read(note).then((found) => wanted.current && setPreview(found));
          }, 250);
        }}
        onPointerLeave={leave}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onOpen();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onMenu(event.clientX, event.clientY);
        }}
        // (Its pieces are placed on the page: the link itself takes no room.)
        className={`contents ${inactive ? "pointer-events-none" : ""}`}
      >
        {rects.map((r, i) => (
          <span
            key={i}
            data-note-link
            className={`absolute rounded-[2px] border-b-[1.5px] border-accent-600/80 hover:bg-accent-400/15 ${inactive ? "pointer-events-none" : "cursor-pointer"}`}
            style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
          />
        ))}
      </a>
      {preview && first && (
        <div
          ref={box}
          role="tooltip"
          data-link-preview
          onPointerEnter={stay}
          onPointerLeave={leave}
          onPointerDown={(event) => event.stopPropagation()}
          className={`absolute z-30 flex flex-col rounded-lg bg-white text-xs text-neutral-700 shadow-[0_4px_24px_rgba(0,0,0,0.16)] ring-1 ring-neutral-200 ${
            // (Wide for a note to read; small when there's only a line to say, as for an empty note.)
            "note" in preview && preview.text.trim() ? "w-[26rem]" : "w-64"
          }`}
          style={{ left: first.left, top: last.top + last.height + 6 }}
        >
          <span className="px-3 pt-2.5 pb-1 text-[11px] font-medium text-neutral-500">{name}</span>
          {"note" in preview ? (
            // The note as the editor shows it, scrolled to read more of it (like a code editor's hover documentation).
            <div className="note-preview max-h-80 overflow-x-hidden overflow-y-auto overscroll-contain pb-1 text-[13px]">
              {preview.text.trim() ? (
                <NotePreview text={preview.text} format={preview.format} path={preview.note} margin={false} />
              ) : (
                <p className="px-3 pb-2.5 text-neutral-400">An empty note.</p>
              )}
            </div>
          ) : (
            <span className={`line-clamp-6 px-3 pb-3 leading-snug ${preview.text === null ? "text-neutral-400" : ""}`}>
              {preview.text === null
                ? note && !noteFormat(note)
                  ? "Not there anymore."
                  : "Not created yet: clicking the link makes it."
                : preview.text || "An empty note."}
            </span>
          )}
        </div>
      )}
    </>
  );
}

/**
 * A note's mark on a page (a note at a spot). Clicking it opens its note; hovering it shows a
 * preview of the notes citing it; dragging it moves it (a few pixels' wobble is still a click).
 */
export function NoteMark({
  annotation,
  page,
  scale,
  citations,
  onOpen,
  onMove,
}: {
  annotation: Annotation & { type: "note" };
  page: number;
  scale: number;
  citations: Citation[];
  onOpen: () => void;
  onMove: (to: { x: number; y: number }) => void;
}) {
  /** While dragging: how far it's been moved, in pixels. */
  const [moved, setMoved] = useState<{ dx: number; dy: number } | null>(null);
  const [preview, setPreview] = useState(false);
  const previewBox = useRef<HTMLDivElement>(null);
  useInView(previewBox, preview, { height: NOTE_SIZE, gap: 6, side: true });
  const hovering = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Set when a drag ends, so the click that follows doesn't open the note. */
  const dragged = useRef(false);
  const previewId = `note-preview-${annotation.id}`;

  useEffect(() => () => clearTimeout(hovering.current), []);

  function startDrag(event: React.PointerEvent) {
    event.stopPropagation();
    if (event.button !== 0) return;
    const start = { x: event.clientX, y: event.clientY };
    let far = false;
    const onPointerMove = (e: PointerEvent) => {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!far && Math.hypot(dx, dy) < 4) return;
      far = true;
      setPreview(false);
      setMoved({ dx, dy });
    };
    const onPointerUp = (e: PointerEvent) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      setMoved(null);
      if (!far) return;
      dragged.current = true;
      onMove({
        x: Math.max(0, annotation.x + (e.clientX - start.x) / scale),
        y: Math.max(0, annotation.y + (e.clientY - start.y) / scale),
      });
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  }

  const left = annotation.x * scale + (moved?.dx ?? 0);
  const top = annotation.y * scale + (moved?.dy ?? 0);
  return (
    <>
      <button
        aria-label={`Note on page ${page}`}
        aria-describedby={preview ? previewId : undefined}
        onPointerDown={startDrag}
        onPointerEnter={() => {
          clearTimeout(hovering.current);
          hovering.current = setTimeout(() => setPreview(true), 250);
        }}
        onPointerLeave={() => {
          clearTimeout(hovering.current);
          setPreview(false);
        }}
        onClick={() => {
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          onOpen();
        }}
        className={`absolute z-10 flex items-center justify-center rounded-[4px] text-white shadow-[0_1px_3px_rgba(0,0,0,0.25)] ${SWATCHES[annotation.colour]} ${
          moved ? "cursor-grabbing" : "cursor-pointer"
        }`}
        style={{ left, top, width: NOTE_SIZE, height: NOTE_SIZE }}
      >
        <Icon path={mdiNoteText} size="14px" />
      </button>
      {preview && citations.length > 0 && (
        <div
          ref={previewBox}
          id={previewId}
          role="tooltip"
          className="pointer-events-none absolute z-30 flex w-64 flex-col gap-2 rounded-lg bg-white p-3 text-xs text-neutral-700 shadow-[0_4px_24px_rgba(0,0,0,0.16)] ring-1 ring-neutral-200"
          style={{ left: left + NOTE_SIZE + 6, top }}
        >
          {citations.map((c) => (
            <div key={`${c.note}|${c.at}`}>
              <div className="mb-0.5 text-[11px] text-neutral-400">{c.note.split("/").pop()!.replace(/\.[^.]+$/, "")}</div>
              <p className="line-clamp-6 leading-snug">{c.text || "An empty note."}</p>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
