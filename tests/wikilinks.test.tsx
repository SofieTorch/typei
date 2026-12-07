// Obsidian's links, so a vault opens as a workspace as it is (which file a name means, and the
// graph, are specified in src-tauri/tests/wikilinks.rs).
//
// In a Markdown note, `[[Ideas]]` is a link to the file named Ideas anywhere in the workspace,
// showing its name; `[[Ideas|my ideas]]` shows "my ideas"; `[[Paper#Methods]]` goes to a heading
// (by its text) and `[[Paper#^p-1a2b]]` to a paragraph. A name no note has is a new note, created
// in this note's folder when the link is first clicked.
//
// In an Obsidian vault (a folder with `.obsidian`, unless the vault's own setting says Markdown
// links), [[ writes wikilinks: `[[Ideas]]`, or its path when another file has the name
// (`[[Projects/Ideas]]`), with the extension for what isn't a Markdown note (`[[attention.pdf]]`).
// Elsewhere, Markdown links, as always.
//
// When files move or are renamed, wikilinks to them follow, keeping their part and shown text.
//
// An embed, `![[…]]` on a line of its own, shows the file in the note: a picture
// (`![[diagram.png|300]]`: 300 pixels wide), or another note's text (`![[Paper#Methods]]`: only
// that heading's section), styled but not editable there.

import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { setWorkspaceNotes } from "../src/editor/noteLinks";
import { setOption } from "../src/editor/styles";
import { relink } from "../src/explorer/relink";
import { findCitations } from "../src/pdf/annotations";
import { file, folder, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");
vi.mock("../src/workspace/pdf");

const PAPER = "# Intro\n\nSome context.\n\n# Methods\n\nWe did it. ^p-1a2b\n\n# Results\n\nIt worked.";

let notes: Record<string, string>;

/** The workspace's files as the explorer lists them, one folder deep. */
function listing(): api.FileEntry[] {
  const folders = [...new Set(Object.keys(notes).filter((p) => p.includes("/")).map((p) => p.split("/")[0]))].sort();
  return [
    ...folders.map((name) => folder(name, Object.keys(notes).filter((p) => p.startsWith(`${name}/`)).sort().map(file))),
    ...Object.keys(notes).filter((p) => !p.includes("/")).sort().map(file),
  ];
}

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Vault", path: "/Vault" });
  notes = {
    "Daily/Monday.md": "",
    "Projects/Ideas.md": "My ideas.",
    "Paper.md": PAPER,
    "Paper.typ": "",
    "Papers/attention.pdf": "",
    "assets/diagram.png": "",
  };
  vi.mocked(api.listFiles).mockImplementation(async () => listing());
  vi.mocked(api.readNote).mockImplementation(async (path) => {
    if (!(path in notes)) throw new Error("This note doesn't exist anymore.");
    return notes[path];
  });
  vi.mocked(api.saveNote).mockImplementation(async (path, text) => void (notes[path] = text));
  vi.mocked(api.createNoteAt).mockImplementation(async (path) => {
    notes[path] = "";
    return path;
  });
  vi.mocked(api.readWorkspaceFile).mockResolvedValue(new ArrayBuffer(4));
  Element.prototype.scrollIntoView = vi.fn();
});

async function openNote(path = "Daily/Monday.md") {
  render(<App />);
  if (path.includes("/")) await userEvent.click(await screen.findByRole("button", { name: path.split("/")[0] }));
  const name = path.split("/").pop()!;
  await userEvent.click(await screen.findByRole("button", { name }));
  const editor = await screen.findByRole("textbox", { name });
  const view = viewOf(editor);
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
  });
  return { editor, view };
}

const text = (view: EditorView) => view.state.doc.toString();
const viewOf = (editor: HTMLElement) => EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)!;
/** Chooses a file in the [[ list (the one in `folder`, when several have the name). */
const choose = async (label: string, folder?: string) => {
  const option = within(await screen.findByRole("listbox"))
    .getAllByRole("option")
    .find((o) => o.querySelector(".cm-completionLabel")?.textContent === label && (!folder || o.querySelector(".cm-completionDetail")?.textContent === folder))!;
  await userEvent.click(option);
};
const lineOf = (editor: HTMLElement, shown: string) => within(editor).getByText(shown).closest(".cm-line")!.textContent;

/** Clicks the link in a note (not while writing in it, so it's followed). */
function clickLink(editor: HTMLElement, shown: string) {
  act(() => viewOf(editor).contentDOM.blur());
  const link = within(editor).getByText(shown).closest<HTMLElement>(".cm-link")!;
  fireEvent.mouseDown(link, { button: 0 });
}

