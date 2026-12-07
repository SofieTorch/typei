// Typst code in the writing view, like #let or #set lines: shown dimmed, in monospace, as it's code
// in the note rather than its text. Lines of code one after another are a block, which doesn't
// wrap: when it's wider than the note, the whole block scrolls sideways (with no scrollbar), while
// prose (and a line with code in its text) wraps as usual. The piece of code the
// cursor is in is shown with its syntax highlighted, as in the code view; the rest stays dimmed.
// ⌥Z switches between blocks that scroll and ones that wrap. (Markdown notes have no such code,
// and are left as they are.)

import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
  notes = { "Paper.typ": "" };
  vi.mocked(api.listFiles).mockImplementation(async () => Object.keys(notes).map(file));
  vi.mocked(api.readNote).mockImplementation(async (path) => notes[path]);
});

async function openNote(content: string) {
  notes["Paper.typ"] = content;
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Paper.typ" }));
  const editor = await screen.findByRole("textbox", { name: "Paper.typ" });
  return { editor, view: EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)! };
}

function cursorAt(view: EditorView, at: number) {
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: at } });
  });
}

const LONG_LET = "#let title = \"A rather long title for a paper about attention, transformers and much more\"";
const lineOf = (editor: HTMLElement, text: string) =>
  [...editor.querySelectorAll<HTMLElement>(".cm-content > .cm-line")].find((line) => line.textContent?.includes(text))!;

describe("Blocks of Typst code", () => {
  const blockOf = (line: HTMLElement) => line.getAttribute("data-code-block");

  it("lines of code one after another are one block, which scrolls sideways as a whole instead of wrapping", async () => {
    const { editor } = await openNote(`${LONG_LET}\n#let greet(name) = {\n  "Hello, " + name\n}\nSome prose that wraps.`);

    const lines = ["#let title", "#let greet", "Hello", "}"].map((text) => lineOf(editor, text));
    lines.forEach((line) => expect(line).toHaveClass("cm-code-line"));
    expect(new Set(lines.map(blockOf)).size).toBe(1);
    expect(lineOf(editor, "Some prose")).not.toHaveClass("cm-code-line");
  });

  it("a line in a piece of code written over several lines is part of its block, even with [brackets] in it", async () => {
    const { editor } = await openNote("#let pick(row) = {\n  if row == none [:] else [#row]\n}");

    expect(lineOf(editor, "if row")).toHaveClass("cm-code-line");
  });

  it("prose wraps as usual, even with a bit of code in it", async () => {
    const { editor } = await openNote(`${LONG_LET}\nSome prose that wraps.\nRead #lorem(5) and more.`);

    expect(lineOf(editor, "Some prose")).not.toHaveClass("cm-code-line");
    expect(lineOf(editor, "Read")).not.toHaveClass("cm-code-line");
  });

  it("blocks with prose or a blank line between them are blocks of their own", async () => {
    const { editor } = await openNote("#let a = 1\n\n#let b = 2\nProse.\n#let c = 3");

    const blocks = ["#let a", "#let b", "#let c"].map((text) => blockOf(lineOf(editor, text)));
    expect(new Set(blocks).size).toBe(3);
  });

  describe("scrolling a block wider than the note", () => {
    // (jsdom lays nothing out: the block's code is 1000px wide, in a note 400px wide.)
    beforeEach(() => {
      vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, right: 1000, width: 1000, top: 0, bottom: 20, height: 20 } as DOMRect);
      Object.defineProperty(HTMLElement.prototype, "clientWidth", {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains("cm-code-line") ? 400 : 0;
        },
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    });

    const NOTE = `${LONG_LET}\n#let short = 1\nProse.`;
    // (How far a line is moved: its text indented by less than nothing, by its block's setting.)
    const shift = (line: HTMLElement) => {
      const setting = /var\((--[\w-]+)/.exec(line.style.textIndent)?.[1];
      const value = setting ? line.closest<HTMLElement>(".cm-editor")!.style.getPropertyValue(setting) : "";
      return value && value !== "0px" ? `-${value}` : "";
    };

    it("scrolling sideways over one of its lines moves all of its lines together", async () => {
      const { editor } = await openNote(NOTE);

      fireEvent.wheel(lineOf(editor, "#let short"), { deltaX: 100 });

      await vi.waitFor(() => expect(shift(lineOf(editor, "#let title"))).toBe("-100px"));
      expect(shift(lineOf(editor, "#let short"))).toBe("-100px");
      expect(shift(lineOf(editor, "Prose."))).toBe("");
    });

    it("…but not past its end", async () => {
      const { editor } = await openNote(NOTE);

      fireEvent.wheel(lineOf(editor, "#let title"), { deltaX: 5000 });

      await vi.waitFor(() => expect(shift(lineOf(editor, "#let title"))).toBe("-600px"));
    });

    it("scrolling up or down over it scrolls the note as usual", async () => {
      const { editor } = await openNote(NOTE);

      const wheel = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
      lineOf(editor, "#let title").dispatchEvent(wheel);

      expect(wheel.defaultPrevented).toBe(false);
    });

    it("there's no scrollbar under it", async () => {
      const { editor, view } = await openNote(NOTE);
      cursorAt(view, NOTE.indexOf("short"));

      await new Promise((done) => setTimeout(done, 50));
      expect(editor.closest(".cm-editor")!.querySelector(".cm-code-bar")).toBeNull();
    });

    it("the cursor going past the edge of the note brings the block along to show it", async () => {
      const { editor, view } = await openNote(NOTE);
      vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 700, right: 700, top: 0, bottom: 20 });

      cursorAt(view, LONG_LET.length);

      await vi.waitFor(() => expect(parseFloat(shift(lineOf(editor, "#let title")))).toBeLessThan(-300));
    });
  });
});

