import { mdiConsoleLine, mdiFileDocumentEditOutline, mdiFileDocumentOutline, mdiFilePdfBox, mdiLinkVariant, mdiTextSearchVariant } from "@mdi/js";
import { Icon } from "@mdi/react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { FileEntry, TextMatch, ZoteroItem } from "../api";
import { noteFormat } from "../editor/formatting";
import { shownPapers, zoteroPath } from "../explorer/Library";
import { isLinkFile } from "../explorer/links";
import { type Match, searchWorkspace } from "../explorer/searchWorkspace";
import { fileScore } from "../pdf/NotePicker";
import { fuzzyScore as score } from "../ui/fuzzy";

export type Command = { label: string; run: () => void };

type Props = {
  /** What's typed at first: "" to look for files, ">" for commands. */
  initial: string;
  files: FileEntry[];
  commands: Command[];
  onOpenFile: (path: string) => void;
  /** Opens a Zotero paper's PDF. */
  onOpenPaper: (paper: ZoteroItem) => void;
  /** Looks for text inside the notes. */
  searchText: (query: string) => Promise<TextMatch[]>;
  /** Opens a note with a match selected. */
  onOpenMatch: (match: TextMatch) => void;
  /** Opens a PDF (a Zotero paper's, if it's one) at a match of a text in it. */
  onOpenPdfMatch: (path: string, query: string, match: Match, paper?: ZoteroItem) => void;
  onClose: () => void;
};

type Item = {
  key: string;
  label: ReactNode;
  detail?: string;
  icon: string;
  choose: () => void;
  /** A heading shown above it, starting a group. */
  heading?: string;
};

/** Text inside notes is looked for from this many characters typed. */
const SEARCH_FROM = 2;
/**
 * Text inside PDFs, which have a lot more of it, from this many; at most so many matches in each,
 * and in all the workspace's (and as many in all Zotero's).
 */
const SEARCH_PDFS_FROM = 3;
const IN_EACH_PDF = 3;
const IN_PDFS = 30;
/** At most so many of Zotero's papers are listed. */
const PAPERS = 20;

/** A match in a PDF (a Zotero paper's, if it's one), for the text it was looked for. */
type PdfMatch = { path: string; query: string; match: Match; paper?: ZoteroItem };

/** A line with the words found highlighted. */
function Preview({ match }: { match: TextMatch }) {
  // (Its column counts characters; the length counts like the editor, as JavaScript strings do.)
  const at = Array.from(match.preview).slice(0, match.previewColumn).join("").length;
  return (
    <>
      {match.preview.slice(0, at)}
      <mark className="rounded-sm bg-yellow-100 text-inherit">{match.preview.slice(at, at + match.length)}</mark>
      {match.preview.slice(at + match.length)}
    </>
  );
}

const isPdf = (path: string) => /\.pdf$/i.test(path);

/** Every note, PDF and link file in the workspace. */
function filesIn(entries: FileEntry[]): FileEntry[] {
  return entries.flatMap((entry) => (entry.kind === "folder" ? filesIn(entry.children) : noteFormat(entry.path) || isPdf(entry.path) || isLinkFile(entry.path) ? [entry] : []));
}

/** What a paper is found by. */
const wordsOf = (paper: ZoteroItem) => `${paper.title} ${paper.authors.join(" ")} ${paper.year ?? ""}`;

const fileIcon = (path: string) =>
  isPdf(path) ? mdiFilePdfBox : isLinkFile(path) ? mdiLinkVariant : noteFormat(path) === "typst" ? mdiFileDocumentEditOutline : mdiFileDocumentOutline;

/**
 * One panel to find things, like VS Code's: files and Zotero's papers by name, or, starting with ">", commands.
 * Typing or deleting the ">" switches between the two.
 */
