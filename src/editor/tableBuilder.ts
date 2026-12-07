// The table builder's code (see tests/table-builder.test.ts): a table showing a data file's rows
// (a CSV file read by name, into a variable like `talks`), written from choices, like a query
// builder writes SQL: which columns, named and aligned how; which rows (filtered, sorted, the
// first N or all); a caption; its lines, shading and room in cells. It's plain Typst, written the
// same way each time, so it can be read back into the choices and changed again; code changed by
// hand into something the builder didn't write is left to the code.
//
//   #let shown = ("title", "year")
//   #let picked = talks.filter(row => row.at("year") == "2024").sorted(key: row => row.at("title"))
//   #figure(
//     table(
//       columns: shown.len(),
//       table.header(..shown),
//       ..picked.slice(0, calc.min(10, picked.len())).map(row => shown.map(name => row.at(name))).flatten(),
//     ),
//     caption: [First #calc.min(10, picked.len()) of #picked.len() rows],
//   )

import { matchingClose } from "./drawnBlocks";

export type ColumnAlign = "left" | "center" | "right";
export type Column = { name: string; label: string | null; align: ColumnAlign | null };
export type FilterOp = "is" | "isNot" | "contains" | "startsWith" | "empty" | "notEmpty" | "eq" | "ne" | "lt" | "le" | "gt" | "ge";
export type Filter = { column: string; op: FilterOp; value: string };
export type Sort = { column: string; descending: boolean; numeric: boolean };
export type Lines = "all" | "rows" | "academic" | "none";
export type Spacing = "compact" | "normal" | "roomy";
export type Caption = { kind: "summary"; columnsLeft: boolean } | { kind: "text"; text: string } | { kind: "none" };

export type BuiltTable = {
  /** The variable the file's rows are read into. */
  data: string;
  /** The columns shown, in order; null: the file's first ones, worked out by Typst (it isn't known yet). */
  columns: Column[] | null;
  /** Rows shown only if they pass every one. */
  filters: Filter[];
  sort: Sort | null;
  /** Which rows are shown: those of any of the parts (each once, in order); none: all of them. */
  rows: RowPart[];
  /** A summary says what's left out (the rows, and the columns if `columnsLeft`); no figure if nothing is. */
  caption: Caption;
  lines: Lines;
  striped: boolean;
  shadedHeader: boolean;
  spacing: Spacing;
};

/** Rows shown: the first ones, the last ones, or rows `from` to `to` (counted from 1, both shown). */
export type RowPart = { kind: "first"; count: number } | { kind: "last"; count: number } | { kind: "range"; from: number; to: number };

/** How many columns and rows a file's table shows at first. */
export const FIRST_COLUMNS = 6;
export const FIRST_ROWS = 10;

/** A CSV file's names (its first row), and how many rows it has after them. */
export type CsvShape = { header: string[]; rows: number };

/** A table showing a file at first: its first columns and rows (all of them, if it's small). Its shape not known, worked out by Typst. */
export function defaultTable(data: string, shape: CsvShape | null): BuiltTable {
  return {
    data,
    columns: shape ? shape.header.slice(0, FIRST_COLUMNS).map((name) => ({ name, label: null, align: null })) : null,
    filters: [],
    sort: null,
    rows: shape && shape.rows <= FIRST_ROWS ? [] : [{ kind: "first", count: FIRST_ROWS }],
    caption: { kind: "summary", columnsLeft: !shape || shape.header.length > FIRST_COLUMNS },
    lines: "all",
    striped: false,
    shadedHeader: false,
    spacing: "normal",
  };
}

/** Text as a Typst string. */
export const typstString = (text: string) => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const STRING = String.raw`"((?:[^"\\]|\\.)*)"`;
const readString = (written: string) => written.replace(/\\(.)/g, "$1");

