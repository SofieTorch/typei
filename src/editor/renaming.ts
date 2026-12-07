// Renaming a name in a Typst note with F2, like in VS Code (see tests/renaming.test.tsx): a small
// box at the name, with the name selected to type over. Enter renames it where it's set and
// everywhere it's used (found by Typst, see src-tauri/src/renaming.rs), as one change that one
// Undo puts back; Escape (or clicking elsewhere) leaves it as it was.

import { StateEffect, StateField } from "@codemirror/state";
import { EditorView, keymap, showTooltip, type Tooltip } from "@codemirror/view";
import * as api from "../api";

type Box =
  /** Renaming the name at `at` (from where F2 was pressed: `cursor`). */
  | { kind: "rename"; name: api.NameAt; cursor: number; at: number }
  /** A short message at the cursor, like "There's no name here to rename." */
  | { kind: "message"; text: string; at: number };

const open = StateEffect.define<Box | null>();

const box = StateField.define<Box | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(open)) return effect.value;
    // Changing the note (or moving away from the message) closes it: the name may be elsewhere now.
    if (transaction.docChanged) return null;
    if (value?.kind === "message" && transaction.selection) return null;
    return value;
  },
  provide: (field) => showTooltip.from(field, (value) => (value ? tooltipFor(value) : null)),
});

function tooltipFor(value: Box): Tooltip {
  return {
    pos: value.at,
    above: false,
    create: (view) => (value.kind === "rename" ? renameBox(view, value) : messageBox(view, value.text)),
  };
}

const NO_NAME = "There’s no name here to rename.";
/** How long a message stays. */
const MESSAGE_MS = 2500;

function messageBox(view: EditorView, text: string) {
  const dom = document.createElement("div");
  dom.className = "cm-rename-box cm-rename-message";
  dom.setAttribute("role", "status");
  dom.textContent = text;
  const timer = setTimeout(() => {
    if (view.state.field(box, false)?.kind === "message") view.dispatch({ effects: open.of(null) });
  }, MESSAGE_MS);
  return { dom, destroy: () => clearTimeout(timer) };
}

function renameBox(view: EditorView, value: Extract<Box, { kind: "rename" }>) {
  const dom = document.createElement("div");
  dom.className = "cm-rename-box";
  const input = document.createElement("input");
  input.type = "text";
  input.value = value.name.name;
  input.spellcheck = false;
  input.setAttribute("aria-label", "New name");
  const problem = document.createElement("div");
  problem.className = "cm-rename-problem";
  problem.setAttribute("role", "alert");
  dom.append(input, problem);

  let done = false;
  const close = () => {
    if (done) return;
    done = true;
    view.dispatch({ effects: open.of(null) });
    view.focus();
  };
  const rename = async () => {
    const note = view.state.doc.toString();
    const newName = input.value;
    try {
      const edits = await api.renameName(note, value.cursor, newName);
      // (If the note changed meanwhile, the box closed with it: nothing to do.)
      if (done || view.state.doc.toString() !== note) return;
      done = true;
      // The cursor stays on the name, at the same place in it.
      const changes = view.state.changes(edits.map(({ from, to, insert }) => ({ from, to, insert })));
      const offset = Math.min(value.cursor - value.name.from, newName.length);
      const anchor = changes.mapPos(value.name.from) + offset;
      view.dispatch({ changes, selection: { anchor }, effects: open.of(null), userEvent: "input.rename", scrollIntoView: true });
      view.focus();
    } catch (reason) {
      if (done) return;
      problem.textContent = String(reason);
      input.focus();
    }
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      rename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
    event.stopPropagation();
  });
  input.addEventListener("input", () => (problem.textContent = ""));
  input.addEventListener("blur", () => {
    // (Clicking elsewhere closes it; the note is focused again by Escape and Enter themselves.)
    setTimeout(() => {
      if (!done && !dom.contains(document.activeElement)) {
        done = true;
        if (view.state.field(box, false)) view.dispatch({ effects: open.of(null) });
      }
    });
  });
  return {
    dom,
    mount: () => {
      input.focus();
      input.select();
    },
  };
}

/** Opens the box for the name at the cursor, or says there's none. */
async function startRenaming(view: EditorView) {
  const note = view.state.doc.toString();
  const cursor = view.state.selection.main.head;
  const name = await api.nameAt(note, cursor).catch(() => null);
  if (view.state.doc.toString() !== note) return;
  view.dispatch({
    effects: open.of(name ? { kind: "rename", name, cursor, at: name.from } : { kind: "message", text: NO_NAME, at: cursor }),
  });
}

/** F2 renames the name at the cursor (in a Typst note). */
export function renaming() {
  return [
    box,
    keymap.of([
      {
        key: "F2",
        run: (view) => {
          startRenaming(view);
          return true;
        },
      },
    ]),
    theme,
  ];
}

const theme = EditorView.theme({
  ".cm-tooltip.cm-tooltip-below:has(.cm-rename-box)": { border: "none", background: "transparent" },
  ".cm-rename-box": {
    background: "white",
    borderRadius: "8px",
    boxShadow: "0 4px 20px rgba(0,0,0,0.12)",
    padding: "4px",
    fontSize: "13px",
    maxWidth: "20em",
  },
  ".cm-rename-box input": {
    width: "14em",
    padding: "3px 6px",
    border: "1px solid #d4d4d4",
    borderRadius: "5px",
    outline: "none",
    font: "inherit",
  },
  ".cm-rename-box input:focus": { borderColor: "#737373" },
  ".cm-rename-problem:empty": { display: "none" },
  ".cm-rename-problem": { color: "#b91c1c", padding: "4px 2px 0" },
  ".cm-rename-message": { padding: "4px 8px", color: "#525252" },
});
