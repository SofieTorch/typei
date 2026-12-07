// Any other file opens as text (see src-tauri/tests/text_files.rs): code, logs, LaTeX, BibTeX,
// files with no extension… in a tab of their own, in a code editor with line numbers, highlighted
// for their language when its extension says which. What's typed is saved as typed. A file that
// isn't text (a zip, a Word document) says so, and can be opened in its own app.

import { EditorView } from "@codemirror/view";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { tabFor } from "../src/workspace/layout";
import { file, folder, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");

/** What's in each file: null for one that isn't text. */
let files: Record<string, string | null>;

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  files = {
    "scripts/plot.py": "def plot():\n    return 1\n",
    "Makefile": "all:\n\ttypst compile main.typ\n",
    "run.log": "started\nfinished\n",
    "archive.zip": null,
    "Paper.typ": "Intro.",
  };
  vi.mocked(api.listFiles).mockImplementation(async () => [
    folder("scripts", [file("scripts/plot.py")]),
    file("archive.zip"),
    file("Makefile"),
    file("Paper.typ"),
    file("run.log"),
  ]);
  vi.mocked(api.readNote).mockImplementation(async (path) => files[path] ?? "");
  vi.mocked(api.readTextFile).mockImplementation(async (path) => files[path]);
});

const explorer = async () => within(await screen.findByLabelText("File explorer", { selector: "aside" }));

async function openFile(name: string) {
  render(<App />);
  if (name === "plot.py") await userEvent.click(await (await explorer()).findByRole("button", { name: "scripts" }));
  await userEvent.click(await (await explorer()).findByRole("button", { name }));
  return screen.findByRole("tabpanel", { name });
}

async function editorIn(panel: HTMLElement, name: string) {
  const editor = await within(panel).findByRole("textbox", { name });
  return { editor, view: EditorView.findFromDOM(editor)! };
}

describe("Which files open as text", () => {
  it("any file the app has no view of its own for, with any extension or none", () => {
    for (const path of ["plot.py", "main.tex", "refs.bib", "run.log", "Makefile", "data.xlsx", "a/b/.env.example"]) {
      expect(tabFor(path)).toEqual({ kind: "text", path });
    }
  });

  it("notes, PDFs, boards, notebooks, images and data files still open in their own views", () => {
    expect(tabFor("Paper.typ").kind).toBe("note");
    expect(tabFor("Todo.md").kind).toBe("note");
    expect(tabFor("paper.pdf").kind).toBe("pdf");
    expect(tabFor("Ideas.canvas").kind).toBe("board");
    expect(tabFor("model.ipynb").kind).toBe("notebook");
    expect(tabFor("figure.png").kind).toBe("image");
    expect(tabFor("config.json").kind).toBe("data");
  });
});

describe("A text file", () => {
  it("opens from the explorer as it's written, in a tab named with its extension", async () => {
    const panel = await openFile("plot.py");

    const { view } = await editorIn(panel, "plot.py");
    expect(view.state.doc.toString()).toBe(files["scripts/plot.py"]);
    expect(api.readTextFile).toHaveBeenCalledWith("scripts/plot.py");
    expect(screen.getByRole("tab", { name: /plot\.py/ })).toBeInTheDocument();
  });

  it("with no extension opens too", async () => {
    const panel = await openFile("Makefile");

    const { view } = await editorIn(panel, "Makefile");
    expect(view.state.doc.toString()).toBe(files["Makefile"]);
  });

  it("has line numbers", async () => {
    const panel = await openFile("run.log");

    const { editor } = await editorIn(panel, "run.log");
    expect(editor.closest(".cm-editor")!.querySelector(".cm-lineNumbers")).toHaveTextContent("12");
  });

  it("is highlighted for the language its extension says", async () => {
    const panel = await openFile("plot.py");

    const { editor } = await editorIn(panel, "plot.py");
    await vi.waitFor(() => expect(editor.querySelector(".tok-keyword")).toHaveTextContent("def"), { timeout: 3000 });
  });

  it("in Agda is highlighted as Agda (see tests/agda.test.ts)", async () => {
    files["Nat.agda"] = "module Nat where\n";
    vi.mocked(api.listFiles).mockResolvedValue([file("Nat.agda")]);
    const { editor } = await editorIn(await openFile("Nat.agda"), "Nat.agda");

    await vi.waitFor(() => expect(editor.querySelector(".tok-keyword")).toHaveTextContent("module"), { timeout: 3000 });
  });

  it("whose language isn't known is plain text", async () => {
    const panel = await openFile("run.log");

    const { editor } = await editorIn(panel, "run.log");
    expect(editor).toHaveTextContent("startedfinished");
    expect(editor.querySelector("[class^=tok-]")).toBeNull();
  });

  it("what's typed is saved, as typed, and nothing else is done to it", async () => {
    const panel = await openFile("run.log");
    const { view } = await editorIn(panel, "run.log");

    act(() => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: "  *not* formatted\n" } });
    });

    await vi.waitFor(() => expect(api.saveNote).toHaveBeenCalledWith("run.log", "started\nfinished\n  *not* formatted\n"));
  });

  it("typing in it keeps its preview tab", async () => {
    const panel = await openFile("run.log");
    const { view } = await editorIn(panel, "run.log");
    expect(screen.getByRole("tab", { name: /run\.log/ })).toHaveAttribute("aria-description", "Preview");

    act(() => {
      view.dispatch({ changes: { from: 0, insert: "x" } });
    });

    await vi.waitFor(() => expect(screen.getByRole("tab", { name: /run\.log/ })).not.toHaveAttribute("aria-description", "Preview"));
  });
});

describe("A file that isn't text", () => {
  it("says so instead of showing it", async () => {
    const panel = await openFile("archive.zip");

    expect(await within(panel).findByText("This file isn’t text, so it can’t be shown here.")).toBeInTheDocument();
    expect(within(panel).queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("can be opened in its own app", async () => {
    const panel = await openFile("archive.zip");

    await userEvent.click(await within(panel).findByRole("button", { name: "Open in Default App" }));

    expect(api.openFile).toHaveBeenCalledWith("archive.zip");
  });
});

describe("A file that can't be read", () => {
  it("says why", async () => {
    vi.mocked(api.readTextFile).mockRejectedValue("This note doesn't exist anymore.");
    const panel = await openFile("run.log");

    expect(await within(panel).findByRole("alert")).toHaveTextContent("This note doesn't exist anymore.");
  });
});