/** Characters that mean something in Typst's markup, escaped to stay text (in a caption). */
const MARKUP = /[\\[\]#$*_@<>`=~/]/g;
const asContent = (text: string) => text.replace(MARKUP, (c) => `\\${c}`);
const fromContent = (written: string) => written.replace(/\\(.)/g, "$1");

const at = (column: string) => `row.at(${typstString(column)})`;
const NUMBER_OPS: Partial<Record<FilterOp, string>> = { eq: "==", ne: "!=", lt: "<", le: "<=", gt: ">", ge: ">=" };

function condition({ column, op, value }: Filter) {
  const number = NUMBER_OPS[op];
  if (number) return `float(${at(column)}) ${number} ${value.trim() || "0"}`;
  switch (op) {
    case "contains":
      return `${at(column)}.contains(${typstString(value)})`;
    case "startsWith":
      return `${at(column)}.starts-with(${typstString(value)})`;
    case "empty":
      return `${at(column)} == ""`;
    case "notEmpty":
      return `${at(column)} != ""`;
    case "isNot":
      return `${at(column)} != ${typstString(value)}`;
    default:
      return `${at(column)} == ${typstString(value)}`;
  }
}

const sortKey = (sort: Sort) => (sort.numeric ? `float(${at(sort.column)})` : at(sort.column));

function fill(striped: boolean, shaded: boolean) {
  if (striped && shaded) return "(x, y) => if y == 0 { luma(235) } else if calc.even(y) { luma(245) }";
  if (shaded) return "(x, y) => if y == 0 { luma(235) }";
  if (striped) return "(x, y) => if y > 0 and calc.even(y) { luma(245) }";
  return null;
}

function alignSetting(columns: Column[] | null) {
  if (!columns?.some((column) => column.align)) return null;
  const all = columns.map((column) => column.align ?? "auto");
  return all.every((align) => align === all[0]) ? all[0] : `(${all.join(", ")})`;
}

const ROW_CELLS = ".map(row => shown.map(name => row.at(name))).flatten(),";

/** The code for a table: its `#let` lines and the table (a figure if it has a caption). */
export function buildTable(table: BuiltTable): string {
  const { data, columns } = table;
  const shown = !columns
    ? `${data}.first().keys().slice(0, calc.min(${FIRST_COLUMNS}, ${data}.first().len()))`
    : columns.length === 1
      ? `(${typstString(columns[0].name)},)`
      : `(${columns.map((column) => typstString(column.name)).join(", ")})`;
  const lets = [`#let shown = ${shown}`];

  const picking = table.filters.length > 0 || table.sort;
  if (picking) {
    let picked = data;
    if (table.filters.length) picked += `.filter(row => ${table.filters.map(condition).join(" and ")})`;
    if (table.sort) picked += `.sorted(key: row => ${sortKey(table.sort)})${table.sort.descending ? ".rev()" : ""}`;
    lets.push(`#let picked = ${picked}`);
  }
  const source = picking ? "picked" : data;
  // One part: a slice of the rows; more (or a range): the rows' numbers kept, in `kept`.
  const [only] = table.rows;
  const kept = table.rows.length > 1 || only?.kind === "range";
  if (kept) lets.push(`#let kept = range(${source}.len()).filter(i => ${table.rows.map((part) => keeps(part, source)).join(" or ")})`);
  const rows = kept
    ? `kept.map(i => ${source}.at(i))`
    : !only
      ? source
      : only.kind === "last"
        ? `${source}.slice(calc.max(0, ${source}.len() - ${only.count}))`
        : `${source}.slice(0, calc.min(${only.count}, ${source}.len()))`;

  const header = columns?.some((column) => column.label !== null)
    ? `table.header(${columns.map((column) => typstString(column.label ?? column.name)).join(", ")}),`
    : "table.header(..shown),";
  const academic = table.lines === "academic";
  const fillSetting = fill(table.striped, table.shadedHeader);
  const align = alignSetting(columns);
  const inset = table.spacing === "compact" ? "3pt" : table.spacing === "roomy" ? "8pt" : null;
  const args = [
    "columns: shown.len(),",
    ...(table.lines === "rows" ? ["stroke: (x: none, y: 0.5pt + luma(180)),"] : []),
    ...(academic || table.lines === "none" ? ["stroke: none,"] : []),
    ...(fillSetting ? [`fill: ${fillSetting},`] : []),
    ...(align ? [`align: ${align},`] : []),
    ...(inset ? [`inset: ${inset},`] : []),
    ...(academic ? ["table.hline(stroke: 1pt),"] : []),
    header,
    ...(academic ? ["table.hline(stroke: 0.5pt),"] : []),
    `..${rows}${ROW_CELLS}`,
    ...(academic ? ["table.hline(stroke: 1pt),"] : []),
  ];

  const caption = captionText(table, source);
  const body =
    caption === null
      ? `#table(\n${args.map((arg) => `  ${arg}\n`).join("")})`
      : `#figure(\n  table(\n${args.map((arg) => `    ${arg}\n`).join("")}  ),\n  caption: [${caption}],\n)`;
  return `${lets.join("\n")}\n${body}`;
}

/** Whether row number `i` (from 0) of `source` is one of `part`'s. */
function keeps(part: RowPart, source: string) {
  if (part.kind === "first") return `i < ${part.count}`;
  if (part.kind === "last") return `i >= ${source}.len() - ${part.count}`;
  return `(i >= ${part.from - 1} and i < ${part.to})`;
}

/** The caption's markup, or null for none. */
function captionText(table: BuiltTable, source: string) {
  const { caption } = table;
  if (caption.kind === "none") return null;
  if (caption.kind === "text") return asContent(caption.text);
  const [only] = table.rows;
  const left = [
    table.rows.length > 1 || only?.kind === "range"
      ? `#kept.len() of #${source}.len() rows`
      : only && `${only.kind === "last" ? "Last" : "First"} #calc.min(${only.count}, ${source}.len()) of #${source}.len() rows`,
    caption.columnsLeft && `#shown.len() of #${table.data}.first().len() columns`,
  ].filter(Boolean);
  return left.length ? left.join(", ") : null;
}

/**
 * The builder's table whose drawn block (its `#figure(…)` or `#table(…)`) is at `block` in the
 * note, with where its code starts (its `#let` lines) and ends; null if the builder didn't write it.
 */
export function readBuiltTable(text: string, block: { from: number; to: number }) {
  const before = text.slice(0, block.from).replace(/\n$/, "").split("\n");
  const keptLine = before[before.length - 1]?.startsWith("#let kept = ") ? before.pop()! : null;
  const pickedLine = before[before.length - 1]?.startsWith("#let picked = ") ? before.pop()! : null;
  const shownLine = before.pop();
  if (!shownLine?.startsWith("#let shown = ")) return null;
  const length = (line: string | null) => (line !== null ? line.length + 1 : 0);
  const from = block.from - length(keptLine) - length(pickedLine) - shownLine.length - 1;
  const code = text.slice(from, block.to);
  const table = readChoices(shownLine, pickedLine, keptLine, text.slice(block.from, block.to));
  // (Read right only if writing it again gives the same code.)
  if (!table || buildTable(table) !== code) return null;
  return { table, from, to: block.to };
}

function readChoices(shownLine: string, pickedLine: string | null, keptLine: string | null, body: string): BuiltTable | null {
  const lines = body.split("\n").map((line) => line.trim());
  const rowsLine = lines.find((line) => line.startsWith("..") && line.endsWith(ROW_CELLS));
  if (!rowsLine) return null;
  const rowsCode = rowsLine.slice(2, -ROW_CELLS.length);
  const first = /^([\p{L}\p{N}_-]+)\.slice\(0, calc\.min\((\d+), \1\.len\(\)\)\)$/u.exec(rowsCode);
  const last = /^([\p{L}\p{N}_-]+)\.slice\(calc\.max\(0, \1\.len\(\) - (\d+)\)\)$/u.exec(rowsCode);
  const fromKept = /^kept\.map\(i => ([\p{L}\p{N}_-]+)\.at\(i\)\)$/u.exec(rowsCode);
  const source = (first ?? last ?? fromKept)?.[1] ?? rowsCode;
  let rows: RowPart[] = first
    ? [{ kind: "first", count: Number(first[2]) }]
    : last
      ? [{ kind: "last", count: Number(last[2]) }]
      : [];
  if (fromKept) {
    const read = keptLine && readKept(keptLine, source);
    if (!read) return null;
    rows = read;
  } else if (keptLine) return null;

  let data = source;
  const filters: Filter[] = [];
  let sort: Sort | null = null;
  if (pickedLine !== null) {
    if (source !== "picked") return null;
    const picked = readPicked(pickedLine.slice("#let picked = ".length));
    if (!picked) return null;
    ({ data, sort } = picked);
    filters.push(...picked.filters);
  }

  const shownCode = shownLine.slice("#let shown = ".length);
  let columns: Column[] | null = null;
  if (!shownCode.startsWith(`${data}.first()`)) {
    const names = [...shownCode.matchAll(new RegExp(STRING, "g"))].map((match) => readString(match[1]));
    const header = lines.find((line) => line.startsWith("table.header(") && line !== "table.header(..shown),");
    const labels = header ? [...header.matchAll(new RegExp(STRING, "g"))].map((match) => readString(match[1])) : names;
    const alignLine = lines.find((line) => line.startsWith("align: "));
    const aligns = alignLine ? alignLine.slice("align: ".length, -1).replace(/^\(|\)$/g, "").split(", ") : [];
    columns = names.map((name, i) => {
      const align = aligns.length === 1 ? aligns[0] : aligns[i];
      return {
        name,
        label: labels[i] !== undefined && labels[i] !== name ? labels[i] : null,
        align: align === "left" || align === "center" || align === "right" ? align : null,
      };
    });
  }

  const has = (line: string) => lines.includes(line);
  const academic = has("table.hline(stroke: 0.5pt),");
  const lines_: Lines = academic ? "academic" : has("stroke: none,") ? "none" : has("stroke: (x: none, y: 0.5pt + luma(180)),") ? "rows" : "all";
  const fillLine = lines.find((line) => line.startsWith("fill: ")) ?? "";
  const striped = fillLine.includes("calc.even");
  const shadedHeader = fillLine.includes("if y == 0 {");
  const spacing: Spacing = has("inset: 3pt,") ? "compact" : has("inset: 8pt,") ? "roomy" : "normal";

  const captionLine = lines.find((line) => line.startsWith("caption: [") && line.endsWith("],"));
  let caption: Caption = { kind: "none" };
  if (captionLine) {
    const written = captionLine.slice("caption: [".length, -2);
    const table = { data, columns, filters, sort, rows, lines: lines_, striped, shadedHeader, spacing };
    const summary = [true, false].find(
      (columnsLeft) => captionText({ ...table, caption: { kind: "summary", columnsLeft } }, source) === written,
    );
    caption = summary !== undefined ? { kind: "summary", columnsLeft: summary } : { kind: "text", text: fromContent(written) };
  } else {
    // (A summary with nothing to say: a plain table.)
    caption = { kind: "summary", columnsLeft: false };
    if (rows.length || !columns) caption = { kind: "none" };
  }

  return { data, columns, filters, sort, rows, caption, lines: lines_, striped, shadedHeader, spacing };
}

/** The row parts in `#let kept = range(source.len()).filter(i => …)`, or null if it isn't that. */
function readKept(line: string, source: string): RowPart[] | null {
  const start = `#let kept = range(${source}.len()).filter(i => `;
  if (!line.startsWith(start) || !line.endsWith(")")) return null;
  const parts: RowPart[] = [];
  for (const condition of line.slice(start.length, -1).split(" or ")) {
    const first = /^i < (\d+)$/.exec(condition);
    const last = new RegExp(`^i >= ${source}\\.len\\(\\) - (\\d+)$`).exec(condition);
    const range = /^\(i >= (\d+) and i < (\d+)\)$/.exec(condition);
    if (first) parts.push({ kind: "first", count: Number(first[1]) });
    else if (last) parts.push({ kind: "last", count: Number(last[1]) });
    else if (range) parts.push({ kind: "range", from: Number(range[1]) + 1, to: Number(range[2]) });
    else return null;
  }
  return parts;
}

/** `talks.filter(row => …).sorted(key: row => …).rev()`: the data, filters and sort. */
function readPicked(code: string) {
  const data = /^[\p{L}\p{N}_-]+/u.exec(code)?.[0];
  if (!data) return null;
  let rest = code.slice(data.length);
  const filters: Filter[] = [];
  let sort: Sort | null = null;
  if (rest.startsWith(".filter(row => ")) {
    const open = ".filter".length;
    const close = matchingClose(rest, open);
    if (close === -1) return null;
    const conditions = readConditions(rest.slice(".filter(row => ".length, close));
    if (!conditions) return null;
    filters.push(...conditions);
    rest = rest.slice(close + 1);
  }
  if (rest.startsWith(".sorted(key: row => ")) {
    const close = matchingClose(rest, ".sorted".length);
    if (close === -1) return null;
    const key = rest.slice(".sorted(key: row => ".length, close);
    rest = rest.slice(close + 1);
    const numeric = new RegExp(`^float\\(row\\.at\\(${STRING}\\)\\)$`).exec(key);
    const plain = new RegExp(`^row\\.at\\(${STRING}\\)$`).exec(key);
    const column = numeric?.[1] ?? plain?.[1];
    if (column === undefined) return null;
    const descending = rest === ".rev()";
    if (descending) rest = "";
    sort = { column: readString(column), descending, numeric: !!numeric };
  }
  return rest === "" ? { data, filters, sort } : null;
}

const CONDITIONS: [RegExp, (match: RegExpExecArray) => Filter][] = [
  [
    new RegExp(`float\\(row\\.at\\(${STRING}\\)\\) (==|!=|<=|>=|<|>) (.+?)(?= and |$)`, "y"),
    (m) => ({
      column: readString(m[1]),
      op: (Object.entries(NUMBER_OPS).find(([, written]) => written === m[2])![0] as FilterOp),
      value: m[3],
    }),
  ],
  [new RegExp(`row\\.at\\(${STRING}\\)\\.contains\\(${STRING}\\)`, "y"), (m) => ({ column: readString(m[1]), op: "contains", value: readString(m[2]) })],
  [new RegExp(`row\\.at\\(${STRING}\\)\\.starts-with\\(${STRING}\\)`, "y"), (m) => ({ column: readString(m[1]), op: "startsWith", value: readString(m[2]) })],
  [
    new RegExp(`row\\.at\\(${STRING}\\) (==|!=) ${STRING}`, "y"),
    (m) => {
      const value = readString(m[3]);
      const op: FilterOp = value === "" ? (m[2] === "==" ? "empty" : "notEmpty") : m[2] === "==" ? "is" : "isNot";
      return { column: readString(m[1]), op, value };
    },
  ],
];

function readConditions(code: string): Filter[] | null {
  const filters: Filter[] = [];
  let at = 0;
  while (at < code.length) {
    let found: Filter | null = null;
    for (const [pattern, read] of CONDITIONS) {
      pattern.lastIndex = at;
      const match = pattern.exec(code);
      if (match) {
        found = read(match);
        at = pattern.lastIndex;
        break;
      }
    }
    if (!found) return null;
    filters.push(found);
    if (at === code.length) break;
    if (!code.startsWith(" and ", at)) return null;
    at += " and ".length;
  }
  return filters;
}
