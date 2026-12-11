import { mdiArrowExpandHorizontal, mdiClose, mdiArrowUpDown, mdiExportVariant, mdiMagnifyMinusOutline, mdiMagnifyPlusOutline, mdiTuneVariant } from "@mdi/js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { stopScaling, usePinchZoom } from "../ui/pinchZoom";
import * as api from "../api";
import { IconButton } from "../ui/IconButton";
import { PageSettingsPopover } from "./PageSettingsPopover";

/** The zoom buttons' steps, and how far pinching goes. */
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const SMALLEST = 0.25;
const BIGGEST = 4;

/** How long typing has to pause before the pages are drawn again. */
const REDRAW_DELAY_MS = 200;

type Props = {
  /** The note's current text (Typst). */
  text: string;
  /** The note's path in the workspace: it can use the workspace's files, like images. */
  path?: string;
  /** Called with a position in the text when a page is clicked. */
  onJump: (position: number) => void;
  /** Replaces the note's text, e.g. after a page setting changed. */
  onChangeText: (text: string) => void;
  /** Exports the note as a PDF. */
  onExport?: () => void;
  /** Called each time the pages are drawn: the pages, and where the note's text is on them. */
  onDrawn?: (pages: api.PagePicture[], places: api.PagePlace[]) => void;
  /** Its scrolling area, for scrolling it with the editor. */
  scrollerRef?: (element: HTMLElement | null) => void;
  /** Whether it scrolls with the editor (the toolbar's switch). */
  syncing?: boolean;
  onSyncing?: (syncing: boolean) => void;
  /** Closes the preview (the pages). */
  onClose?: () => void;
};

/** How long a button's zoom glides to the new size. */
const GLIDE_MS = 180;
/** How long the zoom has to stay before the pages are drawn sharp at it (zooming several times draws them once). */
const SHARPEN_DELAY_MS = 150;

/** The most pixels a whole page's picture has (bigger is slow to draw, and to show). */
const MOST_PAGE_PIXELS = 4_000_000;
/** A piece's side, in the screen's pixels (zoomed in, the part of a page in view is drawn in pieces). */
const PIECE_PIXELS = 1024;
/** How far from the view (in views' heights) a page's picture is let go of. */
const FAR_SCREENS = 3;
/** How many pictures are drawn at once. */
const DRAWN_AT_ONCE = 3;

/** A page's picture: which one it is, its pixels (decoded), and of which drawing, at how many pixels per point. */
type Picture = { id: number; bitmap: ImageBitmap | null; drawing: number; scale: number };
/** A piece of a page's picture, drawn sharper than the whole page: where it is on it, in points. */
type Piece = Picture & { key: string; page: number; x: number; y: number; width: number; height: number };
/** A picture to draw: a whole page, or a piece of one. */
type Task =
  | { kind: "page"; key: string; drawing: number; scale: number; page: number }
  | ({ kind: "piece" } & Omit<Piece, "id" | "bitmap">);

/**
 * The note drawn as real pages by Typst, like the PDF it would become. Redrawn as you type; if
 * the note has a mistake, the last good pages stay up with the mistake explained above them.
 * Each page is a picture Typst draws at the size it's shown, near the view first: zooming
 * stretches the pictures shown at once, and has them drawn sharp a moment later (pictures of
 * pages, rather than SVGs with every letter a shape, keep zooming and scrolling quick).
 */
