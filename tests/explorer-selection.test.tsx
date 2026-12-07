// Selecting several files and folders in the explorer, to move or delete them together.
//
// - ⌘-click (Ctrl elsewhere) adds a row to the selection, or takes it out; ⇧-click selects the rows
//   from the one clicked last to this one, as shown. A plain click selects just that row, as ever.
// - Several selected rows are light blue. ⇧↑ ⇧↓ extend the selection, ⌘A selects every row shown,
//   Escape goes back to one.
// - Dragging a selected row drags them all; dragging, or right-clicking, another row selects just
//   that one. Files in a selected folder go along with it, in their place.
// - Deleting several asks once, saying how many. They go to the Trash.
// - Moves (of one or of several) are undone and redone in one step, links too. One that can't go
//   (its name is taken) stays where it is, and the rest still move.

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { isMac } from "../src/ui/platform";
import { chooseInMenu, file, folder, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");

/** The workspace on disk: files, and folders (ending in /). */
let disk: string[];
let notes: Record<string, string>;

/** The workspace's files as the explorer lists them: folders first, then by name. */
function listing(within = ""): api.FileEntry[] {
  const prefix = within ? `${within}/` : "";
  const inside = disk.filter((p) => p.startsWith(prefix) && p !== prefix).map((p) => p.slice(prefix.length));
  const names = [...new Set(inside.map((p) => p.split("/")[0] + (p.includes("/") ? "/" : "")))];
  names.sort((a, b) => Number(b.endsWith("/")) - Number(a.endsWith("/")) || a.localeCompare(b));
  return names.map((name) => (name.endsWith("/") ? folder(prefix + name.slice(0, -1), listing(prefix + name.slice(0, -1))) : file(prefix + name)));
}

const inIt = (path: string) => (p: string) => p === path || p.startsWith(`${path}/`);

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  // Shown: Empty, Papers (Old, attention.pdf), Aims.typ, Ideas.typ, Plan.typ.
  disk = ["Papers/", "Papers/attention.pdf", "Papers/Old/", "Papers/Old/draft.typ", "Empty/", "Aims.typ", "Ideas.typ", "Plan.typ"];
  notes = { "Papers/Old/draft.typ": "Draft.", "Aims.typ": "Aims.", "Ideas.typ": "Ideas.", "Plan.typ": "Plan." };
  vi.mocked(api.listFiles).mockImplementation(async () => listing());
  vi.mocked(api.getOpenFolders).mockResolvedValue(["Papers"]);
  vi.mocked(api.readNote).mockImplementation(async (path) => {
    if (!(path in notes)) throw new Error("This note doesn't exist anymore.");
    return notes[path];
  });
  vi.mocked(api.saveNote).mockImplementation(async (path, text) => void (notes[path] = text));
  vi.mocked(api.moveInto).mockImplementation(async (path, into) => {
    const to = (into ? `${into}/` : "") + path.split("/").pop();
    if (disk.some(inIt(to))) throw `There's already something called "${path.split("/").pop()}" there.`;
    const moved = (p: string) => (inIt(path)(p) ? to + p.slice(path.length) : p);
    disk = disk.map(moved);
    notes = Object.fromEntries(Object.entries(notes).map(([p, text]) => [moved(p), text]));
    return to;
  });
  vi.mocked(api.copyInto).mockImplementation(async (path, into) => {
    const to = (into ? `${into}/` : "") + path.split("/").pop();
    for (const p of disk.filter(inIt(path))) disk.push(to + p.slice(path.length));
    for (const [p, text] of Object.entries(notes)) if (inIt(path)(p)) notes[to + p.slice(path.length)] = text;
    return to;
  });
  vi.mocked(api.filesInFolder).mockImplementation(async (path) => disk.filter((p) => p.startsWith(`${path}/`) && !p.endsWith("/")).length);
  const remove = async (path: string) => void (disk = disk.filter((p) => !inIt(path)(p)));
  vi.mocked(api.deleteFile).mockImplementation(remove);
  vi.mocked(api.deleteFolder).mockImplementation(remove);
});

