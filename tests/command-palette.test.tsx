// One panel to find things, like VS Code's: ⌘P (File › Go to File…) looks for notes, PDFs and link files
// by name, and, once words are typed, Zotero's papers with a PDF (by title, authors or year);
// ⌘⇧P (View › Command Palette…) is the same panel starting with ">", which looks for commands
// instead (settings, new notes, the explorer, pages…). Typing or deleting the ">" switches.
// Looking for files also looks inside them: the lines with what's typed are listed after the files
// whose names match, the notes' and then the PDFs' (a few of each), and choosing one opens the file
// with the match selected, or found on its page.

import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { forgetPdfTexts } from "../src/explorer/searchWorkspace";
import * as pdf from "../src/workspace/pdf";
import { chooseInMenu, file, folder, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");
vi.mock("../src/workspace/pdf");

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  vi.mocked(api.listFiles).mockResolvedValue([
    folder("Papers", [file("Papers/Attention.typ"), file("Papers/attention.pdf")]),
    file("Ideas.md"),
    file("Reading list.typ"),
  ]);
  vi.mocked(api.readNote).mockResolvedValue("First.\n\nSecond.");
  forgetPdfTexts();
  setUpPdf(["Nothing here.", "Or here."]);
});

/** The PDFs' pages. */
function setUpPdf(pages: string[]) {
  vi.mocked(pdf.openPdf).mockImplementation(async () => ({
    pages: pages.length,
    close: () => {},
    page: async (number) => ({
      width: 600,
      height: 800,
      draw: async () => {},
      text: async (container) => {
        const span = document.createElement("span");
        span.textContent = pages[number - 1];
        container.replaceChildren(span);
      },
      plainText: async () => pages[number - 1],
    }),
  }));
}

async function openPalette(item: "File › Go to File…" | "View › Command Palette…" = "File › Go to File…") {
  render(<App />);
  await screen.findByText("Ideas.md");
  await chooseInMenu(item);
  return screen.getByRole("dialog", { name: "Go to file or command" });
}

const field = () => screen.getByRole("combobox", { name: "Search files, or > for commands" });
const options = () => screen.queryAllByRole("option").map((option) => option.textContent);

describe("Finding a note (⌘P)", () => {
  it("opens with the field ready to type in, listing the notes and PDFs", async () => {
    await openPalette();

    expect(field()).toHaveFocus();
    expect(field()).toHaveValue("");
    expect(options()).toEqual(["attention.pdfPapers", "Attention.typPapers", "Ideas.md", "Reading list.typ"]);
  });

  it("leaves out other files", async () => {
    vi.mocked(api.listFiles).mockResolvedValue([file("Ideas.md"), file("data.csv"), file("diagram.png")]);
    await openPalette();

    expect(options()).toEqual(["Ideas.md"]);
  });

  it("choosing a link file opens it in the browser", async () => {
    vi.mocked(api.listFiles).mockResolvedValue([file("Ideas.md"), file("Typst.url"), file("Docs.webloc")]);
    await openPalette();
    expect(options()).toEqual(["Docs.webloc", "Ideas.md", "Typst.url"]);

    await userEvent.keyboard("typst{Enter}");

    expect(api.openLink).toHaveBeenCalledWith("Typst.url");
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("choosing a PDF opens it", async () => {
    await openPalette();

    await userEvent.keyboard("pdf{Enter}");

    expect(await screen.findByRole("tab", { name: "attention.pdf" })).toBeInTheDocument();
  });

  it("typing narrows the list to the notes whose name matches, letters in order", async () => {
    await openPalette();

    await userEvent.keyboard("rdlst");

    expect(options()).toEqual(["Reading list.typ"]);
  });

  it("a note's folder counts too, after the names that match", async () => {
    await openPalette();

    await userEvent.keyboard("papers");

    expect(options()).toEqual(["attention.pdfPapers", "Attention.typPapers"]);
  });

  it("Enter opens the first one", async () => {
    await openPalette();

    await userEvent.keyboard("idea{Enter}");

    expect(await screen.findByRole("textbox", { name: "Ideas.md" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Go to file or command" })).not.toBeInTheDocument();
  });

  it("↓ and ↑ choose another", async () => {
    await openPalette();

    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}");

    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Ideas");
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByRole("textbox", { name: "Ideas.md" })).toBeInTheDocument();
  });

  it("clicking one opens it", async () => {
    await openPalette();

    await userEvent.click(screen.getByRole("option", { name: /Reading list/ }));

    expect(await screen.findByRole("textbox", { name: "Reading list.typ" })).toBeInTheDocument();
  });

  it("says so when nothing matches", async () => {
    const palette = await openPalette();

    await userEvent.keyboard("zzz");

    expect(await within(palette).findByText("No files match.")).toBeInTheDocument();
  });

  it("Escape closes it", async () => {
    await openPalette();

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("dialog", { name: "Go to file or command" })).not.toBeInTheDocument();
  });

  it("Escape is used up in closing it, so the Mac doesn't also take it to leave full screen", async () => {
    await openPalette();

    const notTaken = fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });

    expect(notTaken).toBe(false);
    expect(screen.queryByRole("dialog", { name: "Go to file or command" })).not.toBeInTheDocument();
  });

  it("clicking outside closes it", async () => {
    await openPalette();

    await userEvent.click(document.body);

    expect(screen.queryByRole("dialog", { name: "Go to file or command" })).not.toBeInTheDocument();
  });
});

