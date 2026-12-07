// Blocks of Typst code in the writing view (see tests/typst-code.test.tsx): lines of code one
// after another, like a #let and the lines of the function it defines, don't wrap. When a block is
// wider than the note, the whole block scrolls sideways, with a bar under it, as one piece.
//
// CodeMirror draws each line on its own, so there's nothing around the block to scroll. Instead,
// each of its lines is cut at the note's edge, and all of them are moved sideways by the same
// amount (their text indented by less than nothing). How far is kept on the editor, as the
// block's --code-shift-N, since CodeMirror puts back the lines' own style as it was. Scrolling
// sideways over the block, or the cursor going past its edge, changes how far (there's no
// scrollbar). The block the cursor is in has its syntax highlighted (livePreview.ts).
// ⌥Z (Alt+Z), as in VS Code, has code wrap like prose instead, in every note, until pressed again.

import { StateEffect, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { Range } from "./formatting";
import { typstCode, typstCodePieces } from "./typstFormatting";

/**
 * The blocks of code in a note, as their first and last line numbers: lines that are only code
 * (blank ones aside), and every line of a piece of code written over several lines, one after
 * another.
 */
export function codeBlocksIn(text: string, doc: Text): { first: number; last: number }[] {
  // (Asked for again each time the cursor moves, by the highlighting.)
  if (lastBlocks?.text === text) return lastBlocks.blocks;
  const code = typstCode(text);
  const inCode = new Set<number>();
  for (const piece of typstCodePieces(text)) {
    const first = doc.lineAt(piece.from).number;
    const last = doc.lineAt(piece.to).number;
    if (last > first) for (let n = first; n <= last; n++) inCode.add(n);
  }
  for (let n = 1; n <= doc.lines; n++) if (onlyCode(doc, n, code)) inCode.add(n);
  const blocks: { first: number; last: number }[] = [];
  for (const n of [...inCode].sort((a, b) => a - b)) {
    const block = blocks[blocks.length - 1];
    if (block && block.last === n - 1) block.last = n;
    else blocks.push({ first: n, last: n });
  }
  lastBlocks = { text, blocks };
  return blocks;
}

let lastBlocks: { text: string; blocks: { first: number; last: number }[] } | null = null;

/** Whether a line is only code (and not blank). */
function onlyCode(doc: Text, n: number, code: Range[]) {
  const line = doc.line(n);
  const start = line.from + /^\s*/.exec(line.text)![0].length;
  const end = line.to - /\s*$/.exec(line.text)![0].length;
  if (start >= end) return false;
  // (Code's parts are in order and apart, so the line is covered if they follow on from its start.)
  let covered = start;
  for (const part of code) {
    if (part.to <= covered) continue;
    if (part.from > covered) break;
    covered = part.to;
  }
  return covered >= end;
}

/** The editor's setting for how far a block is scrolled. */
export const shiftName = (index: number) => `--code-shift-${index}`;

function decorate(doc: Text, blocks: { first: number; last: number }[]): DecorationSet {
  const lines = blocks.flatMap((block, index) => {
    const found = [];
    for (let n = block.first; n <= block.last; n++) {
      found.push(
        Decoration.line({
          class: "cm-code-line",
          attributes: { "data-code-block": String(index), style: `text-indent: calc(var(${shiftName(index)}, 0px) * -1)` },
        }).range(doc.line(n).from),
      );
    }
    return found;
  });
  return Decoration.set(lines);
}

const WRAP_KEY = "marginalia.wrapCode";
/** Whether code wraps like prose (⌥Z), instead of scrolling. */
const codeWraps = () => localStorage.getItem(WRAP_KEY) === "on";
/** The notes open, to show code wrapped or not in all of them. */
const openViews = new Set<EditorView>();
const wrapSwitched = StateEffect.define<null>();

function switchWrapping() {
  localStorage.setItem(WRAP_KEY, codeWraps() ? "off" : "on");
  for (const view of openViews) view.dispatch({ effects: wrapSwitched.of(null) });
  return true;
}

/** How far the cursor is kept from the note's edge when the block moves to show it. */
const MARGIN = 24;

/** A block as last measured: how wide its code is, and how wide the note shows it. */
type Measured = { width: number; shown: number };

const scrolling = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    blocks: { first: number; last: number }[];
    /** How far each block is scrolled, by where it starts in the note. */
    shifts = new Map<number, number>();
    measured = new Map<number, Measured>();
    revealCursor = false;

    constructor(readonly view: EditorView) {
      openViews.add(view);
      this.blocks = codeWraps() ? [] : codeBlocksIn(view.state.doc.toString(), view.state.doc);
      this.decorations = decorate(view.state.doc, this.blocks);
      view.contentDOM.addEventListener("wheel", this.wheel, { passive: false });
      this.measure();
    }

    update(update: ViewUpdate) {
      const switched = update.transactions.some((tr) => tr.effects.some((effect) => effect.is(wrapSwitched)));
      if (update.docChanged || switched) {
        const shifts = new Map<number, number>();
        for (const [from, shift] of this.shifts) shifts.set(update.changes.mapPos(from), shift);
        this.shifts = shifts;
        this.blocks = codeWraps() ? [] : codeBlocksIn(update.state.doc.toString(), update.state.doc);
        this.decorations = decorate(update.state.doc, this.blocks);
      }
      if (update.docChanged || update.selectionSet) this.revealCursor = true;
      // (Lines drawn again lose how far they're moved.)
      this.measure();
    }

    destroy() {
      openViews.delete(this.view);
      this.view.contentDOM.removeEventListener("wheel", this.wheel);
    }

    /** Where a block starts in the note: the key its scrolling is kept by. */
    startOf(index: number) {
      return this.view.state.doc.line(this.blocks[index].first).from;
    }

    linesOf(index: number) {
      return [...this.view.contentDOM.querySelectorAll<HTMLElement>(`.cm-code-line[data-code-block="${index}"]`)];
    }

    setShift(index: number, shift: number) {
      const measured = this.measured.get(index);
      const most = measured ? Math.max(0, measured.width - measured.shown) : 0;
      this.shifts.set(this.startOf(index), Math.round(Math.min(most, Math.max(0, shift))));
    }

    shiftOf(index: number) {
      return this.shifts.get(this.startOf(index)) ?? 0;
    }

    /** How wide a block's code is, how wide the note shows it, and where its lines start; null if it isn't drawn. */
    measureBlock(index: number) {
      const lines = this.linesOf(index);
      if (!lines.length) return null;
      const range = document.createRange();
      const width = Math.max(
        ...lines.map((line) => {
          range.selectNodeContents(line);
          return range.getBoundingClientRect().width;
        }),
      );
      return { width, shown: lines[0].clientWidth, lineLeft: lines[0].getBoundingClientRect().left };
    }

    measure() {
      this.view.requestMeasure({
        key: this,
        read: (view) => {
          const head = view.state.selection.main.head;
          const headLine = view.state.doc.lineAt(head).number;
          return this.blocks.map((block, index) => {
            const measured = this.measureBlock(index);
            if (!measured) return null;
            const active = view.hasFocus && block.first <= headLine && headLine <= block.last;
            const cursor = this.revealCursor && active ? view.coordsAtPos(head) : null;
            return { index, cursor, ...measured };
          });
        },
        write: (found) => {
          this.revealCursor = false;
          for (const block of found) {
            if (!block) continue;
            const { index, width, shown, cursor, lineLeft } = block;
            this.measured.set(index, { width, shown });
            if (cursor) {
              const shift = this.shiftOf(index);
              if (cursor.left < lineLeft + MARGIN) this.setShift(index, shift - (lineLeft + MARGIN - cursor.left));
              else if (cursor.right > lineLeft + shown - MARGIN) this.setShift(index, shift + cursor.right - (lineLeft + shown - MARGIN));
            } else {
              this.setShift(index, this.shiftOf(index));
            }
            const shift = this.shiftOf(index);
            this.view.dom.style.setProperty(shiftName(index), `${shift}px`);
          }
          // (Blocks no longer in the note.)
          for (let index = this.blocks.length; this.view.dom.style.getPropertyValue(shiftName(index)); index++) {
            this.view.dom.style.removeProperty(shiftName(index));
          }
        },
      });
    }

    /** Scrolling sideways over a block (or with Shift, up and down) scrolls it; otherwise the note scrolls. */
    wheel = (event: WheelEvent) => {
      const line = (event.target as Element | null)?.closest?.<HTMLElement>(".cm-code-line");
      if (!line) return;
      const index = Number(line.dataset.codeBlock);
      const across = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.shiftKey ? event.deltaY : 0;
      if (!across) return;
      // (Measured now, if it hasn't been yet.)
      const measured = this.measured.get(index) ?? this.measureBlock(index);
      if (!measured || measured.width <= measured.shown) return;
      this.measured.set(index, { width: measured.width, shown: measured.shown });
      event.preventDefault();
      this.setShift(index, this.shiftOf(index) + across);
      this.measure();
    };
  },
  { decorations: (plugin) => plugin.decorations },
);

const theme = EditorView.theme({
  // Cut at the note's edge (not scrolled by the browser, which would move one line on its own). Its
  // width is the note's: a width of 0 keeps its long text from widening the note, and the minimum
  // brings it back to the note's width.
  ".cm-line.cm-code-line": {
    whiteSpace: "pre",
    overflowWrap: "normal",
    overflow: "clip",
    width: "0",
    minWidth: "100%",
    boxSizing: "border-box",
  },
});

/**
 * ⌥Z: by the key itself, as on a Mac, Option+Z types Ω (and CodeMirror's own keys leave Option and
 * a letter to be typed there). Ctrl+Z and ⌘Z stay Undo.
 */
const wrapKey = EditorView.domEventHandlers({
  keydown: (event) => {
    if (event.code !== "KeyZ" || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    event.preventDefault();
    return switchWrapping();
  },
});

/** Blocks of Typst code that scroll sideways as a whole, instead of wrapping (unless ⌥Z). */
export function codeBlockScroll() {
  return [scrolling, theme, wrapKey];
}
