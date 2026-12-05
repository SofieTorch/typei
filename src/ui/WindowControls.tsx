import { mdiCheck, mdiChevronRight, mdiMenu } from "@mdi/js";
import { Icon } from "@mdi/react";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import * as api from "../api";
import type { MenuAction, MenuState } from "../api";
import { IconButton } from "./IconButton";
import { itemStyle } from "./Menu";
import { isLinux } from "./platform";

/**
 * The window's controls on Linux, drawn by the app: there, the window has no title bar of the
 * system's (niri and other tiling window managers don't draw one, and GNOME's would take a row).
 * Laid out as on a Mac: in the window's top left corner, where a Mac has its window buttons, the
 * app's menu (a ☰ button); in the top right corner, the window's buttons. Both sit in whichever
 * row is the top of the window there: the sidebar's, or a pane's tabs.
 *
 * The menu's items are the native menu's (src-tauri/src/menu.rs, shown on macOS and Windows),
 * which the app still makes on Linux: choosing one here is choosing it there. Keep the two in step.
 */

type Item =
  | {
      label: string;
      /** As shown, and pressed: "Ctrl+Shift+P". */
      keys?: string;
      /** An item of the native menu, chosen there. */
      action: MenuAction | "close-window";
      /** Can only be chosen with a workspace open. */
      needsWorkspace?: boolean;
      /** Has a check mark when this is true. */
      checked?: keyof MenuState;
    }
  | {
      label: string;
      /** Only shown: pressing it is left to the page (copying, say). */
      keys?: string;
      run: () => void;
    }
  | "separator";

type Choice = Exclude<Item, "separator">;

/** The app's window (asked for when needed: there's none while the module loads in tests). */
const appWindow = () => getCurrentWindow();

const menus: { title: string; items: Item[] }[] = [
  {
    title: "File",
    items: [
      { label: "New Note", keys: "Ctrl+N", action: "new-note", needsWorkspace: true },
      { label: "New Markdown Note", action: "new-markdown-note", needsWorkspace: true },
      { label: "New Board", action: "new-board", needsWorkspace: true },
      { label: "Go to File…", keys: "Ctrl+P", action: "go-to-file", needsWorkspace: true },
      "separator",
      { label: "Export as PDF…", keys: "Ctrl+Shift+E", action: "export-pdf", needsWorkspace: true },
      { label: "Settings…", keys: "Ctrl+,", action: "open-settings" },
      "separator",
      { label: "Close Tab", keys: "Ctrl+W", action: "close-tab" },
      { label: "Close Window", keys: "Ctrl+Shift+W", action: "close-window" },
      "separator",
      { label: "Close Workspace", action: "close-workspace", needsWorkspace: true },
    ],
  },
  {
    title: "Edit",
    items: [
      { label: "Undo", keys: "Ctrl+Z", action: "undo" },
      { label: "Redo", keys: "Ctrl+Shift+Z", action: "redo" },
      "separator",
      { label: "Cut", keys: "Ctrl+X", run: () => document.execCommand("cut") },
      { label: "Copy", keys: "Ctrl+C", run: () => document.execCommand("copy") },
      { label: "Paste", keys: "Ctrl+V", run: paste },
      { label: "Select All", keys: "Ctrl+A", run: selectAll },
      "separator",
      { label: "Show Suggestions", keys: "Ctrl+I", action: "show-suggestions" },
    ],
  },
  {
    title: "View",
    items: [
      { label: "Command Palette…", keys: "Ctrl+Shift+P", action: "command-palette", needsWorkspace: true },
      "separator",
      { label: "Pin File Explorer", keys: "Ctrl+\\", action: "toggle-explorer-pinned", needsWorkspace: true, checked: "explorerPinned" },
      { label: "Move File Explorer to Other Side", action: "move-explorer-to-other-side", needsWorkspace: true },
      "separator",
      { label: "Show Preview", keys: "Ctrl+Alt+P", action: "toggle-pages", needsWorkspace: true, checked: "showingPages" },
      { label: "Show Code", keys: "Ctrl+Alt+C", action: "toggle-code", needsWorkspace: true },
      { label: "Graph View", keys: "Ctrl+Shift+G", action: "graph-view", needsWorkspace: true },
      "separator",
      { label: "Close Pane", action: "close-pane", needsWorkspace: true },
    ],
  },
  {
    title: "Window",
    items: [
      { label: "Minimize", run: () => void appWindow().minimize() },
      { label: "Maximize", run: () => void appWindow().toggleMaximize() },
    ],
  },
  {
    title: "Help",
    items: [
      { label: "Check for Updates…", action: "check-for-updates" },
      "separator",
      { label: "About Typei", run: () => void getVersion().then((version) => api.showMessage(`Typei ${version}`)) },
    ],
  },
];