describe("A wikilink in a note", () => {
  it("shows the note's name, without its brackets", async () => {
    notes["Daily/Monday.md"] = "Thought about [[Ideas]] today.";
    const { editor } = await openNote();

    expect(within(editor).getByText("Ideas").closest(".cm-link")).not.toBeNull();
    expect(lineOf(editor, "Ideas")).toBe("Thought about Ideas today.");
  });

  it("shows the text written after a |", async () => {
    notes["Daily/Monday.md"] = "Thought about [[Ideas|my ideas]] today.";
    const { editor } = await openNote();

    expect(lineOf(editor, "my ideas")).toBe("Thought about my ideas today.");
  });

  it("clicking it opens the note with that name, wherever it is", async () => {
    notes["Daily/Monday.md"] = "Thought about [[Ideas]] today.";
    const { editor } = await openNote();

    clickLink(editor, "Ideas");

    expect(await screen.findByRole("textbox", { name: "Ideas.md" })).toBeInTheDocument();
    expect(api.createNoteAt).not.toHaveBeenCalled();
  });

  it("goes to a heading by its text", async () => {
    notes["Daily/Monday.md"] = "[[Paper#Results]]";
    const { editor } = await openNote();

    clickLink(editor, "Paper#Results");

    const view = viewOf(await screen.findByRole("textbox", { name: "Paper.md" }));
    await vi.waitFor(() => expect(view.state.selection.main.head).toBe(text(view).indexOf("# Results")));
  });

  it("goes to a paragraph by its ^ mark", async () => {
    notes["Daily/Monday.md"] = "[[Paper#^p-1a2b|what we did]]";
    const { editor } = await openNote();

    clickLink(editor, "what we did");

    const view = viewOf(await screen.findByRole("textbox", { name: "Paper.md" }));
    await vi.waitFor(() => expect(view.state.selection.main.head).toBe(text(view).indexOf("We did")));
  });

  it("opens a PDF named with its extension", async () => {
    notes["Daily/Monday.md"] = "[[attention.pdf]]";
    const { editor } = await openNote();

    clickLink(editor, "attention.pdf");

    expect(await screen.findByRole("tab", { name: /attention\.pdf/ })).toBeInTheDocument();
  });

  it("a name no note has yet is created in this note's folder, then opened", async () => {
    notes["Daily/Monday.md"] = "[[Big idea]]";
    const { editor } = await openNote();

    clickLink(editor, "Big idea");

    expect(await screen.findByRole("textbox", { name: "Big idea.md" })).toBeInTheDocument();
    expect(api.createNoteAt).toHaveBeenCalledWith("Daily/Big idea.md");
  });

  it("hovering it says which file it goes to", async () => {
    notes["Daily/Monday.md"] = "Thought about [[Ideas]] today.";
    const { editor } = await openNote();

    fireEvent.mouseOver(within(editor).getByText("Ideas"));

    expect(await screen.findByRole("tooltip")).toHaveTextContent("Projects/Ideas.md");
  });

  it("isn't one in a Typst note", async () => {
    notes["Paper.typ"] = "[[Ideas]]";
    const { editor } = await openNote("Paper.typ");

    expect(editor.querySelector(".cm-link")).toBeNull();
  });
});

describe("Typing [[ in an Obsidian vault", () => {
  beforeEach(() => vi.mocked(api.usesWikilinks).mockResolvedValue(true));

  it("choosing a note writes a wikilink to it", async () => {
    const { view } = await openNote();

    await userEvent.keyboard("[[[[Ide");
    await choose("Ideas.md");

    expect(text(view)).toBe("[[Ideas]]");
  });

  it("a name that means another file is written as its path", async () => {
    notes["Archive/Old/Ideas.md"] = "";
    const { view } = await openNote();

    await userEvent.keyboard("[[[[Ide");
    await choose("Ideas.md", "Archive/Old");

    expect(text(view)).toBe("[[Archive/Old/Ideas]]");
  });

  it("a file that isn't a Markdown note keeps its extension", async () => {
    const { view } = await openNote();

    await userEvent.keyboard("[[[[attention");
    await choose("attention.pdf");

    expect(text(view)).toBe("[[attention.pdf]]");
  });

  it("a heading is linked by its text", async () => {
    const { view } = await openNote();

    await userEvent.keyboard("[[[[Paper.md#");
    await choose("Results");

    expect(text(view)).toBe("[[Paper#Results]]");
  });

  it("leaving what was typed keeps it as it is", async () => {
    const { view } = await openNote();

    await userEvent.keyboard("[[[[Big idea");
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(text(view)).toBe("[[Big idea]]");
  });

  it("a Typst note still gets a Typst link", async () => {
    const { view } = await openNote("Paper.typ");

    await userEvent.keyboard("[[[[Ide");
    await choose("Ideas.md");

    expect(text(view)).toBe('#link("Projects/Ideas.md")[Ideas]');
  });
});

