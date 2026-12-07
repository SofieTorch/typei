// Lines in a note, as in Obsidian, in Typst and Markdown notes alike: Enter is one line break,
// and the note shows the lines its file has, blank ones too (a paragraph break in Typst is a blank
// line you type yourself). Lists, quotes and code blocks keep their own Enter. Where a note is only
// shown (in an embed, or on a card), its blank lines are shown too.

import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { file, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");

let notes: Record<string, string>;

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  notes = { "Paper.typ": "First.", "Todo.md": "First." };
  vi.mocked(api.listFiles).mockResolvedValue(Object.keys(notes).map(file));
  vi.mocked(api.readNote).mockImplementation(async (path) => notes[path]);
});

async function openNote(name = "Paper.typ") {
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name }));
  const editor = await screen.findByRole("textbox", { name });
  return { editor, view: EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)! };
}

const text = (view: EditorView) => view.state.doc.toString();
const head = (view: EditorView) => view.state.selection.main.head;

function cursorAt(view: EditorView, at: number) {
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: at } });
  });
}

describe.each(["Paper.typ", "Todo.md"])("Lines in %s, as in Obsidian", (name) => {
  const typst = name.endsWith(".typ");
  const shownLines = (editor: HTMLElement) =>
    [...editor.querySelectorAll(".cm-content > .cm-line")].map((line) => line.textContent);

  it("Enter is one line break", async () => {
    const { view } = await openNote(name);
    cursorAt(view, text(view).length);

    await userEvent.keyboard("{Enter}Second.{Enter}{Enter}Third.");

    expect(text(view)).toBe("First.\nSecond.\n\nThird.");
  });

  it("Enter in the middle of a line breaks it there, replacing what's selected, and styles stay as written", async () => {
    notes[name] = typst ? "One *two three* four" : "One **two three** four";
    const { view } = await openNote(name);
    const at = text(view).indexOf(" three");
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: at, head: at + 1 } });
    });

    await userEvent.keyboard("{Enter}");

    expect(text(view)).toBe(typst ? "One *two\nthree* four" : "One **two\nthree** four");
    expect(head(view)).toBe(at + 1);
  });

  it("Shift+Enter is a line break too", async () => {
    const { view } = await openNote(name);
    cursorAt(view, text(view).length);

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

    expect(text(view)).toBe("First.\n");
  });

  it("blank lines are shown, and the lines after them aren't moved apart", async () => {
    notes[name] = "First.\n\nSecond.\n\n\nThird.";
    const { editor } = await openNote(name);

    expect(shownLines(editor)).toEqual(["First.", "", "Second.", "", "", "Third."]);
    expect(editor.querySelector(".cm-paragraph-start")).toBeNull();
  });

  it("the cursor stops on a blank line, and ⌫ takes one line break", async () => {
    notes[name] = "First.\n\nSecond.";
    const { view } = await openNote(name);
    cursorAt(view, 7);
    expect(head(view)).toBe(7);

    cursorAt(view, 8);
    await userEvent.keyboard("{Backspace}");

    expect(text(view)).toBe("First.\nSecond.");
    expect(head(view)).toBe(7);
  });

  it("→ from the end of a line goes onto the blank line after it", async () => {
    notes[name] = "First.\n\nSecond.";
    const { view } = await openNote(name);
    cursorAt(view, "First.".length);

    await userEvent.keyboard("{ArrowRight}");

    expect(head(view)).toBe("First.\n".length);
  });

  it("Delete at the end of a line before a blank one takes one line break", async () => {
    notes[name] = "First.\n\nSecond.";
    const { view } = await openNote(name);
    cursorAt(view, "First.".length);

    await userEvent.keyboard("{Delete}");

    expect(text(view)).toBe("First.\nSecond.");
  });

  it("a heading after blank lines keeps its own line, and its style", async () => {
    notes[name] = typst ? "First.\n\n\n\n== Basics" : "First.\n\n\n\n## Basics";
    const { editor } = await openNote(name);

    const lines = [...editor.querySelectorAll(".cm-content > .cm-line")];
    expect(lines.map((line) => line.textContent?.replace(/^=+ |^#+ /, ""))).toEqual(["First.", "", "", "", "Basics"]);
    expect(lines[4].className).toMatch(/heading/);
  });

  it("Enter in a list item keeps the list's own Enter", async () => {
    notes[name] = "- one";
    const { view } = await openNote(name);
    cursorAt(view, text(view).length);

    await userEvent.keyboard("{Enter}");

    expect(text(view)).toBe("- one\n- ");
  });

  it("Enter in a code block is a plain new line", async () => {
    notes[name] = "```\ncode\n```";
    const { view } = await openNote(name);
    cursorAt(view, "```\ncode".length);

    await userEvent.keyboard("{Enter}");

    expect(text(view)).toBe("```\ncode\n\n```");
  });

  it("blank lines in a code block are shown", async () => {
    notes[name] = "```\na\n\nb\n```";
    const { editor } = await openNote(name);

    const lines = [...editor.querySelectorAll(".cm-line.cm-codeblock")].map((line) => line.textContent?.replace(/^\d+/, ""));
    expect(lines).toContain("");
  });
});

// Going to a line's start or end (Home and End; ⌘← and ⌘→ on a Mac), with Shift to select: the
// browser says where the line's edge is, and next to a blank line a browser can answer with the
// line below (WebKit, which the app runs in, did). The edge is always on the cursor's own line.
describe("A line's start and end", () => {
  afterEach(() => vi.restoreAllMocks());
  const LINE = "Some text before.\n\n[26-11-25](26-11-25.typ)\n\n";
  const lineEnd = LINE.indexOf(".typ)") + 5;
  const lineStart = LINE.indexOf("[26");

  it("selecting to the start of the line stays on the line, even when the browser places it on the line below", async () => {
    notes["Todo.md"] = LINE;
    const { view } = await openNote("Todo.md");
    cursorAt(view, lineEnd);
    vi.spyOn(EditorView.prototype, "moveToLineBoundary").mockImplementation(function (this: EditorView) {
      return EditorSelection.cursor(this.state.doc.length);
    });

    await userEvent.keyboard("{Shift>}{Home}{/Shift}");

    expect(view.state.selection.main).toMatchObject({ anchor: lineEnd, head: lineStart });
  });

  it("going to the end of the line stays on the line too", async () => {
    notes["Todo.md"] = LINE;
    const { view } = await openNote("Todo.md");
    cursorAt(view, lineStart);
    vi.spyOn(EditorView.prototype, "moveToLineBoundary").mockImplementation(() => EditorSelection.cursor(0));

    await userEvent.keyboard("{End}");

    expect(head(view)).toBe(lineEnd);
  });
});
