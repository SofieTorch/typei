// The menu on a table's picture (see tests/table-toolbar.test.tsx): a button on its corner, shown on
// hover or with the cursor in the table's code, opening a vertical menu; what an item can't do at
// once opens beside it. It changes the code for you:
// - a table typed in the note: rows, columns, the header row, the caption, the style, and the
//   alignment of the column the cursor is in. The backend makes the changes
//   (src-tauri/src/tables.rs), keeping the table valid.
// - a table the table builder wrote (tableBuilder.ts): like a query builder in a database app, each
//   item saying what it's set to: which of the file's columns, named and aligned how; which rows,
//   filtered and sorted; the caption; the style. Each choice rewrites the code at once.

import {
  mdiArrowRight,
  mdiChevronRight,
  mdiClose,
  mdiClosedCaptionOutline,
  mdiDotsHorizontal,
  mdiFilterVariant,
  mdiFormatAlignCenter,
  mdiFormatAlignLeft,
  mdiFormatAlignRight,
  mdiFormatListNumbered,
  mdiMagnify,
  mdiPageLayoutHeader,
  mdiPaletteSwatchOutline,
  mdiPlus,
  mdiSortAscending,
  mdiTableColumn,
  mdiTableColumnPlusAfter,
  mdiTableColumnRemove,
  mdiTableRowPlusAfter,
  mdiTableRowRemove,
} from "@mdi/js";
import { Icon } from "@mdi/react";
import { EditorView } from "@codemirror/view";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as api from "../api";
import { decodeTable } from "../workspace/tableData";
import { notePath, resolvePath } from "./noteLinks";
import {
  type BuiltTable,
  buildTable,
  type Column,
  type ColumnAlign,
  type Filter,
  type FilterOp,
  FIRST_COLUMNS,
  FIRST_ROWS,
  type RowPart,
} from "./tableBuilder";
import { readCells } from "./tableEditing";

/**
 * Asked of a text field inside the note (like the table menu's) when Edit › Undo or Redo is chosen
 * while it has the focus (detail: "undo" or "redo"). Cancelling it means the field took care of it.
 */
export const UNDO_IN_FIELD = "marginalia:undo-in-field";

/** Where a table's code is in the note now (it moves as the note changes), or null if it's gone. */
export type Locate = () => { from: number; to: number } | null;

export type ToolbarTable =
  | { kind: "typed"; source: string; cells: api.TableCells }
  | { kind: "built"; table: BuiltTable };

type Props = {
  view: EditorView;
  table: ToolbarTable;
  locate: Locate;
  /** Where the note's cursor is in the table's code, or null if it's elsewhere. */
  cursor: number | null;
};

/**
 * The change from a table's code (`text` from `from` to `to`) to `code`, only where they differ:
 * the rest of the note's text stays as it was, so the editor keeps its place (rewriting all of it
 * would lose where it's scrolled to). Null if nothing changes.
 */
export function smallestChange(text: string, code: string, from: number, to: number) {
  const old = text.slice(from, to);
  if (old === code) return null;
  let start = 0;
  while (start < old.length && start < code.length && old[start] === code[start]) start++;
  let end = 0;
  while (end < old.length - start && end < code.length - start && old[old.length - 1 - end] === code[code.length - 1 - end]) end++;
  return { from: from + start, to: to - end, insert: code.slice(start, code.length - end) };
}

export function TableToolbar(props: Props) {
  return props.table.kind === "typed" ? (
    <TypedMenu {...props} table={props.table} />
  ) : (
    <BuilderMenu {...props} table={props.table} />
  );
}

const button = (
  label: string,
  icon: string,
  onClick: () => void,
  extra: { pressed?: boolean; disabled?: boolean; title?: string } = {},
) => (
  <button
    type="button"
    aria-label={label}
    title={extra.title ?? label}
    aria-pressed={extra.pressed}
    data-pressed={extra.pressed}
    disabled={extra.disabled}
    // The note keeps its cursor (it says where a row is added, or which column is aligned).
    onMouseDown={(event) => event.preventDefault()}
    onClick={onClick}
  >
    <Icon path={icon} size="15px" />
  </button>
);

// ——— The menu ———

/** An item of a table's menu: something done at once (`run`), or a part opened beside the menu. */
type Entry = {
  label: string;
  icon: string;
  /** What it's set to, said after its label. */
  hint?: string;
  /** A switch: on or off. */
  checked?: boolean;
  disabled?: boolean;
  /** Why it's disabled. */
  title?: string;
  /** A line above it. */
  separated?: boolean;
  run?: () => void;
  /** What opens beside the menu: choices to pick from (a menu), or a dialog. */
  part?: { role: "menu" | "dialog"; name?: string; content: () => ReactNode };
};

/** The menus open, and the part open in each (by note and table: kept while its picture is drawn again). */
const openMenus = new WeakMap<EditorView, Map<string, string | null>>();

