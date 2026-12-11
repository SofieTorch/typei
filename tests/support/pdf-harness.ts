// Shared fake PDF builder and selection helpers for tests that mock `src/workspace/pdf`.

import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";
import * as pdf from "../../src/workspace/pdf";
import type { PdfDocument, PdfInfo, PdfLink, OutlineItem } from "../../src/workspace/pdf";
import type { Region } from "../../src/workspace/pdfText";

export type MockPdfOptions = {
  pages?: number;
  width?: number;
  height?: number;
  info?: PdfInfo | (() => Promise<PdfInfo>);
  outline?: OutlineItem[] | (() => Promise<OutlineItem[]>);
  /** HTML inserted into `.textLayer` for each 1-based page number. */
  pageHtml?: (page: number) => string;
  /** Plain text returned by `page.plainText()` for each 1-based page number. */
  plainText?: (page: number) => string;
  links?: (page: number) => PdfLink[];
  textAt?: (page: number, top: number, left?: number) => string;
  figureAt?: (page: number, top: number, left?: number, name?: string) => Region;
  drawPart?: (page: number, canvas: HTMLCanvasElement, region: Region, width: number) => Promise<void> | void;
};

/**
 * Configures `vi.mocked(pdf.openPdf)` with a lightweight fake `PdfDocument` and returns
 * trackers for drawn pages and `close()` calls.
 */
export function mockPdfDocument(options: MockPdfOptions = {}) {
  const { pages = 3, width = 600, height = 800 } = options;
  const drawn: { page: number; scale: number }[] = [];
  const stopped: number[] = [];
  let closed = false;

  const doc: PdfDocument = {
    pages,
    close: () => {
      closed = true;
    },
    ...(options.info ? { info: typeof options.info === "function" ? options.info : async () => options.info as PdfInfo } : {}),
    ...(options.outline
      ? { outline: typeof options.outline === "function" ? options.outline : async () => options.outline as OutlineItem[] }
      : {}),
    page: async (number) => ({
      width,
      height,
      draw: async (_canvas, scale) => {
        drawn.push({ page: number, scale });
      },
      text: async (container) => {
        if (options.pageHtml) container.innerHTML = options.pageHtml(number);
      },
      ...(options.plainText ? { plainText: async () => options.plainText!(number) } : {}),
      ...(options.links ? { links: async () => options.links!(number) } : {}),
      ...(options.textAt ? { textAt: async (top, left) => options.textAt!(number, top, left) } : {}),
      ...(options.figureAt ? { figureAt: async (top, left, name) => options.figureAt!(number, top, left, name) } : {}),
      ...(options.drawPart ? { drawPart: async (canvas, region, w) => void (await options.drawPart!(number, canvas, region, w)) } : {}),
      stop: () => {
        stopped.push(number);
      },
    }),
  };

  vi.mocked(pdf.openPdf).mockResolvedValue(doc);
  return { doc, drawn, stopped, isClosed: () => closed };
}

/** Selects `text` inside a rendered PDF page's `.textLayer` and releases the mouse. */
export function selectPdfText(page: HTMLElement, text: string) {
  const layer = page.querySelector(".textLayer")!;
  const span = [...layer.querySelectorAll("span")].find((s) => s.textContent!.includes(text));
  if (!span || !span.firstChild) throw new Error(`"${text}" not found in PDF text layer`);
  const node = span.firstChild;
  const at = node.textContent!.indexOf(text);
  const range = document.createRange();
  range.setStart(node, at);
  range.setEnd(node, at + text.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  fireEvent.mouseUp(span);
}

/** Stubs jsdom range geometry and `scrollIntoView` for PDF text-selection tests. */
export function stubPdfSelectionGeometry(
  rect: { left: number; top: number; width: number; height: number; right: number; bottom: number } = {
    left: 10,
    top: 40,
    width: 200,
    height: 14,
    right: 210,
    bottom: 54,
  },
) {
  Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
  Element.prototype.scrollIntoView = vi.fn();
}
