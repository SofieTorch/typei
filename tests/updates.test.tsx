// Updates: when the app opens (and from Typei › Check for Updates…), it looks for a newer version
// and gets it in the background. Once it's ready, a quiet note in the window's corner says so,
// with Restart; ignored, the new version is there the next time the app opens.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import App from "../src/App";
import { chooseInMenu, setUpFakeBackend } from "./support/fake-backend";

vi.mock("../src/api");

beforeEach(() => {
  setUpFakeBackend();
  vi.mocked(api.getLastWorkspace).mockResolvedValue({ name: "Research Notes", path: "/Users/me/Research Notes" });
});

const note = () => screen.queryByRole("status", { name: "Update" });

describe("Updates", () => {
  it("a new version, once ready, says so in a note, and Restart opens it", async () => {
    vi.mocked(api.prepareUpdate).mockResolvedValue("0.2.0");
    render(<App />);

    expect(await screen.findByText("Typei 0.2.0 is ready")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Restart" }));

    expect(api.restartApp).toHaveBeenCalled();
  });

  it("without a new version, there's no note", async () => {
    render(<App />);
    await screen.findByRole("heading", { name: "Research Notes", hidden: true });

    expect(api.prepareUpdate).toHaveBeenCalledOnce();
    expect(note()).not.toBeInTheDocument();
  });

  it("is looked for on the workspace picker too", async () => {
    vi.mocked(api.getLastWorkspace).mockResolvedValue(null);
    vi.mocked(api.prepareUpdate).mockResolvedValue("0.2.0");
    render(<App />);

    expect(await screen.findByText("Typei 0.2.0 is ready")).toBeInTheDocument();
  });

  it("not being able to look (offline) says nothing when the app opens", async () => {
    vi.mocked(api.prepareUpdate).mockRejectedValue("Couldn't reach GitHub.");
    render(<App />);
    await screen.findByRole("heading", { name: "Research Notes", hidden: true });

    expect(note()).not.toBeInTheDocument();
    expect(api.showMessage).not.toHaveBeenCalled();
  });

  it("if the new version can't be put in place (the password wasn't given, on Linux), says why", async () => {
    vi.mocked(api.prepareUpdate).mockResolvedValue("0.2.0");
    vi.mocked(api.restartApp).mockRejectedValue("Request dismissed");
    render(<App />);
    await screen.findByText("Typei 0.2.0 is ready");

    await userEvent.click(screen.getByRole("button", { name: "Restart" }));

    await vi.waitFor(() => expect(api.showMessage).toHaveBeenCalledWith("Couldn't install Typei 0.2.0: Request dismissed"));
    expect(note()).toBeInTheDocument();
  });

  it("the note can be put away until the next time", async () => {
    vi.mocked(api.prepareUpdate).mockResolvedValue("0.2.0");
    render(<App />);
    await screen.findByText("Typei 0.2.0 is ready");

    await userEvent.click(screen.getByRole("button", { name: "Later" }));

    expect(note()).not.toBeInTheDocument();
  });
});

describe("Typei › Check for Updates…", () => {
  it("says when Typei is up to date", async () => {
    render(<App />);
    await screen.findByRole("heading", { name: "Research Notes", hidden: true });

    await chooseInMenu("Typei › Check for Updates…");

    await vi.waitFor(() => expect(api.showMessage).toHaveBeenCalledWith("Typei is up to date."));
  });

  it("a new version shows the note", async () => {
    render(<App />);
    await screen.findByRole("heading", { name: "Research Notes", hidden: true });
    vi.mocked(api.prepareUpdate).mockResolvedValue("0.2.0");

    await chooseInMenu("Typei › Check for Updates…");

    expect(await screen.findByText("Typei 0.2.0 is ready")).toBeInTheDocument();
    expect(api.showMessage).not.toHaveBeenCalled();
  });

  it("says why it couldn't look", async () => {
    render(<App />);
    await screen.findByRole("heading", { name: "Research Notes", hidden: true });
    vi.mocked(api.prepareUpdate).mockRejectedValue("Couldn't reach GitHub.");

    await chooseInMenu("Typei › Check for Updates…");

    await vi.waitFor(() => expect(api.showMessage).toHaveBeenCalledWith("Couldn't look for updates: Couldn't reach GitHub."));
  });
});