/** Pasting into what has the focus: as a paste event first, so the editor's own pasting runs. */
async function paste() {
  const target = document.activeElement ?? document.body;
  const text = await api.readClipboardText().catch(() => null);
  if (text === null) return;
  const data = new DataTransfer();
  data.setData("text/plain", text);
  const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
  if (target.dispatchEvent(event)) document.execCommand("insertText", false, text);
}

/** As if Ctrl+A was pressed: the editor and the explorer each select all of their own. */
function selectAll() {
  const target = document.activeElement ?? document.body;
  const event = new KeyboardEvent("keydown", { key: "a", code: "KeyA", ctrlKey: true, bubbles: true, cancelable: true });
  if (target.dispatchEvent(event)) document.execCommand("selectAll");
}

function canChoose(item: Choice, state: MenuState) {
  return !("action" in item && item.needsWorkspace && !state.workspaceOpen);
}

function pressed(keys: string, event: KeyboardEvent) {
  const parts = keys.split("+");
  const key = parts.pop()!.toLowerCase();
  return (
    event.ctrlKey === parts.includes("Ctrl") &&
    event.shiftKey === parts.includes("Shift") &&
    event.altKey === parts.includes("Alt") &&
    !event.metaKey &&
    event.key.toLowerCase() === key
  );
}

function choose(item: Choice) {
  if ("action" in item) void api.chooseMenuItem(item.action);
  else item.run();
}

/** Which items can be chosen and which are checked, kept up to date. */
function useMenuState() {
  const [state, setState] = useState<MenuState>({ workspaceOpen: false, explorerPinned: false, showingPages: false });
  useEffect(() => {
    api.getMenuState().then(setState, () => {});
    const unlisten = api.onMenuState(setState);
    return () => void unlisten.then((stop) => stop());
  }, []);
  return state;
}

/** The menu's shortcuts, before the page sees them, as the native menu's are taken before it. */
function MenuShortcuts() {
  const state = useMenuState();
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!event.isTrusted) return;
      for (const menu of menus) {
        for (const item of menu.items) {
          if (item === "separator" || !("action" in item) || !item.keys || !pressed(item.keys, event)) continue;
          if (!canChoose(item, stateRef.current)) return;
          event.preventDefault();
          event.stopPropagation();
          void api.chooseMenuItem(item.action);
          return;
        }
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  return null;
}

/**
 * The trackpad's pinches, as Safari sends them on a Mac: gesture events, with how much bigger it
 * is now, to what's under the pointer (the PDF reader and a note's pages zoom with them; see
 * pinchZoom.ts). Elsewhere a pinch does nothing (WebKitGTK would have zoomed the whole window).
 */
function Pinches() {
  useEffect(() => {
    let target: Element | null = null;
    const unlisten = api.onPinch(({ phase, scale, x, y }) => {
      if (phase === "start") target = document.elementFromPoint(x, y);
      if (!target) return;
      const event = Object.assign(new Event(`gesture${phase}`, { bubbles: true, cancelable: true }), { scale, clientX: x, clientY: y });
      target.dispatchEvent(event);
      if (phase === "end") target = null;
    });
    return () => void unlisten.then((stop) => stop());
  }, []);
  return null;
}

/** The window: the app, and on Linux its menu's shortcuts and the trackpad's pinches. */
export function WindowFrame({ children }: { children: ReactNode }) {
  return (
    <div className="relative h-screen overflow-auto">
      {isLinux && (
        <>
          <MenuShortcuts />
          <Pinches />
        </>
      )}
      {children}
    </div>
  );
}

/**
 * For screens without a top row of their own (choosing a workspace, a crash): one that moves the
 * window, with the menu and the window's buttons on Linux.
 */
export function TopStrip() {
  return (
    <div data-tauri-drag-region className="absolute inset-x-0 top-0 flex h-10 items-center justify-between px-1.5">
      {isLinux && (
        <>
          <AppMenuButton />
          <WindowButtons />
        </>
      )}
    </div>
  );
}

