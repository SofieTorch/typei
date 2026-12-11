// A shared harness for `<App />`-level workspace integration tests: sets up a fake backend
// with an open workspace and in-memory notes, and opens notes through the explorer.

import { EditorView } from "@codemirror/view";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import * as api from "../../src/api";
import App from "../../src/App";
import { file, setUpFakeBackend } from "./fake-backend";

export type WorkspaceOptions = {
  workspace?: { name: string; path: string };
  /** Initial note contents, keyed by workspace-relative path. */
  notes?: Record<string, string>;
  /** Extra file entries (or a custom builder) for `api.listFiles`. */
  files?: api.FileEntry[] | ((notes: Record<string, string>) => api.FileEntry[]);
};

/**
 * Resets the fake backend and wires up an already-open workspace backed by an in-memory `notes`
 * map (`readNote`, `saveNote`, `createNoteAt`, and `listFiles`).
 */
export function setUpWorkspace(options: WorkspaceOptions = {}) {
  setUpFakeBackend();
  const workspace = options.workspace ?? { name: "Research", path: "/Research" };
  const notes: Record<string, string> = { ...(options.notes ?? {}) };

  vi.mocked(api.getLastWorkspace).mockResolvedValue(workspace);
  vi.mocked(api.listFiles).mockImplementation(async () => {
    if (typeof options.files === "function") return options.files(notes);
    if (options.files) return options.files;
    return Object.keys(notes).map(file);
  });
  vi.mocked(api.readNote).mockImplementation(async (path) => {
    if (!(path in notes)) throw new Error("This note doesn't exist anymore.");
    return notes[path];
  });
  vi.mocked(api.saveNote).mockImplementation(async (path, text) => {
    notes[path] = text;
  });
  vi.mocked(api.createNoteAt).mockImplementation(async (path) => {
    notes[path] = "";
    return path;
  });

  return { notes, workspace };
}

/** Renders `<App />` and clicks through any parent folders in `path` to open a note in the editor. */
export async function openNoteInApp(path = "Paper.typ", { renderApp = true } = {}) {
  if (renderApp) render(<App />);
  const parts = path.split("/");
  for (const part of parts) {
    await userEvent.click(await screen.findByRole("button", { name: part }));
  }
  const name = parts[parts.length - 1];
  const editor = await screen.findByRole("textbox", { name });
  const view = EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)!;
  return { editor, view };
}
