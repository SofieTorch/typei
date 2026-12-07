// Tables, figures and grids drawn in the writing view, like a notebook's cells: written as their
// own block, their code stays, with what Typst draws from it under it.

import { EditorView } from "@codemirror/view";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { findDrawnBlocks } from "../src/editor/drawnBlocks";
import { file, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");

const TABLE = "#table(\n  columns: 2,\n  [Model], [Year],\n  [Transformer], [2017],\n)";

/** The blocks found in the text, as the text they cover. */
const found = (text: string) => findDrawnBlocks(text).map((block) => text.slice(block.from, block.to));

describe("Finding the blocks to draw", () => {
  it("finds a table written as its own block, over several lines", () => {
    expect(found(`Intro.\n${TABLE}\nAfter.`)).toEqual([TABLE]);
  });

  it("finds figures and grids too, and says which kind each is", () => {
    const text = "#figure(table(columns: 1, [A]), caption: [Results])\n#grid(columns: 2, [L], [R])";

    expect(findDrawnBlocks(text).map((block) => block.kind)).toEqual(["figure", "grid"]);
  });

  it("finds lines too, so they're shown as lines", () => {
    expect(findDrawnBlocks("Above\n#line(length: 100%)\nBelow").map((block) => block.kind)).toEqual(["line"]);
  });

  it("isn't confused by brackets inside text or quotes", () => {
    const tricky = '#table(columns: 1, [a) note (b], [")"], [nested #text(red)[x]])';

    expect(found(tricky)).toEqual([tricky]);
  });

  it("only draws blocks that stand on their own lines", () => {
    expect(found(`Text before ${TABLE}`)).toEqual([]);
    expect(found(`${TABLE} and text after`)).toEqual([]);
  });

  it("doesn't draw a table that isn't finished yet", () => {
    expect(found("#table(\n  columns: 2,\n  [Model]")).toEqual([]);
  });

  it("a table inside a figure is drawn as part of the figure", () => {
    const figure = "#figure(\n  table(columns: 1, [A]),\n  caption: [Results],\n)";

    expect(found(figure)).toEqual([figure]);
  });
});

let notes: Record<string, string>;

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  notes = { "Paper.typ": `Intro.\n${TABLE}\nAfter.`, "Todo.md": TABLE };
  vi.mocked(api.listFiles).mockResolvedValue(Object.keys(notes).map(file));
  vi.mocked(api.readNote).mockImplementation(async (path) => notes[path]);
});

async function openNote(name = "Paper.typ") {
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("textbox", { name });
}

/** Like a notebook's cells: the code stays as it's written, with what Typst draws from it under it. */
describe("Drawn blocks in the editor", () => {
  it("a table's code stays, with the table as Typst draws it under it", async () => {
    const editor = await openNote();

    expect(await within(editor).findByRole("img", { name: "Table" })).toBeInTheDocument();
    expect(api.renderBlock).toHaveBeenCalledWith(TABLE, "", "Paper.typ");
    expect(editor).toHaveTextContent("columns: 2");
    // (Under it: after its last line.)
    const picture = within(editor).getByRole("img", { name: "Table" }).closest(".cm-drawn-block")!;
    expect(picture.previousElementSibling).toHaveTextContent(")");
  });

  it("the cursor goes through its code like any other lines, and the picture stays", async () => {
    const editor = await openNote();
    await within(editor).findByRole("img", { name: "Table" });
    const view = EditorView.findFromDOM(editor)!;
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: "Intro.\n#table(".length } });
    });
    const line = () => view.state.doc.lineAt(view.state.selection.main.head).text;

    await userEvent.keyboard("{ArrowRight}");
    expect(line()).toBe("  columns: 2,");

    act(() => view.dispatch({ selection: { anchor: "Intro.\n".length + TABLE.length } }));
    await userEvent.keyboard("{ArrowRight}");
    expect(line()).toBe("After.");
    expect(within(editor).getByRole("img", { name: "Table" })).toBeInTheDocument();
  });

  it("changed, it's drawn again once typing pauses, its old picture shown meanwhile", async () => {
    const editor = await openNote();
    await within(editor).findByRole("img", { name: "Table" });
    const view = EditorView.findFromDOM(editor)!;
    const changed = TABLE.replace("[2017]", "[2018]");

    act(() => view.dispatch({ changes: { from: "Intro.\n".length, to: "Intro.\n".length + TABLE.length, insert: changed } }));

    expect(within(editor).getByRole("img", { name: "Table" })).toBeInTheDocument();
    expect(api.renderBlock).not.toHaveBeenCalledWith(changed, "", "Paper.typ");
    await vi.waitFor(() => expect(api.renderBlock).toHaveBeenCalledWith(changed, "", "Paper.typ"));
  });

  it("if Typst can't draw it, its mistake is shown under its code", async () => {
    vi.mocked(api.renderBlock).mockRejectedValue("Unknown variable: bleu.");
    const editor = await openNote();

    expect(await within(editor).findByText("Unknown variable: bleu.")).toBeInTheDocument();
    expect(editor).toHaveTextContent("columns: 2");
    expect(within(editor).queryByRole("img", { name: "Table" })).not.toBeInTheDocument();
  });

  it("a line is drawn under its code too", async () => {
    notes["Paper.typ"] = "Above\n#line(length: 100%)\nBelow";
    const editor = await openNote();

    expect(await within(editor).findByRole("img", { name: "Line" })).toBeInTheDocument();
    expect(api.renderBlock).toHaveBeenCalledWith("#line(length: 100%)", "", "Paper.typ");
    expect(editor).toHaveTextContent("#line(length: 100%)");
  });

  it("clicking a figure's picture puts the cursor in its code", async () => {
    notes["Paper.typ"] = "Above\n#figure(rect(), caption: [A box])\nBelow";
    const editor = await openNote();
    const view = EditorView.findFromDOM(editor)!;

    await userEvent.click(await within(editor).findByRole("img", { name: "Figure" }));

    expect(view.state.selection.main.head).toBe("Above\n#".length);
  });

  it("Markdown notes don't draw Typst blocks", async () => {
    const editor = await openNote("Todo.md");
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(api.renderBlock).not.toHaveBeenCalled();
    expect(editor).toHaveTextContent("columns: 2");
  });
});
