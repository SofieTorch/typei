// Quotes, callouts and maths in Markdown notes, shown as you write (what counts as one is specified
// in note-formatting.test.ts).
//
// - A quote has a line at its left; a quote in a quote, two.
// - A callout, `> [!warning] Title`, has a quote's line at its left, and its icon and title (its type,
//   when it has none) in its type's colour. One with - or + after its type folds, closed or open at first; the
//   note's text isn't changed by folding it.
// - Maths is LaTeX, drawn by KaTeX: `$x^2$` in the text, `$$…$$` on its own.
// - Where the cursor is, the code shows, to change it.

import { EditorView } from "@codemirror/view";
import { act, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import { renderEditor } from "./support/editor-harness";
import { setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");

beforeEach(() => {
  setUpFakeBackend();
});

/** Opens the note, the cursor at its end (where it says "|", if it does). */
async function open(text: string) {
  const cursor = text.indexOf("|");
  const doc = text.replace("|", "");
  const rendered = renderEditor(doc, { name: "Note.md" });
  rendered.setCursor(cursor < 0 ? doc.length : cursor);
  return { editor: rendered.editor, view: rendered.view };
}

const lines = (editor: HTMLElement) => [...editor.querySelectorAll<HTMLElement>(".cm-line")];
const lineWith = (editor: HTMLElement, text: string) => lines(editor).find((line) => line.textContent!.includes(text))!;
const text = (view: EditorView) => view.state.doc.toString();
/** How many quotes' lines are at a line's left. */
const bars = (line: HTMLElement) => (line.getAttribute("style") ?? "").split("linear-gradient").length - 1;
/** The formulas drawn, as LaTeX (KaTeX keeps it with the formula). */
const drawn = (editor: HTMLElement) => [...editor.querySelectorAll("annotation")].map((a) => a.textContent);

describe("Maths", () => {
  it("is drawn in the text", async () => {
    const { editor } = await open("So $x^2$ holds.\n\nAfter");

    expect(drawn(editor)).toEqual(["x^2"]);
    expect(editor.querySelector(".cm-maths-display")).toBeNull();
    expect(api.renderMaths).not.toHaveBeenCalled();
  });

  it("is drawn on its own between double dollars", async () => {
    const { editor } = await open("$$\\frac{a}{b}$$\n\nAfter");

    expect(drawn(editor)).toEqual(["\\frac{a}{b}"]);
    expect(editor.querySelector(".cm-maths-display .katex-display")).not.toBeNull();
  });

  it("is drawn over several lines", async () => {
    const { editor } = await open("$$\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n$$\n\nAfter");

    expect(drawn(editor)).toEqual(["\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}"]);
    expect(editor).not.toHaveTextContent("$$");
  });

  it("is drawn over several lines with blank ones", async () => {
    const { editor } = await open("$$\n\na + b\n\n$$\n\nAfter");

    expect(drawn(editor)).toEqual(["a + b"]);
    expect(editor).not.toHaveTextContent("$$");
  });

  describe("being written", () => {
    it("Enter is one line, so it's drawn once it's closed and left", async () => {
      const { editor, view } = await open("Before|");
      await userEvent.keyboard("{Enter}$$ {Backspace}{Enter}a + b{Enter}$$ {Backspace}{Enter}After");
      expect(text(view)).toBe("Before\n$$\na + b\n$$\nAfter");
      expect(drawn(editor)).toEqual(["a + b"]);
    });
  });

  it("over several lines in a quote, without the quote's marks", async () => {
    const { editor } = await open("> $$\n> a + b\n> $$\n\nAfter");

    expect(drawn(editor)).toEqual(["a + b"]);
  });

  it("over several lines in a callout, is in it, and so is what's after", async () => {
    const { editor } = await open("> [!tip] Title\n> $$\n> a + b\n> $$\n> Last.\n\nAfter");

    expect(bars(editor.querySelector<HTMLElement>(".cm-maths-block")!)).toBe(1);
    expect(bars(lineWith(editor, "Last."))).toBe(1);
    expect(lineWith(editor, "Last.")).not.toHaveClass("cm-blockquote-plain");
  });

  it("shows its code while the cursor is in it", async () => {
    const { editor } = await open("So $x|^2$ holds, and $y$.");

    expect(drawn(editor)).toEqual(["y"]);
    expect(editor).toHaveTextContent("So $x^2$ holds");
  });

  it("over several lines, shows its code while the cursor is in it", async () => {
    const { editor } = await open("$$\na| + b\n$$\n\nAfter");

    expect(drawn(editor)).toEqual([]);
    expect(editor).toHaveTextContent("a + b");
  });

  it("clicking one over several lines goes into its code", async () => {
    const { editor } = await open("Before\n\n$$\na + b\n$$\n\nAfter");

    fireEvent.mouseDown(editor.querySelector(".cm-maths-block")!, { button: 0 });

    expect(drawn(editor)).toEqual([]);
    expect(editor).toHaveTextContent("a + b");
  });

  it("clicking one in a quote does too", async () => {
    const { editor } = await open("> Before\n> $$\n> a + b\n> $$\n> Last\n\nAfter");

    fireEvent.mouseDown(editor.querySelector(".cm-maths-block")!, { button: 0 });

    expect(drawn(editor)).toEqual([]);
  });

  describe("over several lines, with the arrow keys", () => {
    /** The note with the cursor shown as "|". */
    const shown = (view: EditorView) => {
      const at = view.state.selection.main.head;
      return `${text(view).slice(0, at)}|${text(view).slice(at)}`;
    };

    it("↓ on the line above goes to its start, its code shown", async () => {
      const { editor, view } = await open("Be|fore\n$$\na + b\n$$\nAfter");
      await userEvent.keyboard("{ArrowDown}");
      expect(shown(view)).toBe("Before\n|$$\na + b\n$$\nAfter");
      expect(drawn(editor)).toEqual([]);
    });

    it("↑ on the line below goes to its end", async () => {
      const { editor, view } = await open("Before\n$$\na + b\n$$\nAf|ter");
      await userEvent.keyboard("{ArrowUp}");
      expect(shown(view)).toBe("Before\n$$\na + b\n$$|\nAfter");
      expect(drawn(editor)).toEqual([]);
    });

    it("from a blank line, and with nothing after it, too", async () => {
      const { view } = await open("Before\n|\n$$\na + b\n$$");
      await userEvent.keyboard("{ArrowDown}");
      expect(shown(view)).toBe("Before\n\n|$$\na + b\n$$");
    });

    it("in a quote, past the quote's mark", async () => {
      const { view } = await open("> Be|fore\n> $$\n> a + b\n> $$\n> After");
      await userEvent.keyboard("{ArrowDown}");
      expect(shown(view)).toBe("> Before\n> |$$\n> a + b\n> $$\n> After");
    });

    it("from one to the next", async () => {
      const { view } = await open("$$\na\n$$|\n$$\nb\n$$\nAfter");
      await userEvent.keyboard("{ArrowDown}");
      expect(shown(view)).toBe("$$\na\n$$\n|$$\nb\n$$\nAfter");
    });

    it("on a wrapped line, only from its last row (↑: its first)", async () => {
      const { view } = await open("A long |line before\n$$\na + b\n$$\nAfter");
      // (Its words from "line" on are on a second row.)
      vi.spyOn(view, "coordsAtPos").mockImplementation((pos) => ({ left: 0, right: 0, top: pos > 7 ? 20 : 0, bottom: pos > 7 ? 40 : 20 }));
      await userEvent.keyboard("{ArrowDown}");
      expect(shown(view)).not.toContain("|$$");
    });
  });

  it("with a mistake, shows its code, and what's wrong when hovered", async () => {
    const { editor } = await open("So $\\frac{a$ holds.\n\nAfter");

    const wrong = editor.querySelector<HTMLElement>(".cm-maths-error")!;
    expect(wrong).toHaveTextContent("$\\frac{a$");
    expect(wrong.title).toMatch(/end of input/);
  });

  it("can't make links or load anything", async () => {
    const { editor } = await open("$\\href{javascript:alert(1)}{x}$ $\\includegraphics{https://example.com/a.png}$\n\nAfter");

    expect(editor.querySelector(".cm-maths a, .cm-maths img")).toBeNull();
  });
});

describe("A quote", () => {
  it("has a line at its left on each of its lines; one in another, two", async () => {
    const { editor } = await open("> Wise\n> > words\n\nAfter");

    expect(lineWith(editor, "Wise")).toHaveClass("cm-blockquote");
    expect(bars(lineWith(editor, "Wise"))).toBe(1);
    expect(bars(lineWith(editor, "words"))).toBe(2);
    expect(lineWith(editor, "After")).not.toHaveClass("cm-blockquote");
    expect(lineWith(editor, "Wise")).toHaveTextContent(/^Wise$/);
  });

  it("with a list in it, shows its items as a list's", async () => {
    const { editor } = await open("> - one\n>   - two\n\nAfter");

    expect(lineWith(editor, "one")).toHaveClass("cm-list-line", "cm-blockquote");
    expect(lineWith(editor, "two")).toHaveClass("cm-list-line", "cm-blockquote");
    expect(lineWith(editor, "one").style.paddingLeft).not.toBe(lineWith(editor, "two").style.paddingLeft);
  });

  it("Enter goes on with it on the next line", async () => {
    const { view } = await open("> Wise|");
    await userEvent.keyboard("{Enter}words");
    expect(text(view)).toBe("> Wise\n> words");
  });

  it("Enter goes on with a quote in it, or a list", async () => {
    const { view } = await open("> > - one|");
    await userEvent.keyboard("{Enter}two");
    expect(text(view)).toBe("> > - one\n> > - two");
  });

  it("Enter after a numbered item in it writes the next number; after a task, one to do", async () => {
    const { view } = await open("> 1. one|");
    await userEvent.keyboard("{Enter}two");
    expect(text(view)).toBe("> 1. one\n> 2. two");
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "> - [x] one" }, selection: { anchor: 11 } }));
    await userEvent.keyboard("{Enter}two");
    expect(text(view)).toBe("> - [x] one\n> - [ ] two");
  });

  it("Enter on an empty item in it ends the list, not the quote", async () => {
    const { view } = await open("> - one\n> - |");
    await userEvent.keyboard("{Enter}");
    expect(text(view)).toBe("> - one\n> ");
  });

  it("Enter on an empty line of it ends it", async () => {
    const { view } = await open("> Wise\n> |");
    await userEvent.keyboard("{Enter}After");
    expect(text(view)).toBe("> Wise\n\nAfter");
  });

  it("Enter after a callout's title goes on in the callout", async () => {
    const { view } = await open("> [!note] Title|");
    await userEvent.keyboard("{Enter}Text");
    expect(text(view)).toBe("> [!note] Title\n> Text");
  });
});

