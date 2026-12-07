// Any file the app has no view of its own for (code, logs, LaTeX, BibTeX, files with no extension…)
// in a tab of its own, as text (see tests/text-files.test.tsx): in a code editor with line
// numbers, highlighted for the language its extension says, and saved as typed. A file that
// isn't text says so, and can be opened in its own app.

import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { useEffect, useRef, useState } from "react";
import * as api from "../api";
import { agdaLanguages } from "../editor/agda";
import type { Autosave } from "../editor/autosave";
import { CODE_FONT } from "../ui/codeFont";

const fileName = (path: string) => path.split("/").pop()!;

/** The languages files are highlighted in: CodeMirror's, and those it hasn't got (Agda). */
const LANGUAGES = [...agdaLanguages, ...languages];

type Props = {
  path: string;
  autosave: Autosave;
  /** Typed in (its preview tab is kept). */
  onEdited?: (path: string) => void;
};

/** The file's text, null if it isn't text, or why it can't be read. */
type Read = { text: string | null } | { problem: string };

export function TextView({ path, autosave, onEdited }: Props) {
  const [read, setRead] = useState<Read | null>(null);
  const name = fileName(path);

  useEffect(() => {
    let current = true;
    api.readTextFile(path).then(
      (text) => current && setRead({ text }),
      (reason) => current && setRead({ problem: String(reason) }),
    );
    return () => {
      current = false;
    };
  }, [path]);

  return (
    <section aria-label={name} className="flex h-full min-h-0 flex-col bg-white">
      {read && "problem" in read && (
        <p role="alert" className="m-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {read.problem}
        </p>
      )}
      {read && "text" in read && read.text === null && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-neutral-500">
          <p>This file isn’t text, so it can’t be shown here.</p>
          <button
            onClick={() => api.openFile(path)}
            className="rounded-md px-3 py-1.5 text-sm text-neutral-700 ring-1 ring-neutral-200 hover:bg-neutral-50"
          >
            Open in Default App
          </button>
        </div>
      )}
      {read && "text" in read && read.text !== null && (
        <TextEditor path={path} name={name} text={read.text} autosave={autosave} onEdited={onEdited} />
      )}
    </section>
  );
}

/** The text as it's written, in a code editor: saved as typed, nothing else done to it. */
function TextEditor({ path, name, text, autosave, onEdited }: { path: string; name: string; text: string; autosave: Autosave; onEdited?: (path: string) => void }) {
  const parent = useRef<HTMLDivElement>(null);
  // (Read once, when the editor is made: a later one would make it again.)
  const edited = useRef(onEdited);
  edited.current = onEdited;

  useEffect(() => {
    const language = new Compartment();
    const view = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        doc: text,
        extensions: [
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          lineNumbers(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          bracketMatching(),
          language.of([]),
          syntaxHighlighting(classHighlighter),
          EditorView.contentAttributes.of({ "aria-label": name, spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            autosave.change(path, update.state.doc.toString());
            edited.current?.(path);
          }),
          THEME,
        ],
      }),
    });
    // Its language, by its name (`plot.py`, `Makefile`), loaded when first used.
    let current = true;
    LanguageDescription.matchFilename(LANGUAGES, name)
      ?.load()
      .then(
        (support) => current && view.dispatch({ effects: language.reconfigure(support) }),
        () => {},
      );
    return () => {
      current = false;
      autosave.flush();
      view.destroy();
    };
  }, [path, name, text, autosave]);

  return <div ref={parent} className="min-h-0 flex-1 overflow-hidden" />;
}

// Like a note's code view, with the colours of code blocks in notes.
const THEME = EditorView.theme({
  "&": { height: "100%", fontSize: "13px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: CODE_FONT, lineHeight: "1.6" },
  ".cm-content": { padding: "12px 0" },
  ".cm-gutters": { background: "white", border: "none", color: "#a3a3a3" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px" },
  ".cm-activeLine, .cm-activeLineGutter": { background: "#fafafa" },
  ".tok-keyword": { color: "#a626a4" },
  ".tok-string, .tok-string2": { color: "#50a14f" },
  ".tok-number, .tok-bool, .tok-atom": { color: "#986801" },
  ".tok-comment": { color: "#a0a1a7", fontStyle: "italic" },
  ".tok-variableName.tok-definition, .tok-function": { color: "#4078f2" },
  ".tok-typeName, .tok-className": { color: "#c18401" },
  ".tok-propertyName": { color: "#e45649" },
  ".tok-operator, .tok-punctuation": { color: "#696c77" },
  ".tok-meta": { color: "#4078f2" },
});
