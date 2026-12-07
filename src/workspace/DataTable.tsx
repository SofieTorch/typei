// A CSV file's rows in the data viewer, as a table to look through (see tests/data-viewer.test.tsx):
// sorted by a column (click its name), its columns wrapped, moved (from their menu, or dragged),
// resized (drag their edge) and pinned to the left, rows pinned to the top. Only the view changes:
// the file never does, and nothing is kept once the tab closes.
//
// Every row is there, however many, but only the rows and columns in view are drawn (with a few
// more around them), each column given a width from its text at first: so a file of a hundred
// thousand rows scrolls, sorts and resizes as quickly as a small one.

import { mdiArrowDown, mdiArrowUp, mdiDotsHorizontal } from "@mdi/js";
import { Icon } from "@mdi/react";
import { type CSSProperties, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Menu, type MenuItem } from "../ui/Menu";
import type { TableData } from "./tableData";

/** How the table is arranged. Columns and rows are known by where they are in the file. */
export type Arrangement = {
  /** The columns, in the order shown: the pinned ones first. */
  columns: number[];
  pinnedColumns: number[];
  /** Rows pinned to the top (by Typst's index: the header is 0), in the order they were pinned. */
  pinnedRows: number[];
  sort: { column: number; direction: "ascending" | "descending" } | null;
  wrapped: number[];
  /** Columns given a width (in pixels) by dragging their edge. */
  widths: Record<number, number>;
};

/** The narrowest a column can be made. */
const NARROWEST = 48;
/** The widest a column is at first (it can be made wider). */
const WIDEST_AT_FIRST = 320;
/** A row on one line. */
const ROW_HEIGHT = 26;
/** Rows and columns drawn beyond those in view, so scrolling doesn't show gaps. */
const EXTRA_ROWS = 8;
const EXTRA_COLUMNS = 2;
/** The pane's size until it's known. */
const SOME_WIDTH = 1200;
const SOME_HEIGHT = 800;

export const arrangementFor = (columns: number): Arrangement => ({
  columns: [...Array(columns).keys()],
  pinnedColumns: [],
  pinnedRows: [],
  sort: null,
  wrapped: [],
  widths: {},
});

/** The arrangement kept for a file whose columns may have changed (it was edited): what still fits. */
export function fitArrangement(arrangement: Arrangement | null, columns: number): Arrangement {
  if (!arrangement) return arrangementFor(columns);
  const fits = (column: number) => column < columns;
  const kept = arrangement.columns.filter(fits);
  if (kept.length === columns && kept.length === arrangement.columns.length) return arrangement;
  const added = [...Array(columns).keys()].filter((column) => !kept.includes(column));
  return {
    ...arrangement,
    columns: [...kept, ...added],
    pinnedColumns: arrangement.pinnedColumns.filter(fits),
    sort: arrangement.sort && fits(arrangement.sort.column) ? arrangement.sort : null,
    wrapped: arrangement.wrapped.filter(fits),
  };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * The data rows (1 onwards) in the order shown, without the pinned ones: sorted by a column if
 * one says so. Numbers by their value (before text), text alphabetically ("item 9" before
 * "item 10"), empty cells last whichever way. Each cell is read once, not at every comparison.
 */
function rowOrder(table: TableData, sort: Arrangement["sort"], pinned: number[]) {
  const rows: number[] = [];
  const skip = new Set(pinned);
  for (let row = 1; row < table.rows; row++) if (!skip.has(row)) rows.push(row);
  if (!sort) return rows;
  const texts = new Array<string>(table.rows);
  const numbers = new Float64Array(table.rows);
  for (const row of rows) {
    const text = table.cell(row, sort.column).trim();
    texts[row] = text;
    const number = text === "" ? NaN : Number(text);
    // (Infinity reads as text, as Number.isFinite would have it.)
    numbers[row] = Number.isFinite(number) ? number : NaN;
  }
  const sign = sort.direction === "ascending" ? 1 : -1;
  // (Run hundreds of thousands of times for a big file: nothing is made in it.)
  return rows.sort((a, b) => {
    const x = texts[a];
    const y = texts[b];
    if (x === "" || y === "") return Number(x === "") - Number(y === "");
    const m = numbers[a];
    const n = numbers[b];
    const mNumber = m === m;
    const nNumber = n === n;
    if (mNumber && nNumber) return sign * (m - n);
    if (mNumber !== nNumber) return sign * (mNumber ? -1 : 1);
    return sign * collator.compare(x, y);
  });
}

/** Each column's width at first, from its text: its name's, and the longest among the first rows. */
function widthsAtFirst(table: TableData) {
  const sample = Math.min(table.rows, 400);
  return Array.from({ length: table.columns }, (_, column) => {
    // (The name is bold, with the column's buttons beside it.)
    let width = table.cell(0, column).length * 7.6 + 40;
    for (let row = 1; row < sample; row++) width = Math.max(width, table.cell(row, column).length * 7 + 18);
    return Math.round(Math.min(WIDEST_AT_FIRST, Math.max(NARROWEST + 16, width)));
  });
}

/** The first `i` with `ends[i] > at` (ends rising): which of a run of things `at` falls in. */
function findAt(ends: Float64Array | number[], at: number) {
  let [low, high] = [0, ends.length - 1];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ends[middle] > at) high = middle;
    else low = middle + 1;
  }
  return low;
}