describe("Typing [[ outside a vault", () => {
  it("writes a Markdown link, as always", async () => {
    const { view } = await openNote();

    await userEvent.keyboard("[[[[Ide");
    await choose("Ideas.md");

    expect(text(view)).toBe("[Ideas](../Projects/Ideas.md)");
  });
});

describe("Wikilinks to what moved", () => {
  const files = () => Object.keys(notes);
  const move = (from: string, to: string) => {
    notes[to] = notes[from];
    delete notes[from];
  };

  it("follow a renamed note, keeping their part and shown text", async () => {
    notes["Daily/Monday.md"] = "[[Ideas]], [[Ideas|mine]] and\n\n![[Ideas#Plan]]";
    move("Projects/Ideas.md", "Projects/Thoughts.md");

    await relink(["Daily/Monday.md", "Projects/Thoughts.md", "Paper.md"], [{ from: "Projects/Ideas.md", to: "Projects/Thoughts.md" }], [], files());

    expect(notes["Daily/Monday.md"]).toBe("[[Thoughts]], [[Thoughts|mine]] and\n\n![[Thoughts#Plan]]");
  });

  it("stay as they are when the name still says which note", async () => {
    notes["Daily/Monday.md"] = "[[Ideas]]";
    move("Projects/Ideas.md", "Archive/Ideas.md");

    await relink(["Daily/Monday.md", "Archive/Ideas.md"], [{ from: "Projects/Ideas.md", to: "Archive/Ideas.md" }], [], files());

    expect(notes["Daily/Monday.md"]).toBe("[[Ideas]]");
  });

  it("a moved note's own wikilinks still go to the same notes", async () => {
    notes["Archive/Ideas.md"] = "";
    notes["Projects/Plan.md"] = "[[Ideas]]";
    move("Projects/Plan.md", "Plan.md");

    await relink(["Plan.md", "Archive/Ideas.md", "Projects/Ideas.md"], [{ from: "Projects/Plan.md", to: "Plan.md" }], [], files());

    expect(notes["Plan.md"]).toBe("[[Projects/Ideas]]");
  });

  it("to a note not created yet stay as they are", async () => {
    notes["Daily/Monday.md"] = "[[Big idea]]";
    move("Daily/Monday.md", "Monday.md");

    await relink(["Monday.md"], [{ from: "Daily/Monday.md", to: "Monday.md" }], [], files());

    expect(notes["Monday.md"]).toBe("[[Big idea]]");
  });
});