/** The app's menu, as a ☰ button: File, Edit, View… each opening its items to the side. */
export function AppMenuButton() {
  const state = useMenuState();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<number | null>(null);
  const button = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const [at, setAt] = useState({ x: 0, y: 0 });

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const box = button.current.getBoundingClientRect();
    setAt({ x: box.left, y: box.bottom + 4 });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setShown(null);
    };
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!button.current?.contains(target) && !document.querySelector("[data-app-menu]")?.contains(target)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", close);
    };
  }, [open]);

  function pick(item: Choice) {
    setOpen(false);
    setShown(null);
    choose(item);
  }

  const row = shown === null ? null : rows.current[shown]?.getBoundingClientRect();
  const side = panel.current?.getBoundingClientRect();

  return (
    // Nothing here takes the focus (mousedown is prevented): copying copies what's selected in the note.
    <div ref={button} onMouseDown={(event) => event.preventDefault()} className="flex shrink-0">
      <IconButton
        small
        icon={mdiMenu}
        label="Menu"
        pressed={open || undefined}
        onClick={() => {
          setOpen(!open);
          setShown(null);
        }}
      />
      {open &&
        createPortal(
          <div data-app-menu onMouseDown={(event) => event.preventDefault()}>
            <div ref={panel} role="menu" aria-label="Menu" style={{ left: at.x, top: at.y }} className={`${card} min-w-40`}>
              {menus.map((menu, index) => (
                <button
                  key={menu.title}
                  ref={(element) => void (rows.current[index] = element)}
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={shown === index}
                  onMouseEnter={() => setShown(index)}
                  onClick={() => setShown(index)}
                  className={`${itemStyle} text-neutral-700 ${shown === index ? "bg-neutral-100" : ""}`}
                >
                  {menu.title}
                  <Icon path={mdiChevronRight} size="15px" className="ml-auto text-neutral-400" />
                </button>
              ))}
            </div>
            {shown !== null && row && side && (
              <Submenu menu={menus[shown]} state={state} at={{ x: side.right + 2, y: row.top - 4 }} onChoose={pick} />
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}

const card = "fixed z-50 rounded-lg bg-white p-1 text-[13px] shadow-[0_2px_12px_rgba(0,0,0,0.12)]";

function Submenu({
  menu,
  state,
  at,
  onChoose,
}: {
  menu: { title: string; items: Item[] };
  state: MenuState;
  at: { x: number; y: number };
  onChoose: (item: Choice) => void;
}) {
  const checks = menu.items.some((item) => item !== "separator" && "checked" in item && item.checked);
  return (
    <div role="menu" aria-label={menu.title} style={{ left: at.x, top: at.y }} className={`${card} min-w-56`}>
      {menu.items.map((item, index) => {
        if (item === "separator") return <div key={index} role="separator" className="mx-1 my-1 h-px bg-neutral-100" />;
        const enabled = canChoose(item, state);
        const checked = "checked" in item && item.checked ? state[item.checked] : undefined;
        return (
          <button
            key={item.label}
            role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={checked}
            disabled={!enabled}
            onClick={() => onChoose(item)}
            className={`${itemStyle} ${enabled ? "text-neutral-700" : "text-neutral-300 hover:bg-transparent"}`}
          >
            {checks && <span className="w-4 shrink-0">{checked && <Icon path={mdiCheck} size="15px" className="text-neutral-500" />}</span>}
            {item.label}
            {item.keys && <span className={`ml-auto pl-6 ${enabled ? "text-neutral-400" : ""}`}>{item.keys}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Minimize, maximize (or restore) and close, for the window's top right corner. */
export function WindowButtons() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const update = () => void appWindow().isMaximized().then(setMaximized, () => {});
    update();
    const unlisten = appWindow().onResized(update);
    return () => void unlisten.then((stop) => stop());
  }, []);
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <WindowButton label="Minimize" icon={Minus} onClick={() => void appWindow().minimize()} />
      <WindowButton
        label={maximized ? "Restore" : "Maximize"}
        icon={maximized ? Copy : Square}
        onClick={() => void appWindow().toggleMaximize()}
      />
      <WindowButton label="Close" icon={X} onClick={() => void api.closeWindow()} />
    </div>
  );
}

function WindowButton({ label, icon: Icon, onClick }: { label: string; icon: LucideIcon; onClick: () => void }) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex h-6 w-7 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800"
    >
      {/* (Lucide's "copy", mirrored: restoring has the front window at the bottom left.) */}
      <Icon size={14} strokeWidth={1.75} aria-hidden="true" className={Icon === Copy ? "-scale-x-100" : undefined} />
    </button>
  );
}
