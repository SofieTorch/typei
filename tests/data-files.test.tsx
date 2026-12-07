// Data files (CSV, JSON, YAML…) and other Typst files used from a note, like `#csv("results.csv")`
// or `#import "macros.typ"`. What Typst can read, suggest and draw is specified in
// src-tauri/tests/data_files.rs; these tests are about the editor: it says which note it is (so
// paths start from the note's folder), gives a drawn block the `#let` and `#import` lines before
// it, draws again when files change, and the "/" menu makes a table from a CSV file.

import { EditorView } from "@codemirror/view";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { file, filesChangedOnDisk, folder, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");

const path = (label: string): api.TypstSuggestion => ({
  label: `"${label}"`,
  kind: "path",
  symbol: null,
  detail: null,
  insert: `"${label}"`,
  cursor: label.length + 2,
  selection: 0,
});

const DATA = '#let data = csv("results.csv")';
const TABLE = "#table(\n  columns: data.first().len(),\n  ..data.flatten(),\n)";

let notes: Record<string, string>;

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  notes = { "Papers/Results.typ": "", "Todo.md": "" };
  vi.mocked(api.listFiles).mockResolvedValue([folder("Papers", [file("Papers/Results.typ"), file("Papers/results.csv")]), file("Todo.md")]);
  vi.mocked(api.readNote).mockImplementation(async (path) => notes[path]);
});

async function openNote(name = "Results.typ") {
  render(<App />);
  if (name === "Results.typ") await userEvent.click(await screen.findByRole("button", { name: "Papers" }));
  await userEvent.click(await screen.findByRole("button", { name }));
  const editor = await screen.findByRole("textbox", { name });
  const view = EditorView.findFromDOM(editor)!;
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
  });
  return { editor, view };
}

const text = (view: EditorView) => view.state.doc.toString();
const offered = async () =>
  within(await screen.findByRole("listbox"))
    .getAllByRole("option")
    .map((option) => option.querySelector(".cm-completionLabel")?.textContent);
/** Right after the list opens, Enter is ignored for a moment so fast typing never picks by accident. */
const listReady = async () => {
  await screen.findByRole("listbox");
  await new Promise((resolve) => setTimeout(resolve, 100));
};

describe("Files suggested while writing", () => {
  it("Typst is asked for suggestions in this note, so it can suggest the workspace's files from its folder", async () => {
    vi.mocked(api.completeTypst).mockResolvedValue({ from: 5, items: [path("results.csv")] });
    await openNote();

    await userEvent.keyboard('#csv("');

    await vi.waitFor(() => expect(api.completeTypst).toHaveBeenCalledWith('#csv("")', 6, false, "Papers/Results.typ"));
    expect(await offered()).toEqual(["results.csv"]);
  });

  it("choosing one writes its path", async () => {
    vi.mocked(api.completeTypst).mockResolvedValue({ from: 5, items: [path("results.csv")] });
    const { view } = await openNote();
    await userEvent.keyboard('#csv("');
    await listReady();

    await userEvent.click(within(screen.getByRole("listbox")).getByText("results.csv"));

    expect(text(view)).toBe('#csv("results.csv")');
  });

  /** Images have their own suggestions, with a preview and "Choose a file…". */
  it("inside #image(\"…\"), Typst's own file suggestions aren't listed too", async () => {
    vi.mocked(api.listFiles).mockResolvedValue([folder("Papers", [file("Papers/Results.typ"), file("Papers/chart.png")])]);
    vi.mocked(api.completeTypst).mockResolvedValue({ from: 7, items: [path("chart.png")] });
    await openNote();

    await userEvent.keyboard('#image("');

    await vi.waitFor(async () => expect(await offered()).toEqual(["Choose a file…", "chart.png"]));
  });
});