export function PagesPane({ text, path, onJump, onChangeText, onExport, onDrawn, scrollerRef, syncing, onSyncing, onClose }: Props) {
  const onDrawnRef = useRef(onDrawn);
  onDrawnRef.current = onDrawn;
  const [drawn, setDrawn] = useState<api.DrawnPages | null>(null);
  const pages = useMemo(() => drawn?.pages ?? [], [drawn]);
  const [showSettings, setShowSettings] = useState(false);
  const [mistake, setMistake] = useState<string>();
  // Only the newest drawing counts, even if an older one finishes later.
  const latest = useRef(0);
  const firstDraw = useRef(true);

  useEffect(() => {
    const draw = () => {
      const drawing = ++latest.current;
      (path ? api.renderPages(text, path) : api.renderPages(text)).then(
        (drawn) => {
          if (drawing !== latest.current) return;
          setDrawn(drawn);
          setMistake(undefined);
          // (Where the text is on them, asked for right away: it's of this drawing.)
          api
            .pagePlaces()
            .then((places) => drawing === latest.current && onDrawnRef.current?.(drawn.pages, places ?? []))
            .catch(() => {});
        },
        (reason) => drawing === latest.current && setMistake(String(reason)),
      );
    };
    // Draw the first time straight away; after that, wait until typing pauses.
    if (firstDraw.current) {
      firstDraw.current = false;
      draw();
      return;
    }
    const timer = setTimeout(draw, REDRAW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, path]);

  // Zooming: fitting the pane's width (never bigger than the page's own size), or a zoom of the
  // page's own size, with the buttons or by pinching. The point pinched (or the pane's top, for the
  // buttons) stays where it is.
  const scroller = useRef<HTMLElement | null>(null);
  const setScroller = useCallback(
    (element: HTMLElement | null) => {
      scroller.current = element;
      scrollerRef?.(element);
    },
    [scrollerRef],
  );
  const content = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const ownWidth = pages.length ? (pages[0].width * 4) / 3 : 0;
  const fit = width && ownWidth ? Math.min(1, Math.max(SMALLEST, (width - 48) / ownWidth)) : 1;
  const scale = zoom === "fit" ? fit : zoom;

  /** The point to keep in place as the zoom changes: on a page (as a share of it), and where it is in the window. */
  const keep = useRef<{ page: number; x: number; y: number; clientX: number; clientY: number } | null>(null);
  const keepPointAt = (clientX: number, clientY: number) => {
    const images = [...(content.current?.querySelectorAll("[data-page-index]") ?? [])];
    let best: { page: number; rect: DOMRect; off: number } | null = null;
    images.forEach((image, page) => {
      const rect = image.getBoundingClientRect();
      const off = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
      if (!best || off < best.off) best = { page, rect, off };
    });
    const found = best as { page: number; rect: DOMRect } | null;
    keep.current =
      found && found.rect.width && found.rect.height
        ? { page: found.page, x: (clientX - found.rect.left) / found.rect.width, y: (clientY - found.rect.top) / found.rect.height, clientX, clientY }
        : null;
  };
  const shownScale = useRef(scale);
  useLayoutEffect(() => {
    if (shownScale.current === scale) return;
    shownScale.current = scale;
    stopScaling(content.current);
    const at = keep.current;
    keep.current = null;
    const box = scroller.current;
    const image = at && content.current?.querySelector(`[data-page-index="${at.page}"]`);
    if (box && at && image) {
      const rect = image.getBoundingClientRect();
      box.scrollTop += rect.top + at.y * rect.height - at.clientY;
      box.scrollLeft += rect.left + at.x * rect.width - at.clientX;
    }
    // Zoomed with a button: shown at the new size, then stretched from the old one to it (by the graphics
    // card, around the point kept), so it glides there rather than jumping. (A pinch was shown at
    // its size already.)
    const from = glideFrom.current;
    glideFrom.current = null;
    const pagesBox = content.current;
    if (from && from !== scale && pagesBox && typeof pagesBox.animate === "function") {
      const rect = pagesBox.getBoundingClientRect();
      pagesBox.style.transformOrigin = at ? `${at.clientX - rect.left}px ${at.clientY - rect.top}px` : "50% 0";
      pagesBox.animate([{ transform: `scale(${Number((from / scale).toFixed(4))})` }, { transform: "scale(1)" }], {
        duration: GLIDE_MS,
        easing: "cubic-bezier(0.2, 0, 0, 1)",
      });
    }
  }, [scale]);
  /** The zoom a button's zoom glides from (none for a pinch). */
  const glideFrom = useRef<number | null>(null);
  usePinchZoom({
    scroller,
    content,
    scale,
    smallest: SMALLEST,
    biggest: BIGGEST,
    onStart: keepPointAt,
    onZoom: setZoom,
    onCancel: () => {
      keep.current = null;
    },
  });
  // The pages' pictures: drawn at the size shown (pixels per point: points to CSS pixels, zoomed,
  // on the screen's pixels), once the zoom has stayed a moment; meanwhile, the ones shown stretch.
  // A whole page is drawn no bigger than MOST_PAGE_PIXELS (bigger is slow to draw and to show):
  // zoomed in further, the part of it in view is drawn sharp too, in pieces over it.
  const wanted = (4 / 3) * scale * (window.devicePixelRatio || 1);
  const [sharpAt, setSharpAt] = useState(wanted);
  useEffect(() => {
    if (sharpAt === wanted) return;
    const timer = setTimeout(() => setSharpAt(wanted), SHARPEN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [wanted, sharpAt]);
  const [pictures, setPictures] = useState<Map<number, Picture>>(new Map());
  const picturesNow = useRef(pictures);
  picturesNow.current = pictures;
  const [pieces, setPieces] = useState<Map<string, Piece>>(new Map());
  const piecesNow = useRef(pieces);
  piecesNow.current = pieces;
  // Pages near the view (only those are drawn: a long note isn't drawn whole at each zoom).
  const [near, setNear] = useState<Set<number> | null>(null);
  useEffect(() => {
    const box = content.current;
    if (!box || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) =>
        setNear((before) => {
          const next = new Set(before ?? []);
          for (const entry of entries) {
            const page = Number((entry.target as HTMLElement).dataset.pageIndex);
            if (entry.isIntersecting) next.add(page);
            else next.delete(page);
          }
          return next;
        }),
      { root: scroller.current, rootMargin: "800px 0px" },
    );
    box.querySelectorAll("[data-page-index]").forEach((image) => observer.observe(image));
    return () => observer.disconnect();
  }, [pages.length]);
  // What's drawn is the latest wish: a few at a time, what's in view first.
  const wish = useRef({ drawing: 0, scale: sharpAt, near: near as Set<number> | null, pages: pages as api.PagePicture[] });
  wish.current = { drawing: drawn?.drawing ?? 0, scale: sharpAt, near, pages };
  const running = useRef(0);
  const inFlight = useRef(new Set<string>());
  const failed = useRef(new Set<string>());
  const mounted = useRef(true);

  /** The next picture to draw (none in flight or failed), or null when all is drawn. */
  const nextTask = useCallback((): Task | null => {
    const want = wish.current;
    if (!want.drawing) return null;
    const open = (task: Task) => !inFlight.current.has(task.key) && !failed.current.has(task.key);
    const pageTask = (page: number): Task => {
      const scale = pageScale(want.pages[page], want.scale);
      return { kind: "page", key: `${want.drawing}:${scale}:${page}`, drawing: want.drawing, scale, page };
    };
    const needsPicture = (page: number) => {
      const has = picturesNow.current.get(page);
      return !has || has.drawing !== want.drawing || has.scale !== pageScale(want.pages[page], want.scale);
    };
    const view = scroller.current?.getBoundingClientRect();
    // (Not the pages far from the view: their pictures would be let go of again.)
    const pagesNear = [...want.pages.keys()].filter((page) => (!want.near || want.near.has(page)) && !farPage(page, content.current, view));
    const inView = pagesNear.filter((page) => distanceFromView(page, content.current, view) === 0);
    // A page in view not drawn (or drawn before the note changed) first; then the pieces in view;
    // then the other pages near, nearest first.
    const blank = inView
      .filter((page) => picturesNow.current.get(page)?.drawing !== want.drawing)
      .map(pageTask)
      .find(open);
    if (blank) return blank;
    for (const page of inView) {
      const piece = piecesInView(page, want, content.current, view).find((task) => !piecesNow.current.has(task.key) && open(task));
      if (piece) return piece;
    }
    const rest = pagesNear.filter((page) => needsPicture(page) && open(pageTask(page)));
    return rest.length ? pageTask(nearest(rest, content.current, scroller.current)) : null;
  }, []);

  /** Lets go of pieces not wanted any more: of another zoom or drawing, or far from the view. */
  const prune = useCallback(() => {
    const want = wish.current;
    const view = scroller.current?.getBoundingClientRect();
    const kept = new Map<string, Piece>();
    for (const [key, piece] of piecesNow.current) {
      const wanted = piece.drawing === want.drawing && piece.scale === want.scale && !farFromView(piece, want.pages[piece.page], content.current, view);
      if (wanted) kept.set(key, piece);
      else forget(piece);
    }
    if (kept.size !== piecesNow.current.size) {
      piecesNow.current = kept;
      setPieces(kept);
    }
    // And of the pages' pictures far from the view (each holds its pixels on the graphics card).
    const near = new Map<number, Picture>();
    for (const [page, picture] of picturesNow.current) {
      if (farPage(page, content.current, view)) forget(picture);
      else near.set(page, picture);
    }
    if (near.size !== picturesNow.current.size) {
      picturesNow.current = near;
      setPictures(near);
    }
  }, []);

  const fill = useCallback(() => {
    if (!mounted.current) return;
    for (;;) {
      if (running.current >= DRAWN_AT_ONCE) return;
      const task = nextTask();
      if (!task) break;
      running.current++;
      inFlight.current.add(task.key);
      draw(task)
        .catch(() => {
          // (Drawn again meanwhile, most likely: what's wanted now is asked next.)
          if (mounted.current && wish.current.drawing === task.drawing) failed.current.add(task.key);
        })
        .finally(() => {
          inFlight.current.delete(task.key);
          running.current--;
          if (mounted.current) fill();
        });
    }
    if (running.current === 0) prune();

    async function draw(task: Task) {
      if (task.kind === "page") {
        const picture = { id: ++pictureIds, bitmap: await decoded(await api.pagePicture(task.drawing, task.page, task.scale)), drawing: task.drawing, scale: task.scale };
        if (!mounted.current) return forget(picture);
        const has = picturesNow.current.get(task.page);
        // (Not over a newer one that came first.)
        if (has && has.drawing > task.drawing) return forget(picture);
        if (has) forget(has);
        picturesNow.current = new Map(picturesNow.current).set(task.page, picture);
        setPictures(picturesNow.current);
      } else {
        const bitmap = await decoded(await api.pagePiece(task.drawing, task.page, task.scale, task.x, task.y, task.width, task.height));
        const want = wish.current;
        if (!mounted.current || task.drawing !== want.drawing || task.scale !== want.scale) return bitmap?.close();
        const { kind: _, ...piece } = task;
        piecesNow.current = new Map(piecesNow.current).set(task.key, { ...piece, id: ++pictureIds, bitmap });
        setPieces(piecesNow.current);
      }
    }
  }, [nextTask, prune]);
  useEffect(() => {
    fill();
  }, [drawn, sharpAt, near, fill]);
  // Scrolling brings other parts of the pages into view (once a frame).
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    let frame = 0;
    const scrolled = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fill);
    };
    box.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      box.removeEventListener("scroll", scrolled);
    };
  }, [fill]);
  // (Let go of the pictures when it closes.)
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const picture of [...picturesNow.current.values(), ...piecesNow.current.values()]) forget(picture);
    };
  }, []);

  const step = (direction: 1 | -1) => {
    const next = direction > 0 ? ZOOMS.find((z) => z > scale + 0.01) : [...ZOOMS].reverse().find((z) => z < scale - 0.01);
    if (!next) return;
    const box = scroller.current?.getBoundingClientRect();
    if (box) keepPointAt(box.left + box.width / 2, box.top + 48);
    glideFrom.current = scale;
    setZoom(next);
  };
  const fitWidth = () => {
    const box = scroller.current?.getBoundingClientRect();
    if (box) keepPointAt(box.left + box.width / 2, box.top + 48);
    glideFrom.current = scale;
    setZoom("fit");
  };

  async function jumpFromClick(index: number, event: React.MouseEvent<HTMLElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const page = pages[index];
    // The picture may be shown smaller or bigger than the page: convert pixels to points.
    const x = ((event.clientX - box.left) / box.width) * page.width;
    const y = ((event.clientY - box.top) / box.height) * page.height;
    const position = await api.pagePosition(index, x, y);
    if (position !== null) onJump(position);
  }

  return (
    // The toolbar in a row of its own, above the pages (not over them, nor scrolled or zoomed with them).
    <section aria-label="Pages" className="flex h-full flex-col bg-neutral-100">
      <div className="relative z-10 shrink-0 border-b-[0.5px] border-neutral-200 bg-white">
        <div className="flex h-7 items-center justify-end gap-px px-1.5 text-[11px] text-neutral-500" data-page-settings-button>
          <span aria-live="polite" className="mr-1 tabular-nums">
            {Math.round(scale * 100)}%
          </span>
          <IconButton small icon={mdiMagnifyMinusOutline} label="Zoom out" onClick={() => step(-1)} />
          <IconButton small icon={mdiMagnifyPlusOutline} label="Zoom in" onClick={() => step(1)} />
          <IconButton small icon={mdiArrowExpandHorizontal} label="Fit width" pressed={zoom === "fit"} onClick={fitWidth} />
          <span className="mx-1 h-3.5 w-px bg-neutral-200" />
          {onSyncing && (
            <IconButton small icon={mdiArrowUpDown} label="Sync scrolling" pressed={!!syncing} onClick={() => onSyncing(!syncing)} />
          )}
          {onExport && <IconButton small icon={mdiExportVariant} label="Export as PDF" onClick={onExport} />}
          <IconButton small
            icon={mdiTuneVariant}
            label="Page settings"
            pressed={showSettings}
            onClick={() => setShowSettings(!showSettings)}
          />
          {onClose && <IconButton small icon={mdiClose} label="Close preview" onClick={onClose} />}
        </div>
        {showSettings && (
          <PageSettingsPopover
            text={text}
            onChangeText={onChangeText}
            onClose={() => setShowSettings(false)}
          />
        )}
        {mistake && (
          <p role="alert" className="mx-3 mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {mistake}
          </p>
        )}
      </div>
      <div ref={setScroller} data-pages-scroller className="min-h-0 flex-1 overflow-auto">
      <div ref={content} className="flex w-fit min-w-full flex-col items-center gap-6 p-6">
        {/* (Until the first pages come: not a blank pane.) */}
        {!pages.length && !mistake && (
          <p role="status" className="pt-10 text-sm text-neutral-400">
            Drawing the pages…
          </p>
        )}
        {pages.map((page, index) => {
          // Points to CSS pixels (96 / 72), zoomed; fitting, never wider than the pane.
          const size = {
            width: zoom === "fit" && !width ? `min(100%, ${(page.width * 4) / 3}px)` : `${((page.width * 4) / 3) * scale}px`,
          };
          const pagePicture = pictures.get(index);
          const promoted = pagePicture ? ({ willChange: "transform" } as const) : undefined;
          return (
            // The page's white sheet (white before it's drawn, never empty space). Once drawn, it and the pictures on it
            // are each a layer of their own for the graphics card ("will-change"), which stretches and moves them as you
            // zoom and scroll without painting them again, while off-screen pages don't hold GPU layers.
            <div key={index} className="relative shrink-0 bg-white" style={{ ...size, ...promoted }}>
              <PictureCanvas
                picture={pagePicture}
                role="img"
                aria-label={`Page ${index + 1}`}
                data-page-index={index}
                onClick={(event) => jumpFromClick(index, event)}
                style={{ ...size, aspectRatio: `${page.width} / ${page.height}`, ...promoted }}
                className="block max-w-none cursor-text"
              />
              {/* The pieces drawn sharper over it (zoomed in): placed as shares of the page, so they stretch with it. The
                  ones at the zoom shown last, over others. */}
              {[...pieces.values()]
                .filter((piece) => piece.page === index)
                .sort((a, b) => Number(a.scale === sharpAt && a.drawing === drawn?.drawing) - Number(b.scale === sharpAt && b.drawing === drawn?.drawing))
                .map((piece) => (
                  <PictureCanvas
                    key={piece.key}
                    picture={piece}
                    aria-hidden
                    data-page-piece
                    style={{
                      willChange: "transform",
                      left: `${(piece.x / page.width) * 100}%`,
                      top: `${(piece.y / page.height) * 100}%`,
                      width: `${(piece.width / page.width) * 100}%`,
                      height: `${(piece.height / page.height) * 100}%`,
                    }}
                    className="pointer-events-none absolute max-w-none"
                  />
                ))}
            </div>
          );
        })}
      </div>
      </div>
    </section>
  );
}

