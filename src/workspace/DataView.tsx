// A data file (CSV, TSV, JSON, YAML, TOML, XML) in a tab of its own (see tests/data-viewer.test.tsx),
// shown as a note would get it: read by Typst (src-tauri/src/data.rs). A CSV file is a table (to
// sort, rearrange and resize, see DataTable.tsx); the
// others are a tree, each value with its kind and, on hover, the code that gets it in a note.
// "Show as Text" edits the file as it's written; "Use in a Note" copies the code that reads it.

import { history, defaultKeymap, historyKeymap } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { mdiChevronDown, mdiChevronRight, mdiCodeBraces, mdiTextBoxEditOutline } from "@mdi/js";
import { Icon } from "@mdi/react";
import { useEffect, useRef, useState } from "react";
import * as api from "../api";
import type { Autosave } from "../editor/autosave";
import { readCode, variableFor } from "../editor/dataCode";
import { copyCode } from "../editor/noteLinks";
import { CODE_FONT } from "../ui/codeFont";
import { IconButton } from "../ui/IconButton";
import { type Arrangement, DataTable, fitArrangement } from "./DataTable";
import { decodeTable, type TableData } from "./tableData";

const fileName = (path: string) => path.split("/").pop()!;
const count = (n: number) => n.toLocaleString("en-US");

/** A CSV file's rows, another file's value, or why Typst can't read it. */
type Read = { table: TableData } | { value: api.DataValue } | { problem: string };

/** CSV and TSV files are tables, sent as bytes (all their rows); others are values. */
const isCsv = (path: string) => /\.(csv|tsv)$/i.test(path);

type Props = {
  path: string;
  autosave: Autosave;
  /** When the file last changed (the explorer's list says): it's read again when that changes. */
  modified?: number;
};

export function DataView({ path, autosave, modified }: Props) {
  const [read, setRead] = useState<Read | null>(null);
  const [asText, setAsText] = useState(false);
  // How the table is arranged (sorted, columns moved…): only while the tab is open, never saved.
  const [arrangement, setArrangement] = useState<Arrangement | null>(null);
  const name = fileName(path);

  // Read by Typst (again when it changes: edited elsewhere, or as text; not when other files do).
  useEffect(() => {
    if (asText) return;
    let current = true;
    const reading: Promise<Read> = isCsv(path)
      ? api.readTableData(path).then((bytes) => ({ table: decodeTable(bytes) }))
      : api.readData(path).then((value) => ({ value }));
    reading.then(
      (read) => current && setRead(read),
      (reason) => current && setRead({ problem: String(reason) }),
    );
    return () => {
      current = false;
    };
  }, [path, modified, asText]);

  async function toggleText() {
    // (Back from the text: what was typed is saved first, so it's what's read.)
    if (asText) await autosave.flush();
    setAsText(!asText);
  }

  function useInNote() {
    // Written from the top of the workspace; pasted in a Typst note, from the note's folder.
    copyCode(readCode(path, null), (note, format) => (format === "typst" ? readCode(path, note) : readCode(path, null)), "Code copied: paste it in a Typst note");
  }

  return (
    <section aria-label={name} className="flex h-full min-h-0 flex-col bg-white">
      <div
        role="toolbar"
        aria-label="Data"
        className="flex h-7 shrink-0 items-center justify-end gap-px border-b-[0.5px] border-neutral-200 bg-white px-1.5 text-[11px] text-neutral-500"
      >
        <span className="mr-auto pl-1 tabular-nums">{asText || !read || "problem" in read ? "" : "table" in read ? tableSummary(read.table) : kindOf(read.value)}</span>
        <IconButton small icon={mdiTextBoxEditOutline} label="Use in a Note" onClick={useInNote} />
        <IconButton small icon={mdiCodeBraces} label="Show as Text" pressed={asText} onClick={toggleText} />
      </div>
      {asText ? (
        <TextEditor key={path} path={path} name={name} autosave={autosave} />
      ) : (
        // (A table scrolls itself, drawing only the rows in view.)
        <div className={`min-h-0 flex-1 ${read && "table" in read ? "overflow-hidden" : "overflow-auto"}`}>
          {read && "problem" in read && (
            <p role="alert" className="m-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {read.problem}
            </p>
          )}
          {read && "table" in read && (
            <DataTable
              table={read.table}
              variable={variableFor(path)}
              arrangement={fitArrangement(arrangement, read.table.columns)}
              onArrange={(change) => setArrangement((current) => change(fitArrangement(current, read.table.columns)))}
            />
          )}
          {read && "value" in read && <DataTree value={read.value} variable={variableFor(path)} />}
        </div>
      )}
    </section>
  );
}

