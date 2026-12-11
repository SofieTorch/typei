// Tables, figures and grids drawn in the writing view, like a notebook's cells: a `#table(…)`
// written as its own block keeps its code, with what Typst draws from it under it (or, if Typst
// can't draw it, its mistake). Changed, it's drawn again once typing pauses, its old picture
// shown meanwhile, so nothing jumps. A table's picture has a toolbar that changes its code for
// you (tableToolbar.tsx): a typed table's rows, columns and style, or the table builder's choices.

import { type EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, ViewPlugin, WidgetType } from "@codemirror/view";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { blockKey, type BlockSource, blockPictures, onBlocksRedrawn } from "./mathsPictures";
import { notePath } from "./noteLinks";
import { parseTypst, typstParserLoaded } from "./typstSyntax";
import { onTablesRead, tableCellsNow } from "./tableEditing";
import { readBuiltTable } from "./tableBuilder";
import { TableToolbar, tableToolbarTheme, type ToolbarTable } from "./tableToolbar";
import { CODE_FONT } from "../ui/codeFont";

export type DrawnBlock = { from: number; to: number; kind: "table" | "figure" | "grid" | "line" };

/** Every `#table(…)`, `#figure(…)`, `#grid(…)` and `#line(…)` that starts a line and ends one. */
export function findDrawnBlocks(text: string): DrawnBlock[] {
  const blocks: DrawnBlock[] = [];
  const start = /^#(table|figure|grid|line)\(/gm;
  let match: RegExpExecArray | null;
  while ((match = start.exec(text))) {
    const close = matchingClose(text, match.index + match[0].length - 1);
    if (close === -1) continue;
    const lineEnd = text.indexOf("\n", close) === -1 ? text.length : text.indexOf("\n", close);
    if (text.slice(close + 1, lineEnd).trim() !== "") continue;
    blocks.push({ from: match.index, to: close + 1, kind: match[1] as DrawnBlock["kind"] });
    start.lastIndex = close + 1;
  }
  return blocks;
}

/**
 * Where the bracket at `open` closes, or -1. In code, (), [] and {} must match and "quotes" are
 * skipped; inside [content], only [ ] count (text can have any parentheses), except after #code.
 */
export function matchingClose(text: string, open: number): number {
  const stack: string[] = [text[open]];
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  for (let i = open + 1; i < text.length; i++) {
    const char = text[i];
    const inContent = stack[stack.length - 1] === "[";
    if (char === "\\") {
      i++;
    } else if (inContent) {
      if (char === "[") stack.push("[");
      else if (char === "]") stack.pop();
      else if (char === "#") {
        // Code inside content, like #text(red)[…]: its brackets count again.
        const call = /^#[\w.-]+\(/.exec(text.slice(i));
        if (call) {
          stack.push("(");
          i += call[0].length - 1;
        }
      } else if (char === "`") {
        const close = text.indexOf("`", i + 1);
        if (close === -1) return -1;
        i = close;
      }
    } else if (char === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
    } else if (char === "/" && text[i + 1] === "/") {
      const lineEnd = text.indexOf("\n", i);
      if (lineEnd === -1) return -1;
      i = lineEnd;
    } else if ("([{".includes(char)) {
      stack.push(char);
    } else if (")]}".includes(char)) {
      if (stack.pop() !== pairs[char]) return -1;
    }
    if (stack.length === 0) return i;
  }
  return -1;
}

/** Sent when a picture was drawn (or couldn't be), so it's shown. */
const redraw = StateEffect.define<null>();

/**
 * The note's `#let` and `#import` lines written before `at`, one per line: a block is drawn on its
 * own, and with them it can use what they set (like `data` from `#let data = csv("…")`). Only
 * the note's top level counts; text, rules like `#set` and everything else are left out.
 */