describe("Commands (⌘⇧P)", () => {
  it("is the same panel, starting with >", async () => {
    await openPalette("View › Command Palette…");

    expect(field()).toHaveValue(">");
    expect(options()).toContain("Settings: Open Settings");
  });

  it("typing > in the file search switches to commands, and deleting it switches back", async () => {
    await openPalette();

    await userEvent.keyboard(">");
    expect(options()).toContain("Settings: Open Settings");

    await userEvent.keyboard("{Backspace}");
    expect(options()).toContain("Ideas.md");
  });

  it("typing after > narrows the commands", async () => {
    await openPalette("View › Command Palette…");

    await userEvent.keyboard("handles");

    expect(options()).toEqual(["Settings: Turn Off Block Handles"]);
  });

  it("Settings: Open Settings opens the settings panel", async () => {
    await openPalette("View › Command Palette…");

    await userEvent.keyboard("open settings{Enter}");

    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Go to file or command" })).not.toBeInTheDocument();
  });

  it("a setting can be changed straight from here, and is saved", async () => {
    await openPalette("View › Command Palette…");

    await userEvent.keyboard("block handles{Enter}");

    expect(api.saveEditorSettings).toHaveBeenCalledWith({ blockHandles: false, boardBackground: "plain" });
    await chooseInMenu("View › Command Palette…");
    await userEvent.keyboard("block handles");
    expect(options()).toEqual(["Settings: Turn On Block Handles"]);
  });

  it("has the app's actions too, like a new note", async () => {
    await openPalette("View › Command Palette…");

    await userEvent.keyboard("new markdown{Enter}");

    expect(api.createNote).toHaveBeenCalledWith("markdown");
  });

  it("and the views, like showing a note's preview", async () => {
    await openPalette("View › Command Palette…");

    await userEvent.keyboard("show preview{Enter}");

    expect(api.saveShowPages).toHaveBeenCalledWith(true);
  });

  it("says so when no command matches", async () => {
    const palette = await openPalette("View › Command Palette…");

    await userEvent.keyboard("zzz");

    expect(within(palette).getByText("No commands match.")).toBeInTheDocument();
  });
});

describe("Searching the text inside notes (⌘P)", () => {
  const IDEAS = "# Ideas\n\nTry attention.";
  const match: api.TextMatch = { path: "Ideas.md", line: 3, column: 4, length: 9, preview: "Try attention.", previewColumn: 4 };

  beforeEach(() => {
    vi.mocked(api.readNote).mockImplementation(async (path) => (path === "Ideas.md" ? IDEAS : "First.\n\nSecond."));
    vi.mocked(api.searchNotes).mockImplementation(async (query) => (query === "attention" ? [match] : []));
  });

  const noteView = (name: string) =>
    EditorView.findFromDOM(screen.getByRole("textbox", { name }).closest<HTMLElement>(".cm-editor")!)!;

  it("lists the lines with what's typed, after the notes whose names match, with the note each is in", async () => {
    await openPalette();

    await userEvent.keyboard("attention");

    await vi.waitFor(() => expect(options()).toEqual(["attention.pdfPapers", "Attention.typPapers", "Try attention.Ideas.md"]));
    expect(screen.getByText("In notes")).toBeInTheDocument();
  });

  it("the words found are highlighted", async () => {
    await openPalette();

    await userEvent.keyboard("attention");

    const found = await screen.findByRole("option", { name: /Try attention/ });
    expect(found.querySelector("mark")).toHaveTextContent("attention");
  });

  it("choosing one opens the note with the match selected", async () => {
    await openPalette();
    await userEvent.keyboard("attention");
    const found = await screen.findByRole("option", { name: /Try attention/ });

    await userEvent.click(found);

    await screen.findByRole("textbox", { name: "Ideas.md" });
    await vi.waitFor(() => {
      const { from, to } = noteView("Ideas.md").state.selection.main;
      expect(IDEAS.slice(from, to)).toBe("attention");
    });
    expect(screen.getByRole("textbox", { name: "Ideas.md" })).toHaveFocus();
  });

  it("in the note that's open already, the selection moves to the match", async () => {
    await openPalette();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByText("Ideas.md"));
    await screen.findByRole("textbox", { name: "Ideas.md" });

    await chooseInMenu("File › Go to File…");
    await userEvent.keyboard("attention");
    await userEvent.click(await screen.findByRole("option", { name: /Try attention/ }));

    await vi.waitFor(() => {
      const { from, to } = noteView("Ideas.md").state.selection.main;
      expect(IDEAS.slice(from, to)).toBe("attention");
    });
  });

  it("one letter doesn't search inside notes yet", async () => {
    await openPalette();

    await userEvent.keyboard("a");
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(api.searchNotes).not.toHaveBeenCalled();
  });

  it("commands don't search inside notes", async () => {
    await openPalette("View › Command Palette…");

    await userEvent.keyboard("attention");
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(api.searchNotes).not.toHaveBeenCalled();
  });

  it("what was just typed in a note is saved first, so it's found too", async () => {
    render(<App />);
    await userEvent.click(await screen.findByText("Reading list.typ"));
    const view = await vi.waitFor(() => noteView("Reading list.typ"));
    act(() => view.dispatch({ changes: { from: 0, insert: "attention " } }));

    await chooseInMenu("File › Go to File…");
    await userEvent.keyboard("attention");

    await vi.waitFor(() => expect(api.searchNotes).toHaveBeenCalled());
    const saved = vi.mocked(api.saveNote).mock.invocationCallOrder[0];
    expect(saved).toBeLessThan(vi.mocked(api.searchNotes).mock.invocationCallOrder[0]);
  });
});