describe("A callout", () => {
  const icon = (editor: HTMLElement) => editor.querySelector<HTMLElement>(".cm-callout-icon");

  it("shows its type's icon and its title in its colour; its text isn't", async () => {
    const { editor } = await open("> [!warning] Careful\n> Never reuse it.\n\nAfter");

    expect(icon(editor)).toHaveAccessibleName("Warning");
    expect(lineWith(editor, "Careful")).toHaveTextContent(/^Careful$/);
    expect(lineWith(editor, "Careful")).toHaveClass("cm-callout-title");
    expect(lineWith(editor, "Careful").getAttribute("style")).toContain("236, 117, 0");
    expect(bars(lineWith(editor, "Careful"))).toBe(1);
    expect(bars(lineWith(editor, "Never"))).toBe(1);
    expect(lineWith(editor, "Never").getAttribute("style")).not.toContain("236, 117, 0");
    expect(lineWith(editor, "Never")).not.toHaveClass("cm-callout-title");
  });

  it("without a title, shows its type", async () => {
    const { editor } = await open("> [!tip]\n> Text.\n\nAfter");

    expect(lines(editor).find((line) => line.classList.contains("cm-callout-title"))).toHaveTextContent(/^Tip$/);
  });

  it.each([
    ["faq", "236, 117, 0"],
    ["CAUTION", "236, 117, 0"],
    ["check", "8, 185, 78"],
    ["danger", "233, 49, 71"],
    ["cite", "158, 158, 158"],
    ["made-up", "8, 109, 221"],
  ])("of type %s is coloured as in Obsidian", async (type, colour) => {
    const { editor } = await open(`> [!${type}] Title\n> Text.\n\nAfter`);

    expect(lineWith(editor, "Title").getAttribute("style")).toContain(colour);
  });

  it("shows its title's code while the cursor is on it", async () => {
    const { editor } = await open("> [!tip] Ti|tle\n> Text.");

    expect(lineWith(editor, "Title")).toHaveTextContent("> [!tip] Title");
    expect(lineWith(editor, "Text.")).toHaveTextContent(/^Text\.$/);
  });

  describe("that folds", () => {
    const arrow = (editor: HTMLElement) => within(editor).getByRole("button", { name: /(Expand|Collapse) callout/ });
    const press = (editor: HTMLElement) => fireEvent.mouseDown(arrow(editor), { button: 0 });

    it("with -, is closed at first; its arrow opens it", async () => {
      const { editor, view } = await open("> [!tip]- Title\n> Hidden.\n\nAfter");
      expect(editor).not.toHaveTextContent("Hidden.");
      expect(arrow(editor)).toHaveAttribute("aria-expanded", "false");

      press(editor);

      expect(editor).toHaveTextContent("Hidden.");
      expect(arrow(editor)).toHaveAttribute("aria-expanded", "true");
      expect(text(view)).toBe("> [!tip]- Title\n> Hidden.\n\nAfter");
    });

    it("with +, is open at first; its arrow closes it", async () => {
      const { editor } = await open("> [!tip]+ Title\n> Shown.\n\nAfter");
      expect(editor).toHaveTextContent("Shown.");

      press(editor);

      expect(editor).not.toHaveTextContent("Shown.");
    });

    it("stays as it was left while the note changes above it", async () => {
      const { editor, view } = await open("Top\n\n> [!tip]- Title\n> Text.\n\nAfter");
      press(editor);

      act(() => view.dispatch({ changes: { from: 0, insert: "New " } }));

      expect(editor).toHaveTextContent("Text.");
    });

    it("opens when the cursor gets in it", async () => {
      const { editor, view } = await open("> [!tip]- Title\n> Hidden.\n\nAfter");

      act(() => view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf("Hidden") + 2 } }));

      expect(editor).toHaveTextContent("Hidden.");
    });

    it("has an arrow only with - or +, and something in it", async () => {
      const { editor } = await open("> [!tip] Title\n> Text.\n\n> [!note]- Alone\n\nAfter");

      expect(within(editor).queryByRole("button", { name: /callout/ })).toBeNull();
    });
  });
});