type Props = {
  table: TableData;
  /** The variable a note reads the file into (for the code getting a row). */
  variable: string;
  arrangement: Arrangement;
  onArrange: (change: (arrangement: Arrangement) => Arrangement) => void;
};

export function DataTable({ table, variable, arrangement, onArrange }: Props) {
  const { columns, pinnedColumns, pinnedRows, sort, wrapped } = arrangement;
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; label: string; items: MenuItem[] } | null>(null);
  // A column being dragged by its header: how far sideways, and the column it would land on.
  const [moving, setMoving] = useState<{ column: number; by: number; onto: number | null } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, left: 0, width: SOME_WIDTH, height: SOME_HEIGHT });
  const name = (column: number) => table.cell(0, column) || `Column ${column + 1}`;
  const isPinned = (column: number) => pinnedColumns.includes(column);

  const firstWidths = useMemo(() => widthsAtFirst(table), [table]);
  const widthOf = (column: number) => arrangement.widths[column] ?? firstWidths[column] ?? NARROWEST;
  const order = useMemo(() => rowOrder(table, sort, pinnedRows), [table, sort, pinnedRows]);
  const pinnedShown = pinnedRows.filter((row) => row < table.rows);

  // Where the pane is scrolled to, and how big it is.
  const look = () => {
    const element = scroller.current;
    if (!element) return;
    const next = { top: element.scrollTop, left: element.scrollLeft, width: element.clientWidth || SOME_WIDTH, height: element.clientHeight || SOME_HEIGHT };
    setView((old) => (old.top === next.top && old.left === next.left && old.width === next.width && old.height === next.height ? old : next));
  };
  useLayoutEffect(() => {
    look();
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(look);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Rows are one line high, unless a column wraps: then each drawn row's height is measured.
  const wraps = wrapped.length > 0;
  const heights = useRef(new Map<number, number>());
  const [measured, setMeasured] = useState(0);
  const offsets = useMemo(() => {
    if (!wraps) return null;
    const ends = new Float64Array(order.length);
    let y = 0;
    order.forEach((row, i) => (ends[i] = y += heights.current.get(row) ?? ROW_HEIGHT));
    return ends;
    // (`measured` says the heights changed.)
  }, [wraps, order, measured]);
  const topOf = (i: number) => (offsets ? (i === 0 ? 0 : offsets[i - 1]) : i * ROW_HEIGHT);
  const bodyHeight = offsets ? (offsets[order.length - 1] ?? 0) : order.length * ROW_HEIGHT;

  // The rows in view (the header and pinned rows stay above them).
  const top = useRef<HTMLDivElement>(null);
  const topHeight = top.current?.offsetHeight ?? ROW_HEIGHT * (1 + pinnedShown.length);
  const inView = Math.ceil(view.height / ROW_HEIGHT) + 1;
  const y = Math.max(0, view.top - topHeight);
  let first = offsets ? findAt(offsets, y) : Math.floor(y / ROW_HEIGHT);
  first = Math.max(0, Math.min(first - EXTRA_ROWS, order.length - inView - EXTRA_ROWS));
  let last = offsets ? findAt(offsets, y + view.height) + 1 : Math.ceil((y + view.height) / ROW_HEIGHT);
  last = Math.min(order.length, Math.max(last + EXTRA_ROWS, first + inView + EXTRA_ROWS));

  // The columns in view: the pinned ones always, then those the pane is scrolled to.
  const gutter = Math.max(36, String(table.rows).length * 7.5 + 16);
  const pinned = columns.filter(isPinned);
  const others = columns.filter((column) => !isPinned(column));
  const pinnedLeft: number[] = [];
  let x = gutter;
  for (const column of pinned) {
    pinnedLeft.push(x);
    x += widthOf(column);
  }
  const othersStart = x;
  const othersEnds = new Float64Array(others.length);
  for (let i = 0; i < others.length; i++) othersEnds[i] = x += widthOf(others[i]);
  const totalWidth = x;
  // (The pinned columns cover the pane's left side: the others show from their right edge.)
  let firstColumn = findAt(othersEnds, view.left + othersStart);
  let lastColumn = findAt(othersEnds, view.left + view.width) + 1;
  const columnsInView = Math.max(1, lastColumn - firstColumn);
  firstColumn = Math.max(0, Math.min(firstColumn - EXTRA_COLUMNS, others.length - columnsInView - EXTRA_COLUMNS));
  lastColumn = Math.min(others.length, Math.max(lastColumn + EXTRA_COLUMNS, firstColumn + columnsInView + EXTRA_COLUMNS));
  const skipped = firstColumn === 0 ? 0 : othersEnds[firstColumn - 1] - othersStart;
  const shown = [...pinned.map((column, i) => ({ column, left: pinnedLeft[i] as number | null })), ...others.slice(firstColumn, lastColumn).map((column) => ({ column, left: null }))];

  // The selected cell: a row and a column of the file (so it stays on its cell however the table is
  // arranged), clicked or moved to with the keys, which go by the table as it's shown.
  const [active, setActive] = useState<{ row: number; column: number } | null>(null);
  const activeId = `${useId()}-selected`;
  const lineCount = pinnedShown.length + order.length;
  const rowOn = (line: number) => (line < pinnedShown.length ? pinnedShown[line] : order[line - pinnedShown.length]);
  const lineOf = (row: number) => {
    const pin = pinnedShown.indexOf(row);
    return pin >= 0 ? pin : pinnedShown.length + order.indexOf(row);
  };

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    // (Not the keys of the buttons in it: those are theirs.)
    if (event.target !== event.currentTarget || lineCount === 0 || columns.length === 0) return;
    const toEdge = event.metaKey || event.ctrlKey;
    const page = Math.max(1, Math.floor((view.height - topHeight) / ROW_HEIGHT) - 1);
    const [lastLine, lastAt] = [lineCount - 1, columns.length - 1];
    let line = active ? lineOf(active.row) : -1;
    let at = active ? columns.indexOf(active.column) : -1;
    const moves: Record<string, () => void> = {
      ArrowDown: () => (line = toEdge ? lastLine : line + 1),
      ArrowUp: () => (line = toEdge ? 0 : line - 1),
      ArrowRight: () => (at = toEdge ? lastAt : at + 1),
      ArrowLeft: () => (at = toEdge ? 0 : at - 1),
      PageDown: () => (line += page),
      PageUp: () => (line -= page),
      Home: () => ((at = 0), toEdge && (line = 0)),
      End: () => ((at = lastAt), toEdge && (line = lastLine)),
    };
    if (!(event.key in moves)) return;
    event.preventDefault();
    // (Nothing selected yet, or what was is gone: the first cell is.)
    if (line < 0 || at < 0) [line, at] = [0, 0];
    else moves[event.key]();
    line = Math.max(0, Math.min(lastLine, line));
    at = Math.max(0, Math.min(lastAt, at));
    setActive({ row: rowOn(line), column: columns[at] });
    reveal(line, columns[at]);
  }

  /** Scrolls the pane just enough to show a cell (the header, pinned rows and columns cover its edges). */
  function reveal(line: number, column: number) {
    const element = scroller.current;
    if (!element) return;
    const height = element.clientHeight || SOME_HEIGHT;
    const width = element.clientWidth || SOME_WIDTH;
    let { scrollTop, scrollLeft } = element;
    if (line >= pinnedShown.length) {
      const i = line - pinnedShown.length;
      const [from, to] = [topHeight + topOf(i), topHeight + topOf(i + 1)];
      if (from < scrollTop + topHeight) scrollTop = from - topHeight;
      else if (to > scrollTop + height) scrollTop = to - height;
    }
    const i = others.indexOf(column);
    if (i >= 0) {
      const [from, to] = [i === 0 ? othersStart : othersEnds[i - 1], othersEnds[i]];
      if (from < scrollLeft + othersStart) scrollLeft = from - othersStart;
      else if (to > scrollLeft + width) scrollLeft = to - width;
    }
    element.scrollTop = scrollTop;
    element.scrollLeft = scrollLeft;
    // (Drawn there now; scrolling says where the pane really got to.)
    setView((old) => ({ ...old, top: scrollTop, left: scrollLeft }));
  }

  // A wrapped column's rows: measured once drawn.
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!wraps || !body.current) return;
    let changed = false;
    body.current.querySelectorAll<HTMLElement>("[data-row]").forEach((element) => {
      const height = element.offsetHeight;
      const row = Number(element.dataset.row);
      if (height > 0 && heights.current.get(row) !== height) {
        heights.current.set(row, height);
        changed = true;
      }
    });
    if (changed) setMeasured((n) => n + 1);
  });

  /** Moves a column `by` places, among the pinned ones or among the others (it never crosses). */
  const neighbour = (column: number, by: number) => {
    const other = columns[columns.indexOf(column) + by];
    return other !== undefined && isPinned(other) === isPinned(column) ? other : null;
  };
  const moveOnto = (column: number, target: number) =>
    onArrange((current) => {
      if (column === target || current.pinnedColumns.includes(column) !== current.pinnedColumns.includes(target)) return current;
      const order = current.columns.filter((c) => c !== column);
      order.splice(current.columns.indexOf(target), 0, column);
      return { ...current, columns: order };
    });
  const togglePinColumn = (column: number) =>
    onArrange((current) => {
      const pins = current.pinnedColumns.includes(column) ? current.pinnedColumns.filter((c) => c !== column) : [...current.pinnedColumns, column];
      // Pinned ones first (in the order pinned), then the others as they were.
      return { ...current, pinnedColumns: pins, columns: [...pins, ...current.columns.filter((c) => !pins.includes(c))] };
    });
  const sortBy = (column: number, direction: "ascending" | "descending" | null) =>
    onArrange((current) => ({ ...current, sort: direction ? { column, direction } : null }));
  const cycleSort = (column: number) =>
    sortBy(column, sort?.column !== column ? "ascending" : sort.direction === "ascending" ? "descending" : null);
  const toggle = (list: number[], item: number) => (list.includes(item) ? list.filter((i) => i !== item) : [...list, item]);

  const below = (element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    return { x: box.left, y: box.bottom + 2 };
  };
  function openColumnMenu(column: number, button: HTMLElement) {
    setMenu({
      at: below(button),
      label: `Options for “${name(column)}”`,
      items: [
        { label: "Sort A to Z", icon: mdiArrowUp, run: () => sortBy(column, "ascending") },
        { label: "Sort Z to A", icon: mdiArrowDown, run: () => sortBy(column, "descending") },
        { label: "Don’t Sort", disabled: sort?.column !== column, run: () => sortBy(column, null) },
        {
          label: wrapped.includes(column) ? "Unwrap Text" : "Wrap Text",
          divider: true,
          run: () => onArrange((current) => ({ ...current, wrapped: toggle(current.wrapped, column) })),
        },
        { label: isPinned(column) ? "Unpin Column" : "Pin Column", run: () => togglePinColumn(column) },
        { label: "Move Left", divider: true, disabled: neighbour(column, -1) === null, run: () => moveOnto(column, neighbour(column, -1)!) },
        { label: "Move Right", disabled: neighbour(column, 1) === null, run: () => moveOnto(column, neighbour(column, 1)!) },
      ],
    });
  }
  function openRowMenu(row: number, button: HTMLElement) {
    setMenu({
      at: below(button),
      label: `Options for row ${row}`,
      items: [
        {
          label: pinnedRows.includes(row) ? "Unpin Row" : "Pin Row",
          run: () => onArrange((current) => ({ ...current, pinnedRows: toggle(current.pinnedRows, row) })),
        },
      ],
    });
  }

  /** Dragging a column's edge: its width follows the pointer (redrawn once per frame at most). */
  function startResizing(column: number, event: React.PointerEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const from = event.clientX;
    const start = widthOf(column);
    handle.setPointerCapture?.(event.pointerId);
    const move = (e: PointerEvent) => {
      const width = Math.max(NARROWEST, Math.round(start + e.clientX - from));
      onArrange((current) => (current.widths[column] === width ? current : { ...current, widths: { ...current.widths, [column]: width } }));
    };
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }
  /**
   * Pressing a column's header and dragging it sideways moves the column: it follows the pointer
   * (sideways only) and goes where it's let go, onto a column pinned as it is. Barely moved, it's
   * a click. (Its edge resizes it instead: see startResizing, which keeps the press to itself.)
   */
  function startMoving(column: number, event: React.PointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    const from = event.clientX;
    let started = false;
    const ontoAt = (target: EventTarget | null) => {
      const header = target instanceof Element ? target.closest<HTMLElement>("[role=columnheader]") : null;
      const onto = header ? columns.find((c) => name(c) === header.dataset.columnName) : undefined;
      return onto === undefined || onto === column || isPinned(onto) !== isPinned(column) ? null : onto;
    };
    const move = (e: PointerEvent) => {
      const by = e.clientX - from;
      if (!started && Math.abs(by) < 5) return;
      started = true;
      setMoving({ column, by, onto: ontoAt(e.target) });
    };
    const stop = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", cancel);
      if (!started) return;
      setMoving(null);
      const onto = ontoAt(e.target);
      if (onto !== null) moveOnto(column, onto);
      // (Let go on its own header, it isn't a click on its name: that would sort it.)
      // (Any click comes right after the let-go; if none does, nothing's waited for.)
      const swallow = (click: Event) => click.stopPropagation();
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    };
    const cancel = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", cancel);
      setMoving(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", cancel);
  }
  const resetWidth = (column: number) =>
    onArrange((current) => {
      const widths = { ...current.widths };
      delete widths[column];
      return { ...current, widths };
    });

  const widthStyle = (column: number): CSSProperties => {
    const width = widthOf(column);
    return { width, minWidth: width, maxWidth: width };
  };
  const stuck = (left: number | null, z: number): CSSProperties => (left === null ? {} : { position: "sticky", left, zIndex: z });
  const edge = "border-r border-b border-neutral-200";

  const cells = (row: number, background: string) => [
    ...shown.slice(0, pinned.length).map(({ column, left }) => cell(row, column, left, background)),
    skipped > 0 && <div key="skipped" aria-hidden style={{ width: skipped, minWidth: skipped }} />,
    ...shown.slice(pinned.length).map(({ column }) => cell(row, column, null, background)),
  ];
  function cell(row: number, column: number, left: number | null, background: string) {
    const text = table.cell(row, column);
    const wrapsHere = wrapped.includes(column);
    const selected = active?.row === row && active.column === column;
    return (
      <div
        key={column}
        role="cell"
        id={selected ? activeId : undefined}
        aria-selected={selected || undefined}
        onMouseDown={(event) => event.button === 0 && setActive({ row, column })}
        data-column-name={name(column)}
        data-wrapped={wrapsHere || undefined}
        data-pinned={left !== null || undefined}
        title={wrapsHere ? undefined : text}
        style={{ ...widthStyle(column), ...stuck(left, 1), ...(wrapsHere ? {} : { height: ROW_HEIGHT }) }}
        className={`${edge} shrink-0 px-2 py-[3px] text-neutral-700 ${left !== null ? background : ""} ${
          wrapsHere ? "break-words whitespace-pre-wrap" : "truncate"
        } ${selected ? "outline-2 -outline-offset-2 outline-neutral-300 group-focus/table:outline-accent-500" : ""}`}
      >
        {text}
      </div>
    );
  }

  const rowHeader = (row: number, background: string) => (
    <div role="rowheader" title={`${variable}.at(${row})`} style={{ width: gutter, minWidth: gutter, ...stuck(0, 2) }} className={`${edge} shrink-0 ${background}`}>
      <button
        aria-label={`Options for row ${row}`}
        onClick={(event) => openRowMenu(row, event.currentTarget)}
        className="h-full w-full px-1.5 text-right text-neutral-400 tabular-nums hover:text-neutral-700"
      >
        {row}
      </button>
    </div>
  );

  function columnHeader(column: number, left: number | null) {
    const sorted = sort?.column === column ? sort.direction : undefined;
    return (
      <div
        key={column}
        role="columnheader"
        data-column-name={name(column)}
        data-pinned={left !== null || undefined}
        aria-sort={sorted}
        data-moving={moving?.column === column || undefined}
        data-drop-target={(moving && moving.column !== column && moving.onto === column) || undefined}
        onPointerDown={(event) => startMoving(column, event)}
        style={{
          ...widthStyle(column),
          ...stuck(left, 3),
          height: ROW_HEIGHT + 2,
          // (Sideways only, under the pointer without catching it: what's under it is where it lands.)
          ...(moving?.column === column ? { transform: `translateX(${moving.by}px)`, pointerEvents: "none", zIndex: 5, position: left === null ? "relative" : "sticky" } : {}),
        }}
        className={`${edge} group relative flex shrink-0 items-center bg-neutral-50 font-semibold text-neutral-800 data-[drop-target]:shadow-[inset_2px_0_0_var(--color-accent-500)] data-[moving]:opacity-80 data-[moving]:shadow-md`}
      >
        <button onClick={() => cycleSort(column)} className="min-w-0 flex-1 truncate px-2 text-left">
          {name(column)}
        </button>
        {sorted && <Icon path={sorted === "ascending" ? mdiArrowUp : mdiArrowDown} size="13px" className="shrink-0 text-neutral-500" />}
        <button
          aria-label={`Options for “${name(column)}”`}
          onClick={(event) => openColumnMenu(column, event.currentTarget)}
          className="mr-1 shrink-0 rounded px-0.5 text-neutral-400 opacity-0 group-hover:opacity-100 hover:bg-neutral-200 focus-visible:opacity-100"
        >
          <Icon path={mdiDotsHorizontal} size="14px" />
        </button>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize “${name(column)}”`}
          onPointerDown={(event) => startResizing(column, event)}
          onDoubleClick={() => resetWidth(column)}
          className="absolute top-0 -right-[3px] z-10 h-full w-[6px] cursor-col-resize hover:bg-accent-400/40"
        />
      </div>
    );
  }

  const rowStyle: CSSProperties = { display: "flex", width: totalWidth };
  return (
    <>
      <div
        ref={scroller}
        role="table"
        aria-label="Rows"
        aria-rowcount={table.rows}
        aria-colcount={table.columns}
        aria-activedescendant={active ? activeId : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onScroll={look}
        className={`group/table h-full min-h-0 overflow-auto text-[13px] leading-5 outline-none ${active ? "" : "focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-inset"}`}
      >
        <div style={{ width: totalWidth, minHeight: "100%" }}>
          {/* The header and the pinned rows stay at the top. */}
          <div ref={top} style={{ position: "sticky", top: 0, zIndex: 3, width: totalWidth }}>
            <div role="row" aria-rowindex={1} style={rowStyle}>
              <div aria-hidden style={{ width: gutter, minWidth: gutter, ...stuck(0, 4) }} className={`${edge} shrink-0 bg-neutral-50`} />
              {shown.slice(0, pinned.length).map(({ column, left }) => columnHeader(column, left))}
              {skipped > 0 && <div aria-hidden style={{ width: skipped, minWidth: skipped }} className="border-b border-neutral-200 bg-neutral-50" />}
              {shown.slice(pinned.length).map(({ column }) => columnHeader(column, null))}
            </div>
            {pinnedShown.map((row) => (
              <div key={row} role="row" aria-rowindex={row + 1} data-pinned="true" style={rowStyle} className="bg-neutral-50">
                {rowHeader(row, "bg-neutral-50")}
                {cells(row, "bg-neutral-50")}
              </div>
            ))}
          </div>
          <div ref={body} style={{ position: "relative", height: bodyHeight }}>
            {order.slice(first, last).map((row, i) => (
              <div
                key={row}
                role="row"
                aria-rowindex={row + 1}
                data-row={row}
                style={{ ...rowStyle, position: "absolute", top: topOf(first + i), ...(wraps ? {} : { height: ROW_HEIGHT }) }}
                className="bg-white"
              >
                {rowHeader(row, "bg-white")}
                {cells(row, "bg-white")}
              </div>
            ))}
          </div>
        </div>
      </div>
      {menu && <Menu label={menu.label} at={menu.at} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  );
}