describe("Searching the text inside PDFs (⌘P)", () => {
  const pdfMatches = () => screen.queryAllByRole("option").filter((option) => /p\. \d/.test(option.textContent!)).map((option) => option.textContent);

  it("lists the matches after the notes', each with its PDF and page", async () => {
    setUpPdf(["We use transformers here.", "More on transformers."]);
    vi.mocked(api.searchNotes).mockResolvedValue([{ path: "Ideas.md", line: 1, column: 0, length: 12, preview: "transformers", previewColumn: 0 }]);
    await openPalette();

    await userEvent.keyboard("transformers");

    await vi.waitFor(() =>
      expect(options()).toEqual(["transformersIdeas.md", "We use transformers here.p. 1 · attention.pdf", "More on transformers.p. 2 · attention.pdf"]),
    );
    expect(screen.getByText("In PDFs")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /We use/ }).querySelector("mark")).toHaveTextContent("transformers");
  });

  it("choosing one opens the PDF at its page, with the match found", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    Range.prototype.getClientRects = () => [{ left: 10, top: 40, width: 60, height: 14, right: 70, bottom: 54 }] as unknown as DOMRectList;
    setUpPdf(["We use transformers here.", "More on transformers."]);
    await openPalette();
    await userEvent.keyboard("transformers");

    await userEvent.click(await screen.findByRole("option", { name: /More on/ }));

    expect(await screen.findByRole("tab", { name: "attention.pdf" })).toBeInTheDocument();
    expect(await screen.findByRole("searchbox", { name: "Find" })).toHaveValue("transformers");
    expect(await screen.findByText("2 of 2")).toBeInTheDocument();
  });

  it("lists a few of each PDF's, so there's room for the others'", async () => {
    setUpPdf(["word word word word word word"]);
    await openPalette();

    await userEvent.keyboard("word");

    await vi.waitFor(() => expect(pdfMatches()).toHaveLength(3));
  });

  it("two letters don't search inside them yet", async () => {
    setUpPdf(["We use transformers here."]);
    await openPalette();

    await userEvent.keyboard("us");
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(pdf.openPdf).not.toHaveBeenCalled();
  });

  it("says it's searching until they've all been read", async () => {
    let read = () => {};
    vi.mocked(pdf.openPdf).mockImplementation(() => new Promise((_, reject) => (read = () => reject(new Error("broken")))));
    const palette = await openPalette();

    await userEvent.keyboard("zzz");

    expect(await within(palette).findByText("Searching PDFs…")).toBeInTheDocument();
    expect(within(palette).queryByText("No files match.")).not.toBeInTheDocument();
    await vi.waitFor(() => expect(pdf.openPdf).toHaveBeenCalled());
    act(() => read());
    expect(await within(palette).findByText("No files match.")).toBeInTheDocument();
  });

  it("what's found for the text typed before isn't listed", async () => {
    setUpPdf(["alpha beta"]);
    await openPalette();
    await userEvent.keyboard("alpha");
    await vi.waitFor(() => expect(pdfMatches()).toHaveLength(1));

    await userEvent.keyboard("xyz");

    await vi.waitFor(() => expect(pdfMatches()).toHaveLength(0));
  });
});