let pictureIds = 0;

/**
 * A picture's PNG bytes, decoded (off the window's thread), to draw on a canvas; null where there's
 * no decoding (the tests' browser).
 */
async function decoded(bytes: ArrayBuffer): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== "function") return null;
  return createImageBitmap(new Blob([bytes], { type: "image/png" })).catch(() => null);
}

/** Lets go of a picture's pixels (decoded; a canvas showing it keeps its own). */
function forget(picture: Picture) {
  picture.bitmap?.close();
  picture.bitmap = null;
}

/**
 * A canvas showing a picture, at its own pixels (stretched to the size it's shown by the page's
 * style). Unlike an image, whose decoded pixels Safari lets go of and decodes again when it's
 * scaled or scrolled into view (blank meanwhile), a canvas keeps its pixels, on the graphics card.
 */
function PictureCanvas({ picture, ...props }: { picture: Picture | undefined } & React.CanvasHTMLAttributes<HTMLCanvasElement> & Record<`data-${string}`, unknown>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const shown = useRef<number | null>(null);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element || !picture || shown.current === picture.id) return;
    shown.current = picture.id;
    const bitmap = picture.bitmap;
    // (Sized and drawn at once: never shown cleared.)
    if (!bitmap || !bitmap.width) return;
    element.width = bitmap.width;
    element.height = bitmap.height;
    const ctx = element.getContext("2d");
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0);
      // Once copied to the canvas, release the decoded bitmap so pixels aren't retained twice.
      bitmap.close();
      picture.bitmap = null;
    }
  }, [picture]);
  useLayoutEffect(() => {
    const element = canvas.current;
    // Start undrawn canvases at 0×0 instead of the browser's default 300×150 backing store.
    if (element && shown.current === null) {
      element.width = 0;
      element.height = 0;
    }
  }, []);
  useLayoutEffect(() => {
    // (Its picture let go of, far from the view: its pixels too.)
    const element = canvas.current;
    if (element && !picture && shown.current !== null) {
      shown.current = null;
      element.width = 0;
      element.height = 0;
    }
  }, [picture]);
  return <canvas ref={canvas} data-picture={picture?.id} {...props} />;
}