export function blockContext(text: string, at: number): string {
  if (!typstParserLoaded()) return "";
  const lines: string[] = [];
  const top = parseTypst(text.slice(0, at)).children;
  top.forEach((node, i) => {
    const hash = top[i - 1];
    if ((node.kind === "LetBinding" || node.kind === "ModuleImport") && !node.error && hash?.kind === "Hash" && hash.to === node.from) {
      lines.push(text.slice(hash.from, node.to) + "\n");
    }
  });
  return lines.join("");
}

/** How long typing pauses before a changed block is drawn again. */
const PAUSE_MS = 400;

/** Each editor's blocks' last pictures, by their place among the note's blocks: shown while a changed block is drawn again. */
const lastPictures = new WeakMap<EditorView, Map<number, string>>();

/** What a table's toolbar is for, if it has one (null: its code is how it's changed). */
type TableOf = { table: ToolbarTable; from: number; to: number } | null;

/** A drawn block's element: its picture, and for a table, its toolbar (drawn by React). */
type BlockElement = HTMLElement & {
  waiting?: ReturnType<typeof setTimeout>;
  toolbar?: Root;
  widget?: BlockWidget;
};

class BlockWidget extends WidgetType {
  /** The picture it was made with: drawn (again), it's shown anew. */
  private readonly picture: ReturnType<typeof blockPictures.drawn>;

  constructor(
    readonly drawn: BlockSource,
    readonly kind: DrawnBlock["kind"],
    /** Its place among the note's blocks. */
    readonly place: number,
    /** A table's toolbar, if it has one. */
    readonly table: TableOf,
    /** Where the cursor is in its code, or null if it's elsewhere (the toolbar shows while it's in). */
    readonly cursor: number | null,
  ) {
    super();
    this.picture = blockPictures.drawn(drawn);
  }

  eq(other: BlockWidget) {
    return (
      other.drawn.block === this.drawn.block &&
      other.drawn.context === this.drawn.context &&
      other.drawn.path === this.drawn.path &&
      other.place === this.place &&
      other.picture === this.picture &&
      other.cursor === this.cursor &&
      JSON.stringify(other.table) === JSON.stringify(this.table)
    );
  }

  toDOM(view: EditorView) {
    const element = document.createElement("div") as BlockElement;
    element.className = "cm-drawn-block";
    element.addEventListener("mousedown", (event) => {
      // (The toolbar's buttons and fields work on their own.)
      if ((event.target as Element).closest(".cm-table-toolbar-wrap")) return;
      event.preventDefault();
      const block = blockOf(view, element);
      if (!block) return;
      view.dispatch({ selection: { anchor: block.from + 1 } });
      view.focus();
    });
    // (Its toolbar shows while the mouse is over it.)
    element.addEventListener("mouseenter", () => (element.dataset.hover = ""));
    element.addEventListener("mouseleave", () => delete element.dataset.hover);
    const picture = document.createElement("div");
    picture.className = "cm-drawn-picture";
    element.append(picture);
    this.fill(element, view);
    return element;
  }

  /** Drawn again (it changed, or the cursor moved), it keeps its element: an open builder stays open. */
  updateDOM(dom: HTMLElement, view: EditorView) {
    const element = dom as BlockElement;
    if (!element.querySelector(":scope > .cm-drawn-picture")) return false;
    clearTimeout(element.waiting);
    this.fill(element, view);
    return true;
  }

  private fill(element: BlockElement, view: EditorView) {
    element.widget = this;
    const box = element.querySelector<HTMLElement>(":scope > .cm-drawn-picture")!;
    const last = lastPictures.get(view) ?? new Map<number, string>();
    lastPictures.set(view, last);
    const picture = this.picture;
    if (picture && "svg" in picture) {
      this.show(box, picture.svg);
      last.set(this.place, picture.svg);
    } else if (picture && "error" in picture) {
      const mistake = document.createElement("p");
      mistake.className = "cm-drawn-block-mistake";
      mistake.textContent = picture.error;
      delete box.dataset.coming;
      this.replacePicture(box, mistake);
    } else {
      // Not drawn yet: changed, its old picture stays until typing pauses and the new one's drawn.
      const old = last.get(this.place);
      if (old) this.show(box, old);
      const draw = () => blockPictures.draw(this.drawn).then(() => view.dispatch({ effects: redraw.of(null) }));
      if (old) element.waiting = setTimeout(draw, PAUSE_MS);
      else draw();
    }
    if (this.cursor !== null) element.dataset.active = "";
    else delete element.dataset.active;
    this.showToolbar(element, box, view);
  }

