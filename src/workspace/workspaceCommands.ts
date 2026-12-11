// Workspace-level DOM command dispatch: focused suggestions, routed undo/redo across editors,
// fields, PDF readers, and file history, plus command palette entries.

import { startCompletion } from "@codemirror/autocomplete";
import { redo, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import type { EditorSettings, ExplorerLayout, NoteFormat } from "../api";
import { noteFormat } from "../editor/formatting";
import { UNDO_IN_FIELD } from "../editor/tableToolbar";
import { SHOW_SUGGESTIONS } from "../ui/SuggestingInput";
import type { Command } from "./CommandPalette";
import { activePath, type Layout } from "./layout";
import { UNDO_IN_READER } from "./PdfView";

/** Edit › Show Suggestions: opens suggestions wherever the cursor is (a note, or a property). */
export function showSuggestions() {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) return;
  // Property fields live inside the editor, so they're checked first.
  if (focused.getAttribute("role") === "combobox") {
    focused.dispatchEvent(new Event(SHOW_SUGGESTIONS));
  } else if (focused.closest(".cm-editor")) {
    // From the editor's outer element: its text area can hold a column's editor too.
    const view = EditorView.findFromDOM(focused.closest<HTMLElement>(".cm-editor")!);
    if (view) startCompletion(view);
  }
}

/** A PDF reader with the focus undoes, or redoes, its own changes to its annotations first. */
export function readerTookIt(kind: "undo" | "redo") {
  const focused = document.activeElement;
  const reader = focused instanceof Element ? focused.closest("[data-pdf-reader]") : null;
  return !!reader && !reader.dispatchEvent(new CustomEvent(UNDO_IN_READER, { detail: kind, cancelable: true }));
}

/**
 * Edit › Undo / Redo: in a note they undo typing; in a text field (like a note's name) they
 * undo what was typed there; anywhere else they undo file actions.
 */
export function undoOrRedo(kind: "undo" | "redo", stepFileHistory: (kind: "undo" | "redo") => void) {
  const focused = document.activeElement;
  // The note's editor: the outermost one (a column has a small editor of its own inside it).
  let editor = focused instanceof HTMLElement ? focused.closest<HTMLElement>(".cm-editor") : null;
  while (editor?.parentElement?.closest(".cm-editor")) editor = editor.parentElement.closest<HTMLElement>(".cm-editor");
  // A field inside the note (like a table's cell) decides itself: its typing, or the note's.
  if (editor && focused instanceof HTMLInputElement) {
    const asked = new CustomEvent(UNDO_IN_FIELD, {
      detail: kind,
      bubbles: true,
      cancelable: true,
    });
    if (focused.dispatchEvent(asked)) document.execCommand?.(kind);
    return;
  }
  if (editor) {
    const view = EditorView.findFromDOM(editor);
    if (view) (kind === "undo" ? undo : redo)(view);
    return;
  }
  if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) {
    document.execCommand?.(kind);
    return;
  }
  if (!readerTookIt(kind)) stepFileHistory(kind);
}

/** What the command palette (⌘⇧P) can do, named like the menus. */
export function buildCommands({
  layout,
  panes,
  openPath,
  showPages,
  codeNotes,
  editorSettings,
  openSettings,
  changeEditorSettings,
  newNote,
  openSearch,
  exportPdf,
  toggleShowPages,
  toggleCode,
  togglePinned,
  moveToOtherSide,
  openGraph,
  closeActiveTab,
  closeActivePane,
}: {
  layout: ExplorerLayout;
  panes: Layout;
  openPath: string | undefined;
  showPages: boolean;
  codeNotes: ReadonlySet<string>;
  editorSettings: EditorSettings;
  openSettings: () => void;
  changeEditorSettings: (settings: EditorSettings) => void;
  newNote: (format?: NoteFormat | "board") => void;
  openSearch: () => void;
  exportPdf: () => void;
  toggleShowPages: () => void;
  toggleCode: () => void;
  togglePinned: () => void;
  moveToOtherSide: () => void;
  openGraph: () => void;
  closeActiveTab: () => void;
  closeActivePane: () => void;
}): Command[] {
  const active = activePath(panes);
  return [
    { label: "Settings: Open Settings", run: openSettings },
    {
      label: `Settings: Turn ${editorSettings.blockHandles ? "Off" : "On"} Block Handles`,
      run: () =>
        changeEditorSettings({
          ...editorSettings,
          blockHandles: !editorSettings.blockHandles,
        }),
    },
    { label: "File: New Note", run: () => newNote() },
    { label: "Search: Find in Workspace", run: openSearch },
    { label: "File: New Board", run: () => newNote("board") },
    { label: "File: New Markdown Note", run: () => newNote("markdown") },
    { label: "File: Export as PDF…", run: exportPdf },
    ...(noteFormat(openPath ?? "") !== "markdown"
      ? [{ label: `View: ${showPages ? "Hide" : "Show"} Preview`, run: toggleShowPages }]
      : []),
    ...(noteFormat(active ?? "") === "typst"
      ? [{ label: `View: ${codeNotes.has(active!) ? "Show Formatted" : "Show Code"}`, run: toggleCode }]
      : []),
    { label: `View: ${layout.mode === "pinned" ? "Unpin" : "Pin"} File Explorer`, run: togglePinned },
    { label: "View: Move File Explorer to Other Side", run: moveToOtherSide },
    { label: "View: Open Graph View", run: openGraph },
    { label: "View: Close Tab", run: closeActiveTab },
    { label: "View: Close Pane", run: closeActivePane },
  ];
}
