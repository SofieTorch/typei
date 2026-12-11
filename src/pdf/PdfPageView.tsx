// One page of a PDF: drawn lazily when near the viewport, with its selectable text layer,
// highlights, note marks, search matches, internal/external links, and area-selection overlay.

import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "../api";
import { noteFormat } from "../editor/formatting";
import { matchesIn } from "../ui/FindBar";
import type { PdfDocument, PdfLink, PdfPage } from "../workspace/pdf";
import { layerFindText } from "../workspace/pdfText";
import { type Annotation, type Citation, type PageLink, targetOfLink } from "./annotations";
import {
  type Area,
  AREAS,
  areaStyle,
  CitationPreview,
  HIGHLIGHTS,
  keyOf,
  nameOf,
  NOTE_SIZE,
  NoteLinkMark,
  NoteMark,
  PlaceLink,
  POINTED,
  useInView,
} from "./overlays";
import { byLine, onPageOf, quoteRects, type Rect, zoomed } from "./textLayer";

/** One page: its room is kept (from the first page's size) until it's drawn, once in view. */
/** One page (drawn again only when what it shows changes, not each time the reader is). */
export const PdfPageView = memo(function PdfPageView({
  document,
  number,
  scale,
  guess,
  root,
  boxes,
  onMenu,
  choosingArea,
  onPressArea,
  area,
  flash,
  onDragArea,
  citations,
  annotations,
  onMarks,
  placingNote,
  onPlaceNote,
  onMarkMenu,
  onMarkClick,
  onOpenMark,
  onMoveMark,
  onLink,
  citedPopup,
  pointed,
  pointedKeys,
  onPointPassages,
  onOpenCitation,
  paperFor,
  onOpenPaper,
  pdf,
  pageLinks,
  onOpenPageLink,
  onPageLinkMenu,
  onFoundAt,
  findQuery,
  foundCurrent,
  seek,
  onKeepArea,
}: {
  document: PdfDocument;
  number: number;
  scale: number;
  guess: PdfPage;
  root: React.RefObject<HTMLDivElement | null>;
  /** Where each page is, by number (for going to one). */
  boxes: Map<number, HTMLDivElement>;
  /** Right-click: the page's menu, at the mouse. */
  onMenu: (page: number, x: number, y: number) => void;
  /** While choosing an area: pressing the page starts drawing one. */
  choosingArea: boolean;
  onPressArea: (event: React.PointerEvent, page: number, element: HTMLElement) => void;
  /** The area chosen on this page, if it's here; one shown for a moment. */
  area?: Area;
  flash?: Area;
  onDragArea: (event: React.DragEvent, area: Area) => void;
  /** The notes citing this page's parts: their passages are highlighted. */
  citations: Citation[];
  /** This page's annotations: highlights, notes at a spot, areas. */
  annotations: Annotation[];
  /** Says where each cited passage is on the page (its top), once the page's text is there. */
  onMarks: (page: number, tops: Record<string, number>) => void;
  /** While placing a note: clicking the page puts it there (in the page's points). */
  placingNote: boolean;
  onPlaceNote: (page: number, x: number, y: number) => void;
  /** Right-clicking an annotation: its menu, at the mouse. */
  onMarkMenu: (annotation: Annotation, x: number, y: number) => void;
  /** Clicking a highlight or an area: its bar, at the mouse. */
  onMarkClick: (annotation: Annotation, x: number, y: number) => void;
  /** Clicking a note's mark: its note opens. */
  onOpenMark: (annotation: Annotation) => void;
  /** Dragging a note's mark: it moves there (in the page's points). */
  onMoveMark: (annotation: Annotation, to: { x: number; y: number }) => void;
  /** Clicking a link on the page (with ⌘ or Ctrl: in a new pane). */
  onLink: (link: PdfLink, newPane: boolean) => void;
  /** Whether hovering a passage a note cites shows what the note says (while the margin, which shows it, isn't there); opening it. */
  citedPopup: boolean;
  /** A note in the margin the mouse is over, about this page: what it's about lights up. */
  pointed?: Citation;
  /** Passages the mouse is over (their citations' keys): they light up. Saying which (while the margin's there, so their notes light up). */
  pointedKeys: string[];
  onPointPassages: (keys: string[]) => void;
  onOpenCitation: (citation: Citation) => void;
  /** The paper in Zotero a reference is to, if it's there; opening it (beside). */
  paperFor: (reference: string) => Promise<api.ZoteroItem | null>;
  onOpenPaper: (paper: api.ZoteroItem) => void;
  /** The PDF (its links' notes are found from its folder), and its links on this page: words linking to notes. */
  pdf: string;
  pageLinks: PageLink[];
  /** Clicking one of them: its note opens. Right-clicking: its menu, at the mouse. */
  onOpenPageLink: (link: PageLink) => void;
  onPageLinkMenu: (link: PageLink, x: number, y: number) => void;
  /** Says where the match you're on is on the page (its top and bottom), each time it's gone to. */
  onFoundAt: (page: number, top: number, bottom: number) => void;
  /** Text being found (its matches are highlighted), and which of them on this page you're on. */
  findQuery?: string;
  foundCurrent?: number;
  /** Counts the times the match here was gone to. */
  seek: number;
  /** The area chosen: kept as an annotation, maybe with a note. */
  onKeepArea: (withNote: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<PdfPage>();
  /** Whether the page is near the view: only then is it drawn (a long PDF drawn whole would take gigabytes). */
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (!box.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: root.current,
      rootMargin: "1200px 0px",
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [root]);

  // (Once read, the page is kept: it's small, and it has the page's own size.)
  useEffect(() => {
    if (!near || page) return;
    let current = true;
    document.page(number).then((loaded) => current && setPage(loaded));
    return () => {
      current = false;
    };
  }, [near, page, document, number]);

  // Its links, once it's near the view.
  const [links, setLinks] = useState<PdfLink[]>([]);
  useEffect(() => {
    if (!near || !page?.links) return;
    let current = true;
    page
      .links()
      .then((found) => current && setLinks(found))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [near, page]);

  /** Counts the times the page's text was laid out (passages are found in it). */
  const [laidOut, setLaidOut] = useState(0);
  const [highlights, setHighlights] = useState<{ key: string; rects: Rect[]; annotation?: Annotation }[]>([]);

  // Zooming is quick: the drawing shown is stretched to the new size at once (and drawn again, sharp,
  // once the zoom has stayed a moment: zooming several times draws it once); the text laid over it
  // is rescaled, not laid out again, and what's on it measured again.
  /** The zoom the page is drawn at. */
  const [drawnAt, setDrawnAt] = useState(scale);
  useEffect(() => {
    if (drawnAt === scale) return;
    const timer = setTimeout(() => setDrawnAt(scale), 150);
    return () => clearTimeout(timer);
  }, [scale, drawnAt]);
  const laidAt = useRef(scale);
  laidAt.current = scale;

  useLayoutEffect(() => {
    const drawnOn = canvas.current;
    // Start undrawn canvases at 0×0 instead of the browser's default 300×150 backing store.
    if (drawnOn && !near) {
      drawnOn.width = 0;
      drawnOn.height = 0;
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const drawnOn = canvas.current;
    const textLayer = text.current;
    if (!page || !drawnOn || !textLayer) return;
    if (!near) {
      // Far from the view: let go of its drawing and its text (drawn again when it's back).
      page.stop?.(drawnOn, textLayer);
      drawnOn.width = 0;
      drawnOn.height = 0;
      textLayer.replaceChildren();
      textScale.current = null;
      textLayer.style.transform = "";
      textLayer.style.width = "";
      textLayer.style.height = "";
      setHighlights((current) => (current.length ? [] : current));
      return;
    }
    page.draw(drawnOn, drawnAt).catch(() => {});
  }, [page, drawnAt, near]);

  /** The zoom the page's text was laid out at (null: not laid out). */
  const textScale = useRef<number | null>(null);
  /** The text stretched from the zoom it was laid out at to the zoom shown. */
  const stretchText = (textLayer: HTMLElement) => {
    const by = textScale.current === null ? 1 : laidAt.current / textScale.current;
    const transform = by === 1 ? "" : `scale(${Number(by.toFixed(4))})`;
    if (textLayer.style.transform === transform) return false;
    textLayer.style.transform = transform;
    // (Its words are placed in parts of its size: it keeps the size it was laid out at, the page's
    // shrunk back, or they'd be stretched twice.)
    const size = by === 1 ? "" : `${Number((100 / by).toFixed(4))}%`;
    textLayer.style.width = size;
    textLayer.style.height = size;
    return true;
  };
  useEffect(() => {
    const textLayer = text.current;
    if (!page || !textLayer || !near) return;
    let current = true;
    const at = laidAt.current;
    textScale.current = null;
    page
      .text(textLayer, at)
      .then(() => {
        if (!current) return;
        textScale.current = at;
        stretchText(textLayer);
        setLaidOut((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [page, near]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new zoom: the text isn't laid out again, nor resized (thousands of pieces, each time: slow),
  // but stretched by the graphics card. What's on it isn't measured again: it's kept in the page's
  // points, shown at the zoom (so it moves with the page at once).
  useLayoutEffect(() => {
    const textLayer = text.current;
    if (!textLayer || textScale.current === null) return;
    stretchText(textLayer);
  }, [scale]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const layer = text.current;
    const pageBox = box.current;
    if (!laidOut || !layer || !pageBox) return;
    const onPage = onPageOf(pageBox, size.width, laidAt.current);
    const highlighted = annotations.flatMap((a) => (a.type === "highlight" ? [{ key: `a:${a.id}`, rects: quoteRects(layer, a.quote, onPage, a.nth), annotation: a }] : []));
    // (A passage cited without a highlight of its own is highlighted too.)
    // (Passages notes cite are underlined, highlighted or not.)
    const cited = citations.flatMap((c) => (c.quote === undefined ? [] : [{ key: keyOf(c), rects: quoteRects(layer, c.quote, onPage, c.nth) }]));
    const next = [...highlighted, ...cited];
    // (Unchanged: the page isn't drawn again.)
    setHighlights((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  }, [laidOut, annotations, citations]); // eslint-disable-line react-hooks/exhaustive-deps
  // Where the passages notes cite are, at the zoom, for the margin.
  useEffect(() => {
    if (!laidOut) return;
    onMarks(number, Object.fromEntries(highlights.filter((h) => !h.annotation).map((h) => [h.key, (h.rects[0]?.top ?? 0) * scale])));
  }, [laidOut, highlights, scale, number, onMarks]);

  // Where the words linking to notes are, once the page's text is there.
  const [linkBoxes, setLinkBoxes] = useState<{ link: PageLink; rects: Rect[] }[]>([]);
  useEffect(() => {
    const layer = text.current;
    const pageBox = box.current;
    if (!laidOut || !layer || !pageBox) return;
    const onPage = onPageOf(pageBox, size.width, laidAt.current);
    const next = pageLinks.map((link) => ({ link, rects: quoteRects(layer, link.quote, onPage, link.nth) })).filter((l) => l.rects.length);
    setLinkBoxes((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  }, [laidOut, pageLinks]); // eslint-disable-line react-hooks/exhaustive-deps

  // The text being found: each match's boxes, once the page's text is there.
  const [foundBoxes, setFoundBoxes] = useState<{ rects: Rect[]; current: boolean }[]>([]);
  const shownSeek = useRef(0);
  useEffect(() => {
    const layer = text.current;
    const pageBox = box.current;
    if (!findQuery || !laidOut || !layer || !pageBox) {
      setFoundBoxes((current) => (current.length ? [] : current));
      return;
    }
    const onPage = onPageOf(pageBox, size.width, laidAt.current);
    const { text: pageText, chars } = layerFindText(layer);
    const boxes = matchesIn(pageText, findQuery, true).map((match, nth) => {
      const range = layer.ownerDocument.createRange();
      const start = chars[match.from];
      const end = chars[match.to - 1];
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset + 1);
      const rects = [...(range.getClientRects?.() ?? [])].filter((r) => r.width > 0 && r.height > 0);
      return {
        rects: byLine(rects.map(onPage)),
        current: nth === foundCurrent,
      };
    });
    setFoundBoxes(boxes);
    const shown = boxes.find((b) => b.current)?.rects;
    if (shown?.length && seek !== shownSeek.current) {
      shownSeek.current = seek;
      const at = laidAt.current;
      onFoundAt(number, Math.min(...shown.map((r) => r.top * at)), Math.max(...shown.map((r) => (r.top + r.height) * at)));
    }
  }, [laidOut, findQuery, foundCurrent, seek, number, onFoundAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hovering a passage a note cites, while the margin isn't there: what the notes citing it say,
  // below it. It stays while the mouse is over it (to open a note), and goes once it's off both.
  const [citedHover, setCitedHover] = useState<{ keys: string[]; rect: Rect } | null>(null);
  const citedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const overPopup = useRef(false);
  /**
   * What it's waiting to do: show these passages' notes, or go ("": the mouse left them). Moving
   * the mouse meanwhile doesn't start the wait again, so it comes, or goes, in its time.
   */
  const pendingKeys = useRef<string | null>(null);
  useEffect(() => () => clearTimeout(citedTimer.current), []);
  useEffect(() => {
    if (!citedPopup) setCitedHover(null);
  }, [citedPopup]);
  /** The passages last said to be under the mouse (to say so only when it changes). */
  const saidPointed = useRef("");
  const pointPassages = (keys: string[]) => {
    if (keys.join() === saidPointed.current) return;
    saidPointed.current = keys.join();
    onPointPassages(keys);
  };
  /** The mouse over the page (`overLink`: over a link in the PDF, or its preview, which win over the notes' pop-up). */
  function hoverCited(clientX: number, clientY: number, overLink = false) {
    const origin = box.current?.getBoundingClientRect();
    if (!origin) return;
    const x = clientX - origin.left;
    const y = clientY - origin.top;
    const inside = (r: Rect) => x >= r.left * scale && x <= (r.left + r.width) * scale && y >= r.top * scale && y <= (r.top + r.height) * scale;
    const under = highlights.filter((h) => !h.annotation && h.rects.some(inside));
    let keys = under.map((h) => h.key);
    // With the margin there: its notes about these passages light up, at once.
    if (!citedPopup) return pointPassages(keys);
    if (overPopup.current) return;
    if (overLink) keys = [];
    const wanted = keys.join();
    if (citedHover && wanted === citedHover.keys.join()) {
      // (Over what it shows, or back over it before it went: it stays.)
      clearTimeout(citedTimer.current);
      pendingKeys.current = null;
      return;
    }
    if (pendingKeys.current === wanted) return;
    clearTimeout(citedTimer.current);
    if (!keys.length) {
      pendingKeys.current = citedHover ? "" : null;
      if (citedHover) citedTimer.current = setTimeout(() => !overPopup.current && setCitedHover(null), 150);
      return;
    }
    pendingKeys.current = wanted;
    const rect = zoomed(under[0].rects.find(inside)!, scale);
    citedTimer.current = setTimeout(
      () => {
        pendingKeys.current = null;
        setCitedHover({ keys, rect });
      },
      citedHover ? 0 : 200,
    );
  }
  const citedPopupBox = useRef<HTMLDivElement>(null);
  useInView(citedPopupBox, citedHover, { height: citedHover?.rect.height ?? 0, gap: 4 });
  const hoveredCitations = citedHover ? citations.filter((c) => citedHover.keys.includes(keyOf(c))) : [];

  /** The annotation at a point of the screen, if there's one there. */
  function annotationAt(clientX: number, clientY: number) {
    const origin = box.current?.getBoundingClientRect();
    if (!origin) return undefined;
    const x = clientX - origin.left;
    const y = clientY - origin.top;
    const inside = (r: Rect) => x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height;
    for (const a of annotations) {
      if (a.type === "note" && inside({ left: a.x * scale, top: a.y * scale, width: NOTE_SIZE, height: NOTE_SIZE })) return a;
    }
    const highlight = highlights.find((h) => h.annotation && h.rects.some((r) => inside(zoomed(r, scale))));
    if (highlight) return highlight.annotation;
    return annotations.find((a) => a.type === "area" && inside({ left: a.x * scale, top: a.y * scale, width: a.width * scale, height: a.height * scale }));
  }

  const size = page ?? guess;
  return (
    <div
      ref={(element) => {
        box.current = element;
        if (element) boxes.set(number, element);
        else boxes.delete(number);
      }}
      onContextMenu={(event) => {
        // (With text selected, the usual menu, to copy it.)
        if (window.getSelection()?.toString()) return;
        event.preventDefault();
        const annotation = annotationAt(event.clientX, event.clientY);
        if (annotation) onMarkMenu(annotation, event.clientX, event.clientY);
        else onMenu(number, event.clientX, event.clientY);
      }}
      onMouseMove={(event) => hoverCited(event.clientX, event.clientY, !!(event.target as Element).closest?.("[data-link-preview]"))}
      onMouseLeave={() => {
        pointPassages([]);
        clearTimeout(citedTimer.current);
        pendingKeys.current = null;
        citedTimer.current = setTimeout(() => !overPopup.current && setCitedHover(null), 150);
      }}
      onClick={(event) => {
        if (placingNote || choosingArea) return;
        const annotation = annotationAt(event.clientX, event.clientY);
        if (annotation && annotation.type !== "note") onMarkClick(annotation, event.clientX, event.clientY);
      }}
      onPointerDown={(event) => {
        if (placingNote && box.current && event.button === 0) {
          event.preventDefault();
          const origin = box.current.getBoundingClientRect();
          onPlaceNote(number, (event.clientX - origin.left) / scale, (event.clientY - origin.top) / scale);
        } else if (choosingArea && box.current) onPressArea(event, number, box.current);
      }}
      role="img"
      aria-label={`Page ${number}`}
      data-page={number}
      // (No shadow: it would have the page painted again at each step of a pinch.)
      className={`relative shrink-0 bg-white ${choosingArea || placingNote ? "cursor-crosshair select-none" : ""}`}
      style={{ width: size.width * scale, height: size.height * scale }}
    >
      {/* (Stretched to the page's size while it's drawn again at a new zoom.) */}
      {/* The drawing and the text are layers of their own for the graphics card ("will-change") while near the view,
          so zooming and scrolling stretches them without repainting, while off-screen pages don't hold GPU layers. */}
      <canvas ref={canvas} className="block h-full w-full" style={near ? { willChange: "transform" } : undefined} />
      <div
        ref={text}
        className={`textLayer ${choosingArea || placingNote ? "pointer-events-none" : ""}`}
        style={{ ...(near && { willChange: "transform" }), transformOrigin: "0 0" }}
      />
      {highlights.flatMap((h) =>
        h.rects.map((r, i) =>
          h.annotation ? (
            <div
              key={`${h.key}-${i}`}
              data-highlight
              data-colour={h.annotation.colour}
              className={`pointer-events-none absolute rounded-[2px] mix-blend-multiply ${HIGHLIGHTS[h.annotation.colour]}`}
              style={zoomed(r, scale)}
            />
          ) : (
            // (Cited by a note: underlined, to see what the note is about.)
            <div
              key={`${h.key}-${i}`}
              data-cited
              className="pointer-events-none absolute border-b-[1.5px] border-amber-500/80"
              style={zoomed(r, scale)}
            />
          ),
        ),
      )}
      {annotations.map((a) =>
        a.type === "area" ? (
          <div key={a.id} data-area className={`pointer-events-none absolute rounded-sm ring-2 ${AREAS[a.colour]}`} style={areaStyle(a, scale)} />
        ) : a.type === "note" ? (
          <NoteMark
            key={a.id}
            annotation={a}
            page={number}
            scale={scale}
            citations={citations.filter((c) => c.point?.x === a.x && c.point?.y === a.y)}
            onOpen={() => onOpenMark(a)}
            onMove={(to) => onMoveMark(a, to)}
          />
        ) : null,
      )}
      {foundBoxes.flatMap((b, i) =>
        b.rects.map((r, j) => (
          <div
            key={`found-${i}-${j}`}
            data-found={b.current ? "current" : ""}
            className={`pointer-events-none absolute rounded-[2px] mix-blend-multiply ${b.current ? "bg-orange-400/60" : "bg-yellow-300/50"}`}
            style={zoomed(r, scale)}
          />
        )),
      )}
      {links.map((link, i) => {
        const label = "url" in link ? link.url : "file" in link ? link.file : `Page ${link.page}`;
        if ("page" in link)
          return (
            <PlaceLink
              key={i}
              link={link}
              label={label}
              scale={scale}
              document={document}
              inactive={choosingArea || placingNote}
              onFollow={(newPane) => onLink(link, newPane)}
              paperFor={paperFor}
              onOpenPaper={onOpenPaper}
            />
          );
        return (
          <a
            key={i}
            href={"url" in link ? link.url : "#"}
            aria-label={label}
            title={label}
            draggable={false}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onLink(link, event.metaKey || event.ctrlKey);
            }}
            className={`absolute rounded-[2px] hover:bg-accent-400/10 ${choosingArea || placingNote ? "pointer-events-none" : "cursor-pointer"}`}
            style={areaStyle(link, scale)}
          />
        );
      })}
      {linkBoxes.map(({ link, rects }) => (
        <NoteLinkMark
          key={link.id}
          note={targetOfLink(pdf, link)}
          to={link.to}
          title={link.title}
          rects={rects.map((r) => zoomed(r, scale))}
          inactive={choosingArea || placingNote}
          onOpen={() => onOpenPageLink(link)}
          onMenu={(x, y) => onPageLinkMenu(link, x, y)}
        />
      ))}
      {[
        // (Each spot once, though several notes cite it: it isn't lit up darker.)
        ...new Map(
          highlights
            .filter((h) => !h.annotation && pointedKeys.includes(h.key) && (!pointed || h.key !== keyOf(pointed)))
            .flatMap((h) => h.rects)
            .map((r) => [`${r.left},${r.top},${r.width},${r.height}`, r] as const),
        ),
      ].map(([at, r]) => (
        <div key={`pointed-${at}`} data-pointed className={POINTED} style={zoomed(r, scale)} />
      ))}
      {pointed &&
        // (A colour of its own, not one highlights can have: it stands out from them.)
        (pointed.quote !== undefined
          ? (highlights.find((h) => h.key === keyOf(pointed))?.rects ?? []).map((r, i) => (
              <div key={`pointed-${i}`} data-pointed className={POINTED} style={zoomed(r, scale)} />
            ))
          : pointed.area
            ? [<div key="pointed" data-pointed className={POINTED} style={areaStyle(pointed.area, scale)} />]
            : pointed.point
              ? [
                  <div
                    key="pointed"
                    data-pointed
                    className={`${POINTED} rounded-full`}
                    style={{ left: pointed.point.x * scale - 6, top: pointed.point.y * scale - 6, width: NOTE_SIZE + 12, height: NOTE_SIZE + 12 }}
                  />,
                ]
              : null)}
      {citedHover && hoveredCitations.length > 0 && (
        <div
          ref={citedPopupBox}
          role="tooltip"
          onMouseMove={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerEnter={() => {
            overPopup.current = true;
            clearTimeout(citedTimer.current);
          }}
          onPointerLeave={() => {
            overPopup.current = false;
            citedTimer.current = setTimeout(() => setCitedHover(null), 150);
          }}
          className="absolute z-30 flex max-h-80 w-96 flex-col gap-1 overflow-y-auto overscroll-contain rounded-lg bg-white p-1.5 text-xs text-neutral-700 shadow-[0_4px_24px_rgba(0,0,0,0.16)] ring-1 ring-neutral-200"
          style={{ left: citedHover.rect.left, top: citedHover.rect.top + citedHover.rect.height + 4 }}
        >
          {hoveredCitations.map((c) => {
            const format = noteFormat(c.note);
            const open = () => {
              overPopup.current = false;
              setCitedHover(null);
              onOpenCitation(c);
            };
            return (
              // (The paragraph as the note shows it; clicking it opens the note there.)
              <div
                key={keyOf(c)}
                role="button"
                tabIndex={0}
                aria-label={`${nameOf(c.note)}: ${c.text}`}
                onClick={open}
                onKeyDown={(event) => event.key === "Enter" && open()}
                className="cursor-pointer rounded-md py-1.5 text-left hover:bg-neutral-50"
              >
                <span title={nameOf(c.note)} className="mb-0.5 block truncate px-2 text-[10px] tracking-wide text-slate-400 uppercase">
                  {nameOf(c.note)}
                </span>
                {c.text && c.written && format ? (
                  <CitationPreview citation={c} format={format} />
                ) : (
                  <span className={`block px-2 leading-snug ${c.text ? "line-clamp-6 text-neutral-800" : "text-neutral-400 italic"}`}>
                    {c.text || "Nothing written yet."}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {flash && <div className="pointer-events-none absolute rounded-sm bg-amber-300/30 ring-2 ring-amber-400" style={areaStyle(flash, scale)} />}
      {area && (
        <div
          role="button"
          aria-label="Selected area: drag it to a board"
          title="Drag it to a board"
          draggable
          onPointerDown={(event) => event.stopPropagation()}
          onDragStart={(event) => onDragArea(event, area)}
          className="absolute cursor-grab rounded-sm bg-accent-400/15 ring-2 ring-accent-500"
          style={areaStyle(area, scale)}
        />
      )}
      {area && (
        <div
          role="toolbar"
          aria-label="Selected area"
          onPointerDown={(event) => event.stopPropagation()}
          className="absolute z-10 flex gap-0.5 rounded-lg bg-white p-0.5 text-xs whitespace-nowrap shadow-[0_2px_12px_rgba(0,0,0,0.12)]"
          style={{ left: area.x * scale, top: (area.y + area.height) * scale + 6 }}
        >
          <button onClick={() => onKeepArea(true)} className="rounded-md px-2 py-1 text-neutral-700 hover:bg-neutral-100">
            Add note
          </button>
          <button onClick={() => onKeepArea(false)} className="rounded-md px-2 py-1 text-neutral-700 hover:bg-neutral-100">
            Keep area
          </button>
        </div>
      )}
    </div>
  );
});
