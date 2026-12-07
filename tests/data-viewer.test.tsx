// The data viewer: a CSV, TSV, JSON, YAML, TOML or XML file opens in a tab of its own, showing it
// as a note would get it (read by Typst, see src-tauri/tests/data_viewer.rs): a CSV file as a
// table (all its rows, only those in view drawn, so a big file stays quick), the others as a tree. "Show as Text" edits the file itself. "Use in a Note" copies the
// code that reads it, and dropping it on a Typst note writes that code there.

import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { dropCode, readCode, variableFor } from "../src/editor/dataCode";
import { DRAGGED_PATH } from "../src/explorer/FileTree";
import { tabFor } from "../src/workspace/layout";
import { decodeTable } from "../src/workspace/tableData";
import { file, filesChangedOnDisk, folder, setUpFakeBackend } from "./support/fake-backend";
import { encodeTable } from "./support/table-bytes";

vi.mock("../src/api");

const str = (value: string): api.DataValue => ({ type: "string", value });
const list = (items: api.DataValue[], total = items.length): api.DataValue => ({ type: "array", items, total });

const RESULTS = [
  ["Model", "Year"],
  ["Transformer", "2017"],
  ["BERT", "2018"],
];
const CONFIG: api.DataValue = {
  type: "dictionary",
  entries: [
    ["title", str("Notes")],
    ["year", { type: "integer", value: 2024 }],
    ["draft", { type: "boolean", value: false }],
    ["authors", list([{ type: "dictionary", entries: [["name", str("Ada")]] }, { type: "dictionary", entries: [["name", str("Alan")]] }])],
  ],
};

let files: Record<string, string>;
let data: Record<string, api.DataValue>;
/** CSV files' rows (or why Typst can't read them). */
let tables: Record<string, string[][] | string>;
/** When files were last changed (the explorer's list says). */
let modified: Record<string, number>;

const listed = () => [
  folder("data", [file("data/Analysis.typ"), file("data/config.json"), { ...file("data/results.csv"), modified: modified["data/results.csv"] }]),
  file("Paper.typ"),
  file("Todo.md"),
];

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  files = {
    "data/results.csv": "Model,Year\nTransformer,2017\nBERT,2018\n",
    "data/config.json": '{"title": "Notes"}',
    "data/Analysis.typ": "Intro.",
    "Paper.typ": "Intro.",
    "Todo.md": "Intro.",
  };
  data = { "data/config.json": CONFIG };
  tables = { "data/results.csv": RESULTS };
  modified = { "data/results.csv": 1000 };
  vi.mocked(api.listFiles).mockImplementation(async () => listed());
  vi.mocked(api.readNote).mockImplementation(async (path) => files[path]);
  vi.mocked(api.readData).mockImplementation(async (path) => {
    if (!data[path]) throw "Failed to parse JSON (expected value at 1:1).";
    return data[path];
  });
  vi.mocked(api.readTableData).mockImplementation(async (path) => {
    const rows = tables[path];
    if (typeof rows === "string" || !rows) throw rows ?? "Not found.";
    return encodeTable(rows);
  });
});

const explorer = () => within(screen.getByLabelText("File explorer", { selector: "aside" }));

async function openFile(name: string, inData = true) {
  render(<App />);
  if (inData) await userEvent.click(await screen.findByRole("button", { name: "data" }));
  await userEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("tabpanel", { name });
}

describe("Which files open in the data viewer", () => {
  it("CSV, TSV, JSON, YAML, TOML and XML files, whatever the case of their extension", () => {
    for (const path of ["a.csv", "a.TSV", "a.json", "a.yaml", "a.yml", "a.toml", "a.xml"]) {
      expect(tabFor(path)).toEqual({ kind: "data", path });
    }
    expect(tabFor("a.typ").kind).toBe("note");
  });
});

