import { mdiCheck } from "@mdi/js";
import { Icon } from "@mdi/react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export type MenuItem = {
  label: string;
  icon?: string;
  danger?: boolean;
  /** Shown, but can't be chosen (it would do nothing). */
  disabled?: boolean;
  /** One of several to choose from: whether it's the one in use (it has a check mark). */
  checked?: boolean;
  /** A line above it, starting a group of items. */
  divider?: boolean;
  /** A small header above it, saying what the items from here are for. */
  header?: string;
  run: () => void;
};

type Props = {
  /** What the menu is for (its accessible name). */
  label: string;
  /** Where it was opened (the mouse), in the window. */
  at: { x: number; y: number };
  items: MenuItem[];
  onClose: () => void;
};

/** What can be chosen in a menu. */
const choices = ":is([role=menuitem], [role=menuitemradio]):not(:disabled)";

/** A right-click menu: a small floating card at the mouse. Escape or a click elsewhere closes it. */
export function Menu({ label, at, items, onClose }: Props) {
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const first = menu.current?.querySelector<HTMLElement>("[aria-checked=true]") ?? menu.current?.querySelector<HTMLElement>(choices);
    first?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    function onMouseDown(event: MouseEvent) {
      if (!menu.current?.contains(event.target as Node)) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown, true);
    };
  }, [onClose]);

  // (In the page itself: what it was opened from can be moved off-screen with a transform.)
  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const all = [...(menu.current?.querySelectorAll<HTMLElement>(choices) ?? [])];
        const at = all.indexOf(document.activeElement as HTMLElement);
        all[(at + (event.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
      }}
      style={{ left: at.x, top: at.y }}
      className="fixed z-50 min-w-36 rounded-lg bg-white p-1 text-sm shadow-[0_2px_12px_rgba(0,0,0,0.12)]"
    >
      {items.map((item) => [
        item.divider && <div key={`${item.label}-divider`} role="separator" className="mx-1 my-1 h-px bg-neutral-100" />,
        item.header && (
          <p key={`${item.label}-header`} className="px-2 pt-1 pb-0.5 text-[11px] tracking-wide text-neutral-400 uppercase">
            {item.header}
          </p>
        ),
        <button
          key={item.label}
          role={item.checked === undefined ? "menuitem" : "menuitemradio"}
          aria-checked={item.checked}
          disabled={item.disabled}
          onClick={() => {
            onClose();
            item.run();
          }}
          className={`${itemStyle} ${item.disabled ? "text-neutral-300" : item.danger ? "text-red-600" : "text-neutral-700"}`}
        >
          {item.icon && <Icon path={item.icon} size="15px" className={item.danger || item.disabled ? undefined : "text-neutral-500"} />}
          {item.label}
          {item.checked && <Icon path={mdiCheck} size="15px" className="ml-auto shrink-0 text-neutral-500" />}
        </button>,
      ])}
    </div>,
    document.body,
  );
}

export const itemStyle = "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left outline-none hover:bg-neutral-100 focus-visible:bg-neutral-100";