describe("Drawn blocks that use files and variables", () => {
  it("a block is drawn as part of its note, so its paths start from the note's folder", async () => {
    notes["Papers/Results.typ"] = '#table(..csv("results.csv").flatten())';
    await openNote();

    await vi.waitFor(() => expect(api.renderBlock).toHaveBeenCalledWith('#table(..csv("results.csv").flatten())', "", "Papers/Results.typ"));
  });

  it("it's given the note's #let and #import lines written before it, and nothing else", async () => {
    notes["Papers/Results.typ"] = `${DATA}\n#import "macros.typ": shout\n\nSome text.\n#set text(size: 14pt)\n\n${TABLE}\n\n#let after = 1`;
    await openNote();

    await vi.waitFor(() =>
      expect(api.renderBlock).toHaveBeenCalledWith(TABLE, `${DATA}\n#import "macros.typ": shout\n`, "Papers/Results.typ"),
    );
  });

  it("when files change (like the CSV file), blocks that read files are drawn again", async () => {
    notes["Papers/Results.typ"] = `${DATA}\n\n${TABLE}\n\nAfter.`;
    vi.mocked(api.renderBlock).mockResolvedValue('<svg xmlns="http://www.w3.org/2000/svg" id="before"/>');
    const { editor } = await openNote();
    const before = await within(editor).findByRole("img", { name: "Table" });
    expect(decodeURIComponent(before.getAttribute("src")!)).toContain("before");

    vi.mocked(api.renderBlock).mockResolvedValue('<svg xmlns="http://www.w3.org/2000/svg" id="after"/>');
    await filesChangedOnDisk();

    await vi.waitFor(() =>
      expect(decodeURIComponent(within(editor).getByRole("img", { name: "Table" }).getAttribute("src")!)).toContain("after"),
    );
  });

  it("blocks that read no files aren't drawn again when files change", async () => {
    notes["Papers/Results.typ"] = "#table([A], [B])\n\nAfter.";
    const { editor } = await openNote();
    await within(editor).findByRole("img", { name: "Table" });
    vi.mocked(api.renderBlock).mockClear();

    await filesChangedOnDisk();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.renderBlock).not.toHaveBeenCalled();
  });
});

describe("A table from a CSV file, from the / menu", () => {
  it("writes the CSV file in a variable, its rows by name, and a table of at most its first 6 columns and 10 rows, captioned", async () => {
    const { view } = await openNote();

    await userEvent.keyboard("/csv");
    await listReady();
    await userEvent.keyboard("{Enter}");

    expect(text(view)).toBe(
      '#let data = csv("", row-type: dictionary)\n' +
        "#let shown = data.first().keys().slice(0, calc.min(6, data.first().len()))\n" +
        "#figure(\n  table(\n    columns: shown.len(),\n    table.header(..shown),\n    ..data.slice(0, calc.min(10, data.len())).map(row => shown.map(name => row.at(name))).flatten(),\n  ),\n" +
        "  caption: [First #calc.min(10, data.len()) of #data.len() rows, #shown.len() of #data.first().len() columns],\n)",
    );
  });

  it("then the cursor is in the file's quotes, and the workspace's files are suggested", async () => {
    vi.mocked(api.completeTypst).mockResolvedValue({ from: 16, items: [path("results.csv")] });
    const { view } = await openNote();

    await userEvent.keyboard("/csv");
    await listReady();
    await userEvent.keyboard("{Enter}");

    expect(view.state.selection.main.head).toBe('#let data = csv("'.length);
    await vi.waitFor(async () => expect(await offered()).toEqual(["results.csv"]));
  });

  it("is found by other words for it too", async () => {
    await openNote();

    await userEvent.keyboard("/spreadsheet");

    expect(await offered()).toContain("Table from a CSV file");
  });

  it("isn't in a Markdown note's menu, which can't read files", async () => {
    await openNote("Todo.md");

    await userEvent.keyboard("/csv");

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText("Table from a CSV file")).not.toBeInTheDocument();
  });
});