describe("A CSV file", () => {
  it("opens as a table of what Typst reads, not as a note", async () => {
    const panel = await openFile("results.csv");

    const table = await within(panel).findByRole("table");
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Model", "Year"]);
    expect(within(table).getAllByRole("row").slice(1).map((row) => row.textContent)).toEqual(["1Transformer2017", "2BERT2018"]);
    expect(api.readTableData).toHaveBeenCalledWith("data/results.csv");
    expect(within(panel).queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("says how many rows and columns it has, its first row included", async () => {
    const panel = await openFile("results.csv");

    expect(await within(panel).findByText("3 rows × 2 columns")).toBeInTheDocument();
  });

  it("is read again when it changes (edited elsewhere), and not when other files do", async () => {
    const panel = await openFile("results.csv");
    await within(panel).findByRole("table");
    vi.mocked(api.readTableData).mockClear();

    await filesChangedOnDisk();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.readTableData).not.toHaveBeenCalled();

    tables["data/results.csv"] = [["Model"], ["GPT"]];
    modified["data/results.csv"] = 2000;
    await filesChangedOnDisk();

    expect(await within(panel).findByText("GPT")).toBeInTheDocument();
  });

  it("a CSV file Typst can't read says why", async () => {
    tables["data/results.csv"] = "CSV file has a different number of columns in row 2.";
    const panel = await openFile("results.csv");

    expect(await within(panel).findByRole("alert")).toHaveTextContent("CSV file has a different number of columns in row 2.");
  });
});

describe("A big CSV file", () => {
  const BIG = [["n", "square"], ...Array.from({ length: 100_000 }, (_, i) => [String(i + 1), String((i + 1) ** 2)])];
  /** The pane's size (the test window has none). */
  function sized(element: HTMLElement, width: number, height: number) {
    Object.defineProperty(element, "clientWidth", { configurable: true, value: width });
    Object.defineProperty(element, "clientHeight", { configurable: true, value: height });
  }

  it("has every row, but only those in view are drawn", async () => {
    tables["data/results.csv"] = BIG;
    const panel = await openFile("results.csv");
    const table = await within(panel).findByRole("table");

    expect(table).toHaveAttribute("aria-rowcount", "100001");
    expect(within(panel).getByText("100,001 rows × 2 columns")).toBeInTheDocument();
    expect(within(table).getAllByRole("row").length).toBeLessThan(100);
  });

  it("scrolling draws the rows come to, to the very last", async () => {
    tables["data/results.csv"] = BIG;
    const panel = await openFile("results.csv");
    const table = await within(panel).findByRole("table");
    sized(table, 800, 600);

    // (Scrolled to the end: the test window has no layout, so as far as can be.)
    Object.defineProperty(table, "scrollTop", { configurable: true, value: 1e9 });
    fireEvent.scroll(table);

    expect(await within(table).findByRole("button", { name: "Options for row 100000" })).toBeInTheDocument();
    expect(within(table).queryByRole("button", { name: "Options for row 1" })).not.toBeInTheDocument();
  });

  it("the selected cell is kept in view as the keys move it, to the very last row", async () => {
    tables["data/results.csv"] = BIG;
    const panel = await openFile("results.csv");
    const table = await within(panel).findByRole("table");
    sized(table, 800, 600);
    table.focus();

    await userEvent.keyboard("{ArrowDown}{PageDown}");
    // (A pane's worth of rows further.)
    expect(Number(table.querySelector("[role=cell][aria-selected=true]")?.textContent)).toBeGreaterThan(15);

    await userEvent.keyboard("{Meta>}{ArrowDown}{/Meta}");
    expect(table.querySelector("[role=cell][aria-selected=true]")).toHaveTextContent("100000");
    expect(within(table).getByRole("button", { name: "Options for row 100000" })).toBeInTheDocument();
    expect(table.scrollTop).toBeGreaterThan(2_000_000);
  });

  it("sorting it sorts every row, not only those drawn", async () => {
    tables["data/results.csv"] = BIG;
    const panel = await openFile("results.csv");
    const table = await within(panel).findByRole("table");

    await userEvent.click(within(table).getByRole("button", { name: "n" }));
    await userEvent.click(within(table).getByRole("button", { name: "n" }));

    expect(within(table).getAllByRole("rowheader")[0]).toHaveTextContent("100000");
  });

  it("a file with many columns draws only the columns in view too, and scrolling sideways draws the others", async () => {
    const header = Array.from({ length: 300 }, (_, i) => `c${i + 1}`);
    tables["data/results.csv"] = [header, header.map((name) => name.toUpperCase())];
    const panel = await openFile("results.csv");
    const table = await within(panel).findByRole("table");
    sized(table, 800, 600);

    expect(within(table).getAllByRole("columnheader").length).toBeLessThan(60);
    expect(within(table).queryByText("C300")).not.toBeInTheDocument();

    Object.defineProperty(table, "scrollLeft", { configurable: true, value: 1e9 });
    fireEvent.scroll(table);

    expect(await within(table).findByText("C300")).toBeInTheDocument();
    expect(table).toHaveAttribute("aria-colcount", "300");
  });
});

describe("The rows' bytes", () => {
  it("are read back into the same cells, whatever letters they have", () => {
    const rows = [["Name", "Note"], ["é", "😀 line\nbreak"], ["", ""], ["short"]];

    const table = decodeTable(encodeTable(rows));

    expect([table.rows, table.columns]).toEqual([4, 2]);
    expect(rows.map((row, r) => row.map((_, c) => table.cell(r, c)))).toEqual(rows);
    expect(table.cell(3, 1)).toBe("");
  });
});

describe("Other data files", () => {
  it("open as a tree: each key with its value, and what kind of value it is", async () => {
    const panel = await openFile("config.json");

    const tree = await within(panel).findByRole("tree");
    const title = within(tree).getByRole("treeitem", { name: /^title/ });
    expect(title).toHaveTextContent("title");
    expect(title).toHaveTextContent("“Notes”");
    expect(title).toHaveTextContent("string");
    expect(within(tree).getByRole("treeitem", { name: /^year/ })).toHaveTextContent("2024integer");
    expect(within(tree).getByRole("treeitem", { name: /^draft/ })).toHaveTextContent("falseboolean");
    expect(within(tree).getByRole("treeitem", { name: /^authors/ })).toHaveTextContent("array · 2");
  });

  it("lists and dictionaries inside open when clicked", async () => {
    const panel = await openFile("config.json");
    const authors = within(await within(panel).findByRole("tree")).getByRole("treeitem", { name: /^authors/ });
    expect(authors).toHaveAttribute("aria-expanded", "false");
    expect(within(panel).queryByText("“Ada”")).not.toBeInTheDocument();

    await userEvent.click(within(authors).getAllByRole("button")[0]);
    await userEvent.click(within(authors).getAllByRole("treeitem")[0].querySelector("button")!);

    expect(authors).toHaveAttribute("aria-expanded", "true");
    expect(within(panel).getByText("“Ada”")).toBeInTheDocument();
  });

  /** So it's known how to use a value in a note. */
  it("each value says the code that gets it", async () => {
    const panel = await openFile("config.json");
    const authors = within(await within(panel).findByRole("tree")).getByRole("treeitem", { name: /^authors/ });

    await userEvent.click(within(authors).getAllByRole("button")[0]);

    expect(within(authors).getAllByRole("treeitem")[0]).toHaveAttribute("title", "config.authors.at(0)");
    expect(authors).toHaveAttribute("title", "config.authors");
  });

  it("a file Typst can't read says why, and can still be shown as text to fix it", async () => {
    files["data/config.json"] = '{"title": ';
    delete data["data/config.json"];
    const panel = await openFile("config.json");

    expect(await within(panel).findByRole("alert")).toHaveTextContent("Failed to parse JSON (expected value at 1:1).");
    await userEvent.click(within(panel).getByRole("button", { name: "Show as Text" }));
    expect(await within(panel).findByRole("textbox", { name: "config.json" })).toHaveTextContent('{"title":');
  });
});

describe("Show as Text", () => {
  it("shows the file as it's written, to edit", async () => {
    const panel = await openFile("results.csv");
    await within(panel).findByRole("table");

    await userEvent.click(within(panel).getByRole("button", { name: "Show as Text" }));

    const editor = await within(panel).findByRole("textbox", { name: "results.csv" });
    expect(EditorView.findFromDOM(editor)!.state.doc.toString()).toBe(files["data/results.csv"]);
    expect(within(panel).getByRole("button", { name: "Show as Text" })).toHaveAttribute("aria-pressed", "true");
  });

  it("what's typed is saved, as typed, and nothing else is done to it", async () => {
    const panel = await openFile("results.csv");
    await userEvent.click(await within(panel).findByRole("button", { name: "Show as Text" }));
    const editor = await within(panel).findByRole("textbox", { name: "results.csv" });
    const view = EditorView.findFromDOM(editor)!;
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    });

    await userEvent.keyboard("GPT,2020\n");

    await vi.waitFor(() => expect(api.saveNote).toHaveBeenCalledWith("data/results.csv", `${files["data/results.csv"]}GPT,2020\n`));
    // (It's not a Typst note: no suggestions or checks.)
    expect(api.completeTypst).not.toHaveBeenCalled();
    expect(api.checkNote).not.toHaveBeenCalled();
  });

  it("switching back shows the file read again, with the changes", async () => {
    const panel = await openFile("results.csv");
    await userEvent.click(await within(panel).findByRole("button", { name: "Show as Text" }));
    await within(panel).findByRole("textbox", { name: "results.csv" });
    tables["data/results.csv"] = [["Model"], ["GPT"]];

    await userEvent.click(within(panel).getByRole("button", { name: "Show as Text" }));

    expect(await within(panel).findByText("GPT")).toBeInTheDocument();
  });
});

