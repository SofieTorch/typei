// Tables in the writing view are code with Typst's picture under them, like figures. A button on
// the picture's corner (shown on hover, or with the cursor in its code) opens the table's menu, a
// vertical one; what it can't do at once opens beside it. It changes the code for you:
// - a table typed in the note: rows, columns, the header row, the caption, its style, and the
//   alignment of the column the cursor is in (what each change writes is specified in
//   src-tauri/tests/table_editing.rs);
// - a table the table builder wrote (from a data file, see tests/table-builder.test.ts): like a
//   query builder, each item saying what it's set to: which columns, named and aligned how; which
//   rows, filtered and sorted; the caption; the style.
// A table written another way has no menu: its code is how it's changed. In a table's code (in any
// drawn block's), Tab indents and Shift+Tab takes the indent back, as in a code editor.

import { EditorView } from "@codemirror/view";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { dropCode } from "../src/editor/dataCode";
import { smallestChange } from "../src/editor/tableToolbar";
import { file, setUpFakeBackend } from "./support/fake-backend";
import { encodeTable } from "./support/table-bytes";

vi.mock("../src/api");

const TABLE = "#table(\n  columns: 2,\n  table.header[*Model*][*Year*],\n  [BERT], [2018],\n)";
const cell = (text: string, start: number): api.TableCell => ({ text, start, editable: true });
const cells: api.TableCells = {
  columns: 2,
  header: [cell("*Model*", 37), cell("*Year*", 46)],
  rows: [[cell("BERT", 57), cell("2018", 65)]],
  caption: null,
  style: { lines: "all", striped: false, shadedHeader: false, align: ["left", "left"], spacing: "normal", widths: "auto" },
};
const EDITED = TABLE.replace("[BERT], [2018],", "[BERT], [2018],\n  [], [],");

const HEADER = ["id", "conference", "year", "kind", "title", "speakers", "recorded"];
const BUILT = dropCode("talks.csv", "Paper.typ", { header: HEADER, rows: 3 });

let notes: Record<string, string>;

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  notes = { "Paper.typ": `Intro.\n${TABLE}\nAfter.` };
  vi.mocked(api.listFiles).mockImplementation(async () => [...Object.keys(notes), "talks.csv"].map(file));
  vi.mocked(api.readNote).mockImplementation(async (path) => notes[path]);
  vi.mocked(api.readTable).mockImplementation(async (block) => {
    if (block === TABLE || block === EDITED) return cells;
    throw "This table can only be changed as code.";
  });
  vi.mocked(api.tableInfo).mockResolvedValue({ columns: 2, rows: 1, header: true, caption: null, row: 0, column: 1 });
  vi.mocked(api.editTable).mockResolvedValue({ block: EDITED, cursor: 70 });
  vi.mocked(api.readTableData).mockResolvedValue(
    encodeTable([
      HEADER,
      ["1", "EuroPython", "2024", "talk", "A Tale of Scaling", "Toomas", "yes"],
      ["2", "PyCon", "2023", "poster", "Async Await", "Bojan", ""],
      ["3", "EuroPython", "2022", "talk", "Animations", "Rodrigo", "yes"],
    ]),
  );
});

async function openNote() {
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Paper.typ" }));
  const editor = await screen.findByRole("textbox", { name: "Paper.typ" });
  return { editor, view: EditorView.findFromDOM(editor)! };
}

const optionsButton = () => screen.findByRole("button", { name: "Table options" });
/** Opens the table's menu, the mouse over the picture (where its button shows). */
async function openMenu() {
  const options = await optionsButton();
  await userEvent.hover(options.closest(".cm-drawn-block")!);
  if (options.getAttribute("aria-expanded") !== "true") await userEvent.click(options);
  return screen.findByRole("menu", { name: "Table" });
}
/** An item of the table's menu (opened if it isn't). */
async function item(name: string | RegExp) {
  const menu = await openMenu();
  return within(menu).findByRole("menuitem", { name });
}
async function checkItem(name: string) {
  return within(await openMenu()).findByRole("menuitemcheckbox", { name });
}
const text = (view: EditorView) => view.state.doc.toString();

