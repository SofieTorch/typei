// On Linux, drop-down lists are drawn by the app instead of WebKitGTK's (which opens them as GTK
// menus, in the system's dark theme, and closes some at once): a button showing the chosen option,
// opening a list to choose from with the mouse or the keyboard.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Select } from "../src/ui/Select";

vi.mock("../src/ui/platform", () => ({ isMac: false, isLinux: true }));

function FontPicker({ onChange = () => {} }: { onChange?: (value: string) => void }) {
  const [font, setFont] = useState("");
  return (
    <Select
      aria-label="Font"
      value={font}
      onChange={(value) => {
        setFont(value);
        onChange(value);
      }}
    >
      <option value="">Default font</option>
      <optgroup label="On this computer">
        <option value="Inter">Inter</option>
        <option value="Noto Serif">Noto Serif</option>
      </optgroup>
    </Select>
  );
}

describe("Drop-down lists on Linux", () => {
  it("shows the chosen option, and opens a list to choose another from", async () => {
    const user = userEvent.setup();
    const chosen = vi.fn();
    render(<FontPicker onChange={chosen} />);

    const button = screen.getByRole("button", { name: "Font" });
    expect(button).toHaveTextContent("Default font");
    await user.click(button);

    const list = screen.getByRole("listbox", { name: "Font" });
    expect(list).toHaveTextContent("On this computer");
    expect(screen.getByRole("option", { name: "Default font" })).toHaveAttribute("aria-selected", "true");

    await user.click(screen.getByRole("option", { name: "Noto Serif" }));
    expect(chosen).toHaveBeenCalledWith("Noto Serif");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(button).toHaveTextContent("Noto Serif");
  });

  it("can be used with the keyboard: arrows, typing a name, Enter, Escape", async () => {
    const user = userEvent.setup();
    const chosen = vi.fn();
    render(<FontPicker onChange={chosen} />);

    await user.click(screen.getByRole("button", { name: "Font" }));
    await user.keyboard("{ArrowDown}{Enter}");
    expect(chosen).toHaveBeenLastCalledWith("Inter");

    await user.click(screen.getByRole("button", { name: "Font" }));
    await user.keyboard("no{Enter}");
    expect(chosen).toHaveBeenLastCalledWith("Noto Serif");

    await user.click(screen.getByRole("button", { name: "Font" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(chosen).toHaveBeenCalledTimes(2);
  });

  it("closes when clicking elsewhere, without choosing", async () => {
    const user = userEvent.setup();
    const chosen = vi.fn();
    render(
      <>
        <FontPicker onChange={chosen} />
        <p>Elsewhere</p>
      </>,
    );
    await user.click(screen.getByRole("button", { name: "Font" }));
    await user.click(screen.getByText("Elsewhere"));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(chosen).not.toHaveBeenCalled();
  });
});