describe("Use in a Note", () => {
  beforeEach(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });
  });

  it("copies the code reading the file, its path from the top of the workspace, and says so", async () => {
    const panel = await openFile("results.csv");

    await userEvent.click(await within(panel).findByRole("button", { name: "Use in a Note" }));

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('#let results = csv("/data/results.csv")');
    expect(await screen.findByText("Code copied: paste it in a Typst note")).toBeInTheDocument();
  });

  it("pasted in a Typst note, the path starts from the note's folder", async () => {
    const panel = await openFile("results.csv");
    await userEvent.click(await within(panel).findByRole("button", { name: "Use in a Note" }));
    await userEvent.click(explorer().getByRole("button", { name: "Paper.typ" }));
    const editor = await screen.findByRole("textbox", { name: "Paper.typ" });
    const view = EditorView.findFromDOM(editor)!;
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    });

    fireEvent.paste(editor, { clipboardData: { getData: () => '#let results = csv("/data/results.csv")' } });

    expect(view.state.doc.toString()).toBe('Intro.#let results = csv("data/results.csv")');
  });
});

describe("Dropping a data file on a Typst note", () => {
  async function dropOnNote(note: string, dragged: string) {
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "data" }));
    await userEvent.click(explorer().getByRole("button", { name: note.split("/").pop()! }));
    const editor = await screen.findByRole("textbox", { name: note.split("/").pop()! });
    const view = EditorView.findFromDOM(editor)!;
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    });
    fireEvent.dragStart(explorer().getByText(dragged.split("/").pop()!));
    const transfer: Record<string, string> = { [DRAGGED_PATH]: JSON.stringify([dragged]), "text/plain": dragged };
    const dataTransfer = { types: Object.keys(transfer), getData: (type: string) => transfer[type] ?? "", dropEffect: "copy" };
    fireEvent.dragOver(editor, { dataTransfer });
    fireEvent.drop(editor, { dataTransfer });
    // (The browser ends the drag where it started.)
    fireEvent.dragEnd(explorer().getByText(dragged.split("/").pop()!));
    return view;
  }

  it("a CSV file: the code reading it and a table showing it, on lines of their own, instead of opening it", async () => {
    const view = await dropOnNote("Paper.typ", "data/results.csv");

    // (Once its columns are read.)
    await vi.waitFor(() =>
      expect(view.state.doc.toString()).toBe(`Intro.\n${dropCode("data/results.csv", "Paper.typ", { header: ["Model", "Year"], rows: 2 })}\n`),
    );
    expect(screen.queryByRole("tab", { name: "results.csv" })).not.toBeInTheDocument();
  });

  it("another data file: the code reading it", async () => {
    const view = await dropOnNote("data/Analysis.typ", "data/config.json");

    expect(view.state.doc.toString()).toBe('Intro.\n#let config = json("config.json")\n');
  });
});