function TableMenu({ view, menuKey, entries }: { view: EditorView; menuKey: string; entries: Entry[] }) {
  const remembered = () => openMenus.get(view)?.get(menuKey);
  const [open, setOpenState] = useState(() => remembered() !== undefined);
  const [part, setPartState] = useState<string | null>(() => remembered() ?? null);
  const wrap = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);

  const remember = (isOpen: boolean, openPart: string | null) => {
    const menus = openMenus.get(view) ?? new Map<string, string | null>();
    if (isOpen) menus.set(menuKey, openPart);
    else menus.delete(menuKey);
    openMenus.set(view, menus);
    setOpenState(isOpen);
    setPartState(openPart);
  };
  const close = (backToNote = true) => {
    remember(false, null);
    if (backToNote) view.focus();
  };
  const openPart = (label: string | null) => remember(true, label);

  // A click elsewhere closes it.
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!wrap.current?.contains(target) && !area.current?.contains(target)) close(false);
    };
    document.addEventListener("mousedown", outside, true);
    return () => document.removeEventListener("mousedown", outside, true);
  });

  // The menu is drawn outside the note's text, in the editor itself, under the button: in WebKit,
  // what overflows a picture in the note's text can stay painted on the screen once it's taken away.
  const place = () => {
    const at = area.current;
    const button = wrap.current;
    if (!at || !button) return;
    // (While its picture is drawn again, the old menu goes: only the one on the screen shows.)
    at.hidden = !button.isConnected;
    const host = view.dom.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    at.style.top = `${box.bottom - host.top + 6}px`;
    at.style.right = `${host.right - box.right}px`;
  };
  useLayoutEffect(place);
  useEffect(() => {
    if (!open) return;
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  });

  // The part opens beside its item: on the menu's right, or its left if there's no room there.
  const shown = entries.find((entry) => entry.label === part && entry.part && !entry.disabled);
  useLayoutEffect(() => {
    const panel = side.current;
    const list = menu.current;
    if (!panel || !list) return;
    const item = list.querySelector<HTMLElement>(`[data-label="${CSS.escape(part ?? "")}"]`);
    panel.style.top = `${item?.offsetTop ?? 0}px`;
    // Where it's seen: the window, cut by whatever around it hides what overflows (the note's pane).
    let left = 0;
    let right = window.innerWidth || Infinity;
    for (let around = list.parentElement; around; around = around.parentElement) {
      if (getComputedStyle(around).overflowX === "visible") continue;
      const box = around.getBoundingClientRect();
      left = Math.max(left, box.left);
      right = Math.min(right, box.right);
    }
    // On the menu's left if it fits there: over the table, in the note (the menu is on the table's
    // right corner, and its right is the margin, or the pane beside). Else its right; if neither,
    // where less of it is cut.
    const menuBox = list.getBoundingClientRect();
    const width = panel.getBoundingClientRect().width + 6;
    const roomRight = right - menuBox.right;
    const roomLeft = menuBox.left - left;
    panel.dataset.side = roomLeft >= width || (roomRight < width && roomLeft >= roomRight) ? "left" : "right";
  });

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
  const onKeyDown = (event: React.KeyboardEvent) => {
    // Keys in the menu are for it (and its fields), not for the note around it.
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      if (part) {
        openPart(null);
        menu.current?.querySelector<HTMLElement>(`[data-label="${CSS.escape(part)}"]`)?.focus();
      } else close();
      return;
    }
    if (!menu.current?.contains(event.target as Node)) return;
    const list = items();
    const at = list.indexOf(event.target as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const by = event.key === "ArrowDown" ? 1 : -1;
      list[(at + by + list.length) % list.length]?.focus();
    } else if (event.key === "ArrowRight" && at >= 0) {
      const entry = entries.find((e) => e.label === list[at].dataset.label);
      if (entry?.part && !entry.disabled) {
        event.preventDefault();
        openPart(entry.label);
        requestAnimationFrame(() => side.current?.querySelector<HTMLElement>("input, select, button, [role^=menuitem]")?.focus());
      }
    } else if (event.key === "ArrowLeft" && part) {
      openPart(null);
    }
  };

  const choose = (entry: Entry) => {
    if (entry.disabled) return;
    if (entry.part) return openPart(part === entry.label ? null : entry.label);
    close();
    entry.run?.();
  };

  return (
    <div ref={wrap} className="cm-table-toolbar-wrap" data-open={open || undefined} onKeyDown={onKeyDown}>
      <button
        type="button"
        className="cm-table-menu-button"
        aria-label="Table options"
        title="Table options"
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (open) return close();
          remember(true, null);
          requestAnimationFrame(() => menu.current?.focus());
        }}
      >
        <Icon path={mdiDotsHorizontal} size="16px" />
      </button>
      {open &&
        createPortal(
          <div ref={area} className="cm-table-menu-area">
            <div ref={menu} role="menu" aria-label="Table" tabIndex={-1} className="cm-table-menu">
              {entries.map((entry) => (
                <div key={entry.label} style={{ display: "contents" }}>
                  {entry.separated && <div role="separator" className="cm-table-menu-separator" />}
                  <button
                    type="button"
                    role={entry.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                    aria-checked={entry.checked}
                    aria-disabled={entry.disabled || undefined}
                    aria-haspopup={entry.part ? entry.part.role : undefined}
                    aria-expanded={entry.part ? part === entry.label : undefined}
                    data-label={entry.label}
                    title={entry.disabled ? entry.title : undefined}
                    tabIndex={-1}
                    className="cm-table-menu-item"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(entry)}
                  >
                    <Icon path={entry.icon} size="15px" className="cm-table-menu-icon" />
                    <span className="cm-table-menu-label">{entry.label}</span>
                    {entry.hint && <span className="cm-table-menu-hint">{entry.hint}</span>}
                    {entry.checked !== undefined && <span className="cm-table-menu-switch" data-on={entry.checked} />}
                    {entry.part && <Icon path={mdiChevronRight} size="14px" className="cm-table-menu-more" />}
                  </button>
                </div>
              ))}
            </div>
            {shown?.part && (
              <div
                ref={side}
                role={shown.part.role}
                aria-label={shown.part.name ?? shown.label}
                className={`cm-table-panel cm-table-side${shown.part.role === "menu" ? " cm-table-side-menu" : ""}`}
              >
                {shown.part.content()}
              </div>
            )}
          </div>,
          view.dom,
        )}
    </div>
  );
}

/** Choices to pick one of, opened beside the menu (like an alignment). */
const radioItems = (choices: { label: string; checked: boolean; run: () => void }[]) =>
  choices.map((choice) => (
    <button
      key={choice.label}
      type="button"
      role="menuitemradio"
      aria-checked={choice.checked}
      className="cm-table-menu-item"
      onMouseDown={(event) => event.preventDefault()}
      onClick={choice.run}
    >
      <span className="cm-table-menu-label">{choice.label}</span>
      {choice.checked && <span className="cm-table-menu-dot" />}
    </button>
  ));

// ——— A typed table ———

