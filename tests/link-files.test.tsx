// Link files keep a web address, to have it among the workspace's files: `.url` and `.webloc` (read
// and written in src-tauri/src/link_files.rs). Clicking one in the explorer opens its address in
// the browser, and so does clicking an HTML file (which isn't shown in the app).
//
// New link (right-click a folder, or the empty space) asks for the address and a name; pasting an
// address in the explorer makes one straight away, its name ready to type.

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { linkName } from "../src/explorer/links";
import { chooseInMenu, file, folder, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");

let disk: string[];

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  disk = ["Papers/Survey.url", "Demo.html", "Ideas.typ", "Old.HTM", "Typst.webloc", "data.xlsx"];
  const inside = (name: string) => disk.filter((path) => path.startsWith(`${name}/`)).map(file);
  vi.mocked(api.listFiles).mockImplementation(async () => [folder("Papers", inside("Papers")), ...disk.filter((path) => !path.includes("/")).map(file)]);
  vi.mocked(api.createLink).mockImplementation(async (into, name) => {
    const path = `${into ? `${into}/` : ""}${name}.url`;
    disk.push(path);
    return path;
  });
  vi.mocked(api.deleteFile).mockImplementation(async (path) => void (disk = disk.filter((p) => p !== path)));
});

const row = (name: string) => screen.getByRole("button", { name });

async function openWorkspace() {
  render(<App />);
  await screen.findByRole("button", { name: "Demo.html" });
}

function rightClick(element: HTMLElement) {
  fireEvent.contextMenu(element, { clientX: 40, clientY: 80 });
  return within(screen.getByRole("menu"));
}

const paste = (element: Element, text: string) => fireEvent.paste(element, { clipboardData: { getData: (type: string) => (type === "text/plain" ? text : "") } });

describe("Clicking in the explorer", () => {
  it.each(["Demo.html", "Old.HTM"])("an HTML file (%s) opens in the browser", async (name) => {
    await openWorkspace();

    await userEvent.click(row(name));

    expect(api.openFile).toHaveBeenCalledWith(name);
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it("a link file opens its address in the browser", async () => {
    await openWorkspace();

    await userEvent.click(row("Typst.webloc"));

    expect(api.openLink).toHaveBeenCalledWith("Typst.webloc");
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it("one in a folder does too", async () => {
    await openWorkspace();
    await userEvent.click(row("Papers"));

    await userEvent.click(row("Survey.url"));

    expect(api.openLink).toHaveBeenCalledWith("Papers/Survey.url");
  });

  it("double-clicking one, to rename it, opens it just once", async () => {
    await openWorkspace();

    await userEvent.dblClick(row("Typst.webloc"));

    expect(api.openLink).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "File name" })).toHaveValue("Typst");
  });

  it("other files open in the app (as text), not in another app", async () => {
    await openWorkspace();

    await userEvent.click(row("data.xlsx"));

    expect(api.openFile).not.toHaveBeenCalled();
    expect(api.openLink).not.toHaveBeenCalled();
  });

  it("selecting several with a key held opens none", async () => {
    await openWorkspace();

    fireEvent.click(row("Demo.html"), { metaKey: true, ctrlKey: true });
    fireEvent.click(row("Typst.webloc"), { shiftKey: true });

    expect(api.openFile).not.toHaveBeenCalled();
    expect(api.openLink).not.toHaveBeenCalled();
  });

  it("one that can't be opened says why", async () => {
    vi.mocked(api.openLink).mockRejectedValue(`There's no web address in "Typst.webloc".`);
    await openWorkspace();

    await userEvent.click(row("Typst.webloc"));

    expect(await screen.findByText(/There's no web address in "Typst.webloc"/)).toBeInTheDocument();
  });

  it("their menu doesn't offer opening them in a pane", async () => {
    await openWorkspace();

    expect(rightClick(row("Typst.webloc")).queryByRole("menuitem", { name: "Open in new pane" })).not.toBeInTheDocument();
  });
});

it("a link in a note to a link file opens its address", async () => {
  vi.mocked(api.readNote).mockResolvedValue('#link("Typst.webloc")[Typst]\n\nText.');
  await openWorkspace();
  await userEvent.click(row("Ideas.typ"));

  fireEvent.mouseDown(within(await screen.findByRole("textbox", { name: "Ideas.typ" })).getByText("Typst"), { button: 0 });

  await vi.waitFor(() => expect(api.openLink).toHaveBeenCalledWith("Typst.webloc"));
  expect(api.openFile).not.toHaveBeenCalled();
});

describe("New link", () => {
  const dialog = () => within(screen.getByRole("dialog", { name: "New link" }));
  async function newLink(on: HTMLElement) {
    await userEvent.click(rightClick(on).getByRole("menuitem", { name: "New link" }));
  }

  it("asks for the address, then saves it in the folder right-clicked", async () => {
    await openWorkspace();
    await newLink(row("Papers"));
    expect(dialog().getByRole("textbox", { name: "Address" })).toHaveFocus();

    await userEvent.keyboard("https://example.com/post-quantum_survey.html");
    await userEvent.clear(dialog().getByRole("textbox", { name: "Name" }));
    await userEvent.type(dialog().getByRole("textbox", { name: "Name" }), "PQ survey{Enter}");

    expect(api.createLink).toHaveBeenCalledWith("Papers", "PQ survey", "https://example.com/post-quantum_survey.html");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "PQ survey.url" })).toBeInTheDocument();
  });

  it("suggests a name from the address, until one is typed", async () => {
    await openWorkspace();
    await newLink(screen.getByTestId("files-empty-space"));
    const name = dialog().getByRole("textbox", { name: "Name" });

    await userEvent.keyboard("https://example.com/a");
    expect(name).toHaveValue("a");
    await userEvent.type(name, "mine");
    await userEvent.type(dialog().getByRole("textbox", { name: "Address" }), "bc");

    expect(name).toHaveValue("amine");
  });

  it("an address without https:// gets it", async () => {
    await openWorkspace();
    await newLink(screen.getByTestId("files-empty-space"));

    await userEvent.keyboard("typst.app{Enter}");

    expect(api.createLink).toHaveBeenCalledWith("", "typst.app", "https://typst.app");
  });

  it("can't be created without an address", async () => {
    await openWorkspace();
    await newLink(screen.getByTestId("files-empty-space"));

    await userEvent.keyboard("not an address");

    expect(dialog().getByRole("button", { name: "Create" })).toBeDisabled();
  });

  it("says why one can't be made, staying open", async () => {
    vi.mocked(api.createLink).mockRejectedValue("A link's name can't contain / or \\.");
    await openWorkspace();
    await newLink(screen.getByTestId("files-empty-space"));

    await userEvent.keyboard("https://typst.app{Enter}");

    expect(await dialog().findByRole("alert")).toHaveTextContent("A link's name can't contain / or \\.");
  });

  it("Escape makes none", async () => {
    await openWorkspace();
    await newLink(row("Papers"));

    await userEvent.keyboard("https://typst.app{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.createLink).not.toHaveBeenCalled();
  });

  it("isn't opened when it's made", async () => {
    await openWorkspace();
    await newLink(row("Papers"));
    await userEvent.keyboard("https://typst.app{Enter}");
    await screen.findByRole("button", { name: "typst.app.url" });

    expect(api.openLink).not.toHaveBeenCalled();
  });

  it("is undone by moving it to the Trash, and redone", async () => {
    await openWorkspace();
    await newLink(screen.getByTestId("files-empty-space"));
    await userEvent.keyboard("https://typst.app{Enter}");
    await screen.findByRole("button", { name: "typst.app.url" });

    await chooseInMenu("Edit › Undo");
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "typst.app.url" })).not.toBeInTheDocument());
    expect(api.deleteFile).toHaveBeenCalledWith("typst.app.url");

    await chooseInMenu("Edit › Redo");
    expect(await screen.findByRole("button", { name: "typst.app.url" })).toBeInTheDocument();
  });
});