describe("The code that reads a data file", () => {
  it("is named after the file", () => {
    expect(variableFor("data/results.csv")).toBe("results");
    expect(variableFor("Résumé.yaml")).toBe("Résumé");
    expect(variableFor("my results (final).csv")).toBe("my-results-final");
  });

  it("a name that can't be a variable gets one that can", () => {
    expect(variableFor("2024.csv")).toBe("data-2024");
    expect(variableFor("import.json")).toBe("import-data");
    expect(variableFor("---.toml")).toBe("data");
  });

  it("uses the function for its format, with tabs for a TSV file", () => {
    expect(readCode("a.json", "N.typ")).toBe('#let a = json("a.json")');
    expect(readCode("a.yml", "N.typ")).toBe('#let a = yaml("a.yml")');
    expect(readCode("a.tsv", "N.typ")).toBe('#let a = csv("a.tsv", delimiter: "\\t")');
    expect(readCode("x/a.xml", "y/N.typ")).toBe('#let a = xml("../x/a.xml")');
    expect(readCode("x/a.toml", null)).toBe('#let a = toml("/x/a.toml")');
  });

  it("quotes in a file's name stay inside its path", () => {
    expect(readCode('say "hi".csv', "N.typ")).toBe('#let say-hi = csv("say \\"hi\\".csv")');
  });

  // (Written by the table builder, so it can be changed with it: see tests/table-builder.test.ts.)
  it("a CSV file dropped gets a table too: its first 10 rows and its first 6 columns, by name, and a caption saying what's left out", () => {
    const header = ["id", "conference", "year", "kind", "title", "speakers", "recorded"];

    expect(dropCode("talks.csv", "N.typ", { header, rows: 4090 })).toBe(
      '#let talks = csv("talks.csv", row-type: dictionary)\n' +
        '#let shown = ("id", "conference", "year", "kind", "title", "speakers")\n' +
        "#figure(\n  table(\n    columns: shown.len(),\n    table.header(..shown),\n    ..talks.slice(0, calc.min(10, talks.len())).map(row => shown.map(name => row.at(name))).flatten(),\n  ),\n" +
        "  caption: [First #calc.min(10, talks.len()) of #talks.len() rows, #shown.len() of #talks.first().len() columns],\n)",
    );
  });

  it("the caption says only what's left out: rows, or columns", () => {
    expect(dropCode("a.csv", "N.typ", { header: ["x", "y"], rows: 50 })).toContain("  caption: [First #calc.min(10, a.len()) of #a.len() rows],\n)");
    expect(dropCode("a.csv", "N.typ", { header: "abcdefgh".split(""), rows: 3 })).toContain("  caption: [#shown.len() of #a.first().len() columns],\n)");
  });

  it("a small CSV file's table shows it whole", () => {
    expect(dropCode("results.csv", "N.typ", { header: ["Model", "Year"], rows: 2 })).toBe(
      '#let results = csv("results.csv", row-type: dictionary)\n' +
        '#let shown = ("Model", "Year")\n' +
        "#table(\n  columns: shown.len(),\n  table.header(..shown),\n  ..results.map(row => shown.map(name => row.at(name))).flatten(),\n)",
    );
  });

  it("one column is still a list of names, and a name's quotes stay inside it", () => {
    expect(dropCode("a.csv", "N.typ", { header: ['say "hi"'], rows: 1 })).toContain('#let shown = ("say \\"hi\\"",)\n');
  });

  it("a TSV file is read with tabs, its rows by name too", () => {
    expect(dropCode("a.tsv", "N.typ", { header: ["x"], rows: 1 })).toContain('#let a = csv("a.tsv", delimiter: "\\t", row-type: dictionary)\n');
  });

  it("a file whose columns aren't known: at most its first 6 columns and first 10 rows, the caption counting them", () => {
    expect(dropCode("results.csv", "N.typ", null)).toBe(
      '#let results = csv("results.csv", row-type: dictionary)\n' +
        "#let shown = results.first().keys().slice(0, calc.min(6, results.first().len()))\n" +
        "#figure(\n  table(\n    columns: shown.len(),\n    table.header(..shown),\n    ..results.slice(0, calc.min(10, results.len())).map(row => shown.map(name => row.at(name))).flatten(),\n  ),\n" +
        "  caption: [First #calc.min(10, results.len()) of #results.len() rows, #shown.len() of #results.first().len() columns],\n)",
    );
  });
});