const files = () => within(screen.getByRole("region", { name: "Files" }));
const row = (name: string) => files().getByRole("button", { name });
const emptySpace = () => screen.getByTestId("files-empty-space");
const toggleKey = isMac ? { metaKey: true } : { ctrlKey: true };
const ctrl = isMac ? "Meta" : "Control";

/** The rows selected, when there are several. */
const several = () => files().queryAllByRole("button", { pressed: true }).map((button) => button.dataset.path);

async function openWorkspace() {
  render(<App />);
  await screen.findByRole("button", { name: "attention.pdf" });
}

/** Clicks a row as the mouse does, maybe holding a key. */
const click = (name: string, keys: object = {}) => fireEvent.click(row(name), keys);
const toggle = (name: string) => click(name, toggleKey);
const shiftClick = (name: string) => click(name, { shiftKey: true });

/** Selects several rows: the first clicked, the others ⌘-clicked. */
function select(...names: string[]) {
  const [first, ...others] = names;
  toggle(first);
  others.forEach(toggle);
}

function rightClick(element: HTMLElement) {
  fireEvent.contextMenu(element, { clientX: 40, clientY: 80 });
  return within(screen.getByRole("menu"));
}

const pressDelete = () => userEvent.keyboard(isMac ? "{Meta>}{Backspace}{/Meta}" : "{Delete}");

/** Drags a row onto another element and drops it there. */
function drag(from: HTMLElement, to: HTMLElement, keys: { altKey?: boolean; ctrlKey?: boolean } = {}) {
  const data = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    types: [],
    dropEffect: "none",
    effectAllowed: "all",
  };
  fireEvent.dragStart(from, { dataTransfer });
  fireEvent.dragEnter(to, { dataTransfer, ...keys });
  fireEvent.dragOver(to, { dataTransfer, ...keys });
  fireEvent.drop(to, { dataTransfer, ...keys });
  fireEvent.dragEnd(from, { dataTransfer });
}