describe("Pasting an address in the explorer", () => {
  it("saves it in the folder selected, its name ready to type", async () => {
    await openWorkspace();
    await userEvent.click(row("Papers"));

    paste(document.activeElement!, " https://example.com/some-paper \n");

    expect(await screen.findByRole("textbox", { name: "File name" })).toHaveValue("some paper");
    expect(api.createLink).toHaveBeenCalledWith("Papers", "some paper", "https://example.com/some-paper");
  });

  it("at the top, after clicking the empty space", async () => {
    await openWorkspace();
    await userEvent.click(row("Papers"));
    await userEvent.click(screen.getByTestId("files-empty-space"));
    expect(screen.getByTestId("files-empty-space")).toHaveFocus();

    paste(document.activeElement!, "https://typst.app");

    await vi.waitFor(() => expect(api.createLink).toHaveBeenCalledWith("", "typst.app", "https://typst.app"));
  });

  it("a folder clicked has the focus, to paste in it (a Mac's web view doesn't give it to a button clicked)", async () => {
    await openWorkspace();

    fireEvent.click(row("Papers"));

    expect(row("Papers")).toHaveFocus();
  });

  it("other text isn't a link", async () => {
    await openWorkspace();
    await userEvent.click(row("Papers"));

    for (const text of ["Some text", "https://", "see https://typst.app", "https://a.com https://b.com", "file:///etc/passwd", ""]) paste(document.activeElement!, text);

    expect(api.createLink).not.toHaveBeenCalled();
  });

  it("pasting while typing a name is just text", async () => {
    await openWorkspace();
    fireEvent.doubleClick(row("data.xlsx"));

    paste(screen.getByRole("textbox", { name: "File name" }), "https://typst.app");

    expect(api.createLink).not.toHaveBeenCalled();
  });
});

describe("The name suggested for a link", () => {
  it.each([
    ["https://www.example.com", "example.com"],
    ["https://example.com/", "example.com"],
    ["https://en.wikipedia.org/wiki/Post-quantum_cryptography#History", "Post quantum cryptography"],
    ["https://example.com/docs/intro.html?x=1", "intro"],
    ["https://example.com/caf%C3%A9", "café"],
    ["https://example.com/a%2Fb%3Ac", "a b c"],
    ["https://arxiv.org/abs/1706.03762", "arxiv.org 1706.03762"],
    ["https://example.com/%2e%2ehidden", "hidden"],
    ["https://example.com/100%", "example.com 100%"],
  ])("%s: %s", (address, name) => {
    expect(linkName(address)).toBe(name);
  });
});
