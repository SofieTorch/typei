// Lines in a note, as in Obsidian, in Typst and Markdown notes alike: Enter is one line break, and
// every line of the file is shown, blank ones too (a paragraph break in Typst is a blank line you
// type yourself). Lists, quotes (in Markdown) and code blocks keep their own Enter.

import { insertNewline } from "@codemirror/commands";
import { EditorSelection, type EditorState, Prec } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { findFormatting, type Format, QUOTE } from "./formatting";
import { continueList } from "./listItems";

/** Whether a position is in code (or maths), where Enter is a plain new line. */
function insideCode(state: EditorState, format: Format, pos: number) {
  return findFormatting(state.doc.toString(), format).some(
    (span) => (span.kind === "codeblock" || span.kind === "math") && span.from < pos && pos < span.to,
  );
}

/**
 * Enter in a Markdown quote goes on with it on the next line (with the next item, in a list); on an
 * empty item it ends the list, and on an empty line of it, the quote (a quote in another, just
 * that one). False if the cursor isn't in one.
 */
function continueQuote(view: EditorView) {
  const { state } = view;
  const { from, to, empty } = state.selection.main;
  const line = state.doc.lineAt(from);
  const mark = QUOTE.exec(line.text)?.[0];
  if (!mark || to > line.to || from < line.from + mark.length) return false;
  if (!findFormatting(state.doc.toString(), "markdown").some((span) => span.kind === "blockquote" && span.from === line.from)) return false;
  const rest = line.text.slice(mark.length);
  const item = /^(\s*)([-*+]|\d+[.)])( +)(\[[ xX]\] +)?/.exec(rest);
  if (empty && item && rest.slice(item[0].length).trim() === "") {
    view.dispatch({ changes: { from: line.from + mark.length, to: line.to }, userEvent: "input" });
    return true;
  }
  if (empty && rest.trim() === "") {
    // (A blank line after it, or what's written next would still be part of it.)
    const outer = mark.replace(/ ?>[ \t]?$/, "");
    const insert = outer.includes(">") ? `${outer} ` : "\n";
    view.dispatch({ changes: { from: line.from, to: line.to, insert }, selection: { anchor: line.from + insert.length }, scrollIntoView: true, userEvent: "input" });
    return true;
  }
  const number = /^(\d+)([.)])$/.exec(item?.[2] ?? "");
  const next = item ? `${item[1]}${number ? `${Number(number[1]) + 1}${number[2]}` : item[2]}${item[3]}${item[4] ? "[ ] " : ""}` : "";
  // (Before an item's text, just a line: its marker stays whole.)
  const inText = item && from >= line.from + mark.length + item[0].length;
  const insert = `\n${/\s$/.test(mark) ? mark : `${mark} `}${inText ? next : ""}`;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: "input" });
  return true;
}

/**
 * Home and End (⌘← and ⌘→ on a Mac), with Shift to select: to the start or end of the line as it's
 * shown, as CodeMirror does, but never off the cursor's own line. (The browser says where the
 * shown line's edge is; next to a blank line, WebKit can answer with the line below.)
 */
function toLineEdge(forward: boolean, extend: boolean) {
  return (view: EditorView) => {
    const { state } = view;
    const ranges = state.selection.ranges.map((range) => {
      const line = state.doc.lineAt(range.head);
      let moved = view.moveToLineBoundary(range, forward);
      // (Already at the shown line's edge: on to the whole line's.)
      if (moved.head === range.head && moved.head !== (forward ? line.to : line.from)) moved = view.moveToLineBoundary(range, forward, false);
      const onLine = forward ? moved.head >= range.head && moved.head <= line.to : moved.head <= range.head && moved.head >= line.from;
      let head = onLine ? moved.head : forward ? line.to : line.from;
      // (Back to the line's start: after its indentation first.)
      if (!forward && head === line.from) {
        const space = /^\s*/.exec(line.text)![0].length;
        if (space && space < line.length && range.head !== line.from + space) head = line.from + space;
      }
      return extend ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head, forward ? -1 : 1);
    });
    view.dispatch({ selection: EditorSelection.create(ranges, state.selection.mainIndex), scrollIntoView: true, userEvent: "select" });
    return true;
  };
}

const lineEdges = Prec.high(
  keymap.of([
    { key: "Home", run: toLineEdge(false, false), shift: toLineEdge(false, true) },
    { key: "End", run: toLineEdge(true, false), shift: toLineEdge(true, true) },
    { mac: "Cmd-ArrowLeft", run: toLineEdge(false, false), shift: toLineEdge(false, true), preventDefault: true },
    { mac: "Cmd-ArrowRight", run: toLineEdge(true, false), shift: toLineEdge(true, true), preventDefault: true },
  ]),
);

/** Enter: one line break (in lists, and in Markdown quotes, going on with them). */
function newLine(format: Format) {
  const listItem = format === "markdown" ? /^\s*([-*+]|\d+\.) / : /^\s*([-+]|\d+\.|\/) /;
  return (view: EditorView) => {
    const { state } = view;
    const head = state.selection.main.head;
    if (format === "markdown" && continueQuote(view)) return true;
    if (insideCode(state, format, head)) return false;
    if (listItem.test(state.doc.lineAt(head).text)) return continueList(view, format);
    return insertNewline(view);
  };
}

/** Lines in a note: Enter, Shift+Enter, and going to a line's start and end. */
export function paragraphs(format: Format) {
  return [
    lineEdges,
    Prec.high(
      keymap.of([
        { key: "Enter", run: newLine(format) },
        { key: "Shift-Enter", run: insertNewline },
      ]),
    ),
  ];
}