describe("Selecting with the mouse", () => {
  it("⌘-click adds a row to the one clicked before", async () => {
    await openWorkspace();

    click("Ideas.typ");
    toggle("Plan.typ");

    expect(several()).toEqual(["Ideas.typ", "Plan.typ"]);
  });

  it("⌘-click again takes it out", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ", "Plan.typ");

    toggle("Ideas.typ");

    expect(several()).toEqual(["Aims.typ", "Plan.typ"]);
  });

  it("⌘-click selects a folder without opening or closing it, and a file without opening it", async () => {
    await openWorkspace();

    select("Papers", "Ideas.typ");

    expect(several()).toEqual(["Papers", "Ideas.typ"]);
    expect(row("Papers")).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it("⇧-click selects from the row clicked last to this one, across open folders", async () => {
    await openWorkspace();

    click("Ideas.typ");
    shiftClick("Old");

    expect(several()).toEqual(["Papers/Old", "Papers/attention.pdf", "Aims.typ", "Ideas.typ"]);
  });

  it("what's in a closed folder isn't in the range", async () => {
    vi.mocked(api.getOpenFolders).mockResolvedValue([]);
    render(<App />);
    await screen.findByRole("button", { name: "Aims.typ" });

    toggle("Empty");
    shiftClick("Aims.typ");

    expect(several()).toEqual(["Empty", "Papers", "Aims.typ"]);
  });

  it("another ⇧-click selects from the same row again", async () => {
    await openWorkspace();

    click("Aims.typ");
    shiftClick("Plan.typ");
    shiftClick("Ideas.typ");

    expect(several()).toEqual(["Aims.typ", "Ideas.typ"]);
  });

  it("a plain click selects just that row, as ever", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ", "Plan.typ");

    click("Ideas.typ");

    expect(several()).toEqual([]);
    expect(await screen.findByRole("tab", { name: "Ideas" })).toBeInTheDocument();
  });

  it("clicking the empty space below selects nothing", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");

    fireEvent.click(emptySpace());

    expect(several()).toEqual([]);
  });

  it("files hidden by closing their folder aren't selected anymore", async () => {
    await openWorkspace();
    select("attention.pdf", "Aims.typ", "Ideas.typ");

    await userEvent.click(within(screen.getByRole("toolbar", { name: "Files" })).getByRole("button", { name: "Files settings" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Collapse folders" }));

    expect(several()).toEqual(["Aims.typ", "Ideas.typ"]);
  });

  it("several selected rows are tinted with the accent colour (the logo's yellow), without the outline a single one has", async () => {
    await openWorkspace();

    select("Papers", "Ideas.typ");

    for (const look of [row("Papers"), row("Ideas.typ").closest("li")!]) {
      expect(look).toHaveClass("bg-accent-100");
      expect(look).not.toHaveClass("ring-1");
    }
  });

  it("double-clicking with ⌘ doesn't rename", async () => {
    await openWorkspace();

    fireEvent.doubleClick(row("Ideas.typ"), toggleKey);

    expect(screen.queryByRole("textbox", { name: "Note name" })).not.toBeInTheDocument();
  });
});

describe("Opening a file in a new pane, now ⌘-click selects", () => {
  it("right-click › Open in new pane does", async () => {
    await openWorkspace();
    click("Aims.typ");
    await screen.findByRole("tab", { name: "Aims" });

    await userEvent.click(rightClick(row("Ideas.typ")).getByRole("menuitem", { name: "Open in new pane" }));

    await vi.waitFor(() => expect(screen.getAllByRole("region", { name: "Pane" })).toHaveLength(2));
  });

  it("a web page (it opens in the browser), or a folder, has no such item", async () => {
    disk.push("Demo.html");
    await openWorkspace();

    expect(rightClick(row("Demo.html")).queryByRole("menuitem", { name: "Open in new pane" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(rightClick(row("Papers")).queryByRole("menuitem", { name: "Open in new pane" })).not.toBeInTheDocument();
  });
});

describe("Selecting with the keyboard", () => {
  it("⇧↓ and ⇧↑ extend the selection, and take it back", async () => {
    await openWorkspace();
    row("Aims.typ").focus();

    await userEvent.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
    expect(several()).toEqual(["Aims.typ", "Ideas.typ", "Plan.typ"]);
    expect(row("Plan.typ")).toHaveFocus();

    await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
    expect(several()).toEqual(["Aims.typ", "Ideas.typ"]);
  });

  it("a plain arrow selects one row again", async () => {
    await openWorkspace();
    row("Aims.typ").focus();
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");

    await userEvent.keyboard("{ArrowDown}");

    expect(several()).toEqual([]);
    expect(row("Plan.typ")).toHaveFocus();
  });

  it(`${isMac ? "⌘A" : "Ctrl+A"} selects every row shown`, async () => {
    await openWorkspace();
    row("Aims.typ").focus();

    await userEvent.keyboard(`{${ctrl}>}a{/${ctrl}}`);

    expect(several()).toEqual(["Empty", "Papers", "Papers/Old", "Papers/attention.pdf", "Aims.typ", "Ideas.typ", "Plan.typ"]);
  });

  it("Escape goes back to the row with the focus", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");

    await userEvent.keyboard("{Escape}");

    expect(several()).toEqual([]);
    expect(row("Ideas.typ")).toHaveFocus();
  });

  it("after taking a row out, the focus is on one that's still selected", async () => {
    // (So Delete never deletes the row just taken out.)
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");

    toggle("Ideas.typ");

    expect(row("Aims.typ")).toHaveFocus();
  });
});

describe("Moving several", () => {
  it("dragging one of them onto a folder moves them all there", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ", "Plan.typ");

    drag(row("Ideas.typ"), row("Empty"));

    await vi.waitFor(() => expect(disk).toEqual(expect.arrayContaining(["Empty/Aims.typ", "Empty/Ideas.typ", "Empty/Plan.typ"])));
    expect(api.moveInto).toHaveBeenCalledTimes(3);
  });

  it("they stay selected where they are now", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");

    drag(row("Ideas.typ"), row("Empty"));

    await vi.waitFor(() => expect(several()).toEqual(["Empty/Aims.typ", "Empty/Ideas.typ"]));
  });

  it("dragging a row that isn't selected moves only that one, and selects it", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");

    drag(row("Plan.typ"), row("Empty"));

    await vi.waitFor(() => expect(disk).toContain("Empty/Plan.typ"));
    expect(disk).toEqual(expect.arrayContaining(["Aims.typ", "Ideas.typ"]));
    expect(several()).toEqual([]);
  });

  it("files in a selected folder go along with it, in their place", async () => {
    await openWorkspace();
    select("Papers", "attention.pdf", "Ideas.typ");

    drag(row("Papers"), row("Empty"));

    await vi.waitFor(() => expect(disk).toEqual(expect.arrayContaining(["Empty/Papers/attention.pdf", "Empty/Ideas.typ"])));
    expect(vi.mocked(api.moveInto).mock.calls).toEqual([
      ["Papers", "Empty"],
      ["Ideas.typ", "Empty"],
    ]);
  });

  it("they can't be dropped in one of them", async () => {
    await openWorkspace();
    select("Papers", "Ideas.typ");

    drag(row("Ideas.typ"), row("Old"));

    expect(api.moveInto).not.toHaveBeenCalled();
  });

  it("the ones already in that folder stay", async () => {
    await openWorkspace();
    select("attention.pdf", "Ideas.typ");

    drag(row("Ideas.typ"), row("Papers"));

    await vi.waitFor(() => expect(disk).toContain("Papers/Ideas.typ"));
    expect(api.moveInto).toHaveBeenCalledTimes(1);
  });

  it(`holding ${isMac ? "⌥" : "Ctrl"} copies them all`, async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");

    drag(row("Ideas.typ"), row("Empty"), isMac ? { altKey: true } : { ctrlKey: true });

    await vi.waitFor(() => expect(disk).toEqual(expect.arrayContaining(["Aims.typ", "Ideas.typ", "Empty/Aims.typ", "Empty/Ideas.typ"])));
    expect(api.moveInto).not.toHaveBeenCalled();
  });

  it("links to every one of them are changed, and theirs still point to the same files", async () => {
    notes["Plan.typ"] = `#link("Aims.typ")[aims] and #link("Ideas.typ")[ideas]`;
    notes["Aims.typ"] = `#link("Ideas.typ")[ideas] and #link("Plan.typ")[plan]`;
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");

    drag(row("Aims.typ"), row("Empty"));

    await vi.waitFor(() => expect(notes["Plan.typ"]).toBe(`#link("Empty/Aims.typ")[aims] and #link("Empty/Ideas.typ")[ideas]`));
    await vi.waitFor(() => expect(notes["Empty/Aims.typ"]).toBe(`#link("Ideas.typ")[ideas] and #link("../Plan.typ")[plan]`));
  });

  it("one whose name is taken there stays, saying why; the others still move", async () => {
    disk.push("Empty/Ideas.typ");
    await openWorkspace();
    select("Aims.typ", "Ideas.typ", "Plan.typ");

    drag(row("Plan.typ"), row("Empty"));

    expect(await screen.findByText(`Couldn't move “Ideas.typ”: There's already something called "Ideas.typ" there.`)).toBeInTheDocument();
    expect(disk).toEqual(expect.arrayContaining(["Ideas.typ", "Empty/Aims.typ", "Empty/Plan.typ"]));
  });
});