describe("Arranging a CSV file's table (only the view: the file isn't changed, and nothing is kept)", () => {
  const PAPERS = [
    ["Model", "Year", "Notes"],
    ["Transformer", "2017", "Attention is all you need, and a long note that goes on and on"],
    ["BERT", "2018", ""],
    ["GPT", "9", "Small"],
    ["T5", "", "Text to text"],
  ];

  beforeEach(() => {
    tables["data/results.csv"] = PAPERS;
  });

  async function openTable() {
    const panel = await openFile("results.csv");
    return { panel, table: await within(panel).findByRole("table") };
  }

  const headers = (table: HTMLElement) =>
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.getAttribute("data-column-name"));
  /** Each row's first cell (its model), pinned rows first. */
  const models = (table: HTMLElement) =>
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("[role=cell]")?.textContent);
  const columnCells = (table: HTMLElement, name: string) => [...table.querySelectorAll(`[role=cell][data-column-name="${name}"]`)];

  async function columnMenu(table: HTMLElement, name: string, item: string) {
    await userEvent.click(within(table).getByRole("button", { name: `Options for “${name}”` }));
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: item }));
  }

  describe("sorting", () => {
    it("clicking a column's name sorts by it, numbers by their value and empty cells last; again, the other way; again, back to the file's order", async () => {
      const { table } = await openTable();
      const year = () => within(table).getByRole("columnheader", { name: /Year/ });

      await userEvent.click(within(table).getByRole("button", { name: "Year" }));
      expect(models(table)).toEqual(["GPT", "Transformer", "BERT", "T5"]);
      expect(year()).toHaveAttribute("aria-sort", "ascending");

      await userEvent.click(within(table).getByRole("button", { name: "Year" }));
      expect(models(table)).toEqual(["BERT", "Transformer", "GPT", "T5"]);
      expect(year()).toHaveAttribute("aria-sort", "descending");

      await userEvent.click(within(table).getByRole("button", { name: "Year" }));
      expect(models(table)).toEqual(["Transformer", "BERT", "GPT", "T5"]);
      expect(year()).not.toHaveAttribute("aria-sort");
    });

    it("text sorts alphabetically, from the column's menu too", async () => {
      const { table } = await openTable();

      await columnMenu(table, "Model", "Sort Z to A");
      expect(models(table)).toEqual(["Transformer", "T5", "GPT", "BERT"]);

      await columnMenu(table, "Model", "Don’t Sort");
      expect(models(table)).toEqual(["Transformer", "BERT", "GPT", "T5"]);
    });
  });

  describe("wrapping", () => {
    it("cells are on one line at first, their whole text shown on hover", async () => {
      const { table } = await openTable();

      const note = columnCells(table, "Notes")[0];
      expect(note).not.toHaveAttribute("data-wrapped");
      expect(note).toHaveAttribute("title", "Attention is all you need, and a long note that goes on and on");
    });

    it("a column's text can be wrapped, and unwrapped again, without the others", async () => {
      const { table } = await openTable();

      await columnMenu(table, "Notes", "Wrap Text");

      expect(columnCells(table, "Notes").every((cell) => cell.getAttribute("data-wrapped") === "true")).toBe(true);
      expect(columnCells(table, "Model").some((cell) => cell.hasAttribute("data-wrapped"))).toBe(false);

      await columnMenu(table, "Notes", "Unwrap Text");
      expect(columnCells(table, "Notes").some((cell) => cell.hasAttribute("data-wrapped"))).toBe(false);
    });
  });

  describe("moving columns", () => {
    it("a column moves left or right from its menu (not past the ends)", async () => {
      const { table } = await openTable();

      await columnMenu(table, "Notes", "Move Left");
      expect(headers(table)).toEqual(["Model", "Notes", "Year"]);
      expect(models(table)[0]).toBe("Transformer");
      expect(columnCells(table, "Notes")[0].previousElementSibling).toHaveAttribute("data-column-name", "Model");

      await userEvent.click(within(table).getByRole("button", { name: "Options for “Model”" }));
      expect(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Move Left" })).toBeDisabled();
    });

    /** Dragged by its header: it follows the pointer sideways only, and lands where it's let go. */
    function dragHeader(from: HTMLElement, onto: HTMLElement, { x = 200, y = 300 } = {}) {
      fireEvent.pointerDown(from, { clientX: 0, clientY: 0, button: 0, pointerId: 1 });
      fireEvent.pointerMove(onto, { clientX: x, clientY: y, pointerId: 1 });
      return () => fireEvent.pointerUp(onto, { clientX: x, clientY: y, pointerId: 1 });
    }
    const header = (table: HTMLElement, name: string) => within(table).getByRole("columnheader", { name: new RegExp(name) });

    it("a column dragged onto another goes there", async () => {
      const { table } = await openTable();

      dragHeader(header(table, "Notes"), header(table, "Model"))();

      expect(headers(table)).toEqual(["Notes", "Model", "Year"]);
    });

    it("a dragged column follows the pointer sideways only, and its sorting isn't changed by letting go", async () => {
      const { table } = await openTable();
      const notes = header(table, "Notes");

      const letGo = dragHeader(notes, header(table, "Model"), { x: 200, y: 300 });

      expect(notes).toHaveAttribute("data-moving", "true");
      expect(notes.style.transform).toBe("translateX(200px)");
      letGo();
      expect(header(table, "Notes")).not.toHaveAttribute("data-moving");
      expect(header(table, "Notes").style.transform).toBe("");
      expect(header(table, "Notes")).not.toHaveAttribute("aria-sort");
    });

    it("a header pressed and barely moved is a click: it sorts, nothing moves", async () => {
      const { table } = await openTable();
      const model = within(table).getByRole("button", { name: "Model" });

      fireEvent.pointerDown(model, { clientX: 0, clientY: 0, button: 0, pointerId: 1 });
      fireEvent.pointerMove(model, { clientX: 2, clientY: 1, pointerId: 1 });
      fireEvent.pointerUp(model, { clientX: 2, clientY: 1, pointerId: 1 });
      await userEvent.click(model);

      expect(headers(table)).toEqual(["Model", "Year", "Notes"]);
      expect(header(table, "Model")).toHaveAttribute("aria-sort", "ascending");
    });

    it("dragging a column's edge resizes it, never moves it", async () => {
      const { table } = await openTable();
      const handle = within(table).getByRole("separator", { name: "Resize “Notes”" });

      expect(header(table, "Notes")).not.toHaveAttribute("draggable");
      fireEvent.pointerDown(handle, { clientX: 0, clientY: 0, button: 0, pointerId: 1 });
      fireEvent.pointerMove(header(table, "Model"), { clientX: 200, clientY: 0, pointerId: 1 });
      fireEvent.pointerUp(header(table, "Model"), { clientX: 200, clientY: 0, pointerId: 1 });

      expect(headers(table)).toEqual(["Model", "Year", "Notes"]);
      expect(header(table, "Notes")).not.toHaveAttribute("data-moving");
    });
  });

  describe("pinning", () => {
    it("a pinned column goes first and stays put; unpinned, it's back after the pinned ones", async () => {
      const { table } = await openTable();

      await columnMenu(table, "Year", "Pin Column");
      expect(headers(table)).toEqual(["Year", "Model", "Notes"]);
      expect(within(table).getByRole("columnheader", { name: /Year/ })).toHaveAttribute("data-pinned", "true");
      // (Others can't move in front of it.)
      await userEvent.click(within(table).getByRole("button", { name: "Options for “Model”" }));
      expect(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Move Left" })).toBeDisabled();
      await userEvent.keyboard("{Escape}");

      await columnMenu(table, "Year", "Unpin Column");
      expect(within(table).getByRole("columnheader", { name: /Year/ })).not.toHaveAttribute("data-pinned");
    });

    it("a pinned row stays at the top, under the header, however the table is sorted", async () => {
      const { table } = await openTable();

      await userEvent.click(within(table).getByRole("button", { name: "Options for row 3" }));
      await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Pin Row" }));
      expect(models(table)).toEqual(["GPT", "Transformer", "BERT", "T5"]);

      await userEvent.click(within(table).getByRole("button", { name: "Model" }));
      expect(models(table)).toEqual(["GPT", "BERT", "T5", "Transformer"]);
      expect(within(table).getAllByRole("row")[1]).toHaveAttribute("data-pinned", "true");

      await userEvent.click(within(table).getByRole("button", { name: "Options for row 3" }));
      await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Unpin Row" }));
      expect(models(table)).toEqual(["BERT", "GPT", "T5", "Transformer"]);
    });

    it("rows are numbered as Typst counts them (the header is 0), whatever the order", async () => {
      const { table } = await openTable();

      await userEvent.click(within(table).getByRole("button", { name: "Year" }));

      expect(within(table).getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual(["3", "1", "2", "4"]);
      expect(within(table).getAllByRole("rowheader")[0]).toHaveAttribute("title", "results.at(3)");
    });
  });

  describe("resizing columns", () => {
    function drag(handle: HTMLElement, from: number, to: number) {
      fireEvent.pointerDown(handle, { clientX: from, pointerId: 1 });
      fireEvent.pointerMove(handle, { clientX: to, pointerId: 1 });
      fireEvent.pointerUp(handle, { clientX: to, pointerId: 1 });
    }
    const px = (width: string) => Number(width.replace("px", ""));

    it("dragging a column's edge makes it wider or narrower, its cells too (not narrower than a little)", async () => {
      const { table } = await openTable();
      const notes = () => within(table).getByRole("columnheader", { name: /Notes/ });
      const handle = within(table).getByRole("separator", { name: "Resize “Notes”" });
      const before = px(notes().style.width);

      drag(handle, 100, 260);

      expect(px(notes().style.width)).toBe(before + 160);
      expect((columnCells(table, "Notes")[0] as HTMLElement).style.width).toBe(notes().style.width);

      drag(handle, 260, -2000);

      expect(notes().style.width).toBe("48px");
    });

    it("double-clicking the edge gives the column the width it had at first", async () => {
      const { table } = await openTable();
      const notes = () => within(table).getByRole("columnheader", { name: /Notes/ });
      const handle = within(table).getByRole("separator", { name: "Resize “Notes”" });
      const before = notes().style.width;
      drag(handle, 100, 260);

      fireEvent.doubleClick(handle);

      expect(notes().style.width).toBe(before);
    });

    /** At first each column is as wide as its text needs, within limits, so the table can be drawn quickly. */
    it("at first, a column with longer text is wider", async () => {
      const { table } = await openTable();
      const width = (name: string) => px(within(table).getByRole("columnheader", { name: new RegExp(name) }).style.width);

      expect(width("Notes")).toBeGreaterThan(width("Year"));
    });
  });

  describe("moving around with the keyboard", () => {
    /** The selected cell's text. */
    const selected = (table: HTMLElement) => {
      const cell = table.querySelector<HTMLElement>("[role=cell][aria-selected=true]");
      if (cell) expect(table).toHaveAttribute("aria-activedescendant", cell.id);
      return cell?.textContent;
    };
    const cellOf = (table: HTMLElement, text: string) => within(table).getByRole("cell", { name: text });

    it("once the table has the focus, the arrow keys move a selected cell from the first one, not past the edges", async () => {
      const { table } = await openTable();
      for (let i = 0; i < 40 && document.activeElement !== table; i++) await userEvent.tab();
      expect(table).toHaveFocus();
      expect(selected(table)).toBeUndefined();

      await userEvent.keyboard("{ArrowDown}");
      expect(selected(table)).toBe("Transformer");
      await userEvent.keyboard("{ArrowRight}");
      expect(selected(table)).toBe("2017");
      await userEvent.keyboard("{ArrowDown}");
      expect(selected(table)).toBe("2018");
      await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
      expect(selected(table)).toBe("BERT");
      await userEvent.keyboard("{ArrowUp}{ArrowUp}");
      expect(selected(table)).toBe("Transformer");
    });

    it("a clicked cell is selected, and the keys go on from it", async () => {
      const { table } = await openTable();

      await userEvent.click(cellOf(table, "GPT"));
      expect(selected(table)).toBe("GPT");
      expect(table).toHaveFocus();

      await userEvent.keyboard("{ArrowRight}");
      expect(selected(table)).toBe("9");
    });

    it("they follow the table as it's shown: sorted, columns moved", async () => {
      const { table } = await openTable();
      await userEvent.click(within(table).getByRole("button", { name: "Model" }));
      await columnMenu(table, "Notes", "Move Left");

      await userEvent.click(cellOf(table, "BERT"));
      await userEvent.keyboard("{ArrowDown}");
      expect(selected(table)).toBe("GPT");
      await userEvent.keyboard("{ArrowRight}");
      expect(selected(table)).toBe("Small");
    });

    it("Home and End go to the row's first and last cell, ⌘ with an arrow to the table's edges", async () => {
      const { table } = await openTable();
      await userEvent.click(cellOf(table, "GPT"));

      await userEvent.keyboard("{End}");
      expect(selected(table)).toBe("Small");
      await userEvent.keyboard("{Home}");
      expect(selected(table)).toBe("GPT");
      await userEvent.keyboard("{Meta>}{ArrowDown}{/Meta}");
      expect(selected(table)).toBe("T5");
      await userEvent.keyboard("{Meta>}{ArrowUp}{/Meta}");
      expect(selected(table)).toBe("Transformer");
      await userEvent.keyboard("{Meta>}{ArrowRight}{/Meta}");
      expect(selected(table)).toBe("Attention is all you need, and a long note that goes on and on");
    });
  });

  it("none of it changes the file, and it's kept while the file is shown as text", async () => {
    const { panel, table } = await openTable();
    await columnMenu(table, "Notes", "Move Left");
    await userEvent.click(within(table).getByRole("button", { name: "Year" }));

    await userEvent.click(within(panel).getByRole("button", { name: "Show as Text" }));
    await within(panel).findByRole("textbox", { name: "results.csv" });
    await userEvent.click(within(panel).getByRole("button", { name: "Show as Text" }));

    const again = await within(panel).findByRole("table");
    expect(headers(again)).toEqual(["Model", "Notes", "Year"]);
    expect(models(again)).toEqual(["GPT", "Transformer", "BERT", "T5"]);
    expect(api.saveNote).not.toHaveBeenCalled();
  });
});
