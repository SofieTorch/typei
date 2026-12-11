import {
  mdiMagnifyMinusOutline,
  mdiMagnifyPlusOutline,
  mdiArrowExpandHorizontal,
  mdiLinkOff,
  mdiLinkVariant,
  mdiNoteTextOutline,
  mdiSelectDrag,
  mdiCommentMultipleOutline,
  mdiDeleteOutline,
  mdiNotePlusOutline,
  mdiTableOfContents,
} from "@mdi/js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  addAnnotation,
  addNote,
  addPageLink,
  targetOfLink,
  type PageLink,
  readPageLinks,
  type Annotation,
  type Citation,
  COLOURS,
  type Colour,
  loadCitations,
  makeIntoSourceNote,
  citationCode,
  citationLabel,
  type CiteAs,
  makeSourceNote,
  moveAnnotation,
  moveCitedSpot,
  type NewAnnotation,
  isZoteroPaper,
  partOfAnnotation,
  readAnnotations,
  newAnnotation,
  recolourAnnotation,
  swapAnnotations,
} from "../pdf/annotations";
import * as api from "../api";
import { CARD_TYPE, type Dragged, readPart, writePart } from "../board/board";
import { copyAddress, copyCode, followLinkTarget, resolvePath, workspaceNotes, workspacePdfs } from "../editor/noteLinks";
import { noteFormat } from "../editor/formatting";
import { NoteNameDialog, suggestedName } from "../pdf/NoteNameDialog";
import { type Choice, type FileOption, fileScore, NotePicker } from "../pdf/NotePicker";
import { type Area, keyOf, MARGIN, SWATCHES } from "../pdf/overlays";
import { Contents, Margin, PageBox } from "../pdf/PdfMargin";
import { PdfPageView } from "../pdf/PdfPageView";
import { joinedQuote, nthAt, overlapping } from "../pdf/textLayer";
import { FindBar, matchesIn } from "../ui/FindBar";
import { stopScaling, usePinchZoom } from "../ui/pinchZoom";
import { IconButton } from "../ui/IconButton";
import { sidebarRight } from "../ui/icons";
import { Menu } from "../ui/Menu";
import { findPaper, zoteroPath } from "../explorer/Library";
import { jumpedFrom, placeReady, registerPlace, rememberPlace } from "./navigation";
import { registerWorkspaceCache } from "./sessionCaches";
import { type OutlineItem, openPdf, type PdfDocument, type PdfInfo, type PdfLink, type PdfPage } from "./pdf";

export { joinedQuote, nthAt };

type Zoom = "fit" | number;
/** Text to find, on its `nth` match on a page (a match the workspace's search found). */
export type FindAt = { query: string; page?: number; nth?: number };
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
/** How far pinching can zoom out and in. */
const SMALLEST = 0.25;
const BIGGEST = 4;

/**
 * Where each PDF was read up to, and its zoom: drawn again (as a pane splits), it stays there. The
 * page and how far into it (in its points) is the place: fitting a narrower pane, the pages are
 * smaller, and the same pixels down would be further on (`top` is for before its pages are known).
 */
const places = new Map<string, { top: number; left: number; zoom: Zoom; at?: { page: number; into: number } }>();
/** Forgets where each PDF was read (for tests, and when a workspace closes). */
export const forgetPdfPlaces = () => places.clear();
registerWorkspaceCache(forgetPdfPlaces);
/** Whether the margin's notes are shown (the toolbar's switch): for every PDF, while the app is open. */
let marginShown = true;

/**
 * A PDF from the workspace, page after page, like a reader: zoom in and out, or fit the pane's
 * width (the default). Its text can be selected and copied. Pages are drawn as they come into view.
 * A link to a page (`#page=5`) opens it there; a page's right-click menu (or the toolbar) copies
 * a link to it, to paste into a note. Selected text, or an area of a page chosen with "Select an
 * area", can be dragged to a board. It can be annotated like in Zotero (see
 * tests/pdf-annotations.test.tsx): text highlighted, notes at a spot or about an area or a
 * passage; the notes citing the PDF show in its margin, next to what they're about. Like a note, it
 * has links of its own: words on its pages linking to notes (see tests/pdf-links.test.tsx).
 */