function putCursor(view: EditorView, at: number) {
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: at } });
  });
}

describe("A table typed in the note", () => {
  it("is its code with its picture under it, and a button on the picture opening its menu", async () => {
    const { editor } = await openNote();

    const picture = await within(editor).findByRole("img", { name: "Table" });
    expect(editor).toHaveTextContent("columns: 2");
    expect(picture.closest(".cm-drawn-block")).toContainElement(await optionsButton());
    const menu = await openMenu();
    expect([...menu.querySelectorAll("[role^=menuitem]")].map((entry) => entry.textContent)).toEqual([
      "Add row below",
      "Add column right",
      "Delete row",
      "Delete column",
      "Header row",
      "Align column",
      "Caption",
      "Style",
    ]);
  });

  it("its menu is drawn in the editor, outside the note's text (where WebKit could leave it painted once closed)", async () => {
    const { editor, view } = await openNote();

    const menu = await openMenu();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Caption" }));

    expect(view.dom).toContainElement(menu);
    expect(editor).not.toContainElement(menu);
    expect(editor).not.toContainElement(screen.getByRole("dialog", { name: "Caption" }));
  });

  it("a part opens on the menu's left (over the table), or on its right when there's no room on the left", async () => {
    await openNote();
    const placeMenuAt = (left: number) =>
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const box = this.classList.contains("cm-table-menu") ? { left, width: 170 } : { left: 0, width: this.classList.contains("cm-table-side") ? 200 : 0 };
        return { ...box, right: box.left + box.width, top: 0, bottom: 0, height: 0, x: box.left, y: 0, toJSON: () => ({}) } as DOMRect;
      });

    placeMenuAt(600);
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Caption" }));
    expect(screen.getByRole("dialog", { name: "Caption" })).toHaveAttribute("data-side", "left");
    await userEvent.keyboard("{Escape}{Escape}");

    placeMenuAt(50);
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Caption" }));
    expect(screen.getByRole("dialog", { name: "Caption" })).toHaveAttribute("data-side", "right");
    vi.restoreAllMocks();
  });

  it("its menu and the part open beside it close with a click elsewhere", async () => {
    const { editor } = await openNote();

    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Caption" }));
    await userEvent.click(editor);

    expect(screen.queryByRole("menu", { name: "Table" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Caption" })).not.toBeInTheDocument();
  });

  it("its menu closes with Escape, and after an action", async () => {
    await openNote();

    await openMenu();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: "Table" })).not.toBeInTheDocument();

    await userEvent.click(await item("Add row below"));
    expect(screen.queryByRole("menu", { name: "Table" })).not.toBeInTheDocument();
  });

  it("adds a row where the cursor is in its code", async () => {
    const { view } = await openNote();
    const year = text(view).indexOf("[2018]");
    putCursor(view, year + 1);

    await userEvent.click(await item("Add row below"));

    expect(api.editTable).toHaveBeenCalledWith(TABLE, year + 1 - "Intro.\n".length, { action: "addRowBelow" });
    await vi.waitFor(() => expect(text(view)).toBe(`Intro.\n${EDITED}\nAfter.`));
  });

  it("with the cursor out of the table, adds a row at its end", async () => {
    await openNote();

    await userEvent.click(await item("Add row below"));

    expect(api.editTable).toHaveBeenCalledWith(TABLE, TABLE.length, { action: "addRowBelow" });
  });

  it("shows and switches the header row", async () => {
    await openNote();

    const header = await checkItem("Header row");
    expect(header).toHaveAttribute("aria-checked", "true");
    await userEvent.click(header);

    expect(api.editTable).toHaveBeenCalledWith(TABLE, expect.any(Number), { action: "toggleHeader" });
  });

  it("sets a caption", async () => {
    await openNote();

    await userEvent.click(await item("Caption"));
    const panel = await screen.findByRole("dialog", { name: "Caption" });
    await userEvent.type(within(panel).getByRole("textbox", { name: "Caption" }), "Models{Enter}");

    expect(api.editTable).toHaveBeenCalledWith(TABLE, expect.any(Number), { action: "setCaption", value: "Models" });
  });

  it("its style menu shows its lines, and choosing others sets them", async () => {
    await openNote();

    await userEvent.click(await item("Style"));
    const menu = await screen.findByRole("dialog", { name: "Table style" });
    expect(within(menu).getByRole("combobox", { name: "Lines" })).toHaveValue("all");
    await userEvent.selectOptions(within(menu).getByRole("combobox", { name: "Lines" }), "Academic");

    expect(api.editTable).toHaveBeenCalledWith(TABLE, expect.any(Number), { action: "setLines", value: "academic" });
  });

  it("aligns the column the cursor is in, and can't without one", async () => {
    const { view } = await openNote();
    expect(await item("Align column")).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");

    putCursor(view, text(view).indexOf("[2018]") + 1);
    await vi.waitFor(async () => expect(await item("Align column")).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(await item("Align column"));
    await userEvent.click(within(await screen.findByRole("menu", { name: "Align column" })).getByRole("menuitemradio", { name: "Right" }));

    expect(api.editTable).toHaveBeenCalledWith(TABLE, expect.any(Number), { action: "setAlign", value: { column: 1, align: "right" } });
  });

  it("Tab in its code indents, and Shift+Tab takes the indent back", async () => {
    const { view } = await openNote();
    await optionsButton();
    putCursor(view, text(view).indexOf("[BERT]"));

    await userEvent.keyboard("{Tab}");
    expect(text(view)).toContain("\n    [BERT], [2018],\n");
    expect(view.state.selection.main.head).toBe(text(view).indexOf("[BERT]"));

    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(text(view)).toContain("\n[BERT], [2018],\n");
  });

  it("Tab with lines of its code selected indents them all", async () => {
    const { view } = await openNote();
    await optionsButton();
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: text(view).indexOf("columns"), head: text(view).indexOf("[2018]") } });
    });

    await userEvent.keyboard("{Tab}");

    expect(text(view)).toContain("#table(\n    columns: 2,\n    table.header[*Model*][*Year*],\n    [BERT], [2018],\n)");
  });

  it("a table written another way has no toolbar, and clicking its picture puts the cursor in its code", async () => {
    notes["Paper.typ"] = "Intro.\n#table(columns: 1, ..range(3).map(str))\nAfter.";
    const { editor, view } = await openNote();

    await userEvent.click(await within(editor).findByRole("img", { name: "Table" }));

    expect(screen.queryByRole("button", { name: "Table options" })).not.toBeInTheDocument();
    expect(view.state.selection.main.head).toBe("Intro.\n#".length);
  });
});