function TypedMenu({ view, table, locate, cursor }: Props & { table: { kind: "typed"; source: string; cells: api.TableCells } }) {
  const { source, cells } = table;
  const [column, setColumn] = useState<number | null>(null);

  // The column the cursor is in, to align it.
  useEffect(() => {
    if (cursor === null) return setColumn(null);
    let current = true;
    api.tableInfo(source, cursor).then(
      (info) => current && setColumn(info.column),
      () => current && setColumn(null),
    );
    return () => {
      current = false;
    };
  }, [source, cursor]);

  /** Makes the changes (one after the other, on what the one before wrote) as one edit of the note. */
  async function change(...actions: api.TableAction[]) {
    try {
      let edited = { block: source, cursor: cursor ?? source.length };
      for (const action of actions) edited = await api.editTable(edited.block, cursor === null ? edited.block.length : edited.cursor, action);
      if (edited.block === source) return;
      // (Read before it's in the note, so the menu stays.)
      await readCells(edited.block);
      const place = locate();
      if (!place) return;
      view.dispatch({
        changes: smallestChange(view.state.doc.toString(), edited.block, place.from, place.to) ?? [],
        // With the cursor in the table, it goes to the cell the change is about.
        ...(cursor !== null ? { selection: { anchor: place.from + edited.cursor } } : {}),
        userEvent: "input.table",
      });
    } catch (reason) {
      console.error(reason);
    }
  }

  const style = cells.style;
  const alignOf = column !== null ? style?.align?.[column] : null;
  const entries: Entry[] = [
    { label: "Add row below", icon: mdiTableRowPlusAfter, run: () => change({ action: "addRowBelow" }) },
    { label: "Add column right", icon: mdiTableColumnPlusAfter, run: () => change({ action: "addColumnRight" }) },
    {
      label: "Delete row",
      icon: mdiTableRowRemove,
      disabled: cells.rows.length <= 1,
      title: "A table keeps one row at least",
      run: () => change({ action: "deleteRow" }),
    },
    {
      label: "Delete column",
      icon: mdiTableColumnRemove,
      disabled: cells.columns <= 1,
      title: "A table keeps one column at least",
      run: () => change({ action: "deleteColumn" }),
    },
    { label: "Header row", icon: mdiPageLayoutHeader, separated: true, checked: !!cells.header, run: () => change({ action: "toggleHeader" }) },
    {
      label: "Align column",
      icon: mdiFormatAlignLeft,
      disabled: column === null || !style,
      title: "Put the cursor in a cell of the column to align it",
      part: {
        role: "menu",
        content: () =>
          radioItems(
            (["left", "center", "right"] as const).map((align) => ({
              label: align[0].toUpperCase() + align.slice(1),
              checked: alignOf === align,
              run: () => column !== null && change({ action: "setAlign", value: { column, align } }),
            })),
          ),
      },
    },
    {
      label: "Caption",
      icon: mdiClosedCaptionOutline,
      part: {
        role: "dialog",
        content: () => (
          <CaptionField
            caption={cells.caption}
            onSave={(caption) => {
              view.focus();
              change({ action: "setCaption", value: caption });
            }}
          />
        ),
      },
    },
    {
      label: "Style",
      icon: mdiPaletteSwatchOutline,
      disabled: !style,
      part: {
        role: "dialog",
        name: "Table style",
        content: () =>
          style && (
            <>
              <StyleChoices
                style={{ lines: style.lines, striped: style.striped, shadedHeader: style.shadedHeader, spacing: style.spacing }}
                hasHeader={!!cells.header}
                onChange={(...choices) => change(...choices)}
              />
              <WidthChoices widths={style.widths} onChange={(value) => change({ action: "setWidths", value })} />
            </>
          ),
      },
    },
  ];
  return <TableMenu view={view} menuKey="typed" entries={entries} />;
}

function CaptionField({ caption, onSave }: { caption: string | null; onSave: (caption: string | null) => void }) {
  const [draft, setDraft] = useState(caption ?? "");
  return (
    <div className="cm-table-panel-row">
      <input
        aria-label="Caption"
        autoFocus
        placeholder="A caption makes it a numbered figure"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onSave(draft.trim() || null);
          }
        }}
      />
      {caption !== null && (
        <button type="button" onClick={() => onSave(null)}>
          Remove caption
        </button>
      )}
    </div>
  );
}

type StyleValue = {
  lines: api.TableLines | null;
  striped: boolean | null;
  shadedHeader: boolean | null;
  spacing: api.TableSpacing | null;
};

/**
 * A setting picked from a list, its name beside it. `null` value: the setting is written as code
 * (something the list doesn't have), said as such until something else is picked.
 */
