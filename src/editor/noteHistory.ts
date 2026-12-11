// Each note's editor state (text, cursor and undo history) while the workspace is open, so
// switching to another note and back keeps what Undo can undo.

import type { EditorState } from "@codemirror/state";
import { registerWorkspaceCache } from "../workspace/sessionCaches";

const MAX_NOTES = 50;
const states = new Map<string, EditorState>();

export function rememberNoteState(path: string, state: EditorState) {
  states.delete(path);
  states.set(path, state);
  while (states.size > MAX_NOTES) {
    const oldest = states.keys().next().value;
    if (oldest === undefined) break;
    states.delete(oldest);
  }
}

/** The note's last state, unless the note changed outside the app since (then it's stale). */
export function recallNoteState(path: string, text: string): EditorState | undefined {
  const state = states.get(path);
  if (!state) return undefined;
  if (state.doc.toString() !== text) {
    states.delete(path);
    return undefined;
  }
  states.delete(path);
  states.set(path, state);
  return state;
}

/** The note was renamed: its history goes with it. */
export function moveNoteHistory(from: string, to: string) {
  const state = states.get(from);
  states.delete(from);
  if (state) states.set(to, state);
}

/** Forgets one note's history, or every note's (e.g. when the workspace closes). */
export function forgetNoteHistory(path?: string) {
  if (path === undefined) states.clear();
  else states.delete(path);
}
registerWorkspaceCache(() => forgetNoteHistory());
