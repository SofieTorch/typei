// A lightweight harness for editor tests: mounts `<NoteEditor />` directly (CodeMirror + real
// Typst/Markdown extensions) without booting `<App />`, the file explorer, or workspace IPC.

import { EditorView } from "@codemirror/view";
import { act, render, screen } from "@testing-library/react";
import type * as api from "../../src/api";
import { type Format, noteFormat } from "../../src/editor/formatting";
import { NoteEditor } from "../../src/editor/NoteEditor";
import { setWorkspaceNotes } from "../../src/editor/noteLinks";

export type EditorHarnessOptions = {
  /** File name shown as the editor's accessible name (default: "Paper.typ"). */
  name?: string;
  /** Path used as `historyKey` and `notePath` facet (default: `name`). */
  path?: string;
  /** Explicit format override (otherwise inferred from `name`). */
  format?: Format;
  /** Render in raw code view instead of formatted writing view. */
  code?: boolean;
  /** Optional workspace file entries for link/image suggestions inside the editor. */
  files?: api.FileEntry[];
  onChange?: (text: string) => void;
  onProblems?: (problems: api.Problem[]) => void;
};

/** Focuses `view` and places a collapsed cursor at `at`. */
export function placeCursor(view: EditorView, at: number) {
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: at } });
  });
}

/** Focuses `view` and selects the first occurrence of `part`. */
export function selectInEditor(view: EditorView, part: string) {
  const from = view.state.doc.toString().indexOf(part);
  if (from < 0) throw new Error(`"${part}" not found in editor document`);
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: from, head: from + part.length } });
  });
}

/** Mounts `<NoteEditor />` inside a `.note-column` container and returns editor helpers. */
export function renderEditor(initialText: string, options: EditorHarnessOptions = {}) {
  const name = options.name ?? "Paper.typ";
  const path = options.path ?? name;
  const format: Format = options.format ?? noteFormat(name) ?? "typst";
  const changes: string[] = [];

  setWorkspaceNotes(options.files ?? []);

  const result = render(
    <div className="note-column">
      <NoteEditor
        name={name}
        historyKey={path}
        format={format}
        initialText={initialText}
        code={options.code}
        onChange={(next) => {
          changes.push(next);
          options.onChange?.(next);
        }}
        onProblems={options.onProblems}
      />
    </div>,
  );

  const editor = screen.getByRole("textbox", { name });
  const view = EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)!;

  return {
    editor,
    view,
    changes,
    /** Current document text. */
    text: () => view.state.doc.toString(),
    /** Current main selection head offset. */
    head: () => view.state.selection.main.head,
    /** Currently selected text. */
    selected: () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
    /** Focuses the editor and places the cursor at `at`. */
    setCursor: (at: number) => placeCursor(view, at),
    /** Focuses the editor and selects the first occurrence of `part`. */
    select: (part: string) => selectInEditor(view, part),
    unmount: result.unmount,
    rerender: result.rerender,
  };
}

/** Mounts `<NoteEditor />` with the text in `withCursor` and places the cursor at `"|"`. */
export function renderEditorAtCursor(withCursor: string, options: EditorHarnessOptions = {}) {
  const at = withCursor.indexOf("|");
  if (at < 0) throw new Error('Expected "|" cursor marker in renderEditorAtCursor');
  const rendered = renderEditor(withCursor.replace("|", ""), options);
  rendered.setCursor(at);
  return {
    ...rendered,
    /** Document text with `"|"` inserted at the current cursor position. */
    withCursor: () => {
      const doc = rendered.text();
      const head = rendered.head();
      return `${doc.slice(0, head)}|${doc.slice(head)}`;
    },
  };
}