/** How many pixels per point a whole page is drawn at: as wanted, but never more than MOST_PAGE_PIXELS in all. */
function pageScale(page: api.PagePicture | undefined, wanted: number) {
  if (!page) return wanted;
  return Math.min(wanted, Math.sqrt(MOST_PAGE_PIXELS / (page.width * page.height)));
}

const pageImage = (content: HTMLElement | null, page: number) => content?.querySelector<HTMLElement>(`[data-page-index="${page}"]`);

/** How far (in pixels, up or down) a page is from the view: 0 if some of it is in view. */
function distanceFromView(page: number, content: HTMLElement | null, view: DOMRect | undefined) {
  const box = pageImage(content, page)?.getBoundingClientRect();
  if (!box || !view) return Infinity;
  return box.bottom < view.top ? view.top - box.bottom : box.top > view.bottom ? box.top - view.bottom : 0;
}

/** Whether a page is far from the view (FAR_SCREENS views' heights): its picture isn't kept. */
function farPage(page: number, content: HTMLElement | null, view: DOMRect | undefined) {
  if (!view) return false;
  return distanceFromView(page, content, view) > FAR_SCREENS * view.height;
}

/** Of some pages, the one nearest the view. */
function nearest(pages: number[], content: HTMLElement | null, scroller: HTMLElement | null) {
  const view = scroller?.getBoundingClientRect();
  if (!content || !view) return pages[0];
  return pages.reduce((best, page) => (distanceFromView(page, content, view) < distanceFromView(best, content, view) ? page : best));
}