  private showToolbar(element: BlockElement, box: HTMLElement, view: EditorView) {
    let holder = box.querySelector<HTMLElement>(":scope > .cm-table-toolbar-holder");
    if (!this.table) {
      holder?.remove();
      const root = element.toolbar;
      element.toolbar = undefined;
      setTimeout(() => root?.unmount());
      return;
    }
    if (!holder || !element.toolbar) {
      holder = document.createElement("div");
      holder.className = "cm-table-toolbar-holder";
      box.append(holder);
      element.toolbar = createRoot(holder);
    }
    const locate = () => {
      const widget = element.widget;
      const block = blockOf(view, element);
      if (!widget?.table || !block) return null;
      // (A builder's table: its `#let` lines too, before the block.)
      return { from: block.from - (widget.table.to - widget.table.from - (block.to - block.from)), to: block.to };
    };
    element.toolbar.render(createElement(TableToolbar, { view, table: this.table.table, locate, cursor: this.cursor }));
  }

  /** Shows the picture (or a mistake) in place of the one before, the toolbar kept. */
  private replacePicture(box: HTMLElement, shown: HTMLElement) {
    box.querySelector(":scope > :is(img, .cm-drawn-block-mistake)")?.remove();
    box.prepend(shown);
  }

  /**
   * Shows the picture. In place of another, only once it's ready to be shown, so the old one stays
   * till then (no blank moment, nothing around it jumping).
   */
  private show(box: HTMLElement, svg: string) {
    const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    const current = box.querySelector<HTMLImageElement>(":scope > img");
    if (current?.getAttribute("src") === src || box.dataset.coming === src) return;
    const image = document.createElement("img");
    image.alt = this.kind[0].toUpperCase() + this.kind.slice(1);
    image.src = src;
    if (!current || typeof image.decode !== "function") {
      delete box.dataset.coming;
      return this.replacePicture(box, image);
    }
    // (Only the latest picture: one asked for before it is dropped.)
    box.dataset.coming = src;
    image
      .decode()
      .catch(() => {})
      .then(() => {
        if (box.dataset.coming !== src) return;
        delete box.dataset.coming;
        this.replacePicture(box, image);
      });
  }

  destroy(dom: HTMLElement) {
    const element = dom as BlockElement;
    clearTimeout(element.waiting);
    const root = element.toolbar;
    setTimeout(() => root?.unmount());
  }

  ignoreEvent() {
    return true;
  }
}

/** The block a picture is drawn for (the picture is right after its block's end). */
function blockOf(view: EditorView, element: HTMLElement) {
  const at = view.posAtDOM(element);
  return findDrawnBlocks(view.state.doc.toString()).find((found) => found.to <= at && at <= view.state.doc.lineAt(found.to).to) ?? null;
}

/** Whether a block is a table (also in a figure). */
const isTable = (block: DrawnBlock, source: string) => block.kind === "table" || (block.kind === "figure" && source.includes("table("));

/** A table's toolbar: the builder's, for a table it wrote; the typed table's, for one the backend can read. */
function tableOf(text: string, block: DrawnBlock): TableOf {
  const source = text.slice(block.from, block.to);
  if (!isTable(block, source)) return null;
  const built = readBuiltTable(text, block);
  if (built) return { table: { kind: "built", table: built.table }, from: built.from, to: built.to };
  const read = tableCellsNow(source);
  if (!read || "error" in read) return null;
  return { table: { kind: "typed", source, cells: read }, from: block.from, to: block.to };
}

