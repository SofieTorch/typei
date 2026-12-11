// Searching the whole workspace (⌘⇧F, see tests/find.test.tsx › Searching the workspace): every
// note's text, every PDF's (read with pdf.js, kept while the app is open), and every Jupyter
// notebook's cells (their text, code and what it printed, see tests/notebooks.test.tsx). Each
// file's matches are reported as soon as it's searched.

import * as api from "../api";
import { registerWorkspaceCache } from "../workspace/sessionCaches";
import { noteFormat } from "../editor/formatting";
import { matchesIn } from "../ui/FindBar";
import { openPdf } from "../workspace/pdf";
import { readNotebook } from "../notebook/notebook";

/**
 * A match: a bit of the text around it, to show (`before` it, the match `text`, `after` it); its
 * `page` in a PDF; and the how-manyth it is in the note, or on its page.
 */
export type Match = { nth: number; page?: number; cell?: number; before: string; text: string; after: string };
export type FileMatches = { path: string; kind: "note" | "pdf" | "notebook"; matches: Match[] };

/** Each PDF's pages' text, by path (bounded LRU so searching large libraries stays bounded). */
const MAX_PDF_TEXTS = 50;
const pdfTexts = new Map<string, Promise<string[]>>();

/** Forgets the PDFs' text (for tests, and when a workspace closes). */
export const forgetPdfTexts = () => pdfTexts.clear();
registerWorkspaceCache(forgetPdfTexts);

function pdfText(path: string) {
  let text = pdfTexts.get(path);
  if (text) {
    pdfTexts.delete(path);
    pdfTexts.set(path, text);
    return text;
  }
  text = (async () => {
    const bytes = path.startsWith("zotero:") ? api.readZoteroPdf(path.slice("zotero:".length)) : api.readWorkspaceFile(path);
    const document = await openPdf(await bytes);
    try {
      const pages: string[] = [];
      for (let number = 1; number <= document.pages; number++) {
        pages.push((await (await document.page(number)).plainText?.()) ?? "");
      }
      return pages;
    } finally {
      document.close();
    }
  })();
  // (One that couldn't be read is tried again next time.)
  text.catch(() => {
    if (pdfTexts.get(path) === text) pdfTexts.delete(path);
  });
  pdfTexts.set(path, text);
  while (pdfTexts.size > MAX_PDF_TEXTS) {
    const oldest = pdfTexts.keys().next().value;
    if (oldest === undefined) break;
    pdfTexts.delete(oldest);
  }
  return text;
}

/** The matches in some text, each with a bit of its line around it. */
function matchesWithContext(text: string, query: string, page?: number): Match[] {
  // (In a PDF, words broken over lines are found too.)
  return matchesIn(text, query, page !== undefined).map(({ from, to }, nth) => {
    const lineStart = text.lastIndexOf("\n", from - 1) + 1;
    const lineEnd = text.indexOf("\n", to);
    const before = text.slice(Math.max(lineStart, from - 40), from);
    const after = text.slice(to, Math.min(lineEnd < 0 ? text.length : lineEnd, to + 100));
    return {
      nth,
      ...(page === undefined ? {} : { page }),
      before: (from - 40 > lineStart ? "…" : "") + before.trimStart(),
      text: text.slice(from, to),
      after: after.replace(/\s+/g, " "),
    };
  });
}

/**
 * Searches the files (notes and PDFs, Zotero papers' too: `zotero:<paper id>`) for a text, saying each file's matches as it's searched
 * (`onFile`, only files with matches). Stops when `stopped()` says so.
 */
export async function searchWorkspace(paths: string[], query: string, onFile: (found: FileMatches) => void, stopped: () => boolean) {
  const notes = paths.filter((path) => noteFormat(path));
  const pdfs = paths.filter((path) => /\.pdf$/i.test(path) || path.startsWith("zotero:"));
  for (const path of notes) {
    const text = await api.readNote(path).catch(() => "");
    if (stopped()) return;
    const matches = matchesWithContext(text, query);
    if (matches.length) onFile({ path, kind: "note", matches });
  }
  for (const path of pdfs) {
    const pages = await pdfText(path).catch(() => [] as string[]);
    if (stopped()) return;
    const matches = pages.flatMap((text, i) => matchesWithContext(text, query, i + 1));
    if (matches.length) onFile({ path, kind: "pdf", matches });
  }
  for (const path of paths.filter((p) => /\.ipynb$/i.test(p))) {
    const notebook = await api.readNote(path).then(readNotebook).catch(() => null);
    if (stopped()) return;
    if (!notebook) continue;
    // (Each cell's text or code, and what it printed.)
    const matches = notebook.cells.flatMap((cell, i) => {
      const printed = cell.kind === "code" ? cell.outputs.flatMap((o) => (o.kind === "text" || o.kind === "markdown" ? [o.text] : [])) : [];
      return matchesWithContext([cell.source, ...printed].join("\n"), query).map((match) => ({ ...match, cell: i + 1 }));
    });
    if (matches.length) onFile({ path, kind: "notebook", matches });
  }
}
