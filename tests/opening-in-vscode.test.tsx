// Opening in VS Code, for developers: a setting (off at first) adds "Open in VS Code" to the
// right-click menus of the explorer and of tabs, when VS Code is on the computer. Right-clicking
// the empty space below the files opens the whole workspace; a folder opens that folder; a file
// opens just that file. With the setting off, or VS Code not found, it isn't offered (and the
// setting says VS Code wasn't found).

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { chooseInMenu, file, folder, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research", path: "/Research" });
  vi.mocked(api.listFiles).mockResolvedValue([folder("Drafts", [file("Drafts/Intro.typ")]), file("Paper.typ")]);
  vi.mocked(api.readNote).mockResolvedValue("Some text.");
  vi.mocked(api.vsCodeInstalled).mockResolvedValue(true);
  vi.mocked(api.openInVsCode).mockResolvedValue();
});

/** The setting turned on (as saved before). */
function settingOn() {
  vi.mocked(api.getEditorSettings).mockResolvedValue({ blockHandles: true, boardBackground: "plain", openInVsCode: true });
}

const explorer = () => within(screen.getByLabelText("File explorer", { selector: "aside" }));

async function openWorkspace() {
  render(<App />);
  await screen.findByText("Paper.typ");
}

async function openSettings() {
  await openWorkspace();
  await chooseInMenu("Typei › Settings…");
  return within(screen.getByRole("dialog", { name: "Settings" }));
}

/** The names of the items in the right-click menu of an element. */
function menuOf(element: HTMLElement) {
  fireEvent.contextMenu(element, { clientX: 40, clientY: 80 });
  return within(screen.getByRole("menu"));
}

const items = (menu: ReturnType<typeof menuOf>) => menu.getAllByRole("menuitem").map((item) => item.textContent);

describe("The Open in VS Code setting", () => {
  it("is off at first", async () => {
    const settings = await openSettings();

    expect(settings.getByRole("switch", { name: "Open in VS Code" })).not.toBeChecked();
  });

  it("turned on, it's saved for next time", async () => {
    const settings = await openSettings();

    await userEvent.click(settings.getByRole("switch", { name: "Open in VS Code" }));

    expect(api.saveEditorSettings).toHaveBeenCalledWith(expect.objectContaining({ openInVsCode: true }));
  });

  it("turned on, the explorer offers it straight away", async () => {
    await openSettings();
    await userEvent.click(screen.getByRole("switch", { name: "Open in VS Code" }));
    await userEvent.keyboard("{Escape}");

    expect(items(menuOf(explorer().getByText("Paper.typ")))).toContain("Open in VS Code");
  });

  it("says so when VS Code isn't on the computer", async () => {
    vi.mocked(api.vsCodeInstalled).mockResolvedValue(false);

    const settings = await openSettings();

    expect(await settings.findByText("VS Code wasn't found on this computer.")).toBeInTheDocument();
  });
});

describe("Opening in VS Code from the explorer", () => {
  it("a file opens just that file", async () => {
    settingOn();
    await openWorkspace();

    await userEvent.click(menuOf(explorer().getByText("Paper.typ")).getByRole("menuitem", { name: "Open in VS Code" }));

    expect(api.openInVsCode).toHaveBeenCalledWith("Paper.typ");
  });

  it("a folder opens that folder", async () => {
    settingOn();
    await openWorkspace();

    await userEvent.click(menuOf(explorer().getByText("Drafts")).getByRole("menuitem", { name: "Open in VS Code" }));

    expect(api.openInVsCode).toHaveBeenCalledWith("Drafts");
  });

  it("the empty space below the files opens the whole workspace", async () => {
    settingOn();
    await openWorkspace();

    await userEvent.click(menuOf(screen.getByTestId("files-empty-space")).getByRole("menuitem", { name: "Open in VS Code" }));

    expect(api.openInVsCode).toHaveBeenCalledWith("");
  });

  it("isn't offered with the setting off", async () => {
    await openWorkspace();

    expect(items(menuOf(explorer().getByText("Paper.typ")))).not.toContain("Open in VS Code");
  });

  it("isn't offered when VS Code isn't on the computer", async () => {
    settingOn();
    vi.mocked(api.vsCodeInstalled).mockResolvedValue(false);
    await openWorkspace();

    expect(items(menuOf(explorer().getByText("Paper.typ")))).not.toContain("Open in VS Code");
    expect(items(menuOf(explorer().getByText("Drafts")))).not.toContain("Open in VS Code");
  });

  it("says why when VS Code couldn't open it", async () => {
    settingOn();
    vi.mocked(api.openInVsCode).mockRejectedValue("VS Code wasn't found.");
    await openWorkspace();

    await userEvent.click(menuOf(explorer().getByText("Paper.typ")).getByRole("menuitem", { name: "Open in VS Code" }));

    expect(await screen.findByText("Couldn't open “Paper.typ” in VS Code: VS Code wasn't found.")).toBeInTheDocument();
  });
});

describe("Opening in VS Code from a tab", () => {
  it("a tab's right-click menu opens its file", async () => {
    settingOn();
    await openWorkspace();
    await userEvent.click(explorer().getByText("Paper.typ"));

    await userEvent.click(menuOf(await screen.findByRole("tab", { name: "Paper" })).getByRole("menuitem", { name: "Open in VS Code" }));

    expect(api.openInVsCode).toHaveBeenCalledWith("Paper.typ");
  });

  it("isn't offered with the setting off", async () => {
    await openWorkspace();
    await userEvent.click(explorer().getByText("Paper.typ"));

    expect(items(menuOf(await screen.findByRole("tab", { name: "Paper" })))).not.toContain("Open in VS Code");
  });
});