function decorate(state: EditorState): DecorationSet {
  const text = state.doc.toString();
  // Drawn as part of its note: paths start from the note's folder (when it's in the workspace).
  const path = state.facet(notePath);
  const head = state.selection.main.head;
  const decorations = findDrawnBlocks(text).map((block, place) => {
    const drawn: BlockSource = {
      block: text.slice(block.from, block.to),
      context: path ? blockContext(text, block.from) : "",
      path,
    };
    const table = tableOf(text, block);
    const from = table?.from ?? block.from;
    const cursor = table && from <= head && head <= block.to ? head - block.from : null;
    // Under its code: after its last line.
    return Decoration.widget({ widget: new BlockWidget(drawn, block.kind, place, table, cursor), block: true, side: 1 }).range(block.to);
  });
  return Decoration.set(decorations);
}

const INDENT = "  ";

/**
 * Tab and Shift+Tab in a drawn block's code (a table's, a figure's…), as in a code editor: Tab
 * indents at the cursor, or every line of a selection; Shift+Tab takes an indent off the lines.
 */
function codeIndentKeys() {
  const indent = (inward: boolean) => (view: EditorView) => {
    const { state } = view;
    const selection = state.selection.main;
    const text = state.doc.toString();
    if (!findDrawnBlocks(text).some((block) => block.from <= selection.from && selection.to <= block.to)) return false;
    if (inward && selection.empty) {
      view.dispatch(state.replaceSelection(INDENT), { scrollIntoView: true, userEvent: "input.indent" });
      return true;
    }
    const first = state.doc.lineAt(selection.from).number;
    const last = state.doc.lineAt(selection.to).number;
    const changes = [];
    for (let number = first; number <= last; number++) {
      const line = state.doc.line(number);
      if (inward) {
        if (line.length > 0) changes.push({ from: line.from, insert: INDENT });
      } else {
        const spaces = /^ {0,2}/.exec(line.text)![0].length;
        if (spaces) changes.push({ from: line.from, to: line.from + spaces });
      }
    }
    view.dispatch({ changes, scrollIntoView: true, userEvent: inward ? "input.indent" : "delete.dedent" });
    return true;
  };
  return keymap.of([
    { key: "Tab", run: indent(true) },
    { key: "Shift-Tab", run: indent(false) },
  ]);
}

export function drawnBlocks() {
  const field = StateField.define<DecorationSet>({
    create: decorate,
    update: (decorations, transaction) =>
      transaction.docChanged || transaction.selection || transaction.effects.some((e) => e.is(redraw)) ? decorate(transaction.state) : decorations,
    provide: (f) => EditorView.decorations.from(f),
  });
  // Blocks drawn again (a file they read changed), and tables read (they get their toolbar), are shown anew.
  const redrawn = ViewPlugin.define((view) => {
    const show = () => view.dispatch({ effects: redraw.of(null) });
    const shown = () => {
      const text = view.state.doc.toString();
      const path = view.state.facet(notePath);
      return findDrawnBlocks(text).map((block) =>
        blockKey({
          block: text.slice(block.from, block.to),
          context: path ? blockContext(text, block.from) : "",
          path,
        }),
      );
    };
    const stops = [onBlocksRedrawn(show, shown), onTablesRead(show)];
    return { destroy: () => stops.forEach((stop) => void stop()) };
  });
  return [field, codeIndentKeys(), redrawn, theme, tableToolbarTheme];
}

const theme = EditorView.theme({
  ".cm-drawn-block": { padding: "0.5em 0", cursor: "pointer" },
  ".cm-drawn-block img": { display: "block", maxWidth: "100%", height: "auto" },
  ".cm-drawn-block-mistake": {
    margin: "0",
    whiteSpace: "pre-wrap",
    color: "#b91c1c",
    fontFamily: CODE_FONT,
    fontSize: "0.85em",
  },
});