describe("An embed", () => {
  const shownImage = (editor: HTMLElement) => editor.querySelector<HTMLImageElement>(".cm-image img");

  it("of a picture shows it in place of its line", async () => {
    notes["Daily/Monday.md"] = "Intro.\n\n![[diagram.png]]\n\nAfter.";
    const { editor } = await openNote();

    await vi.waitFor(() => expect(shownImage(editor)?.getAttribute("src")).toMatch(/^blob:|^data:/));
    expect(api.readWorkspaceFile).toHaveBeenCalledWith("assets/diagram.png");
  });

  it("of a picture shows its width in pixels", async () => {
    notes["Daily/Monday.md"] = "Intro.\n\n![[diagram.png|300]]\n\nAfter.";
    const { editor } = await openNote();

    await vi.waitFor(() => expect(editor.querySelector<HTMLElement>(".cm-image-frame")!.style.width).toBe("300px"));
  });

  it("of a note shows its text, not editable there", async () => {
    notes["Daily/Monday.md"] = "Intro.\n\n![[Ideas]]\n\nAfter.";
    const { editor } = await openNote();

    const shown = await within(editor).findByRole("textbox", { name: "Shown from Ideas.md" });
    expect(shown).toHaveTextContent("My ideas.");
    expect(shown).toHaveAttribute("contenteditable", "false");
  });

  it("of a heading shows only its section", async () => {
    notes["Daily/Monday.md"] = "Intro.\n\n![[Paper#Methods]]\n\nAfter.";
    const { editor } = await openNote();

    const shown = await within(editor).findByRole("textbox", { name: "Shown from Paper.md" });
    expect(shown).toHaveTextContent("We did it.");
    expect(shown).not.toHaveTextContent("Some context.");
    expect(shown).not.toHaveTextContent("It worked.");
  });

  it("of a note shows the code while the cursor is on its line", async () => {
    notes["Daily/Monday.md"] = "Intro.\n\n![[Ideas]]\n\nAfter.";
    const { editor, view } = await openNote();

    act(() => view.dispatch({ selection: { anchor: text(view).indexOf("![[") + 3 } }));

    expect(within(editor).queryByRole("textbox", { name: "Shown from Ideas.md" })).not.toBeInTheDocument();
  });

  it("of a note that isn't there says so", async () => {
    notes["Daily/Monday.md"] = "Intro.\n\n![[Gone]]\n\nAfter.";
    const { editor } = await openNote();

    expect(await within(editor).findByText("Note not found: Gone")).toBeInTheDocument();
  });

  it("of a note has its name, to open it", async () => {
    notes["Daily/Monday.md"] = "Intro.\n\n![[Ideas]]\n\nAfter.";
    const { editor } = await openNote();

    await userEvent.click(await within(editor).findByRole("button", { name: "Open Ideas.md" }));

    expect(await screen.findByRole("textbox", { name: "Ideas.md" })).toBeInTheDocument();
  });

  it("written as a Markdown link (Obsidian's other link style) shows the note too, not a picture", async () => {
    notes["Daily/Monday.md"] = "Intro.\n\n![Ideas](../Projects/Ideas.md)\n\nAfter.";
    const { editor } = await openNote();

    const shown = await within(editor).findByRole("textbox", { name: "Shown from Ideas.md" });
    expect(shown).toHaveTextContent("My ideas.");
    expect(editor.querySelector(".cm-image")).toBeNull();
  });

  it("written as a Markdown link to a heading shows its section, with %20 for spaces", async () => {
    notes["Daily/My paper.md"] = PAPER;
    notes["Daily/Monday.md"] = "Intro.\n\n![My paper](My%20paper.md#methods)\n\nAfter.";
    const { editor } = await openNote();

    const shown = await within(editor).findByRole("textbox", { name: "Shown from My paper.md" });
    expect(shown).toHaveTextContent("We did it.");
    expect(shown).not.toHaveTextContent("It worked.");
  });

  it("of a note shows its lines as its editor does, blank ones too", async () => {
    notes["Paper.typ"] = "= Intro\n\nSome context.\n\nMore of it.";
    notes["Daily/Monday.md"] = "Intro.\n\n![[Paper.typ]]\n\nAfter.";
    const { editor } = await openNote();

    const shown = await within(editor).findByRole("textbox", { name: "Shown from Paper.typ" });
    expect([...shown.querySelectorAll(":scope > .cm-line")].map((line) => line.textContent)).toEqual(["Intro", "", "Some context.", "", "More of it."]);
  });

  it("of a note that embeds itself shows it only once", async () => {
    notes["Daily/Monday.md"] = "Intro.\n\n![[Monday]]\n\nAfter.";
    const { editor } = await openNote();

    expect(await within(editor).findByText("Monday.md is already shown here")).toBeInTheDocument();
  });
});

describe("Wikilinks elsewhere", () => {
  it("a citation of a PDF written as a wikilink is found, with its part", async () => {
    setWorkspaceNotes(listing());

    const found = findCitations("Papers/attention.pdf", [{ path: "Daily/Monday.md", text: "RNNs are slow. [[attention.pdf#page=3&quote=The%20dominant|p. 3]]", source: false }]);

    expect(found).toEqual([expect.objectContaining({ note: "Daily/Monday.md", page: 3, quote: "The dominant", text: "RNNs are slow. p. 3" })]);
  });

  it("giving a wikilink an address in the toolbar makes it a Markdown link showing the same text", () => {
    const text = "See [[Ideas|my ideas]] now.";
    const at = text.indexOf("my");

    const edit = setOption(text, "markdown", { from: at, to: at }, "link", "https://example.com")!;

    let changed = text;
    for (const { from, to, insert } of [...edit.changes].reverse()) changed = changed.slice(0, from) + insert + changed.slice(to);
    expect(changed).toBe("See [my ideas](https://example.com) now.");
  });
});