/**
 * The pieces of a page in view, to be drawn sharper than its whole picture is: none if the whole
 * picture is sharp enough. A grid of squares PIECE_PIXELS on the screen, from the page's top left.
 */
function piecesInView(
  page: number,
  want: { drawing: number; scale: number; pages: api.PagePicture[] },
  content: HTMLElement | null,
  view: DOMRect | undefined,
): Task[] {
  const size = want.pages[page];
  const box = pageImage(content, page)?.getBoundingClientRect();
  if (!size || !box || !view || !box.width || want.scale <= pageScale(size, want.scale)) return [];
  // The part of the page in view, in points.
  const perPixel = size.width / box.width;
  const left = Math.max(0, view.left - box.left) * perPixel;
  const right = Math.min(box.width, view.right - box.left) * perPixel;
  const top = Math.max(0, view.top - box.top) * perPixel;
  const bottom = Math.min(box.height, view.bottom - box.top) * perPixel;
  if (right <= left || bottom <= top) return [];
  const side = PIECE_PIXELS / want.scale;
  const tasks: Task[] = [];
  for (let row = Math.floor(top / side); row * side < bottom; row++) {
    for (let column = Math.floor(left / side); column * side < right; column++) {
      const x = column * side;
      const y = row * side;
      tasks.push({
        kind: "piece",
        key: `${want.drawing}:${want.scale}:${page}:${column}:${row}`,
        drawing: want.drawing,
        scale: want.scale,
        page,
        x,
        y,
        width: Math.min(side, size.width - x),
        height: Math.min(side, size.height - y),
      });
    }
  }
  return tasks;
}

/** Whether a piece is more than a view's height (or width) away from the view (it's let go of). */
function farFromView(piece: Piece, size: api.PagePicture | undefined, content: HTMLElement | null, view: DOMRect | undefined) {
  const box = pageImage(content, piece.page)?.getBoundingClientRect();
  if (!size) return true;
  if (!box || !view || !box.width) return false;
  const perPoint = box.width / size.width;
  const left = box.left + piece.x * perPoint;
  const top = box.top + piece.y * perPoint;
  const right = left + piece.width * perPoint;
  const bottom = top + piece.height * perPoint;
  return bottom < view.top - view.height || top > view.bottom + view.height || right < view.left - view.width || left > view.right + view.width;
}