// ⌥Z (Alt+Z), as in VS Code, switches between blocks of code that scroll and ones that wrap like
// prose, in every note, and it's remembered.
describe("Wrapping code, with ⌥Z as in VS Code", () => {
  const NOTE = `${LONG_LET}\nSome prose.`;

  it("⌥Z wraps the note's blocks of code, and ⌥Z again has them scroll", async () => {
    const { editor, view } = await openNote(NOTE);
    cursorAt(view, NOTE.indexOf("title"));

    await userEvent.keyboard("{Alt>}z{/Alt}");
    expect(lineOf(editor, "#let")).not.toHaveClass("cm-code-line");
    expect(view.state.doc.toString()).toBe(NOTE);

    await userEvent.keyboard("{Alt>}z{/Alt}");
    expect(lineOf(editor, "#let")).toHaveClass("cm-code-line");
  });

  it("on a Mac, where Option+Z types Ω, the key itself is what counts: nothing is typed", async () => {
    const { editor, view } = await openNote(NOTE);
    cursorAt(view, NOTE.indexOf("title"));

    const typed = fireEvent.keyDown(view.contentDOM, { key: "Ω", code: "KeyZ", keyCode: 90, altKey: true });

    expect(typed).toBe(false);
    expect(lineOf(editor, "#let")).not.toHaveClass("cm-code-line");
    expect(view.state.doc.toString()).toBe(NOTE);
  });

  it("Ctrl+Z and ⌘Z stay Undo", async () => {
    const { editor, view } = await openNote(NOTE);
    cursorAt(view, NOTE.indexOf("title"));

    fireEvent.keyDown(view.contentDOM, { key: "z", code: "KeyZ", keyCode: 90, ctrlKey: true });
    fireEvent.keyDown(view.contentDOM, { key: "z", code: "KeyZ", keyCode: 90, metaKey: true });

    expect(lineOf(editor, "#let")).toHaveClass("cm-code-line");
  });

  it("it's remembered, for the next note opened too", async () => {
    localStorage.setItem("marginalia.wrapCode", "on");
    const { editor } = await openNote(NOTE);

    expect(lineOf(editor, "#let")).not.toHaveClass("cm-code-line");
  });

  it("wrapped, code is still highlighted where the cursor is", async () => {
    localStorage.setItem("marginalia.wrapCode", "on");
    const { editor, view } = await openNote(NOTE);
    cursorAt(view, NOTE.indexOf("title"));

    expect(within(lineOf(editor, "#let")).getByText("let")).toHaveClass("cm-typst-keyword");
  });
});

