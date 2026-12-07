// Renaming a name in a Typst note with F2, like in VS Code: a small box at the name, with the name
// selected; Enter renames it everywhere it's used, Escape leaves it. What is renamed (and what
// can't be) is specified in src-tauri/tests/renaming.rs; these tests are about the editor.

import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { file, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");

const NOTE = '#let data = csv("r.csv")\n#table(..data.flatten())';
/** Where "data" is in the note. */
const SET = { from: 5, to: 9 };
const USED = { from: 34, to: 38 };

let notes: Record<string, string>;

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  notes = { "Paper.typ": NOTE, "Todo.md": "Some *text*" };
  vi.mocked(api.listFiles).mockResolvedValue(Object.keys(notes).map(file));
  vi.mocked(api.readNote).mockImplementation(async (path) => notes[path]);
  vi.mocked(api.nameAt).mockImplementation(async (_note, cursor) =>
    cursor >= USED.from && cursor <= USED.to ? { name: "data", ...USED } : cursor >= SET.from && cursor <= SET.to ? { name: "data", ...SET } : null,
  );
  vi.mocked(api.renameName).mockImplementation(async (_note, _cursor, newName) => [
    { ...SET, insert: newName },
    { ...USED, insert: newName },
  ]);
});

/** Opens the note with the cursor at `cursor`. */
async function openNote(cursor: number, name = "Paper.typ") {
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name }));
  const editor = await screen.findByRole("textbox", { name });
  const view = EditorView.findFromDOM(editor)!;
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: cursor } });
  });
  return view;
}

const text = (view: EditorView) => view.state.doc.toString();
const renameBox = () => screen.findByRole("textbox", { name: "New name" });

describe("Renaming with F2", () => {
  it("F2 on a name opens a box with the name, selected to type over", async () => {
    await openNote(USED.from + 2);

    await userEvent.keyboard("{F2}");

    const box = await renameBox();
    expect(box).toHaveValue("data");
    expect(box).toHaveFocus();
    expect([(box as HTMLInputElement).selectionStart, (box as HTMLInputElement).selectionEnd]).toEqual([0, 4]);
    expect(api.nameAt).toHaveBeenCalledWith(NOTE, USED.from + 2);
  });

  it("Enter renames it everywhere it's used, and the note's cursor stays on it", async () => {
    const view = await openNote(USED.from + 2);
    await userEvent.keyboard("{F2}");
    await renameBox();

    await userEvent.keyboard("results{Enter}");

    expect(text(view)).toBe('#let results = csv("r.csv")\n#table(..results.flatten())');
    expect(api.renameName).toHaveBeenCalledWith(NOTE, USED.from + 2, "results");
    expect(screen.queryByRole("textbox", { name: "New name" })).not.toBeInTheDocument();
    expect(view.hasFocus).toBe(true);
  });

  it("one Undo puts every place back", async () => {
    const view = await openNote(SET.from);
    await userEvent.keyboard("{F2}");
    await renameBox();
    await userEvent.keyboard("results{Enter}");

    act(() => {
      undo(view);
    });

    expect(text(view)).toBe(NOTE);
  });

  it("Escape closes the box and changes nothing", async () => {
    const view = await openNote(SET.from);
    await userEvent.keyboard("{F2}");
    await renameBox();

    await userEvent.keyboard("results{Escape}");

    expect(screen.queryByRole("textbox", { name: "New name" })).not.toBeInTheDocument();
    expect(text(view)).toBe(NOTE);
    expect(api.renameName).not.toHaveBeenCalled();
    expect(view.hasFocus).toBe(true);
  });

  it("if it can't be renamed, the box says why and stays open to try another name", async () => {
    vi.mocked(api.renameName).mockRejectedValue("“table” is already used in this note.");
    const view = await openNote(SET.from);
    await userEvent.keyboard("{F2}");
    await renameBox();

    await userEvent.keyboard("table{Enter}");

    expect(await screen.findByText("“table” is already used in this note.")).toBeInTheDocument();
    expect(await renameBox()).toHaveValue("table");
    expect(text(view)).toBe(NOTE);
  });

  it("where there's no name, F2 says so instead of opening the box", async () => {
    await openNote(NOTE.length);

    await userEvent.keyboard("{F2}");

    expect(await screen.findByText("There’s no name here to rename.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "New name" })).not.toBeInTheDocument();
  });

  it("in a Markdown note, F2 does nothing", async () => {
    await openNote(2, "Todo.md");

    await userEvent.keyboard("{F2}");

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.nameAt).not.toHaveBeenCalled();
  });
});