describe("A table the builder wrote", () => {
  beforeEach(() => {
    notes["Paper.typ"] = `Intro.\n${BUILT}\nAfter.`;
  });

  /** Opens one of the builder's parts, beside its menu. */
  async function openPart(name: string) {
    const { view } = await openNote();
    await userEvent.click(await item(new RegExp(`^${name}`)));
    return { view, builder: await screen.findByRole("dialog", { name }) };
  }
  const shownLine = (view: EditorView) => text(view).split("\n").find((line) => line.startsWith("#let shown"));

  it("its menu says what each part is set to", async () => {
    await openNote();

    const menu = await openMenu();

    await vi.waitFor(() =>
      expect(within(menu).getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual([
        "Columns6 of 7",
        "FilterNone",
        "SortNone",
        "RowsAll",
        "CaptionDefault",
        "StyleAll lines",
      ]),
    );
  });

  it("its columns: the file's, the ones shown ticked", async () => {
    const { builder } = await openPart("Columns");

    expect(await within(builder).findByRole("checkbox", { name: "id" })).toBeChecked();
    expect(within(builder).getByRole("checkbox", { name: "recorded" })).not.toBeChecked();
  });

  it("a part closes with Escape, back to the menu, and the menu with another", async () => {
    await openPart("Columns");

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("dialog", { name: "Columns" })).not.toBeInTheDocument();
    expect(screen.getByRole("menu", { name: "Table" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: "Table" })).not.toBeInTheDocument();
  });

  it("unticking a column takes it out of the code, and the caption says columns are left out", async () => {
    const { view, builder } = await openPart("Columns");

    await userEvent.click(await within(builder).findByRole("checkbox", { name: "id" }));

    expect(shownLine(view)).toBe('#let shown = ("conference", "year", "kind", "title", "speakers")');
    expect(text(view)).toContain("caption: [#shown.len() of #talks.first().len() columns]");
  });

  it("ticking one adds it at the end, and it can be moved (dragged, or with Alt+↑ and Alt+↓ in its name)", async () => {
    const { view, builder } = await openPart("Columns");

    await userEvent.click(await within(builder).findByRole("checkbox", { name: "recorded" }));
    await userEvent.click(within(builder).getByRole("textbox", { name: "Show recorded as" }));
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");

    expect(shownLine(view)).toBe('#let shown = ("id", "conference", "year", "kind", "title", "recorded", "speakers")');
  });

  it("aligns a column, and clicking its alignment again sets it back to automatic", async () => {
    const { view, builder } = await openPart("Columns");

    await userEvent.click(await within(builder).findByRole("button", { name: "Align year right" }));
    expect(text(view)).toContain("align: (auto, auto, right, auto, auto, auto),");

    await userEvent.click(within(builder).getByRole("button", { name: "Align year right" }));
    expect(text(view)).not.toContain("align:");
  });

  it("with many columns, finds them by name", async () => {
    vi.mocked(api.readTableData).mockResolvedValue(encodeTable([[...HEADER, "a1", "a2", "b1"], HEADER.concat("1", "2", "3").map(() => "x")]));
    const { builder } = await openPart("Columns");

    await userEvent.type(await within(builder).findByRole("searchbox", { name: "Find a column" }), "a");

    expect(within(builder).getAllByRole("checkbox").map((box) => box.getAttribute("aria-label"))).toEqual([
      "year",
      "speakers",
      "a1",
      "a2",
    ]);
  });

  it("a column can be shown under a name of its own (the file keeps its name, said beside it)", async () => {
    const { view, builder } = await openPart("Columns");

    const alias = await within(builder).findByRole("textbox", { name: "Show title as" });
    expect(alias).toHaveValue("");
    expect(alias).toHaveAttribute("placeholder", "Show as…");
    await userEvent.type(alias, "Talk");

    expect(text(view)).toContain('table.header("id", "conference", "year", "kind", "Talk", "speakers"),');
    const row = alias.closest("li")!;
    expect(within(row).getByText("title")).toBeInTheDocument();

    await userEvent.clear(alias);
    expect(text(view)).toContain('table.header(..shown),');
  });

  it("sorts, by number for a column of numbers", async () => {
    const { view, builder } = await openPart("Sort");

    await userEvent.selectOptions(await within(builder).findByRole("combobox", { name: "Sort by" }), "year");
    await userEvent.selectOptions(within(builder).getByRole("combobox", { name: "Order" }), "Largest first");

    expect(text(view)).toContain('#let picked = talks.sorted(key: row => float(row.at("year"))).rev()\n');
  });

  it("filters the rows", async () => {
    const { view, builder } = await openPart("Filter");

    await userEvent.click(await within(builder).findByRole("button", { name: "Add filter" }));
    await userEvent.selectOptions(within(builder).getByRole("combobox", { name: "Filter column" }), "conference");
    await userEvent.selectOptions(within(builder).getByRole("combobox", { name: "Condition" }), "contains");
    await userEvent.type(within(builder).getByRole("textbox", { name: "Value" }), "Py");

    expect(text(view)).toContain('#let picked = talks.filter(row => row.at("conference").contains("Py"))\n');
  });

  it("shows the first rows only", async () => {
    const { view, builder } = await openPart("Rows");

    await userEvent.click(await within(builder).findByRole("button", { name: "Add rows" }));

    expect(within(builder).getByRole("combobox", { name: "Which rows" })).toHaveValue("first");
    expect(text(view)).toContain("..talks.slice(0, calc.min(10, talks.len())).map(");
  });

  it("or the last rows", async () => {
    const { view, builder } = await openPart("Rows");

    await userEvent.click(await within(builder).findByRole("button", { name: "Add rows" }));
    await userEvent.selectOptions(within(builder).getByRole("combobox", { name: "Which rows" }), "Last");

    expect(text(view)).toContain("..talks.slice(calc.max(0, talks.len() - 10)).map(");
  });

  it("or rows from several parts, AND-ed: the first, the last and a range", async () => {
    const { view, builder } = await openPart("Rows");

    await userEvent.click(await within(builder).findByRole("button", { name: "Add rows" }));
    await userEvent.click(within(builder).getByRole("button", { name: "Add rows" }));
    await userEvent.click(within(builder).getByRole("button", { name: "Add rows" }));
    const which = within(builder).getAllByRole("combobox", { name: "Which rows" });
    await userEvent.selectOptions(which[2], "Range");
    const counts = within(builder).getAllByRole("spinbutton", { name: "How many rows" });
    await userEvent.clear(counts[0]);
    await userEvent.type(counts[0], "5");

    // (Each part's line starts saying it's shown too: "Show", then "and".)
    expect(within(builder).getAllByText(/^(Show|and)$/).map((word) => word.textContent)).toEqual(["Show", "and", "and"]);
    expect(text(view)).toContain("#let kept = range(talks.len()).filter(i => i < 5 or i >= talks.len() - 10 or (i >= 0 and i < 10))\n");

    await userEvent.click(within(builder).getAllByRole("button", { name: "Remove rows" })[2]);
    await userEvent.click(within(builder).getAllByRole("button", { name: "Remove rows" })[1]);
    expect(text(view)).not.toContain("#let kept");
    expect(text(view)).toContain("..talks.slice(0, calc.min(5, talks.len())).map(");
  });

  it("gives it a caption of its own", async () => {
    const { view, builder } = await openPart("Caption");

    expect(within(builder).getByRole("radio", { name: "Default" })).toBeChecked();
    await userEvent.click(await within(builder).findByRole("radio", { name: "Custom" }));
    await userEvent.type(within(builder).getByRole("textbox", { name: "Caption" }), "Talks");

    expect(text(view)).toContain("caption: [Talks],");
  });

  it("sets its style", async () => {
    const { view, builder } = await openPart("Style");

    await userEvent.selectOptions(await within(builder).findByRole("combobox", { name: "Lines" }), "Academic");
    await userEvent.selectOptions(within(builder).getByRole("combobox", { name: "Shading" }), "Striped rows");

    expect(text(view)).toContain("stroke: none,");
    expect(text(view)).toContain("fill: (x, y) => if y > 0 and calc.even(y) { luma(245) },");
  });

  it("shading both its stripes and its header sets both", async () => {
    const { view, builder } = await openPart("Style");

    await userEvent.selectOptions(await within(builder).findByRole("combobox", { name: "Shading" }), "Both");

    expect(text(view)).toContain("fill: (x, y) => if y == 0 { luma(235) } else if calc.even(y) { luma(245) },");
  });

  it("its code changed by hand has no builder", async () => {
    notes["Paper.typ"] = `Intro.\n${BUILT.replace("..talks.map(", "..talks.rev().map(")}\nAfter.`;
    const { editor } = await openNote();

    await within(editor).findByRole("img", { name: "Figure" });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.queryByRole("button", { name: "Table options" })).not.toBeInTheDocument();
  });
});

describe("Changing a table's code", () => {
  it("changes only what's different, so the note around it (and where it's scrolled to) stays put", () => {
    const before = 'A\n#let shown = ("a", "b")\n#table(\n  columns: 2,\n)\nB';
    const after = 'A\n#let shown = ("a", "b", "c")\n#table(\n  columns: 2,\n)\nB';

    expect(smallestChange(before, after.slice(2, -2), 2, before.length - 2)).toEqual({ from: before.indexOf(")"), to: before.indexOf(")"), insert: ', "c"' });
    expect(smallestChange(before, before.slice(2, -2), 2, before.length - 2)).toBeNull();
  });
});