function Setting<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | null;
  options: [T, string, boolean?][];
  onChange: (value: T) => void;
}) {
  return (
    <label className="cm-table-setting">
      <span>{label}</span>
      <select aria-label={label} value={value ?? ""} onChange={(event) => event.target.value && onChange(event.target.value as T)}>
        {value === null && (
          <option value="" disabled>
            Custom (in the code)
          </option>
        )}
        {options.map(([option, text, disabled]) => (
          <option key={option} value={option} disabled={disabled}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

type Shading = "none" | "striped" | "header" | "both";
type StyleAction = Extract<api.TableAction, { action: "setLines" | "setStriped" | "setShadedHeader" | "setSpacing" }>;

/** The table's lines, shading and the room in its cells (for typed tables and the builder's alike). */
function StyleChoices({
  style,
  hasHeader,
  onChange,
}: {
  style: StyleValue;
  hasHeader: boolean;
  /** The changes (two at once for shading: its stripes and its header). */
  onChange: (...actions: StyleAction[]) => void;
}) {
  const shading: Shading | null =
    style.striped === null || style.shadedHeader === null
      ? null
      : style.striped
        ? style.shadedHeader
          ? "both"
          : "striped"
        : style.shadedHeader
          ? "header"
          : "none";
  return (
    <>
      <Setting
        label="Lines"
        value={style.lines}
        options={[
          ["all", "All lines"],
          ["rows", "Between rows"],
          ["academic", "Academic"],
          ["none", "No lines"],
        ]}
        onChange={(value) => onChange({ action: "setLines", value })}
      />
      <Setting<Shading>
        label="Shading"
        value={shading}
        options={[
          ["none", "None"],
          ["striped", "Striped rows"],
          ["header", "Shaded header", !hasHeader],
          ["both", "Both", !hasHeader],
        ]}
        onChange={(value) => {
          const striped = value === "striped" || value === "both";
          const header = value === "header" || value === "both";
          const actions: StyleAction[] = [];
          if (striped !== style.striped) actions.push({ action: "setStriped", value: striped });
          if (header !== style.shadedHeader) actions.push({ action: "setShadedHeader", value: header });
          onChange(...actions);
        }}
      />
      <Setting
        label="Cell spacing"
        value={style.spacing}
        options={[
          ["compact", "Compact"],
          ["normal", "Normal"],
          ["roomy", "Roomy"],
        ]}
        onChange={(value) => onChange({ action: "setSpacing", value })}
      />
    </>
  );
}

function WidthChoices({ widths, onChange }: { widths: api.TableWidths | null; onChange: (value: api.TableWidths) => void }) {
  return (
    <Setting
      label="Column widths"
      value={widths}
      options={[
        ["auto", "Fit content"],
        ["equal", "Equal"],
      ]}
      onChange={onChange}
    />
  );
}

// ——— The builder ———

/** A data file's columns, and which hold only numbers (sorted and compared as numbers). */
type FileColumns = { names: string[]; numeric: Set<string> };

const LINES: [api.TableLines, string][] = [
  ["all", "All lines"],
  ["rows", "Between rows"],
  ["academic", "Academic"],
  ["none", "No lines"],
];

function BuilderMenu({ view, table, locate }: Props & { table: { kind: "built"; table: BuiltTable } }) {
  const built = table.table;
  const read = useFileColumns(view, built.data);
  const file = read === "unreadable" || read === null ? null : read;

  const set = (change: Partial<BuiltTable>) => {
    const place = locate();
    if (!place) return;
    const changes = smallestChange(view.state.doc.toString(), buildTable({ ...built, ...change }), place.from, place.to);
    if (changes) view.dispatch({ changes, userEvent: "input.table" });
  };
  const allNames = file?.names ?? built.columns?.map((column) => column.name) ?? [];
  // Shown columns: as written, or (not written yet) the file's first ones.
  const shown: Column[] = built.columns ?? allNames.slice(0, FIRST_COLUMNS).map((name) => ({ name, label: null, align: null }));
  const isNumeric = (name: string) => !!file?.numeric.has(name);
  const parts = { built, set, allNames, shown, isNumeric };

  const filters = built.filters.length;
  const entries: Entry[] = [
    {
      label: "Columns",
      icon: mdiTableColumn,
      hint: allNames.length ? `${shown.length} of ${allNames.length}` : `First ${FIRST_COLUMNS}`,
      part: {
        role: "dialog",
        content: () => (
          <>
            {read === "unreadable" && <p className="cm-table-builder-note">Its file couldn't be read, so its columns aren't known.</p>}
            <ColumnsPart {...parts} />
          </>
        ),
      },
    },
    {
      label: "Filter",
      icon: mdiFilterVariant,
      hint: filters === 0 ? "None" : `${filters} ${filters === 1 ? "filter" : "filters"}`,
      part: { role: "dialog", content: () => <FiltersPart {...parts} /> },
    },
    {
      label: "Sort",
      icon: mdiSortAscending,
      hint: built.sort ? `${built.sort.column} ${built.sort.descending ? "↓" : "↑"}` : "None",
      part: { role: "dialog", content: () => <SortPart {...parts} /> },
    },
    {
      label: "Rows",
      icon: mdiFormatListNumbered,
      hint: built.rows.length ? built.rows.map(saidShortly).join(" + ") : "All",
      part: { role: "dialog", content: () => <RowsPart {...parts} /> },
    },
    {
      label: "Caption",
      icon: mdiClosedCaptionOutline,
      separated: true,
      hint: { summary: "Default", text: "Custom", none: "None" }[built.caption.kind],
      part: { role: "dialog", content: () => <CaptionPart {...parts} /> },
    },
    {
      label: "Style",
      icon: mdiPaletteSwatchOutline,
      hint: LINES.find(([lines]) => lines === built.lines)?.[1],
      part: {
        role: "dialog",
        content: () => (
          <StyleChoices
            style={built}
            hasHeader
            onChange={(...actions) =>
              set(
                Object.assign(
                  {},
                  ...actions.map((action) =>
                    action.action === "setLines"
                      ? { lines: action.value }
                      : action.action === "setStriped"
                        ? { striped: action.value }
                        : action.action === "setShadedHeader"
                          ? { shadedHeader: action.value }
                          : { spacing: action.value },
                  ),
                ),
              )
            }
          />
        ),
      },
    },
  ];
  return <TableMenu view={view} menuKey={`built:${built.data}`} entries={entries} />;
}

type PartProps = {
  built: BuiltTable;
  set: (change: Partial<BuiltTable>) => void;
  allNames: string[];
  shown: Column[];
  isNumeric: (name: string) => boolean;
};

/** A drag handle: six dots, in two columns of three. */
const GripDots = () => (
  <svg width="7" height="10.5" viewBox="0 0 8 12" fill="currentColor" aria-hidden>
    {[1.5, 6.5].flatMap((x) => [1.5, 6, 10.5].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.2" />))}
  </svg>
);

const ALIGNS: [ColumnAlign, string, string][] = [
  ["left", "left", mdiFormatAlignLeft],
  ["center", "center", mdiFormatAlignCenter],
  ["right", "right", mdiFormatAlignRight],
];

/** Past this many columns, they can be found by name. */
const FIND_FROM = 9;

/**
 * Which of the file's columns, in which order (dragged by their grip, or Alt+↑ and Alt+↓ in their
 * name), named and aligned how; then the ones not shown.
 */
function ColumnsPart({ built, set, allNames, shown }: PartProps) {
  const [find, setFind] = useState("");
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ index: number; after: boolean } | null>(null);
  // The file's names are as wide as the longest one, so the arrows and the names shown line up.
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const names = [...(list.current?.querySelectorAll<HTMLElement>(".cm-table-column-name") ?? [])];
    const widest = Math.max(0, ...names.map((name) => name.scrollWidth));
    list.current?.style.setProperty("--names", `${widest}px`);
  });
  const setColumns = (columns: Column[]) => {
    const columnsLeft = built.caption.kind === "summary" ? columns.length < allNames.length : false;
    set({ columns, ...(built.caption.kind === "summary" ? { caption: { kind: "summary", columnsLeft } } : {}) });
  };
  const moveTo = (from: number, to: number) => {
    if (to < 0 || to >= shown.length || to === from) return;
    const columns = [...shown];
    const [moved] = columns.splice(from, 1);
    columns.splice(to, 0, moved);
    setColumns(columns);
  };
  const matches = (name: string) => name.toLowerCase().includes(find.trim().toLowerCase());
  const hidden = allNames.filter((name) => !shown.some((c) => c.name === name));

  return (
    <div className="cm-table-columns">
      {allNames.length >= FIND_FROM && (
        <label className="cm-table-find">
          <Icon path={mdiMagnify} size="15px" />
          <input
            type="search"
            aria-label="Find a column"
            placeholder="Find a column"
            value={find}
            onChange={(event) => setFind(event.target.value)}
          />
        </label>
      )}
      <ul ref={list} className="cm-table-builder-columns cm-table-shown-columns" onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node) && setDrop(null)}>
        {shown.map((column, index) =>
          !matches(column.name) ? null : (
            <li
              key={column.name}
              draggable={dragged === column.name}
              data-drop={drop?.index === index ? (drop.after ? "after" : "before") : undefined}
              data-dragged={dragged === column.name || undefined}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", column.name);
              }}
              onDragOver={(event) => {
                if (!dragged) return;
                event.preventDefault();
                const box = event.currentTarget.getBoundingClientRect();
                setDrop({ index, after: event.clientY > box.top + box.height / 2 });
              }}
              onDrop={(event) => {
                event.preventDefault();
                const from = shown.findIndex((c) => c.name === dragged);
                if (from !== -1 && drop) {
                  let to = drop.index + (drop.after ? 1 : 0);
                  if (from < to) to--;
                  moveTo(from, to);
                }
                setDrop(null);
                setDragged(null);
              }}
              onDragEnd={() => {
                setDrop(null);
                setDragged(null);
              }}
            >
              <span
                className="cm-table-grip"
                title="Drag to move"
                aria-hidden
                onPointerDown={() => setDragged(column.name)}
                onPointerUp={() => setDragged(null)}
              >
                <GripDots />
              </span>
              <input
                type="checkbox"
                aria-label={column.name}
                title="Shown"
                checked
                disabled={shown.length === 1}
                onChange={() => setColumns(shown.filter((c) => c.name !== column.name))}
              />
              {/* The file's name for it, never changed; the table can show it under a name of its own. */}
              <span className="cm-table-column-name" title={column.name}>
                {column.name}
              </span>
              <Icon path={mdiArrowRight} size="12px" className="cm-table-column-as" />
              <DraftInput
                label={`Show ${column.name} as`}
                placeholder="Show as…"
                title={`What the table calls ${column.name} (the file isn't changed)`}
                value={column.label ?? ""}
                onChange={(label) =>
                  setColumns(shown.map((c, i) => (i === index ? { ...c, label: label === "" || label === column.name ? null : label } : c)))
                }
                onKeyDown={(event) => {
                  if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
                  event.preventDefault();
                  moveTo(index, index + (event.key === "ArrowUp" ? -1 : 1));
                }}
              />
              <span className="cm-table-aligns" data-set={column.align !== null || undefined}>
                {ALIGNS.map(([align, word, icon]) => (
                  <button
                    key={align}
                    type="button"
                    aria-label={`Align ${column.name} ${word}`}
                    title={column.align === align ? `Aligned ${word} (click for automatic)` : `Align ${word}`}
                    aria-pressed={column.align === align}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      setColumns(shown.map((c, i) => (i === index ? { ...c, align: c.align === align ? null : align } : c)))
                    }
                  >
                    <Icon path={icon} size="14px" />
                  </button>
                ))}
              </span>
            </li>
          ),
        )}
      </ul>
      {hidden.some(matches) && (
        <>
          <div className="cm-table-part-title">Hidden</div>
          <ul className="cm-table-builder-columns cm-table-hidden-columns">
            {hidden.filter(matches).map((name) => (
              <li key={name}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={name}
                    title="Hidden"
                    checked={false}
                    onChange={() => setColumns([...shown, { name, label: null, align: null }])}
                  />
                  <span>{name}</span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Which rows: those each filter keeps. */
function FiltersPart({ built, set, allNames, isNumeric }: PartProps) {
  return (
    <div className="cm-table-builder-body">
      {built.filters.map((filter, i) => (
        <div key={i}>
          <FilterLine
            join={i === 0 ? "Where" : "and"}
            filter={filter}
            names={allNames}
            isNumeric={isNumeric}
            onChange={(next) => set({ filters: built.filters.map((f, j) => (j === i ? next : f)) })}
            onRemove={() => set({ filters: built.filters.filter((_, j) => j !== i) })}
          />
        </div>
      ))}
      <button
        type="button"
        className="cm-table-builder-add"
        disabled={allNames.length === 0}
        // (Matching every row until it's given a value.)
        onClick={() => set({ filters: [...built.filters, { column: allNames[0], op: "contains", value: "" }] })}
      >
        <Icon path={mdiPlus} size="14px" />
        Add filter
      </button>
    </div>
  );
}

/** The rows' order: by a column. */
function SortPart({ built, set, allNames, isNumeric }: PartProps) {
  return (
    <div className="cm-table-builder-line">
      <select
        aria-label="Sort by"
        value={built.sort?.column ?? ""}
        onChange={(event) => {
          const column = event.target.value;
          set({ sort: column ? { column, descending: built.sort?.descending ?? false, numeric: isNumeric(column) } : null });
        }}
      >
        <option value="">Same as file</option>
        {allNames.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {built.sort && (
        <select
          aria-label="Order"
          value={built.sort.descending ? "desc" : "asc"}
          onChange={(event) => set({ sort: { ...built.sort!, descending: event.target.value === "desc" } })}
        >
          <option value="asc">{built.sort.numeric ? "Smallest first" : "A to Z"}</option>
          <option value="desc">{built.sort.numeric ? "Largest first" : "Z to A"}</option>
        </select>
      )}
    </div>
  );
}

const radio = (group: string, label: string, text: string, checked: boolean, onChange: () => void) => (
  <label className="cm-table-builder-check">
    <input type="radio" name={group} aria-label={label} checked={checked} onChange={onChange} />
    <span>{text}</span>
  </label>
);

/** Which rows: every one, or those of any of the parts (the first ones, the last ones, a range), AND-ed. */
function RowsPart({ built, set }: PartProps) {
  const parts = built.rows;
  const setPart = (i: number, part: RowPart) => set({ rows: parts.map((p, j) => (j === i ? part : p)) });
  const number = (text: string) => {
    const value = Math.floor(Number(text));
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  return (
    <div className="cm-table-builder-body">
      {parts.map((part, i) => (
        <div key={i} className="cm-table-row-part">
          <div className="cm-table-builder-line">
            <span className="cm-table-join">{i === 0 ? "Show" : "and"}</span>
            <select
              aria-label="Which rows"
              value={part.kind}
              onChange={(event) => {
                const kind = event.target.value as RowPart["kind"];
                const count = part.kind === "range" ? FIRST_ROWS : part.count;
                setPart(i, kind === "range" ? { kind, from: 1, to: count } : { kind, count });
              }}
            >
              <option value="first">First</option>
              <option value="last">Last</option>
              <option value="range">Range</option>
            </select>
            {part.kind === "range" ? (
              <>
                <DraftInput
                  label="From row"
                  type="number"
                  value={String(part.from)}
                  onChange={(text) => {
                    const from = number(text);
                    if (from) setPart(i, { ...part, from, to: Math.max(from, part.to) });
                  }}
                />
                <span className="cm-table-range-dash">–</span>
                <DraftInput
                  label="To row"
                  type="number"
                  value={String(part.to)}
                  onChange={(text) => {
                    const to = number(text);
                    if (to && to >= part.from) setPart(i, { ...part, to });
                  }}
                />
              </>
            ) : (
              <DraftInput
                label="How many rows"
                type="number"
                value={String(part.count)}
                onChange={(text) => {
                  const count = number(text);
                  if (count) setPart(i, { ...part, count });
                }}
              />
            )}
            {button("Remove rows", mdiClose, () => set({ rows: parts.filter((_, j) => j !== i) }))}
          </div>
        </div>
      ))}
      <button
        type="button"
        className="cm-table-builder-add"
        onClick={() => set({ rows: [...parts, { kind: parts.length ? "last" : "first", count: FIRST_ROWS }] })}
      >
        <Icon path={mdiPlus} size="14px" />
        Add rows
      </button>
    </div>
  );
}

/** A row part, said shortly (in the menu). */
const saidShortly = (part: RowPart) =>
  part.kind === "range" ? `${part.from}–${part.to}` : `${part.kind === "first" ? "First" : "Last"} ${part.count}`;

/** Its caption: the default one (saying what's left out of the file), its own, or none. */
function CaptionPart({ built, set, allNames, shown }: PartProps) {
  const caption = built.caption;
  return (
    <div className="cm-table-builder-body">
      {radio("caption", "Default", "Default", caption.kind === "summary", () =>
        set({ caption: { kind: "summary", columnsLeft: !built.columns || shown.length < allNames.length } }),
      )}
      {radio("caption", "Custom", "Custom", caption.kind === "text", () => set({ caption: { kind: "text", text: "" } }))}
      {caption.kind === "text" && (
        <DraftInput label="Caption" value={caption.text} autoFocus onChange={(text) => set({ caption: { kind: "text", text } })} />
      )}
      {radio("caption", "None", "None", caption.kind === "none", () => set({ caption: { kind: "none" } }))}
    </div>
  );
}

/** The columns of the file `data` is read from (`#let data = csv("…")` in the note). */
function useFileColumns(view: EditorView, data: string) {
  const [file, setFile] = useState<FileColumns | "unreadable" | null>(null);
  const text = view.state.doc.toString();
  const escaped = data.replace(/[-]/g, "\\-");
  const address = new RegExp(`^#let ${escaped} = csv\\("((?:[^"\\\\]|\\\\.)*)"`, "m").exec(text)?.[1]?.replace(/\\(.)/g, "$1") ?? null;
  const note = view.state.facet(notePath);
  const path = address ? (address.startsWith("/") ? address.slice(1) : resolvePath(note, address, false)) : null;
  useEffect(() => {
    if (!path) return setFile("unreadable");
    let current = true;
    api.readTableData(path).then(
      (bytes) => {
        if (!current) return;
        const read = decodeTable(bytes);
        const names = Array.from({ length: read.columns }, (_, column) => read.cell(0, column));
        const numeric = new Set<string>();
        // (A column of numbers: every cell is one, in the first rows at least.)
        const last = Math.min(read.rows, 2000);
        names.forEach((name, column) => {
          let all = last > 1;
          for (let row = 1; row < last && all; row++) {
            const value = read.cell(row, column).trim();
            all = value !== "" && Number.isFinite(Number(value));
          }
          if (all) numeric.add(name);
        });
        setFile({ names, numeric });
      },
      () => current && setFile("unreadable"),
    );
    return () => {
      current = false;
    };
  }, [path]);
  return file;
}

const TEXT_OPS: [FilterOp, string][] = [
  ["is", "is"],
  ["isNot", "is not"],
  ["contains", "contains"],
  ["startsWith", "starts with"],
  ["empty", "is empty"],
  ["notEmpty", "isn't empty"],
];
const NUMBER_OPS: [FilterOp, string][] = [
  ["eq", "="],
  ["ne", "≠"],
  ["lt", "less than"],
  ["le", "at most"],
  ["gt", "more than"],
  ["ge", "at least"],
];

function FilterLine({
  join,
  filter,
  names,
  isNumeric,
  onChange,
  onRemove,
}: {
  /** The word the line starts with, joining it to the ones before. */
  join: string;
  filter: Filter;
  names: string[];
  isNumeric: (name: string) => boolean;
  onChange: (filter: Filter) => void;
  onRemove: () => void;
}) {
  const numeric = isNumeric(filter.column);
  const ops = numeric ? [...NUMBER_OPS, ...TEXT_OPS] : TEXT_OPS;
  const needsValue = filter.op !== "empty" && filter.op !== "notEmpty";
  return (
    <div className="cm-table-builder-line">
      <span className="cm-table-join">{join}</span>
      <select
        aria-label="Filter column"
        value={filter.column}
        onChange={(event) => {
          const column = event.target.value;
          // (Comparing numbers only works on a column of numbers.)
          const op = NUMBER_OPS.some(([op]) => op === filter.op) && !isNumeric(column) ? "contains" : filter.op;
          onChange({ ...filter, column, op });
        }}
      >
        {names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      <select aria-label="Condition" value={filter.op} onChange={(event) => onChange({ ...filter, op: event.target.value as FilterOp })}>
        {ops.map(([op, label]) => (
          <option key={op} value={op}>
            {label}
          </option>
        ))}
      </select>
      {needsValue && (
        <DraftInput
          label="Value"
          placeholder="Value"
          type={NUMBER_OPS.some(([op]) => op === filter.op) ? "number" : "text"}
          value={filter.value}
          onChange={(value) => onChange({ ...filter, value })}
        />
      )}
      {button("Remove filter", mdiClose, onRemove)}
    </div>
  );
}

/** A text field written into the code as it's typed (its own text kept meanwhile, so the cursor doesn't jump). */
function DraftInput({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  disabled,
  title,
  autoFocus,
  onKeyDown,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "number";
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  autoFocus?: boolean;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [typing, setTyping] = useState(false);
  return (
    <input
      aria-label={label}
      type={type}
      min={type === "number" ? 1 : undefined}
      placeholder={placeholder}
      disabled={disabled}
      title={title}
      autoFocus={autoFocus}
      onKeyDown={onKeyDown}
      value={typing ? draft : value}
      onFocus={() => {
        setDraft(value);
        setTyping(true);
      }}
      onBlur={() => setTyping(false)}
      onChange={(event) => {
        setDraft(event.target.value);
        onChange(event.target.value);
      }}
    />
  );
}

const SELECT_CHEVRON =
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 24 24'%3E%3Cpath fill='%23737373' d='M7.41 8.58L12 13.17l4.59-4.59L18 10l-6 6-6-6z'/%3E%3C/svg%3E")`;

// Like the app's own menus (ui/Menu.tsx): white, a soft shadow, 14px text, neutral greys.
export const tableToolbarTheme = EditorView.theme({
  ".cm-drawn-picture": { position: "relative", display: "inline-block", maxWidth: "100%" },
  ".cm-table-toolbar-wrap": { position: "absolute", top: "6px", right: "6px", zIndex: "5", pointerEvents: "none" },
  ".cm-table-toolbar-wrap, .cm-table-menu-area": {
    fontSize: "14px",
    lineHeight: "20px",
    fontFamily: "var(--font-sans, inherit)",
    color: "#404040",
    cursor: "default",
  },
  // Only the button fades in and out: never the menu and its parts (in WebKit, what's taken out of
  // something fading can stay painted on the screen).
  ".cm-drawn-block[data-hover] .cm-table-menu-button, .cm-drawn-block[data-active] .cm-table-menu-button, .cm-table-toolbar-wrap:focus-within .cm-table-menu-button, .cm-table-toolbar-wrap[data-open] .cm-table-menu-button":
    { opacity: "1", pointerEvents: "auto" },
  ".cm-table-toolbar-wrap button, .cm-table-menu-area button": { font: "inherit" },
  ".cm-table-menu-button": {
    opacity: "0",
    transition: "opacity 120ms",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: "24px",
    height: "20px",
    borderRadius: "6px",
    background: "rgba(255,255,255,0.92)",
    color: "#525252",
    boxShadow: "0 0 0 1px rgba(0,0,0,0.06), 0 1px 3px rgba(0,0,0,0.08)",
  },
  ".cm-table-menu-button:hover, .cm-table-menu-button[aria-expanded=true]": { background: "white", color: "#171717" },
  ".cm-table-menu-area": { position: "absolute", zIndex: "300" },
  ".cm-table-menu, .cm-table-panel": {
    padding: "4px",
    borderRadius: "8px",
    background: "white",
    boxShadow: "0 2px 12px rgba(0,0,0,0.12), 0 0 0 1px rgba(0,0,0,0.04)",
    outline: "none",
  },
  // (Items fill the menu's width: no gap around a highlighted one.)
  ".cm-table-menu": { display: "flex", flexDirection: "column", width: "max-content", minWidth: "168px", padding: "0", overflow: "hidden" },
  ".cm-table-menu-item": {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    width: "100%",
    height: "30px",
    padding: "0 8px",
    color: "#404040",
    textAlign: "left",
    whiteSpace: "nowrap",
    outline: "none",
  },
  ".cm-table-menu-item:hover, .cm-table-menu-item:focus-visible": { background: "#f5f5f5" },
  // The item whose part is open: the accent, so it isn't taken for the one under the mouse.
  ".cm-table-menu-item[aria-expanded=true]": { background: "var(--color-accent-50)", color: "#171717" },
  ".cm-table-menu-item[aria-expanded=true] .cm-table-menu-icon, .cm-table-menu-item[aria-expanded=true] .cm-table-menu-more": {
    color: "var(--color-accent-700)",
  },
  ".cm-table-menu-item[aria-disabled=true]": { color: "#d4d4d4", background: "transparent" },
  ".cm-table-menu-icon": { flex: "none", color: "#737373" },
  ".cm-table-menu-item[aria-disabled=true] .cm-table-menu-icon": { color: "#d4d4d4" },
  ".cm-table-menu-label": { flex: "1" },
  ".cm-table-menu-hint": { marginLeft: "12px", color: "#a3a3a3", fontSize: "12px", maxWidth: "120px", overflow: "hidden", textOverflow: "ellipsis" },
  ".cm-table-menu-more": { flex: "none", color: "#bdbdbd", marginRight: "-4px" },
  ".cm-table-menu-switch": {
    position: "relative",
    flex: "none",
    width: "26px",
    height: "16px",
    borderRadius: "8px",
    background: "#e5e5e5",
    transition: "background 120ms",
  },
  ".cm-table-menu-switch::after": {
    content: "''",
    position: "absolute",
    top: "2px",
    left: "2px",
    width: "12px",
    height: "12px",
    borderRadius: "50%",
    background: "white",
    boxShadow: "0 1px 2px rgba(0,0,0,0.2)",
    transition: "transform 120ms",
  },
  ".cm-table-menu-switch[data-on=true]": { background: "var(--color-accent-500)" },
  ".cm-table-menu-switch[data-on=true]::after": { transform: "translateX(10px)" },
  ".cm-table-menu-dot": { width: "6px", height: "6px", borderRadius: "50%", background: "var(--color-accent-600)" },
  ".cm-table-menu-separator": { height: "1px", margin: "4px 0", background: "#f0f0f0" },

  // The part beside the menu.
  // (Scrolled without a scrollbar showing.)
  ".cm-table-side": { position: "absolute", maxHeight: "min(70vh, 460px)", overflowX: "hidden", overflowY: "auto", scrollbarWidth: "none" },
  ".cm-table-side::-webkit-scrollbar": { display: "none" },
  ".cm-table-side[data-side=right]": { left: "calc(100% + 6px)" },
  ".cm-table-side[data-side=left]": { right: "calc(100% + 6px)" },
  ".cm-table-panel": { display: "flex", flexDirection: "column", gap: "8px", width: "max-content", maxWidth: "min(400px, 80vw)", padding: "8px" },
  ".cm-table-panel.cm-table-side-menu": { gap: "0", padding: "0", minWidth: "128px", overflow: "hidden" },
  ".cm-table-part-title": {
    padding: "0 2px",
    fontSize: "11px",
    lineHeight: "16px",
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    color: "#a3a3a3",
  },
  ".cm-table-panel input[type=text], .cm-table-panel input[type=number], .cm-table-panel input[type=search], .cm-table-panel select": {
    height: "28px",
    padding: "0 8px",
    border: "1px solid #e5e5e5",
    borderRadius: "6px",
    background: "white",
    font: "inherit",
    fontSize: "13px",
    color: "#262626",
    minWidth: "0",
  },
  ".cm-table-panel select": {
    appearance: "none",
    paddingRight: "22px",
    background: `white ${SELECT_CHEVRON} no-repeat right 7px center`,
  },
  ".cm-table-panel input:focus, .cm-table-panel select:focus": {
    outline: "none",
    borderColor: "var(--color-accent-400)",
    boxShadow: "0 0 0 2px var(--color-accent-100)",
  },
  ".cm-table-panel input[type=checkbox], .cm-table-panel input[type=radio]": { margin: "0", accentColor: "var(--color-accent-500)" },
  ".cm-table-panel button[aria-label]": {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: "24px",
    height: "24px",
    borderRadius: "5px",
    color: "#a3a3a3",
  },
  ".cm-table-panel button[aria-label]:hover:not(:disabled)": { background: "#f5f5f5", color: "#404040" },
  ".cm-table-panel-row": { display: "flex", gap: "6px", alignItems: "center" },
  ".cm-table-panel-row input": { width: "240px" },
  ".cm-table-panel-row > button:not([aria-label])": { padding: "0 8px", height: "28px", borderRadius: "6px", color: "#525252", fontSize: "13px" },
  ".cm-table-panel-row > button:not([aria-label]):hover": { background: "#f5f5f5" },

  // Columns: rows the panel's width, like the menu's items, lined up whether shown or not.
  ".cm-table-side:has(> .cm-table-columns)": { padding: "0" },
  ".cm-table-columns": { display: "flex", flexDirection: "column", minWidth: "264px", paddingBottom: "4px" },
  ".cm-table-find": {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    height: "36px",
    padding: "0 10px",
    marginBottom: "4px",
    borderBottom: "1px solid #f0f0f0",
    color: "#a3a3a3",
  },
  ".cm-table-panel .cm-table-find input[type=search]": {
    flex: "1",
    height: "100%",
    padding: "0",
    border: "none",
    boxShadow: "none",
    background: "transparent",
    fontSize: "13px",
  },
  ".cm-table-find input::-webkit-search-cancel-button": { display: "none" },
  ".cm-table-builder-columns": { listStyle: "none", margin: "0", padding: "0", display: "flex", flexDirection: "column" },
  ".cm-table-builder-columns li": { position: "relative", display: "flex", alignItems: "center", gap: "4px", height: "28px", padding: "0 6px 0 4px" },
  ".cm-table-builder-columns li:hover": { background: "#f5f5f5" },
  ".cm-table-builder-columns li[data-dragged]": { opacity: "0.4" },
  ".cm-table-builder-columns li[data-drop=before]::before, .cm-table-builder-columns li[data-drop=after]::after": {
    content: "''",
    position: "absolute",
    left: "0",
    right: "0",
    height: "2px",
    background: "var(--color-accent-500)",
  },
  ".cm-table-builder-columns li[data-drop=before]::before": { top: "-1px" },
  ".cm-table-builder-columns li[data-drop=after]::after": { bottom: "-1px" },
  ".cm-table-panel .cm-table-builder-columns input[type=checkbox]": {
    appearance: "none",
    flex: "none",
    width: "14px",
    height: "14px",
    margin: "0",
    border: "1.5px solid #c4c4c4",
    borderRadius: "4px",
    background: "white",
    cursor: "pointer",
  },
  ".cm-table-panel .cm-table-builder-columns input[type=checkbox]:checked": {
    borderColor: "var(--color-accent-500)",
    background: `var(--color-accent-500) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='white' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round' d='M4 8.5l2.5 2.5L12 5.5'/%3E%3C/svg%3E") center / 12px no-repeat`,
  },
  ".cm-table-panel .cm-table-builder-columns input[type=checkbox]:disabled": { cursor: "default", opacity: "0.6" },
  ".cm-table-panel .cm-table-builder-columns input[type=checkbox]:focus-visible": { outline: "2px solid var(--color-accent-300)", outlineOffset: "1px" },
  // (Its text where a hidden column's name is: past the field's border and padding.)
  ".cm-table-column-name": { flex: "none", boxSizing: "content-box", width: "var(--names, auto)", maxWidth: "120px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", paddingLeft: "2px", marginRight: "4px" },
  ".cm-table-column-as": { flex: "none", color: "#c4c4c4" },
  ".cm-table-builder-columns input[type=text]": { flex: "none", width: "120px", height: "22px", padding: "0 5px", borderColor: "transparent", background: "transparent" },
  ".cm-table-builder-columns input[type=text]::placeholder": { color: "#bdbdbd" },
  ".cm-table-builder-columns input[type=text]:hover": { borderColor: "#e0e0e0", background: "white" },
  ".cm-table-builder-columns input[type=text]:focus": { background: "white" },
  ".cm-table-aligns": { display: "flex", opacity: "0" },
  ".cm-table-aligns[data-set], .cm-table-builder-columns li:hover .cm-table-aligns, .cm-table-aligns:focus-within": { opacity: "1" },
  ".cm-table-panel .cm-table-aligns button[aria-label]": { width: "22px", height: "22px", color: "#bdbdbd" },
  ".cm-table-panel .cm-table-aligns button[aria-pressed=true]": { color: "var(--color-accent-700)", background: "var(--color-accent-100)" },
  ".cm-table-grip": { display: "flex", justifyContent: "center", width: "12px", color: "#b4b4b4", cursor: "grab", opacity: "0" },
  ".cm-table-builder-columns li:hover .cm-table-grip": { opacity: "1" },
  ".cm-table-grip:hover": { color: "#525252" },
  ".cm-table-columns > .cm-table-part-title": { padding: "8px 10px 4px 6.5px", marginTop: "4px", borderTop: "1px solid #f0f0f0" },
  // (Room where a shown column's grip is.)
  ".cm-table-hidden-columns li": { paddingLeft: "20px" },
  ".cm-table-hidden-columns label": { display: "flex", alignItems: "center", gap: "4px", width: "100%", height: "100%", color: "#a3a3a3", cursor: "pointer" },
  ".cm-table-hidden-columns label span": { paddingLeft: "6px" },
  ".cm-table-hidden-columns li:hover label": { color: "#404040" },

  // Filter, sort, rows, caption.
  ".cm-table-builder-note": { margin: "0", padding: "0 2px", color: "#a3a3a3", fontSize: "13px" },
  ".cm-table-builder-body": { display: "flex", flexDirection: "column", gap: "6px", "--join": "36px" },
  ".cm-table-builder-check": { display: "flex", alignItems: "center", gap: "8px", height: "28px", padding: "0 2px", whiteSpace: "nowrap" },
  ".cm-table-builder-line": { display: "flex", gap: "6px", alignItems: "center" },
  ".cm-table-builder-line input[type=text]": { flex: "1", minWidth: "96px" },
  ".cm-table-row-part .cm-table-builder-line select": { width: "92px" },
  ".cm-table-row-part input[type=number]": { width: "64px" },
  ".cm-table-range-dash": { color: "#a3a3a3" },
  // (The word joining a line to the ones before: "Show", "Where", "and".)
  // (Just wide enough for the part's words: "Show" and "and"; "Where" and "and" for filters.)
  ".cm-table-builder-body:has(> div > .cm-table-builder-line [aria-label='Filter column'])": { "--join": "41px" },
  ".cm-table-join": { flex: "none", width: "var(--join)", paddingLeft: "2px", fontSize: "13px", color: "#a3a3a3" },
  // A setting picked from a list: its name, then the list.
  ".cm-table-setting": { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "16px", fontSize: "13px", color: "#525252" },
  ".cm-table-setting select": { width: "140px" },
  ".cm-table-builder-add": {
    alignSelf: "flex-start",
    // (Under the lines' lists, past their joining word.)
    marginLeft: "calc(var(--join, 0px) - 1px)",
    display: "flex",
    alignItems: "center",
    gap: "4px",
    height: "28px",
    padding: "0 8px",
    borderRadius: "6px",
    fontSize: "13px",
    color: "#737373",
  },
  ".cm-table-builder-add:hover:not(:disabled)": { background: "#f5f5f5", color: "#262626" },
});