export function PdfView({
  path,
  goTo,
  version = 0,
  onOpenNote,
}: {
  path: string;
  goTo?: { part?: string; find?: FindAt };
  /** Changes when notes are saved: the margin reads them again. */
  version?: number;
  /** Opens a note beside the PDF, at a part (an annotation, or "end"). */
  onOpenNote?: (note: string, part: string) => void;
}) {
  const [document, setDocument] = useState<PdfDocument>();
  const [first, setFirst] = useState<PdfPage>();
  const [problem, setProblem] = useState<string>();
  const [zoom, setZoom] = useState<Zoom>(() => places.get(path)?.zoom ?? "fit");
  const [width, setWidth] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const pageBoxes = useRef(new Map<number, HTMLDivElement>());
  const [menu, setMenu] = useState<{ x: number; y: number; page: number }>();
  const copyLink = (page: number) => copyAddress(`${path}#page=${page}`);
  /** Choosing an area of a page (to drag to a board), and the area chosen, in the page's points. */
  const [choosingArea, setChoosingArea] = useState(false);
  const [area, setArea] = useState<Area | null>(null);
  /** An area shown for a moment (where a board's card for it was opened from). */
  const [flash, setFlash] = useState<Area | null>(null);
  /** The notes citing parts of the PDF (other notes' can be hidden), and the marks on its pages. */
  const [citations, setCitations] = useState<Citation[]>([]);
  /** The note in the margin the mouse is over: what it's about lights up on its page. */
  const [pointedAt, setPointedAt] = useState<Citation | null>(null);
  /** The passages the mouse is over on a page (their citations' keys): their notes in the margin light up, and they do. */
  const [pointedKeys, setPointedKeys] = useState<string[]>(NONE);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  /** The PDF's links: words on its pages linking to notes. */
  const [pageLinks, setPageLinks] = useState<PageLink[]>([]);
  /** Choosing the note selected words link to, where it was asked. */
  const [linkPicker, setLinkPicker] = useState<{ page: number; quote: string; nth: number; x: number; y: number } | null>(null);
  /** Copying selected words to cite them: as what, asked where the button is (in the window). */
  const [copyMenu, setCopyMenu] = useState<{ x: number; y: number; page: number; quote: string; nth: number }>();
  /** A link's right-click menu. */
  const [linkMenu, setLinkMenu] = useState<{ x: number; y: number; link: PageLink }>();
  /** The page at the top of the pane (as you scroll, or go to one). */
  const [current, setCurrent] = useState(1);
  /**
   * Finding (⌘F): what's found, on which page and the how-manyth there (null while finding), and
   * the match you're on. `seek` counts the times a match was gone to: its page then shows it.
   */
  const [finding, setFinding] = useState<{ query: string; focus: number } | null>(null);
  const [found, setFound] = useState<{ page: number; nth: number }[] | null>(null);
  const [foundAt, setFoundAt] = useState(0);
  const [seek, setSeek] = useState(0);
  /** A match to go to once they're found (from the workspace's search). */
  const findTarget = useRef<{ page?: number; nth?: number } | null>(null);
  /** Each page's text, read once. */
  const pageTexts = useRef(new Map<number, string>());
  /** The PDF's contents (empty if it has none), and whether they're open beside the pages. */
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [showContents, setShowContents] = useState(false);
  /** How far the pages are scrolled, and the part of the contents last gone to (and from where). */
  const [scrolled, setScrolled] = useState(0);
  const [chosen, setChosen] = useState<{ item: OutlineItem; at: number } | null>(null);
  /** The notes about the PDF: its source notes, and the others citing it (where a new note can go). */
  const [about, setAbout] = useState<{ sources: string[]; citing: string[] }>({ sources: [], citing: [] });
  /** Choosing which note a new note goes in (for a part of the PDF, marked or about to be), where it was asked. */
  const [picker, setPicker] = useState<{ annotation: Annotation | NewAnnotation; x: number; y: number } | null>(null);
  /** Placing a note: the next click on a page puts it there. */
  const [placingNote, setPlacingNote] = useState(false);
  /** A clicked annotation's bar (its colours, Add note, Remove), where it was clicked (in the scrolled content). */
  const [markBar, setMarkBar] = useState<{ x: number; y: number; annotation: Annotation } | null>(null);
  /** An annotation's right-click menu. */
  const [markMenu, setMarkMenu] = useState<{ x: number; y: number; annotation: Annotation }>();
  /** Something that went wrong annotating (shown under the toolbar). */
  const [failure, setFailure] = useState<string>();
  const [showMentions, setShowMentions] = useState(true);
  const [showMargin, setShowMargin] = useState(marginShown);
  const [reread, setReread] = useState(0);
  /** Selected text, with where to offer Highlight and Comment (in the scrolled content). */
  /** (`nth`: which time its words are on the page: what's marked, cited or linked is this one.) */
  const [selection, setSelection] = useState<{ page: number; quote: string; nth: number; x: number; y: number } | null>(null);
  /** Where each annotation's passage is on its page (its top, in the page's pixels). */
  const [marks, setMarks] = useState<Record<string, number>>({});
  /** A Zotero paper's PDF (`zotero:<id>`): read from Zotero; its details are Zotero's. */
  const fromZotero = isZoteroPaper(path);
  /** A Zotero paper's source note being named (the first note on it), and what the note's about. */
  /** (Without a part of the PDF: the note's only being made, to open it from the toolbar.) */
  const [naming, setNaming] = useState<{ annotation?: Annotation | NewAnnotation; suggested: string } | null>(null);
  /** The PDF's source notes to choose from (it has several), where the toolbar's button is. */
  const [noteMenu, setNoteMenu] = useState<{ x: number; y: number; notes: string[] }>();

  useEffect(() => {
    let current = true;
    loadCitations(path).then(
      (found) => {
        if (!current) return;
        setCitations(found.citations);
        setAbout({ sources: found.sources, citing: found.citing });
      },
      () => {},
    );
    readAnnotations(path).then((found) => current && setAnnotations(found));
    readPageLinks(path).then((found) => current && setPageLinks(found));
    return () => {
      current = false;
    };
  }, [path, version, reread]);

  const shown = citations.filter((c) => c.source || showMentions);
  // (In a narrow pane, the pages keep the room: the passages are still highlighted.)
  const hasMargin = showMargin && shown.length > 0 && (width === 0 || width >= 640);

  /** The text selected on a page, its lines kept, spaces within a line tidied. */
  function selectedText() {
    const chosen = window.getSelection();
    const text = chosen
      ?.toString()
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join("\n");
    const node = chosen?.anchorNode;
    const page = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-page]");
    return text && page && scroller.current?.contains(page) ? { text, page: Number(page.dataset.page), range: chosen!.getRangeAt(0) } : null;
  }

  /** Letting go of the mouse after selecting text: Highlight and Comment are offered above it. */
  function offerActions() {
    setTimeout(() => {
      const chosen = selectedText();
      const box = scroller.current;
      if (!chosen || !box || choosingArea) return setSelection(null);
      const rect = chosen.range.getClientRects?.()[0];
      const outer = box.getBoundingClientRect();
      const layer = pageBoxes.current.get(chosen.page)?.querySelector<HTMLElement>(".textLayer");
      setSelection({
        page: chosen.page,
        quote: chosen.text,
        nth: layer ? nthAt(layer, chosen.text, chosen.range.startContainer, chosen.range.startOffset) : 1,
        x: (rect?.left ?? outer.left) - outer.left + box.scrollLeft,
        y: (rect?.top ?? outer.top) - outer.top + box.scrollTop,
      });
    }, 0);
  }

  const clearSelection = () => {
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  };

  /** A point of the screen, in the scrolled content (where bars over the pages go). */
  const inContent = (clientX: number, clientY: number) => {
    const box = scroller.current!;
    const outer = box.getBoundingClientRect();
    return { x: clientX - outer.left + box.scrollLeft, y: clientY - outer.top + box.scrollTop };
  };

  /** The highlights the selected text is in (or that are in it): there on the page, not the same words elsewhere. */
  const highlightsIn = (page: number, quote: string, nth: number) => {
    const tidy = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
    const selected = tidy(quote);
    const layer = pageBoxes.current.get(page)?.querySelector<HTMLElement>(".textLayer");
    return annotations.filter(
      (a) =>
        a.type === "highlight" &&
        a.page === page &&
        (tidy(a.quote).includes(selected) || selected.includes(tidy(a.quote))) &&
        (!layer || overlapping(layer, { quote, nth }, { quote: a.quote, nth: a.nth ?? 1 })),
    );
  };

  /** Changes the annotations or notes; then they're read again. */
  /**
   * Moves a note's mark to another spot of its page: saved with the annotations, and the notes
   * citing its old spot are changed to cite the new one. (Shown there straight away.)
   */
  function moveMark(annotation: Annotation, to: { x: number; y: number }) {
    if (annotation.type !== "note") return;
    const spot = { x: Math.round(to.x), y: Math.round(to.y) };
    if (spot.x === annotation.x && spot.y === annotation.y) return;
    setAnnotations((all) => all.map((a) => (a.id === annotation.id ? { ...a, ...spot } : a)));
    setCitations((all) =>
      all.map((c) => (c.page === annotation.page && c.point?.x === annotation.x && c.point?.y === annotation.y ? { ...c, point: spot } : c)),
    );
    run(async () => {
      await moveAnnotation(path, annotation.id, spot);
      await moveCitedSpot(path, annotation.page, { x: annotation.x, y: annotation.y }, spot);
    });
  }

  async function run(action: () => Promise<unknown>) {
    setFailure(undefined);
    try {
      await action();
    } catch (reason) {
      setFailure(`Couldn't change the annotations: ${reason instanceof Error ? reason.message : reason}`);
    }
    setReread((n) => n + 1);
  }

  /**
   * The changes made to the annotations here, to undo (⌘Z, while the reader has the focus) and
   * redo: each is done again, or undone, in the annotations' file.
   */
  const history = useRef<{ done: Step[]; undone: Step[] }>({ done: [], undone: [] });
  const stepping = useRef<Promise<unknown>>(Promise.resolve());
  /** Makes a change that can be undone. */
  function change(step: Step) {
    history.current.done.push(step);
    history.current.undone = [];
    stepping.current = stepping.current.then(() => run(step.redo));
  }
  const removeMarks = (marks: (Annotation | PageLink)[]) =>
    change({ redo: () => swapAnnotations(path, marks.map((a) => a.id), []), undo: () => swapAnnotations(path, [], marks) });
  const recolour = (annotation: Annotation, colour: Colour) =>
    change({ redo: () => recolourAnnotation(path, annotation.id, colour), undo: () => recolourAnnotation(path, annotation.id, annotation.colour) });

  // Edit › Undo and Redo, asked of the reader (see `UNDO_IN_READER`): taken if there's a change to step through.
  const reader = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = reader.current;
    if (!element) return;
    const onAsked = (event: Event) => {
      const kind = (event as CustomEvent<"undo" | "redo">).detail;
      const { done, undone } = history.current;
      const step = (kind === "undo" ? done : undone).pop();
      if (!step) return;
      event.preventDefault();
      (kind === "undo" ? undone : done).push(step);
      stepping.current = stepping.current.then(() => run(kind === "undo" ? step.undo : step.redo));
    };
    element.addEventListener(UNDO_IN_READER, onAsked);
    return () => element.removeEventListener(UNDO_IN_READER, onAsked);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Highlights the selected text. */
  function highlight(colour: Colour) {
    if (!selection) return;
    const { page, quote, nth } = selection;
    clearSelection();
    // Highlights never overlap: one it overlaps is joined with it (the same one just changes colour).
    const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
    const layer = pageBoxes.current.get(page)?.querySelector<HTMLElement>(".textLayer");
    let joined = { quote, nth };
    const overlaps: Extract<Annotation, { type: "highlight" }>[] = [];
    for (const a of annotations) {
      if (a.type !== "highlight" || a.page !== page) continue;
      const other = { quote: a.quote, nth: a.nth ?? 1 };
      const together = layer ? joinedQuote(layer, joined, other) : tidy(a.quote) === tidy(joined.quote) && other.nth === joined.nth ? joined : null;
      if (together === null) continue;
      joined = together;
      overlaps.push(a);
    }
    const same =
      overlaps.length === 1 && tidy(overlaps[0].quote) === tidy(joined.quote) && (overlaps[0].nth ?? 1) === joined.nth ? overlaps[0] : null;
    if (same) return recolour(same, colour);
    const added = newAnnotation({ type: "highlight", page, quote: joined.quote, ...(joined.nth > 1 && { nth: joined.nth }), colour });
    change({
      redo: () => swapAnnotations(path, overlaps.map((a) => a.id), [added]),
      undo: () => swapAnnotations(path, [added.id], overlaps),
    });
  }

  /** A point of a page (in its points), in the scrolled content. */
  function pagePoint(page: number, x: number, y: number) {
    const box = pageBoxes.current.get(page)?.getBoundingClientRect();
    return inContent((box?.left ?? 0) + x * scale, (box?.top ?? 0) + y * scale);
  }

  /**
   * Adds a note about a part of the PDF. Once there are notes about the PDF, it asks which one it
   * goes in (at `at`, in the scrolled content); before that, the PDF's source note is made for it.
   */
  function noteAbout(annotation: Annotation | NewAnnotation, at?: { x: number; y: number }) {
    if (about.sources.length + about.citing.length === 0) return writeNote(annotation);
    const where =
      at ?? (annotation.type === "highlight" ? pagePoint(annotation.page, 40, 40) : pagePoint(annotation.page, annotation.x, annotation.y));
    setPicker({ annotation, ...where });
  }

  /** The paper's details: Zotero's for a Zotero paper, else what the PDF says. */
  async function info(): Promise<PdfInfo> {
    if (fromZotero) {
      const paper = await findPaper(path.slice("zotero:".length));
      if (paper) return { title: paper.title, authors: paper.authors, ...(paper.year && { year: paper.year }) };
    }
    return document?.info ? document.info() : {};
  }

  const taken = (candidate: string) => api.readNote(candidate).then((text) => typeof text === "string", () => false);

  /**
   * Writes a note about a part of the PDF: it's marked (unless it is already), and the note opens
   * beside, to write. A Zotero paper's new source note is named first (it goes at the top of the
   * workspace, not beside the PDF in Zotero).
   */
  function writeNote(annotation: Annotation | NewAnnotation, into?: Choice) {
    const newSource = into ? "newNote" in into && !into.at : about.sources.length === 0;
    if (fromZotero && newSource) {
      run(async () => setNaming({ annotation, suggested: suggestedName((await info()).title ?? "Paper") }));
      return;
    }
    run(async () => {
      if (!("id" in annotation)) await addAnnotation(path, annotation);
      const { note, at } = await addNote(path, partOfAnnotation(annotation), info, taken, into);
      onOpenNote?.(note, at);
    });
  }

  /**
   * The toolbar's "the paper's note": opens the PDF's source note beside it, or asks which one when
   * it has several. With none yet, it's made (with the paper's details; a Zotero paper's is named
   * first), then opened.
   */
  function openPaperNote(at: { x: number; y: number }) {
    run(async () => {
      const { sources } = await loadCitations(path);
      if (sources.length === 1) return onOpenNote?.(sources[0], "");
      if (sources.length > 1) return setNoteMenu({ ...at, notes: sources });
      if (fromZotero) return setNaming({ suggested: suggestedName((await info()).title ?? "Paper") });
      onOpenNote?.(await makeSourceNote(path, await info(), taken), "");
    });
  }

  /**
   * Copies selected words to cite them, as a footnote, a link or a quote: to paste in any note
   * (written there for that note). Nothing's written or highlighted. Copied straight away, in the
   * click (the app's webview only lets a click write to the clipboard then): the paper's details
   * are read beforehand, when it opens.
   */
  function copyCitation(words: { page: number; quote: string; nth: number }, as: CiteAs) {
    const part = { page: words.page, quote: words.quote, ...(words.nth > 1 && { nth: words.nth }) };
    // A link is only its address: to link text in a note with the style menu's Link (or pasted in a
    // note's text, it's a link there, like any file's address).
    if (as === "link") return copyAddress(`${path}${writePart(part)}`);
    const label = citationLabel(path, details.current, words.page);
    copyCode(
      citationCode(path, part, label, "", "typst", as, words.quote),
      (note, format) => citationCode(path, part, label, note, format, as, words.quote),
      `Copied as a ${as}`,
    );
  }

  /** The paper's details (to cite it by), read when it opens. */
  const details = useRef<PdfInfo>({});
  useEffect(() => {
    let current = true;
    details.current = {};
    if (document || fromZotero) info().then((found) => current && (details.current = found), () => {});
    return () => {
      current = false;
    };
  }, [document, path]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Zotero's papers, read once (for references hovered), and the one a reference is to, if it's there. */
  const zoteroPapers = useRef<Promise<api.ZoteroItem[]>>(undefined);
  // (Read again after Zotero changes, as when a paper is added there.)
  useEffect(() => {
    const unlisten = api.onZoteroChanged(() => {
      zoteroPapers.current = undefined;
    });
    return () => {
      unlisten.then((stop) => stop(), () => {});
    };
  }, []);
  async function paperFor(reference: string) {
    zoteroPapers.current ??= api.zoteroLibrary().then(
      (library) => library?.libraries.flatMap((l) => l.items) ?? [],
      () => [],
    );
    let best: { paper: api.ZoteroItem; score: number } | null = null;
    for (const paper of await zoteroPapers.current) {
      const score = fileScore(
        { path: paper.id, label: paper.title, title: paper.title, words: `${paper.title} ${paper.authors.join(" ")} ${paper.year ?? ""}`, authors: paper.authors, year: paper.year },
        reference,
      );
      if (score !== null && (!best || score < best.score)) best = { paper, score };
    }
    return best?.paper ?? null;
  }

  /** The note citing an annotation, if there's one. */
  const citationOf = (annotation: Annotation) => {
    const part = partOfAnnotation(annotation);
    return citations.find(
      (c) =>
        c.page === annotation.page &&
        c.quote === part.quote &&
        (c.nth ?? 1) === (part.nth ?? 1) &&
        JSON.stringify(c.point) === JSON.stringify(part.point) &&
        JSON.stringify(c.area) === JSON.stringify(part.area),
    );
  };

  /**
   * Links words on a page to the note or PDF chosen, or to a new note named after what was typed (at
   * the workspace's top, or in the folders written before its name): it opens beside the PDF, to write.
   */
  function linkTo(words: { page: number; quote: string; nth: number }, choice: Choice, typed: string) {
    run(async () => {
      if ("note" in choice) return addPageLink(path, words.page, words.quote, choice.note, undefined, words.nth);
      if ("file" in choice) return addPageLink(path, words.page, words.quote, choice.file, choice.title, words.nth);
      const at = newNotePath(typed);
      if (!at) return;
      const note = `${at}.typ`;
      if (!(await taken(note))) await api.createNoteAt(note);
      await addPageLink(path, words.page, words.quote, note, undefined, words.nth);
      onOpenNote?.(note, "");
    });
  }

  /** Follows a link: its note or PDF opens beside the PDF (a note made first, if it isn't there anymore). */
  function openPageLink(link: PageLink) {
    const target = targetOfLink(path, link);
    if (!target) return;
    run(async () => {
      if (noteFormat(target) && !(await taken(target))) await api.createNoteAt(target);
      onOpenNote?.(target, "");
    });
  }

  /** What else a link can go to: the workspace's PDFs, and Zotero's papers with a PDF (read when choosing). */
  const [papers, setPapers] = useState<api.ZoteroItem[]>([]);
  useEffect(() => {
    if (!linkPicker) return;
    let current = true;
    api.zoteroLibrary().then(
      (library) => current && setPapers(library?.libraries.flatMap((l) => l.items).filter((paper) => paper.pdf) ?? []),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [!!linkPicker]); // eslint-disable-line react-hooks/exhaustive-deps
  const linkableFiles = (): FileOption[] => [
    ...workspacePdfs()
      .filter((pdf) => pdf !== path)
      .map((pdf) => ({ path: pdf, label: pdf.split("/").pop()!, detail: pdf.includes("/") ? pdf.slice(0, pdf.lastIndexOf("/")) : "PDF", words: pdf })),
    ...[...new Map(papers.map((paper) => [paper.id, paper])).values()]
      .filter((paper) => zoteroPath(paper.id) !== path)
      .map((paper) => ({
        path: zoteroPath(paper.id),
        label: paper.title,
        title: paper.title,
        detail: [paper.authors.join(", "), paper.year].filter(Boolean).join(" "),
        words: `${paper.title} ${paper.authors.join(" ")} ${paper.year ?? ""}`,
        authors: paper.authors,
        year: paper.year,
      })),
  ];

  /** Keeps the area chosen as an annotation, maybe with a note about it. */
  function keepArea(withNote: boolean) {
    if (!area) return;
    const kept: NewAnnotation = {
      type: "area",
      page: area.page,
      x: Math.round(area.x),
      y: Math.round(area.y),
      width: Math.round(area.width),
      height: Math.round(area.height),
    };
    setArea(null);
    setChoosingArea(false);
    if (withNote) noteAbout(kept, pagePoint(area.page, area.x, area.y + area.height + 8));
    else {
      const added = newAnnotation(kept);
      change({ redo: () => swapAnnotations(path, [], [added]), undo: () => swapAnnotations(path, [added.id], []) });
    }
  }

  const onMarks = useCallback((page: number, found: Record<string, number>) => {
    setMarks((current) => {
      const next = { ...current };
      for (const key of Object.keys(next)) if (key.startsWith(`${page}|`)) delete next[key];
      Object.assign(next, found);
      return JSON.stringify(next) === JSON.stringify(current) ? current : next;
    });
  }, []);

  // A link to a page: it's scrolled to, once the pages are there (an area is shown for a moment).
  useEffect(() => {
    if (!goTo?.part || !document) return;
    const part = readPart(`#${goTo.part}`);
    if (!part.page) return;
    const page = part.page;
    const frame = requestAnimationFrame(() => pageBoxes.current.get(page)?.scrollIntoView?.({ block: "start" }));
    if (part.area) setFlash({ page, ...part.area });
    const timer = setTimeout(() => setFlash(null), 1500);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [goTo, document]);

  useEffect(() => {
    if (!choosingArea && !placingNote) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setChoosingArea(false);
      setPlacingNote(false);
      setArea(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [choosingArea, placingNote]);

  /** Pressing a page while choosing an area: dragging draws it. */
  function startArea(event: React.PointerEvent, page: number, element: HTMLElement) {
    if (event.button !== 0) return;
    event.preventDefault();
    const box = element.getBoundingClientRect();
    const at = (x: number, y: number) => ({ x: (x - box.left) / scale, y: (y - box.top) / scale });
    const start = at(event.clientX, event.clientY);
    setArea(null);
    const onMove = (move: PointerEvent) => {
      const end = at(move.clientX, move.clientY);
      setArea({ page, x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) });
    };
    const onUp = (up: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      onMove(up);
      setArea((current) => (current && current.width > 4 && current.height > 4 ? current : null));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  /** Selected text dragged out (to a board) carries the PDF, its page and the text. */
  function dragSelection(event: React.DragEvent) {
    // (Its lines kept, so a list stays a list; spaces within a line tidied.)
    const text = window
      .getSelection()
      ?.toString()
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join("\n");
    const page = (event.target instanceof Element ? event.target : (event.target as Node).parentElement)?.closest<HTMLElement>("[data-page]");
    if (!text || !page || !event.dataTransfer) return;
    const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
    const layer = page.querySelector<HTMLElement>(".textLayer");
    const nth = range && layer ? nthAt(layer, text, range.startContainer, range.startOffset) : 1;
    const dragged: Dragged = { file: path, subpath: writePart({ page: Number(page.dataset.page), quote: text, ...(nth > 1 && { nth }) }) };
    event.dataTransfer.setData(CARD_TYPE, JSON.stringify(dragged));
  }

  /**
   * Where you are: a page, and how far into it (in its points, so it's the same place at any zoom).
   * Going somewhere (by a link, the contents or a page number), it's a step back in the pane (see
   * navigation.ts): Back comes here again.
   */
  function here() {
    const box = scroller.current;
    const page = pageInView();
    const element = pageBoxes.current.get(page);
    if (!box || !element || !document) return undefined;
    return { page, into: (box.getBoundingClientRect().top - element.getBoundingClientRect().top) / scale };
  }
  /** Notes where you are, before going somewhere. */
  function leaving() {
    const at = here();
    if (at) jumpedFrom(path, at);
  }
  /** Goes to a place (as `here` says it): whether it could (its page is there). */
  function goToSpot(spot: { page: number; into: number }) {
    const box = scroller.current;
    const element = pageBoxes.current.get(spot.page);
    if (!box || !element || !document) return false;
    box.scrollTop = element.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop + spot.into * scale;
    setCurrent(spot.page);
    return true;
  }
  const placeView = useRef({ get: here, set: goToSpot });
  placeView.current = { get: here, set: goToSpot };
  useLayoutEffect(
    () => registerPlace(path, { get: () => placeView.current.get(), set: (at) => placeView.current.set(at as { page: number; into: number }) }),
    [path],
  );

  /** Opens the find bar, with the text selected on the pages (or what was found last). */
  function openFind(query?: string) {
    const selectedText = window.getSelection()?.toString().replace(/\s+/g, " ").trim();
    const wanted = query ?? (selectedText && scroller.current?.contains(window.getSelection()?.anchorNode ?? null) ? selectedText : finding?.query ?? "");
    setFinding((current) => ({ query: wanted, focus: (current?.focus ?? 0) + 1 }));
  }

  function closeFind() {
    setFinding(null);
    setFound(null);
    scroller.current?.focus();
  }

  /** Goes to a match: its page comes into view (if it isn't), and then the match. */
  function goToMatch(matches: { page: number; nth: number }[], index: number) {
    if (!matches.length) return;
    const at = ((index % matches.length) + matches.length) % matches.length;
    setFoundAt(at);
    setSeek((n) => n + 1);
    const box = scroller.current;
    const element = pageBoxes.current.get(matches[at].page);
    if (!box || !element) return;
    const page = element.getBoundingClientRect();
    const view = box.getBoundingClientRect();
    if (!(page.bottom > view.top && page.top < view.bottom)) goToPage(matches[at].page);
  }

  // Finding the text on every page.
  const findQuery = finding?.query ?? "";
  useEffect(() => {
    pageTexts.current.clear();
  }, [document]);
  useEffect(() => {
    if (!document || !findQuery.trim()) {
      setFound(findQuery.trim() ? null : []);
      return;
    }
    let current = true;
    setFound(null);
    (async () => {
      const matches: { page: number; nth: number }[] = [];
      for (let number = 1; number <= document.pages; number++) {
        let text = pageTexts.current.get(number);
        if (text === undefined) {
          text = (await (await document.page(number)).plainText?.().catch(() => "")) ?? "";
          pageTexts.current.set(number, text);
        }
        if (!current) return;
        matchesIn(text, findQuery, true).forEach((_, nth) => matches.push({ page: number, nth }));
      }
      setFound(matches);
      // The match asked for, or the first from the page you're on.
      const target = findTarget.current;
      findTarget.current = null;
      const asked = target ? matches.findIndex((m) => m.page === target.page && m.nth === (target.nth ?? 0)) : -1;
      const fromHere = matches.findIndex((m) => m.page >= pageInView());
      goToMatch(matches, asked >= 0 ? asked : Math.max(0, fromHere));
    })();
    return () => {
      current = false;
    };
  }, [document, findQuery]); // eslint-disable-line react-hooks/exhaustive-deps

  // A match from the workspace's search: found here.
  useEffect(() => {
    if (!goTo?.find) return;
    findTarget.current = { page: goTo.find.page, nth: goTo.find.nth };
    if (goTo.find.query === findQuery && found) {
      const index = found.findIndex((m) => m.page === goTo.find!.page && m.nth === (goTo.find!.nth ?? 0));
      findTarget.current = null;
      goToMatch(found, Math.max(0, index));
    }
    openFind(goTo.find.query);
  }, [goTo]); // eslint-disable-line react-hooks/exhaustive-deps

  /** A match shown on its page: scrolled into view if it isn't (a third of the way down). */
  function showFound(page: number, top: number, bottom: number) {
    const box = scroller.current;
    const element = pageBoxes.current.get(page);
    if (!box || !element) return;
    const pageTop = element.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    const from = pageTop + top;
    const to = pageTop + bottom;
    if (from >= box.scrollTop && to <= box.scrollTop + box.clientHeight) return;
    box.scrollTop = Math.max(0, from - box.clientHeight / 3);
  }

  /** Goes to a page: its top at the top of the pane. */
  function goToPage(page: number) {
    pageBoxes.current.get(page)?.scrollIntoView?.({ block: "start" });
    setCurrent(page);
  }

  /** How far down the pages a part of the contents starts (in the scrolled pages' pixels). */
  function offsetOf(item: { page?: number; top?: number }) {
    const box = scroller.current;
    const page = item.page !== undefined ? pageBoxes.current.get(item.page) : undefined;
    if (!box || !page) return null;
    return page.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop + (item.top ?? 0) * scale;
  }

  /** Goes to a part of the contents: where it starts on its page (with a little room above), or its page's top. */
  function goToItem(item: OutlineItem) {
    leaving();
    goToPlace(item, (at) => setChosen({ item, at }));
  }

  /** Goes to a place in the PDF: where it is on its page (with a little room above), or its page's top. */
  function goToPlace(item: { page?: number; top?: number }, gone: (at: number) => void = () => {}) {
    const box = scroller.current;
    const offset = offsetOf(item);
    if (item.page === undefined) return;
    if (item.top === undefined || !box || offset === null) {
      goToPage(item.page);
      gone(box?.scrollTop ?? 0);
      return;
    }
    box.scrollTop = Math.max(0, offset - 12);
    setCurrent(item.page);
    gone(box.scrollTop);
  }

  /** Follows a link on a page: a website opens in the browser, a file in the workspace (or its app), a place here is gone to. */
  function followPdfLink(link: PdfLink, newPane: boolean) {
    if ("url" in link) return followLinkTarget({ url: link.url }, newPane);
    if ("file" in link) {
      const [address, part] = link.file.split("#");
      const file = resolvePath(path, address, true);
      if (file) followLinkTarget(part ? { path: file, part } : { path: file }, newPane);
      return;
    }
    leaving();
    goToPlace(link);
  }

  /** The part of the contents being read: the one gone to (until the pages are scrolled), or the last to start above the pane's top. */
  function reading(): OutlineItem | undefined {
    const box = scroller.current;
    if (chosen && box && Math.abs(box.scrollTop - chosen.at) < 2) return chosen.item;
    const all: OutlineItem[] = [];
    const walk = (items: OutlineItem[]) => items.forEach((item) => (all.push(item), walk(item.items)));
    walk(outline);
    let found: OutlineItem | undefined;
    for (const item of all) {
      if (item.page === undefined) continue;
      const offset = item.page <= current ? offsetOf(item) : null;
      if (offset !== null && offset <= scrolled + 16) found = item;
    }
    return found;
  }

  // The page you're on also changes as pages are drawn (and take their real size), or zoomed.
  useEffect(() => {
    const content = pageBoxes.current.get(1)?.parentElement;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setCurrent(pageInView()));
    observer.observe(content);
    return () => observer.disconnect();
  }, [document]); // eslint-disable-line react-hooks/exhaustive-deps

  // The PDF's contents, if it has them.
  useEffect(() => {
    let current = true;
    setOutline([]);
    document?.outline?.().then((found) => current && setOutline(found), () => {});
    return () => {
      current = false;
    };
  }, [document]);

  /** The page at the top of the pane. */
  function pageInView() {
    const top = scroller.current?.getBoundingClientRect().top ?? 0;
    for (const [number, box] of [...pageBoxes.current].sort((a, b) => a[0] - b[0])) {
      if (box.getBoundingClientRect().bottom > top + 8) return number;
    }
    return 1;
  }

  useEffect(() => {
    let current = true;
    let opened: PdfDocument | undefined;
    setDocument(undefined);
    setProblem(undefined);
    (path.startsWith("zotero:") ? api.readZoteroPdf(path.slice("zotero:".length)) : api.readWorkspaceFile(path))
      .then(openPdf)
      .then(async (pdf) => {
        opened = pdf;
        const page = await pdf.page(1);
        if (!current) return pdf.close();
        setFirst(page);
        setDocument(pdf);
      })
      .catch((reason) => current && setProblem(String(reason)));
    return () => {
      current = false;
      opened?.close();
    };
  }, [path]);

  useEffect(() => {
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Fitting the width: the first page's width, with a little room on both sides.
  const fit = first && width ? Math.max(0.25, (width - 48 - (hasMargin ? MARGIN : 0)) / first.width) : 1;
  const scale = zoom === "fit" ? fit : zoom;

  /**
   * Where you're reading: the page at the pane's top, and how far into it (in the page's points).
   * When the zoom changes (also when the pane gets narrower or wider, fitting its width, as the
   * contents open), that stays at the top.
   */
  const place = useRef<{ page: number; into: number } | null>(null);
  const shownScale = useRef(scale);
  function notePlace() {
    const box = scroller.current;
    const page = pageInView();
    const element = pageBoxes.current.get(page);
    if (!box || !element) return;
    place.current = { page, into: (box.getBoundingClientRect().top - element.getBoundingClientRect().top) / shownScale.current };
  }
  useLayoutEffect(() => {
    if (shownScale.current === scale) return;
    shownScale.current = scale;
    const box = scroller.current;
    // Zoomed by pinching: the point that was under the pointer stays under it.
    const pinched = pinchedAt.current;
    pinchedAt.current = null;
    stopScaling(pagesBox.current);
    const pinchedPage = pinched && pageBoxes.current.get(pinched.page);
    if (box && pinched && pinchedPage) {
      const now = pinchedPage.getBoundingClientRect();
      box.scrollTop += now.top + pinched.y * now.height - pinched.clientY;
      box.scrollLeft += now.left + pinched.x * now.width - pinched.clientX;
      return;
    }
    const at = place.current;
    const element = at && pageBoxes.current.get(at.page);
    if (box && at && element) box.scrollTop = element.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop + at.into * scale;
    // Zoomed with a button: shown at the new size, then stretched from the old one to it by the
    // graphics card (around the place kept, at the pane's top), so it glides there, not jumps.
    const from = glideFrom.current;
    glideFrom.current = null;
    const pages = pagesBox.current;
    if (from && from !== scale && pages && typeof pages.animate === "function") {
      const rect = pages.getBoundingClientRect();
      const view = box?.getBoundingClientRect();
      pages.style.transformOrigin = view ? `${view.left + view.width / 2 - rect.left}px ${view.top - rect.top}px` : "50% 0";
      pages.animate([{ transform: `scale(${Number((from / scale).toFixed(4))})` }, { transform: "scale(1)" }], {
        duration: 180,
        easing: "cubic-bezier(0.2, 0, 0, 1)",
      });
    }
  }, [scale]);

  const remember = () => {
    const box = scroller.current;
    // (Not before its pages are there: it would be at the top.)
    if (!box || !document) return;
    // (The page only once it's laid out: before, every page is nowhere, and it'd be page 1's top.)
    const at = here();
    const laidOut = at && pageBoxes.current.get(at.page)!.getBoundingClientRect().height > 0;
    places.set(path, { top: box.scrollTop, left: box.scrollLeft, zoom, ...(laidOut && { at }) });
  };
  useEffect(remember, [zoom]); // eslint-disable-line react-hooks/exhaustive-deps
  // Back where it was, once its pages are there.
  useLayoutEffect(() => {
    // (Unless it's gone back to: then where you were then.)
    if (!document || placeReady(path)) return;
    const kept = places.get(path);
    const box = scroller.current;
    if (!kept || !box) return;
    // (Kept as the place to stay at as the zoom changes: the pane's width measured, the margin shown.)
    if (kept.at && goToSpot(kept.at)) place.current = kept.at;
    else box.scrollTop = kept.top;
    box.scrollLeft = kept.left;
  }, [document]); // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * Pinching (or ⌘/Ctrl and scrolling): while it lasts, the pages are scaled as they are, at once;
   * when it ends, they're drawn again at that zoom. The point under the pointer stays under it.
   */
  const pagesBox = useRef<HTMLDivElement>(null);
  /**
   * The point to keep under the pointer: a page, the point on it (in parts of its width and
   * height: it's measured as shown, stretched by the pinch), and where that is in the window.
   */
  const pinchedAt = useRef<{ page: number; x: number; y: number; clientX: number; clientY: number } | null>(null);
  usePinchZoom({
    scroller,
    content: pagesBox,
    scale,
    smallest: SMALLEST,
    biggest: BIGGEST,
    onStart: (clientX, clientY) => {
      // The page under the pointer (or the closest one).
      let closest: { page: number; rect: DOMRect; off: number } | null = null;
      for (const [page, element] of pageBoxes.current) {
        const rect = element.getBoundingClientRect();
        const off = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
        if (!closest || off < closest.off) closest = { page, rect, off };
      }
      pinchedAt.current =
        closest && closest.rect.width && closest.rect.height
          ? {
              page: closest.page,
              x: (clientX - closest.rect.left) / closest.rect.width,
              y: (clientY - closest.rect.top) / closest.rect.height,
              clientX,
              clientY,
            }
          : null;
    },
    onZoom: setZoom,
    onCancel: () => {
      pinchedAt.current = null;
    },
  });

  /** The zoom a button's zoom glides from (none for a pinch, shown at its size already). */
  const glideFrom = useRef<number | null>(null);
  const step = (direction: 1 | -1) => {
    const next = direction > 0 ? ZOOMS.find((z) => z > scale + 0.01) : [...ZOOMS].reverse().find((z) => z < scale - 0.01);
    if (!next) return;
    glideFrom.current = scale;
    setZoom(next);
  };
  const fitWidth = () => {
    glideFrom.current = scale;
    setZoom("fit");
  };

  // Each page's marks and citations, grouped once (a page given the same ones isn't drawn again).
  // (A note's mark is there for its note: once no note cites it, it's gone too.)
  const annotationsOn = useMemo(
    () => byPage(annotations.filter((a) => a.type !== "note" || citationOf(a))),
    [annotations, citations], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const citationsOn = useMemo(() => byPage(shown), [citations, showMentions]); // eslint-disable-line react-hooks/exhaustive-deps
  const linksOn = useMemo(() => byPage(pageLinks), [pageLinks]);

  // What pages can do, the same functions every time (they run the reader's latest).
  const latest = useRef({
    onMenu: (page: number, x: number, y: number) => setMenu({ x, y, page }),
    onPressArea: startArea,
    onPlaceNote: (page: number, x: number, y: number) => {
      setPlacingNote(false);
      noteAbout({ type: "note", page, x: Math.round(x), y: Math.round(y) }, pagePoint(page, x + 24, y));
    },
    onMarkMenu: (annotation: Annotation, x: number, y: number) => setMarkMenu({ annotation, x, y }),
    onMarkClick: (annotation: Annotation, x: number, y: number) =>
      !window.getSelection()?.toString() && setMarkBar({ annotation, ...inContent(x, y) }),
    onOpenMark: (annotation: Annotation) => {
      const citation = citationOf(annotation);
      if (citation) onOpenNote?.(citation.note, citation.at);
      else noteAbout(annotation);
    },
    onMoveMark: (annotation: Annotation, to: { x: number; y: number }) => moveMark(annotation, to),
    onLink: (link: PdfLink, newPane: boolean) => followPdfLink(link, newPane),
    onOpenPageLink: (link: PageLink) => openPageLink(link),
    onPageLinkMenu: (link: PageLink, x: number, y: number) => setLinkMenu({ link, x, y }),
    paperFor: (reference: string) => paperFor(reference),
    onOpenPaper: (paper: api.ZoteroItem) => onOpenNote?.(zoteroPath(paper.id), ""),
    onOpenCitation: (citation: Citation) => onOpenNote?.(citation.note, citation.at),
    onPointPassages: (keys: string[]) => setPointedKeys(keys.length ? keys : NONE),
    onFoundAt: (page: number, top: number, bottom: number) => showFound(page, top, bottom),
    onKeepArea: keepArea,
    onDragArea: (event: React.DragEvent, chosen: Area) => {
      event.stopPropagation();
      const dragged: Dragged = { file: path, subpath: writePart({ page: chosen.page, area: chosen }) };
      event.dataTransfer?.setData(CARD_TYPE, JSON.stringify(dragged));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
    },
  });
  latest.current = {
    ...latest.current,
    onPressArea: startArea,
    onPlaceNote: (page, x, y) => {
      setPlacingNote(false);
      noteAbout({ type: "note", page, x: Math.round(x), y: Math.round(y) }, pagePoint(page, x + 24, y));
    },
    onMarkClick: (annotation, x, y) => !window.getSelection()?.toString() && setMarkBar({ annotation, ...inContent(x, y) }),
    onOpenMark: (annotation) => {
      const citation = citationOf(annotation);
      if (citation) onOpenNote?.(citation.note, citation.at);
      else noteAbout(annotation);
    },
    onMoveMark: (annotation, to) => moveMark(annotation, to),
    onLink: (link, newPane) => followPdfLink(link, newPane),
    onOpenPageLink: (link) => openPageLink(link),
    onPageLinkMenu: (link, x, y) => setLinkMenu({ link, x, y }),
    paperFor: (reference) => paperFor(reference),
    onOpenPaper: (paper) => onOpenNote?.(zoteroPath(paper.id), ""),
    onOpenCitation: (citation) => onOpenNote?.(citation.note, citation.at),
    onPointPassages: (keys) => setPointedKeys(keys.length ? keys : NONE),
    onFoundAt: (page, top, bottom) => showFound(page, top, bottom),
    onKeepArea: keepArea,
    onDragArea: (event, chosen) => {
      event.stopPropagation();
      const dragged: Dragged = { file: path, subpath: writePart({ page: chosen.page, area: chosen }) };
      event.dataTransfer?.setData(CARD_TYPE, JSON.stringify(dragged));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
    },
  };
  const pageActions = useMemo(() => {
    type Actions = typeof latest.current;
    const call =
      <K extends keyof Actions>(name: K) =>
      (...args: Parameters<Actions[K]>) =>
        (latest.current[name] as (...a: Parameters<Actions[K]>) => unknown)(...args);
    return {
      onMenu: call("onMenu"),
      onPressArea: call("onPressArea"),
      onPlaceNote: call("onPlaceNote"),
      onMarkMenu: call("onMarkMenu"),
      onMarkClick: call("onMarkClick"),
      onOpenMark: call("onOpenMark"),
      onMoveMark: call("onMoveMark"),
      onLink: call("onLink"),
      onOpenPageLink: call("onOpenPageLink"),
      paperFor: call("paperFor") as (reference: string) => Promise<api.ZoteroItem | null>,
      onOpenPaper: call("onOpenPaper"),
      onOpenCitation: call("onOpenCitation"),
      onPointPassages: call("onPointPassages"),
      onPageLinkMenu: call("onPageLinkMenu"),
      onFoundAt: call("onFoundAt"),
      onKeepArea: call("onKeepArea"),
      onDragArea: call("onDragArea"),
    };
  }, []);

  return (
    <div
      ref={reader}
      data-pdf-reader
      className="flex h-full flex-col"
      onKeyDown={(event) => {
        // ⌘F (Ctrl+F elsewhere): find in the PDF; Esc closes it.
        if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "f" && !event.shiftKey) {
          event.preventDefault();
          openFind();
          return;
        }
        if (event.key === "Escape" && finding) {
          event.preventDefault();
          closeFind();
          return;
        }
      }}
    >
      <div role="toolbar" aria-label="PDF" className="flex h-7 shrink-0 items-center gap-px border-b border-neutral-100 px-2 text-[11px] text-neutral-500">
        {outline.length > 0 && (
          <IconButton small
            icon={mdiTableOfContents}
            label="Contents"
            pressed={showContents}
            onClick={() => {
              setScrolled(scroller.current?.scrollTop ?? 0);
              setShowContents(!showContents);
            }}
          />
        )}
        {document && (
          <PageBox
            page={current}
            pages={document.pages}
            onGo={(page) => {
              leaving();
              goToPage(page);
            }}
          />
        )}
        <span className="ml-auto" aria-live="polite">
          {Math.round(scale * 100)}%
        </span>
        <IconButton small icon={mdiMagnifyMinusOutline} label="Zoom out" onClick={() => step(-1)} />
        <IconButton small icon={mdiMagnifyPlusOutline} label="Zoom in" onClick={() => step(1)} />
        <IconButton small icon={mdiArrowExpandHorizontal} label="Fit width" pressed={zoom === "fit"} onClick={fitWidth} />
        <IconButton small icon={mdiLinkVariant} label="Copy link to this page" onClick={() => copyLink(pageInView())} />
        <IconButton
          small
          icon={mdiNoteTextOutline}
          label="Open the paper's note"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            openPaperNote({ x: box.left, y: box.bottom + 4 });
          }}
        />
        {citations.length > 0 && (
          <IconButton small
            icon={sidebarRight}
            label="Show notes in the margin"
            pressed={showMargin}
            onClick={() => {
              marginShown = !showMargin;
              setShowMargin(marginShown);
            }}
          />
        )}
        {showMargin && citations.some((c) => !c.source) && (
          <IconButton small
            icon={mdiCommentMultipleOutline}
            label="Show mentions from other notes"
            pressed={showMentions}
            onClick={() => setShowMentions(!showMentions)}
          />
        )}
        <IconButton small
          icon={mdiNotePlusOutline}
          label="Add a note on the page"
          pressed={placingNote}
          onClick={() => {
            setPlacingNote(!placingNote);
            setChoosingArea(false);
            setArea(null);
          }}
        />
        <IconButton small
          icon={mdiSelectDrag}
          label="Select an area"
          pressed={choosingArea}
          onClick={() => {
            setChoosingArea(!choosingArea);
            setPlacingNote(false);
            setArea(null);
          }}
        />
      </div>
      {failure && (
        <p role="alert" className="border-b border-red-100 bg-red-50 px-3 py-1.5 text-xs text-red-700">
          {failure}
        </p>
      )}
      <div className="relative flex min-h-0 flex-1">
      {finding && (
        <div className="pointer-events-none absolute top-2 right-4 z-30 flex justify-end">
          <FindBar
            query={finding.query}
            onQuery={(query) => setFinding((current) => current && { ...current, query })}
            count={found ? found.length : null}
            current={found?.length ? foundAt : null}
            onNext={() => found && goToMatch(found, foundAt + 1)}
            onPrevious={() => found && goToMatch(found, foundAt - 1)}
            onClose={closeFind}
            focusSignal={finding.focus}
          />
        </div>
      )}
      {showContents && outline.length > 0 && <Contents outline={outline} reading={reading()} onGo={goToItem} />}
      <div
        ref={scroller}
        onDragStart={dragSelection}
        onScroll={() => {
          remember();
          notePlace();
          rememberPlace(path, here());
          setCurrent(pageInView());
          // (Only the contents need it: otherwise the reader isn't drawn again for every bit of scrolling.)
          if (showContents) setScrolled(scroller.current?.scrollTop ?? 0);
        }}
        onMouseUp={offerActions}
        onMouseDown={(event) => {
          if ((event.target as Element).closest("[data-selection-actions]")) return;
          setSelection(null);
          setMarkBar(null);
        }}
        // (Focusable, so its keys, like ⌘[ and ⌘F, work after clicking the pages.)
        tabIndex={-1}
        data-pdf-scroller
        className="relative min-h-0 flex-1 overflow-auto bg-neutral-100 outline-none"
      >
        {problem ? (
          <p role="alert" className="p-6 text-sm text-red-600">
            Couldn't open the PDF: {problem}
          </p>
        ) : (
          document && (
            <div ref={pagesBox} className="relative mx-auto flex w-fit flex-col gap-3 py-4" style={{ paddingRight: hasMargin ? MARGIN : 0 }}>
              {Array.from({ length: document.pages }, (_, i) => (
                <PdfPageView
                  key={i}
                  document={document}
                  number={i + 1}
                  scale={scale}
                  guess={first!}
                  root={scroller}
                  boxes={pageBoxes.current}
                  choosingArea={choosingArea}
                  area={area?.page === i + 1 ? area : undefined}
                  flash={flash?.page === i + 1 ? flash : undefined}
                  citations={citationsOn.get(i + 1) ?? NONE}
                  annotations={annotationsOn.get(i + 1) ?? NONE}
                  pdf={path}
                  pageLinks={linksOn.get(i + 1) ?? NONE}
                  citedPopup={!hasMargin}
                  pointed={hasMargin && pointedAt?.page === i + 1 ? pointedAt : undefined}
                  pointedKeys={hasMargin && pointedKeys.some((key) => key.startsWith(`${i + 1}|`)) ? pointedKeys : NONE}
                  onMarks={onMarks}
                  placingNote={placingNote}
                  findQuery={found?.length ? findQuery : undefined}
                  foundCurrent={found?.[foundAt]?.page === i + 1 ? found[foundAt].nth : undefined}
                  seek={found?.[foundAt]?.page === i + 1 ? seek : 0}
                  {...pageActions}
                />
              ))}
              {hasMargin && (
                <Margin
                  citations={shown}
                  pages={pageBoxes.current}
                  // (A passage's top is found in the page's text; a spot's or an area's is known.)
                  marks={Object.fromEntries(
                    shown.map((c) => [keyOf(c), c.point ? c.point.y * scale : c.area ? c.area.y * scale : (marks[keyOf(c)] ?? 0)]),
                  )}
                  onOpen={(c) => onOpenNote?.(c.note, c.at)}
                  onPoint={setPointedAt}
                  pointedKeys={pointedKeys}
                />
              )}
            </div>
          )
        )}
        {selection && (
          <div
            role="toolbar"
            aria-label="Selected text"
            data-selection-actions
            className="absolute z-10 flex -translate-y-full gap-0.5 rounded-lg bg-white p-0.5 text-xs whitespace-nowrap shadow-[0_2px_12px_rgba(0,0,0,0.12)]"
            style={{ left: selection.x, top: selection.y - 6 }}
          >
            {COLOURS.map((colour) => (
              <button
                key={colour}
                aria-label={`Highlight in ${colour}`}
                title={`Highlight in ${colour}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => highlight(colour)}
                className="flex size-7 items-center justify-center rounded-md hover:bg-neutral-100"
              >
                <span className={`size-3.5 rounded-full ${SWATCHES[colour]}`} />
              </button>
            ))}
            <span className="mx-0.5 my-1 w-px bg-neutral-200" />
            {highlightsIn(selection.page, selection.quote, selection.nth).length > 0 && (
              <button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const marked = highlightsIn(selection.page, selection.quote, selection.nth);
                  clearSelection();
                  removeMarks(marked);
                }}
                className="rounded-md px-2 py-1 text-neutral-700 hover:bg-neutral-100"
              >
                Remove highlight
              </button>
            )}
            <button
              onMouseDown={(e) => e.preventDefault()}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                const { page, quote, nth } = selection;
                clearSelection();
                setCopyMenu({ x: box.left, y: box.bottom + 4, page, quote, nth });
              }}
              className="rounded-md px-2 py-1 text-neutral-700 hover:bg-neutral-100"
            >
              Copy as
            </button>
            <button
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const { page, quote, nth, x, y } = selection;
                clearSelection();
                setLinkPicker({ page, quote, nth, x, y: y + 24 });
              }}
              className="rounded-md px-2 py-1 text-neutral-700 hover:bg-neutral-100"
            >
              Link
            </button>
          </div>
        )}
        {naming && (
          <NoteNameDialog
            suggested={naming.suggested}
            taken={taken}
            onCreate={(at) => {
              setNaming(null);
              if (naming.annotation) writeNote(naming.annotation, { newNote: true, at });
              else run(async () => onOpenNote?.(await makeSourceNote(path, await info(), taken, at), ""));
            }}
            onUse={(note) => {
              setNaming(null);
              run(async () => {
                await makeIntoSourceNote(path, await info(), note);
                if (naming.annotation) writeNote(naming.annotation, { note });
                else onOpenNote?.(note, "");
              });
            }}
            onCancel={() => setNaming(null)}
          />
        )}
        {picker && (
          <NotePicker
            at={picker}
            sources={about.sources}
            citing={about.citing}
            notes={workspaceNotes()}
            onPick={(choice) => {
              setPicker(null);
              writeNote(picker.annotation, choice);
            }}
            onClose={() => setPicker(null)}
          />
        )}
        {linkPicker && (
          <NotePicker
            title="Link to a note or paper"
            at={linkPicker}
            sources={[]}
            citing={[]}
            notes={workspaceNotes()}
            files={linkableFiles()}
            startWith={linkPicker.quote.replace(/\s+/g, " ")}
            newNote={(typed) => {
              const at = newNotePath(typed);
              if (!at) return null;
              const folder = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "";
              return { label: `New note “${at}”`, detail: folder ? `in ${folder}` : "at the top" };
            }}
            onPick={(choice, typed) => {
              setLinkPicker(null);
              linkTo(linkPicker, choice, typed);
            }}
            onClose={() => setLinkPicker(null)}
          />
        )}
        {markBar && (
          <div
            role="toolbar"
            aria-label="Annotation"
            data-selection-actions
            className="absolute z-10 flex -translate-y-full gap-0.5 rounded-lg bg-white p-0.5 text-xs whitespace-nowrap shadow-[0_2px_12px_rgba(0,0,0,0.12)]"
            style={{ left: markBar.x, top: markBar.y - 10 }}
          >
            {COLOURS.map((colour) => (
              <button
                key={colour}
                aria-label={colour[0].toUpperCase() + colour.slice(1)}
                aria-pressed={markBar.annotation.colour === colour}
                title={colour[0].toUpperCase() + colour.slice(1)}
                onClick={() => {
                  setMarkBar(null);
                  recolour(markBar.annotation, colour);
                }}
                className={`flex size-7 items-center justify-center rounded-md hover:bg-neutral-100 ${markBar.annotation.colour === colour ? "bg-neutral-100" : ""}`}
              >
                <span className={`size-3.5 rounded-full ${SWATCHES[colour]} ${markBar.annotation.colour === colour ? "ring-2 ring-neutral-400 ring-offset-1" : ""}`} />
              </button>
            ))}
            <span className="mx-0.5 my-1 w-px bg-neutral-200" />
            <button
              onClick={() => {
                setMarkBar(null);
                noteAbout(markBar.annotation, { x: markBar.x, y: markBar.y });
              }}
              className="rounded-md px-2 py-1 text-neutral-700 hover:bg-neutral-100"
            >
              Add note
            </button>
            <button
              onClick={() => {
                setMarkBar(null);
                removeMarks([markBar.annotation]);
              }}
              className="rounded-md px-2 py-1 text-red-600 hover:bg-red-50"
            >
              {markBar.annotation.type === "highlight" ? "Remove highlight" : markBar.annotation.type === "area" ? "Remove area" : "Remove note mark"}
            </button>
          </div>
        )}
      </div>
      </div>
      {menu && (
        <Menu
          label="Page"
          at={menu}
          onClose={() => setMenu(undefined)}
          items={[{ label: `Copy link to page ${menu.page}`, icon: mdiLinkVariant, run: () => copyLink(menu.page) }]}
        />
      )}
      {copyMenu && (
        <Menu
          label="Copy as"
          at={copyMenu}
          onClose={() => setCopyMenu(undefined)}
          items={(["footnote", "link", "quote"] as CiteAs[]).map((as) => ({
            label: as[0].toUpperCase() + as.slice(1),
            run: () => copyCitation(copyMenu, as),
          }))}
        />
      )}
      {noteMenu && (
        <Menu
          label="The paper's notes"
          at={noteMenu}
          onClose={() => setNoteMenu(undefined)}
          items={noteMenu.notes.map((note) => ({
            label: note.split("/").pop()!.replace(/\.[^.]+$/, ""),
            icon: mdiNoteTextOutline,
            run: () => onOpenNote?.(note, ""),
          }))}
        />
      )}
      {linkMenu && (
        <Menu
          label="Link"
          at={linkMenu}
          onClose={() => setLinkMenu(undefined)}
          items={[
            { label: "Open note", icon: mdiNoteTextOutline, run: () => openPageLink(linkMenu.link) },
            { label: "Remove link", icon: mdiLinkOff, danger: true, run: () => removeMarks([linkMenu.link]) },
          ]}
        />
      )}
      {markMenu && (
        <Menu
          label="Annotation"
          at={markMenu}
          onClose={() => setMarkMenu(undefined)}
          items={[
            { label: "Add note", icon: mdiNotePlusOutline, run: () => noteAbout(markMenu.annotation, inContent(markMenu.x, markMenu.y)) },
            ...COLOURS.filter((colour) => colour !== markMenu.annotation.colour).map((colour) => ({
              label: colour[0].toUpperCase() + colour.slice(1),
              run: () => recolour(markMenu.annotation, colour),
            })),
            { label: "Remove", icon: mdiDeleteOutline, danger: true, run: () => removeMarks([markMenu.annotation]) },
          ]}
        />
      )}
    </div>
  );
}

/**
 * Where a new note named by what's typed goes (its path, without its extension): at the
 * workspace's top, or in the folders written before its name with / ("Concepts/batch inference").
 * Each name is one line, without what a file's name can't have; nothing leads out of the workspace
 * (`.` and `..` are left out, like a / at the start). Null when there's no name.
 */
const newNotePath = (typed: string) => {
  const names = typed
    .split(/[/\\]/)
    .map((name) => name.replace(/:/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").trim())
    .filter(Boolean);
  return names.length ? names.join("/") : null;
};

/** Things on pages, by page. */
function byPage<T extends { page: number }>(things: T[]) {
  const pages = new Map<number, T[]>();
  for (const thing of things) pages.set(thing.page, [...(pages.get(thing.page) ?? []), thing]);
  return pages;
}
/** Nothing (always the same empty list, so a page with nothing isn't drawn again). */
const NONE: never[] = [];

/**
 * Asks a PDF reader to undo or redo (its detail: "undo" or "redo") a change to its annotations,
 * sent to it while it has the focus: it cancels the event if it did.
 */
export const UNDO_IN_READER = "marginalia:undo-in-reader";

/** A change to the annotations, to do again or undo. */
type Step = { redo: () => Promise<unknown>; undo: () => Promise<unknown> };