export function CommandPalette({ initial, files, commands, onOpenFile, onOpenPaper, searchText, onOpenMatch, onOpenPdfMatch, onClose }: Props) {
  const [query, setQuery] = useState(initial);
  /** Lines inside notes with what's typed (only when looking for files). */
  const [found, setFound] = useState<TextMatch[]>([]);
  /** The same inside PDFs, and whether they're still being read. */
  const [foundInPdfs, setFoundInPdfs] = useState<PdfMatch[]>([]);
  const [readingPdfs, setReadingPdfs] = useState(false);
  /** Zotero's papers with a PDF. */
  const [papers, setPapers] = useState<ZoteroItem[]>([]);
  const [selected, setSelected] = useState(0);
  const card = useRef<HTMLDivElement>(null);
  const forCommands = query.startsWith(">");

  const items = useMemo<Item[]>(() => {
    const done = (action: () => void) => () => {
      onClose();
      action();
    };
    if (forCommands) {
      const words = query.slice(1).toLowerCase().split(/\s+/).filter(Boolean);
      return commands
        .filter((command) => words.every((word) => command.label.toLowerCase().includes(word)))
        .map((command) => ({ key: command.label, label: command.label, icon: mdiConsoleLine, choose: done(command.run) }));
    }
    const named: Item[] = filesIn(files)
      // By name first; by its folder too (like "papers/att"), after those.
      .map((note) => {
        const byName = score(note.name, query);
        const byPath = score(note.path, query);
        return { note, score: byName ?? (byPath === null ? null : 1000 + byPath) };
      })
      .filter((match): match is { note: FileEntry; score: number } => match.score !== null)
      .sort((a, b) => a.score - b.score || a.note.name.localeCompare(b.note.name))
      .map(({ note }) => {
        const folder = note.path.includes("/") ? note.path.slice(0, note.path.lastIndexOf("/")) : undefined;
        return {
          key: note.path,
          label: note.name,
          detail: folder,
          icon: fileIcon(note.path),
          choose: done(() => onOpenFile(note.path)),
        };
      });
    const inZotero: Item[] = papers
      .map((paper) => ({
        paper,
        score: fileScore({ path: paper.id, label: paper.title, title: paper.title, words: wordsOf(paper), authors: paper.authors, year: paper.year }, query),
      }))
      .filter((match): match is { paper: ZoteroItem; score: number } => match.score !== null)
      .sort((a, b) => a.score - b.score || a.paper.title.localeCompare(b.paper.title))
      .slice(0, PAPERS)
      .map(({ paper }, i) => ({
        key: zoteroPath(paper.id),
        label: paper.title,
        detail: [paper.authors.join(", "), paper.year].filter(Boolean).join(" ") || undefined,
        icon: mdiFilePdfBox,
        choose: done(() => onOpenPaper(paper)),
        heading: i === 0 ? "In Zotero" : undefined,
      }));
    const inside: Item[] = found.map((match, i) => ({
      key: `${match.path}:${match.line}`,
      label: <Preview match={match} />,
      detail: match.path.split("/").pop(),
      icon: mdiTextSearchVariant,
      choose: done(() => onOpenMatch(match)),
      heading: i === 0 ? "In notes" : undefined,
    }));
    const insidePdfs: Item[] = foundInPdfs.map(({ path, query: text, match, paper }, i) => ({
      key: `${path}:${match.page}:${match.nth}`,
      label: (
        <>
          {match.before}
          <mark className="rounded-sm bg-yellow-100 text-inherit">{match.text}</mark>
          {match.after}
        </>
      ),
      detail: `p. ${match.page} · ${paper?.title ?? path.split("/").pop()}`,
      icon: mdiFilePdfBox,
      choose: done(() => onOpenPdfMatch(path, text, match, paper)),
      heading: i === 0 ? "In PDFs" : undefined,
    }));
    return [...named, ...inZotero, ...inside, ...insidePdfs];
  }, [query, forCommands, files, papers, commands, found, foundInPdfs, onOpenFile, onOpenPaper, onOpenMatch, onOpenPdfMatch, onClose]);

  useEffect(() => {
    let current = true;
    shownPapers().then((all) => current && setPapers(all.filter((paper) => paper.pdf)));
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => setSelected(0), [query]);

  // Looks inside the notes a moment after typing stops.
  useEffect(() => {
    const typed = query.trim();
    if (forCommands || typed.length < SEARCH_FROM) {
      setFound([]);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      searchText(typed).then(
        (matches) => current && setFound(matches),
        () => current && setFound([]),
      );
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, forCommands, searchText]);

  // And inside the PDFs, the workspace's and then Zotero's: each one's matches are listed as it's read.
  useEffect(() => {
    const typed = query.trim();
    const pdfs = filesIn(files).map((file) => file.path).filter(isPdf);
    setFoundInPdfs([]);
    const byPath = new Map(papers.map((paper) => [zoteroPath(paper.id), paper]));
    const search = !forCommands && typed.length >= SEARCH_PDFS_FROM && pdfs.length + byPath.size > 0;
    setReadingPdfs(search);
    if (!search) return;
    let stopped = false;
    let all: PdfMatch[] = [];
    const searchIn = (paths: string[]) => {
      let room = IN_PDFS;
      return searchWorkspace(
        paths,
        typed,
        ({ path, matches }) => {
          const few = matches.slice(0, Math.min(IN_EACH_PDF, room));
          room -= few.length;
          all = [...all, ...few.map((match) => ({ path, query: typed, match, paper: byPath.get(path) }))];
          setFoundInPdfs(all);
        },
        () => stopped || room === 0,
      );
    };
    const timer = setTimeout(() => {
      searchIn(pdfs)
        .then(() => (stopped ? undefined : searchIn([...byPath.keys()])))
        .finally(() => !stopped && setReadingPdfs(false));
    }, 200);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [query, forCommands, files, papers]);

  useEffect(() => {
    function onMouseDown(event: MouseEvent) {
      if (!card.current?.contains(event.target as Node)) onClose();
    }
    window.addEventListener("mousedown", onMouseDown, true);
    return () => window.removeEventListener("mousedown", onMouseDown, true);
  }, [onClose]);

  return (
    <div className="pointer-events-none fixed inset-0 z-50 flex items-start justify-center pt-[12vh]">
      <div
        ref={card}
        role="dialog"
        aria-label="Go to file or command"
        className="pointer-events-auto w-[34rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl bg-white shadow-[0_4px_24px_rgba(0,0,0,0.14)]"
      >
        <input
          autoFocus
          role="combobox"
          aria-label="Search files, or > for commands"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={items[selected] ? `palette-${selected}` : undefined}
          value={query}
          spellCheck={false}
          placeholder="Search files and Zotero, or type > for commands"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // Escape is taken here: left unhandled, the Mac also gets it, and leaves full screen.
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            } else if (event.key === "Enter") items[selected]?.choose();
            else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setSelected((at) => (items.length ? (at + step + items.length) % items.length : 0));
            } else return;
            event.stopPropagation();
          }}
          className="w-full border-b border-neutral-100 px-4 py-3 text-sm text-neutral-800 outline-none placeholder:text-neutral-400"
        />
        <ul id="palette-list" role="listbox" aria-label={forCommands ? "Commands" : "Files"} className="max-h-80 overflow-y-auto p-1.5">
          {items.map((item, i) => [
            item.heading && (
              <li key={`${item.key}-heading`} role="presentation" className="px-2.5 pt-2 pb-1 text-xs font-medium text-neutral-400">
                {item.heading}
              </li>
            ),
            <li
              key={item.key}
              id={`palette-${i}`}
              role="option"
              aria-selected={i === selected}
              onMouseMove={() => setSelected(i)}
              onClick={item.choose}
              className={`flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-sm ${
                i === selected ? "bg-neutral-100 text-neutral-900" : "text-neutral-700"
              }`}
            >
              <Icon path={item.icon} size="16px" className="shrink-0 text-neutral-400" />
              <span className="truncate">{item.label}</span>
              {item.detail && <span className="ml-auto max-w-[45%] shrink-0 truncate text-xs text-neutral-400">{item.detail}</span>}
            </li>,
          ])}
          {readingPdfs ? (
            <li role="presentation" className="px-2.5 py-1.5 text-xs text-neutral-400">
              Searching PDFs…
            </li>
          ) : (
            items.length === 0 && (
              <li className="px-2.5 py-1.5 text-sm text-neutral-400">{forCommands ? "No commands match." : "No files match."}</li>
            )
          )}
        </ul>
      </div>
    </div>
  );
}