describe("Zotero's papers (⌘P)", () => {
  const paper = (id: string, title: string, authors: string[], year: number, has = true): api.ZoteroItem => ({ id, title, authors, year, kind: "journalArticle", pdf: has });
  const library: api.ZoteroLibrary = {
    libraries: [
      {
        id: "user",
        name: "My Library",
        collections: [{ key: "OLD", name: "Old", parent: null, items: ["HIDE0001"] }],
        items: [
          paper("GPT30001", "Language Models are Few-Shot Learners", ["Brown", "Mann"], 2020),
          paper("NOPDF001", "Language without a PDF", ["Brown"], 2021, false),
          paper("HIDE0001", "Hidden language", ["Brown"], 2022),
        ],
      },
    ],
  };

  beforeEach(() => {
    vi.mocked(api.zoteroLibrary).mockResolvedValue(library);
    Element.prototype.scrollIntoView = vi.fn();
    Range.prototype.getClientRects = () => [{ left: 10, top: 40, width: 60, height: 14, right: 70, bottom: 54 }] as unknown as DOMRectList;
  });

  it("aren't listed until words are typed", async () => {
    await openPalette();

    expect(options().join()).not.toContain("Language");
  });

  it("with a PDF are listed after the files, by title, authors or year", async () => {
    vi.mocked(api.listFiles).mockResolvedValue([file("Ideas.md"), file("Brown notes.md")]);
    await openPalette();
    await userEvent.keyboard("brown 2020");
    await vi.waitFor(() => expect(options()).toEqual(["Language Models are Few-Shot LearnersBrown, Mann 2020"]));
    await userEvent.clear(field());
    await userEvent.keyboard("brown");

    await vi.waitFor(() => expect(options()).toEqual(["Brown notes.md", "Hidden languageBrown 2022", "Language Models are Few-Shot LearnersBrown, Mann 2020"]));
    expect(options().join()).not.toContain("without a PDF");
    expect(screen.getByText("In Zotero")).toBeInTheDocument();
  });

  it("hidden in the workspace's Library aren't listed, nor searched", async () => {
    vi.mocked(api.getHiddenInLibrary).mockResolvedValue(["user/collections/OLD"]);
    setUpPdf(["Some language here."]);
    await openPalette();

    await userEvent.keyboard("language");

    await vi.waitFor(() => expect(api.readZoteroPdf).toHaveBeenCalledWith("GPT30001"));
    await screen.findAllByRole("option", { name: /p\. 1 · Language Models/ });
    expect(options().join()).not.toContain("Hidden");
    expect(api.readZoteroPdf).not.toHaveBeenCalledWith("HIDE0001");
  });

  it("choosing one opens its PDF, named by its title", async () => {
    await openPalette();
    await userEvent.keyboard("few-shot");

    await userEvent.click(await screen.findByRole("option", { name: /Few-Shot Learners/ }));

    expect(await screen.findByRole("tab", { name: "Language Models are Few-Shot Learners" })).toBeInTheDocument();
  });

  it("are searched inside, after the workspace's PDFs; choosing a match opens the paper at it", async () => {
    setUpPdf(["Nothing.", "More on transformers."]);
    vi.mocked(api.getHiddenInLibrary).mockResolvedValue(["user/collections/OLD"]);
    await openPalette();
    await userEvent.keyboard("transformers");
    await vi.waitFor(() =>
      expect(options()).toEqual(["More on transformers.p. 2 · attention.pdf", "More on transformers.p. 2 · Language Models are Few-Shot Learners"]),
    );

    await userEvent.click(screen.getByRole("option", { name: /Language Models/ }));

    expect(await screen.findByRole("tab", { name: "Language Models are Few-Shot Learners" })).toBeInTheDocument();
    expect(await screen.findByRole("searchbox", { name: "Find" })).toHaveValue("transformers");
  });

  it("whose PDF can't be read are left out of the search", async () => {
    setUpPdf(["Some transformers."]);
    vi.mocked(api.readZoteroPdf).mockRejectedValue("Zotero hasn't downloaded it.");
    await openPalette();

    await userEvent.keyboard("transformers");

    await vi.waitFor(() => expect(options()).toEqual(["Some transformers.p. 1 · attention.pdf"]));
    await vi.waitFor(() => expect(screen.queryByText("Searching PDFs…")).not.toBeInTheDocument());
  });

  it("without Zotero, there are just none", async () => {
    vi.mocked(api.zoteroLibrary).mockRejectedValue("No Zotero.");
    const palette = await openPalette();

    await userEvent.keyboard("zzz");

    expect(await within(palette).findByText("No files match.")).toBeInTheDocument();
  });
});