describe("Undoing moves", () => {
  it("one Undo takes them all back, links too", async () => {
    notes["Plan.typ"] = `#link("Aims.typ")[aims] and #link("Papers/Old/draft.typ")[draft]`;
    const before = [...disk];
    await openWorkspace();
    select("Papers", "Aims.typ");
    drag(row("Aims.typ"), row("Empty"));
    await vi.waitFor(() => expect(notes["Plan.typ"]).toBe(`#link("Empty/Aims.typ")[aims] and #link("Empty/Papers/Old/draft.typ")[draft]`));

    await chooseInMenu("Edit › Undo");

    await vi.waitFor(() => expect(notes["Plan.typ"]).toBe(`#link("Aims.typ")[aims] and #link("Papers/Old/draft.typ")[draft]`));
    expect([...disk].sort()).toEqual(before.sort());
    expect(await screen.findByText(`Undone: moving 2 items to "Empty"`)).toBeInTheDocument();
  });

  it("each goes back to the folder it was in", async () => {
    await openWorkspace();
    select("attention.pdf", "Ideas.typ");
    drag(row("Ideas.typ"), row("Empty"));
    await vi.waitFor(() => expect(disk).toEqual(expect.arrayContaining(["Empty/attention.pdf", "Empty/Ideas.typ"])));
    // (The links are changed first; then Undo has it.)
    await vi.waitFor(() => expect(several()).toEqual(["Empty/attention.pdf", "Empty/Ideas.typ"]));

    await chooseInMenu("Edit › Undo");

    await vi.waitFor(() => expect(disk).toEqual(expect.arrayContaining(["Papers/attention.pdf", "Ideas.typ"])));
  });

  it("Redo moves them again", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");
    drag(row("Ideas.typ"), row("Empty"));
    await vi.waitFor(() => expect(several()).toEqual(["Empty/Aims.typ", "Empty/Ideas.typ"]));
    await chooseInMenu("Edit › Undo");
    await screen.findByText(`Undone: moving 2 items to "Empty"`);

    await chooseInMenu("Edit › Redo");

    await screen.findByText(`Redone: moving 2 items to "Empty"`);
    expect(disk).toEqual(expect.arrayContaining(["Empty/Aims.typ", "Empty/Ideas.typ"]));
  });

  it("only the ones that moved are taken back", async () => {
    disk.push("Empty/Ideas.typ");
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");
    drag(row("Aims.typ"), row("Empty"));
    await screen.findByText(/Couldn't move “Ideas.typ”/);

    await chooseInMenu("Edit › Undo");

    await vi.waitFor(() => expect(disk).toContain("Aims.typ"));
    expect(disk).toEqual(expect.arrayContaining(["Ideas.typ", "Empty/Ideas.typ"]));
  });

  it("moving a single file can be undone too", async () => {
    await openWorkspace();
    drag(row("Ideas.typ"), row("Empty"));
    await vi.waitFor(() => expect(disk).toContain("Empty/Ideas.typ"));
    await vi.waitFor(() => expect(files().getByRole("button", { name: "Ideas.typ" })).toHaveAttribute("data-path", "Empty/Ideas.typ"));

    await chooseInMenu("Edit › Undo");

    await screen.findByText(`Undone: moving "Ideas.typ" to "Empty"`);
    expect(disk).toContain("Ideas.typ");
  });

  it("when one can't go back, it says why; the others still do", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");
    drag(row("Aims.typ"), row("Empty"));
    await vi.waitFor(() => expect(several()).toEqual(["Empty/Aims.typ", "Empty/Ideas.typ"]));
    disk.push("Ideas.typ");

    await chooseInMenu("Edit › Undo");

    expect(await screen.findByText(/Couldn't undo: Couldn't move “Ideas.typ”: There's already something called "Ideas.typ" there./)).toBeInTheDocument();
    expect(disk).toEqual(expect.arrayContaining(["Aims.typ", "Empty/Ideas.typ"]));
  });
});

describe("Deleting several", () => {
  it("right-click on one of them › Delete 3 items asks once, saying how many", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ", "Plan.typ");

    const menu = rightClick(row("Ideas.typ"));
    expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Delete 3 items"]);
    await userEvent.click(menu.getByRole("menuitem", { name: "Delete 3 items" }));

    const dialog = await screen.findByRole("alertdialog", { name: "Delete 3 items?" });
    expect(dialog).toHaveTextContent("They will be moved to the Trash, where you can still get them back.");
    expect(api.deleteFile).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await vi.waitFor(() => expect(files().queryByRole("button", { name: "Plan.typ" })).not.toBeInTheDocument());
    expect(vi.mocked(api.deleteFile).mock.calls.flat()).toEqual(["Aims.typ", "Ideas.typ", "Plan.typ"]);
  });

  it(`${isMac ? "⌘⌫" : "Delete"} does the same`, async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");

    await pressDelete();

    expect(await screen.findByRole("alertdialog", { name: "Delete 2 items?" })).toBeInTheDocument();
  });

  it("Cancel keeps them all, still selected", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");
    await pressDelete();

    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));

    expect(api.deleteFile).not.toHaveBeenCalled();
    expect(several()).toEqual(["Aims.typ", "Ideas.typ"]);
  });

  it("a folder counts once, saying how many files are in it; what's in it goes with it", async () => {
    await openWorkspace();
    select("Papers", "attention.pdf", "Ideas.typ");
    await pressDelete();

    const dialog = await screen.findByRole("alertdialog", { name: "Delete 2 items?" });
    expect(dialog).toHaveTextContent("They and the 2 files in “Papers” will be moved to the Trash");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await vi.waitFor(() => expect(files().queryByRole("button", { name: "Ideas.typ" })).not.toBeInTheDocument());
    expect(vi.mocked(api.deleteFolder).mock.calls).toEqual([["Papers"]]);
    expect(vi.mocked(api.deleteFile).mock.calls).toEqual([["Ideas.typ"]]);
  });

  it("with files in more than one folder, it says how many in all", async () => {
    disk.push("Empty/a.md");
    await openWorkspace();
    select("Papers", "Empty");
    await pressDelete();

    expect(await screen.findByRole("alertdialog", { name: "Delete 2 items?" })).toHaveTextContent("They and the 3 files in them will be moved to the Trash");
  });

  it("only a folder and what's in it selected: it asks as for that folder", async () => {
    await openWorkspace();
    select("Papers", "attention.pdf");
    await pressDelete();

    expect(await screen.findByRole("alertdialog", { name: "Delete “Papers”?" })).toBeInTheDocument();
  });

  it("right-clicking a row that isn't selected is about only that one, and selects it", async () => {
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");

    await userEvent.click(rightClick(row("Plan.typ")).getByRole("menuitem", { name: "Delete" }));

    expect(await screen.findByRole("alertdialog", { name: "Delete “Plan.typ”?" })).toBeInTheDocument();
    expect(several()).toEqual([]);
  });

  it("open notes among them close", async () => {
    await openWorkspace();
    click("Ideas.typ");
    await screen.findByRole("tab", { name: "Ideas" });
    toggle("Plan.typ");
    await pressDelete();

    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));

    await vi.waitFor(() => expect(screen.queryByRole("tab", { name: "Ideas" })).not.toBeInTheDocument());
  });

  it("one that can't be deleted stays, saying why; the others still go", async () => {
    vi.mocked(api.deleteFile).mockImplementationOnce(async () => {
      throw "Permission denied.";
    });
    await openWorkspace();
    select("Aims.typ", "Ideas.typ");
    await pressDelete();

    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("Couldn't delete “Aims.typ”: Permission denied.")).toBeInTheDocument();
    expect(disk).toContain("Aims.typ");
    expect(disk).not.toContain("Ideas.typ");
  });
});