/** "3 rows × 2 columns" (the header is a row: Typst reads it as one). */
function tableSummary(table: TableData) {
  const plural = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? "" : "s"}`;
  return `${plural(table.rows, "row")} × ${plural(table.columns, "column")}`;
}

/** What kind of value it is: "string", "integer"…, or "array · 3" for a list. */
function kindOf(value: api.DataValue) {
  if (value.type === "array") return value.items.length < value.total ? `array · ${count(value.total)} (first ${count(value.items.length)} shown)` : `array · ${count(value.total)}`;
  if (value.type === "dictionary") return `dictionary · ${count(value.entries.length)}`;
  return value.type;
}

/** A single value as it reads: text in quotes, numbers and yes/no as they are. */
function shown(value: api.DataValue) {
  switch (value.type) {
    case "string":
      return `“${value.value}”`;
    case "none":
      return "none";
    case "other":
      return value.repr;
    case "array":
    case "dictionary":
      return "";
    default:
      return String(value.value);
  }
}

const isName = (key: string) => /^\p{L}[\p{L}\p{N}_-]*$/u.test(key);
/** The code getting a value from its parent's: `.name`, `.at("a key")` or `.at(0)`. */
const access = (parent: string, key: string | number) =>
  typeof key === "number" ? `${parent}.at(${key})` : isName(key) ? `${parent}.${key}` : `${parent}.at(${JSON.stringify(key)})`;

const childrenOf = (value: api.DataValue): [string | number, api.DataValue][] =>
  value.type === "dictionary" ? value.entries : value.type === "array" ? value.items.map((item, i) => [i, item]) : [];

function DataTree({ value, variable }: { value: api.DataValue; variable: string }) {
  const top = value.type === "dictionary" || value.type === "array" ? childrenOf(value) : null;
  return (
    <ul role="tree" aria-label="Data" className="p-3 font-[inherit] text-[13px]">
      {top ? (
        top.map(([key, child]) => <TreeItem key={String(key)} label={String(key)} value={child} code={access(variable, key)} />)
      ) : (
        <TreeItem label={variable} value={value} code={variable} />
      )}
    </ul>
  );
}

function TreeItem({ label, value, code }: { label: string; value: api.DataValue; code: string }) {
  const [open, setOpen] = useState(false);
  const children = childrenOf(value);
  const opens = value.type === "array" || value.type === "dictionary";
  return (
    <li role="treeitem" aria-expanded={opens ? open : undefined} title={code} className="leading-6">
      <div className="flex items-baseline gap-2">
        {opens ? (
          <button aria-label={open ? `Close ${label}` : `Open ${label}`} onClick={() => setOpen(!open)} className="self-center text-neutral-400">
            <Icon path={open ? mdiChevronDown : mdiChevronRight} size="14px" />
          </button>
        ) : (
          <span className="w-[14px]" />
        )}
        <span className="text-neutral-500">{label}</span>
        <span className="text-neutral-900" style={{ fontFamily: CODE_FONT }}>
          {shown(value)}
        </span>
        <span className="text-[11px] text-neutral-400">{kindOf(value)}</span>
      </div>
      {opens && open && (
        <ul role="group" className="ml-5">
          {children.map(([key, child]) => (
            <TreeItem key={String(key)} label={String(key)} value={child} code={access(code, key)} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** The file as it's written, in a plain editor: saved as typed, nothing else done to it. */
function TextEditor({ path, name, autosave }: { path: string; name: string; autosave: Autosave }) {
  const parent = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let view: EditorView | null = null;
    let current = true;
    api.readNote(path).then(
      (text) => {
        if (!current) return;
        view = new EditorView({
          parent: parent.current!,
          state: EditorState.create({
            doc: text,
            extensions: [
              history(),
              keymap.of([...defaultKeymap, ...historyKeymap]),
              lineNumbers(),
              EditorView.contentAttributes.of({ "aria-label": name, spellcheck: "false" }),
              EditorView.updateListener.of((update) => {
                if (update.docChanged) autosave.change(path, update.state.doc.toString());
              }),
              EditorView.theme({
                "&": { height: "100%", fontSize: "13px" },
                ".cm-content": { fontFamily: CODE_FONT },
                ".cm-gutters": { background: "white", border: "none", color: "#a3a3a3" },
              }),
            ],
          }),
        });
      },
      () => {},
    );
    return () => {
      current = false;
      autosave.flush();
      view?.destroy();
    };
  }, [path, name, autosave]);
  return <div ref={parent} className="min-h-0 flex-1 overflow-auto" />;
}
