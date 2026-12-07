// The Typst code that reads a data file (CSV, TSV, JSON, YAML, TOML, XML) in a note, like
// `#let results = csv("results.csv")` (see tests/data-viewer.test.tsx): what the data viewer's
// "Use in a Note" copies, and what dropping the file on a note writes. A CSV file dropped gets a
// table showing it too, like the "/" menu's "Table from a CSV file": its rows read by name, its
// first 6 columns and first 10 rows (a whole table of thousands of rows is pages long, and slow
// to draw), as simple code to change: the names of the columns shown, how many rows. A caption
// says what's left out.
//
// (Which function reads which file is decided the same way in src-tauri/src/data.rs.)

import { relativePath } from "./noteLinks";
import { buildTable, type CsvShape, defaultTable, typstString } from "./tableBuilder";

const FUNCTIONS: Record<string, string> = { csv: "csv", tsv: "csv", json: "json", yaml: "yaml", yml: "yaml", toml: "toml", xml: "xml" };

const extensionOf = (path: string) => path.split(".").pop()?.toLowerCase() ?? "";

/** Typst's words, which can't be a variable's name. */
const KEYWORDS = new Set(
  "none auto true false not and or let set show context if else for in while break continue return import include as".split(" "),
);

/** A variable's name for a file: its name, made a valid Typst name (`my results.csv`: `my-results`). */
export function variableFor(path: string) {
  const stem = path.split("/").pop()!.replace(/\.[^.]+$/, "");
  const name = stem
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!name) return "data";
  if (!/^\p{L}/u.test(name)) return `data-${name}`;
  return KEYWORDS.has(name) ? `${name}-data` : name;
}


/**
 * Typst's call reading the file, from a note (its path), or from the top of the workspace (null);
 * `byName`: a CSV file's rows as dictionaries, by its first row's names.
 */
export function readCall(file: string, note: string | null, byName = false) {
  const path = note ? relativePath(note, file) : `/${file}`;
  const tabs = extensionOf(file) === "tsv" ? ', delimiter: "\\t"' : "";
  return `${FUNCTIONS[extensionOf(file)]}(${typstString(path)}${tabs}${byName ? ", row-type: dictionary" : ""})`;
}

/** `#let results = csv("results.csv")`: the file read into a variable named after it. */
export function readCode(file: string, note: string | null) {
  return `#let ${variableFor(file)} = ${readCall(file, note)}`;
}

export type { CsvShape } from "./tableBuilder";

/**
 * A table showing a CSV file read into `variable` (its rows by name), as the table builder writes
 * it at first (tableBuilder.ts): its first columns, named, and its first rows; all of them if it's
 * small. Its shape not known (the file isn't chosen yet, or can't be read), the same, worked out
 * by Typst. If some are left out, it's a figure whose caption says how many (counted by Typst, so
 * it stays right if the file changes).
 */
export function csvTable(variable: string, shape: CsvShape | null) {
  return buildTable(defaultTable(variable, shape));
}

/** What dropping a data file on a note writes: the code reading it, and for a CSV file (its shape) a table showing it. */
export function dropCode(file: string, note: string | null, shape: CsvShape | null = null) {
  if (!readCall(file, null).startsWith("csv(")) return readCode(file, note);
  return `#let ${variableFor(file)} = ${readCall(file, note, true)}\n${csvTable(variableFor(file), shape)}`;
}