describe("Highlighting where the cursor is", () => {
  const NOTE = `#set text(size: 11pt)\nSome prose.\n${LONG_LET}`;

  it("away from the cursor, code is dimmed, without its syntax's colours", async () => {
    const { editor, view } = await openNote(NOTE);
    cursorAt(view, NOTE.indexOf("prose"));

    expect(editor.querySelector(".cm-typst-code-active")).toBeNull();
    expect(editor.querySelector(".cm-typst-keyword")).toBeNull();
  });

  it("with the cursor in a piece of code, it's shown with its syntax highlighted", async () => {
    const { editor, view } = await openNote(NOTE);
    cursorAt(view, NOTE.indexOf("title"));

    const line = lineOf(editor, "#let");
    expect(line.querySelector(".cm-typst-code-active")).not.toBeNull();
    expect(within(line).getByText("let")).toHaveClass("cm-typst-keyword");
    expect(line.querySelector(".cm-typst-string")).toHaveTextContent(/^"A rather long/);
  });

  it("only the piece (or block) the cursor is in: other code stays dimmed", async () => {
    const { editor, view } = await openNote(NOTE);
    cursorAt(view, NOTE.indexOf("title"));

    const other = lineOf(editor, "#set");
    expect(other.querySelector(".cm-typst-code-active")).toBeNull();
    expect(other.querySelector(".cm-typst-keyword")).toBeNull();
  });

  it("the whole of a piece written over several lines is highlighted", async () => {
    const note = "#let greet(name) = {\n  \"Hello, \" + name\n}";
    const { editor, view } = await openNote(note);
    cursorAt(view, note.indexOf("greet"));

    expect(lineOf(editor, "Hello").querySelector(".cm-typst-string")).toHaveTextContent('"Hello, "');
  });

  it("with the cursor in a block of code, all of its lines are highlighted, as the block scrolls as one", async () => {
    const note = "#let a = 1\n#let b = \"two\"\n#figure(\n  table(columns: 2)[x][y],\n  caption: [A caption],\n)\nProse with #lorem(5).";
    const { editor, view } = await openNote(note);
    cursorAt(view, note.indexOf("columns"));

    expect(within(lineOf(editor, "#let a")).getByText("let")).toHaveClass("cm-typst-keyword");
    expect(lineOf(editor, "#let b").querySelector(".cm-typst-string")).toHaveTextContent('"two"');
    expect(within(lineOf(editor, "#figure")).getByText("figure")).toHaveClass("cm-typst-function");
    expect(lineOf(editor, "Prose").querySelector(".cm-typst-code-active")).toBeNull();
  });

  it("…the cursor in text in its [brackets] too", async () => {
    const note = "#let a = 1\n#figure(\n  table(columns: 2)[x][y],\n  caption: [A caption],\n)";
    const { editor, view } = await openNote(note);
    cursorAt(view, note.indexOf("caption]") + 2);

    expect(within(lineOf(editor, "#let a")).getByText("let")).toHaveClass("cm-typst-keyword");
  });

  it("text in the [brackets] of code on a line with prose is the note's text: the cursor there highlights nothing", async () => {
    const note = "#figure(caption: [A caption])[Some text]";
    const { editor, view } = await openNote(note);
    cursorAt(view, note.indexOf("caption]") + 2);

    expect(editor.querySelector(".cm-typst-code-active")).toBeNull();
  });

  it("when you're not in the note, all of its code is dimmed", async () => {
    const { editor, view } = await openNote(NOTE);
    cursorAt(view, NOTE.indexOf("title"));

    expect(editor.querySelector(".cm-typst-code-active")).not.toBeNull();
    act(() => view.contentDOM.blur());

    await vi.waitFor(() => expect(editor.querySelector(".cm-typst-code-active")).toBeNull());
  });
});
